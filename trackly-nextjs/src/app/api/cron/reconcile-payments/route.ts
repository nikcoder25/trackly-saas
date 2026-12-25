import { pool, safeConnect, auditLog } from '@/lib/db';
import { resolveAdminPin, CLEAR_ADMIN_PIN_SQL } from '@/lib/admin-plan-change';
import { billingDatesPatch } from '@/lib/dodo-period';
import { acquireCronLock } from '@/lib/cron-lock';
import { logger } from '@/lib/logger';
import {
  sendPlanUpgradeEmail,
  sendPlanDowngradeEmail,
  sendPlanCancellationEmail,
  planCancellationIdempotencyKey,
} from '@/lib/email';
import { comparePlans } from '@/lib/plan-config';
import { recordBillingEvent } from '@/lib/billing-events';
import { NextResponse } from 'next/server';
import crypto from 'crypto';

// PLAN_MAP: product ID -> plan name (must match webhook handler)
const PLAN_MAP: Record<string, string> = {};
if (process.env.DODO_STARTER_PRODUCT_ID) PLAN_MAP[process.env.DODO_STARTER_PRODUCT_ID] = 'starter';
if (process.env.DODO_PRO_PRODUCT_ID) PLAN_MAP[process.env.DODO_PRO_PRODUCT_ID] = 'pro';
if (process.env.DODO_AGENCY_PRODUCT_ID) PLAN_MAP[process.env.DODO_AGENCY_PRODUCT_ID] = 'agency';
if (process.env.DODO_ENTERPRISE_PRODUCT_ID) PLAN_MAP[process.env.DODO_ENTERPRISE_PRODUCT_ID] = 'enterprise';
// Annual (yearly) products resolve to the same plan as their monthly twin.
if (process.env.DODO_STARTER_ANNUAL_PRODUCT_ID) PLAN_MAP[process.env.DODO_STARTER_ANNUAL_PRODUCT_ID] = 'starter';
if (process.env.DODO_PRO_ANNUAL_PRODUCT_ID) PLAN_MAP[process.env.DODO_PRO_ANNUAL_PRODUCT_ID] = 'pro';
if (process.env.DODO_AGENCY_ANNUAL_PRODUCT_ID) PLAN_MAP[process.env.DODO_AGENCY_ANNUAL_PRODUCT_ID] = 'agency';

// Statuses that end a subscription for good. Anything else that is not
// 'active' (on_hold, paused, failed, pending...) can still recover.
const TERMINAL_STATUSES = new Set(['cancelled', 'canceled', 'expired']);

/**
 * Payment Reconciliation Cron Job
 *
 * Called every 15 minutes by .github/workflows/cron.yml to catch any
 * Dodo Payments webhook events we missed. It walks every user with a
 * stored subscription_id, asks Dodo for the current status, and repairs
 * any plan/status drift (downgrades after cancellation, upgrades after
 * a lost webhook, stale subscription_id cleanup on 404).
 *
 * Authorize with `Authorization: Bearer $CRON_SECRET`. The secret is only
 * accepted via the header - a `?secret=` query param is not honoured
 * because query strings leak into access logs.
 */
export async function GET(request: Request) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) {
      return NextResponse.json({ error: 'CRON_SECRET not configured' }, { status: 500 });
    }

    const authHeader = request.headers.get('authorization') || '';
    const candidate = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';

    const ok = !!candidate
      && candidate.length === cronSecret.length
      && crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(cronSecret));
    if (!ok) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const dodoBearerToken = process.env.DODO_PAYMENTS_API_KEY;
    if (!dodoBearerToken) {
      logger.error('cron.reconcile.missing_api_key');
      return NextResponse.json({ error: 'Dodo API key not configured' }, { status: 500 });
    }

    // Same env selector as checkout/cancel/refresh/webhook and the boot
    // guard in instrumentation.ts. This route previously keyed off a
    // separate DODO_LIVE_MODE var; when that var was unset in production
    // the cron queried the TEST API for live subscription IDs, every
    // lookup 404'd, and the stale-subscription branch below downgraded
    // paying users to 'free' and emailed them cancellation notices.
    const env = process.env.DODO_PAYMENTS_ENVIRONMENT || 'test_mode';
    const baseUrl = env === 'live_mode'
      ? 'https://live.dodopayments.com'
      : 'https://test.dodopayments.com';

    // Dedupe concurrent runs. We now run this every 15 minutes from GH
    // Actions; a slow run must not overlap with the next tick or they
    // will race on the same users. 10-min stale window is safe because
    // maxDuration is 5 min and reconciliation work per user is bounded.
    const lock = await acquireCronLock('reconcile-payments', 10);
    if (!lock) {
      return NextResponse.json({ skipped: true, reason: 'locked' });
    }

    try {
      const client = await safeConnect();
      if (!client) {
        return NextResponse.json({ error: 'Database connection failed' }, { status: 500 });
      }

      try {
      // Get all users who have a subscription_id in their settings.
      // `email` is selected so we can dispatch plan-change confirmation
      // emails (parity with the webhook handler) when this cron repairs
      // a missed webhook.
      const usersResult = await client.query(
        `SELECT id, email, plan, settings FROM users
         WHERE settings->>'subscription_id' IS NOT NULL
         AND settings->>'subscription_id' != ''`
      );

      let reconciled = 0;
      let checked = 0;
      let errors = 0;
      const details: Array<{ userId: string; action: string; from?: string; to?: string }> = [];

      for (const user of usersResult.rows) {
        checked++;
        const subscriptionId = user.settings?.subscription_id;
        
        if (!subscriptionId) continue;
        // Owner accounts have no billing. A leftover subscription id must
        // never move them to a paid tier or to free.
        if (user.plan === 'owner') continue;

        try {
          // Fetch subscription status from Dodo Payments API
          const response = await fetch(`${baseUrl}/subscriptions/${subscriptionId}`, {
            headers: {
              'Authorization': `Bearer ${dodoBearerToken}`,
              'Content-Type': 'application/json',
            },
          });

          if (!response.ok) {
            if (response.status === 404) {
              // Subscription no longer exists at DodoPayments - clean up stale data
              logger.info('cron.reconcile.stale_subscription_404', {
                subscription_id: subscriptionId,
                user_id: user.id,
              });
              // Conditional UPDATE on plan (`AND plan = $2`) so a webhook
              // that beat us to the punch in the narrow window between
              // SELECT and UPDATE doesn't cause a double cancellation
              // email - RETURNING is empty if someone else already
              // wrote 'free' for this user. Webhook's `previousPlan !==
              // 'free'` guard handles the inverse race.
              let didDowngrade = false;
              await client.query('BEGIN');
              if (user.plan !== 'free') {
                const updated = await client.query(
                  `UPDATE users SET plan = $1 WHERE id = $2 AND plan = $3 RETURNING id`,
                  ['free', user.id, user.plan],
                );
                if (updated.rows.length > 0) {
                  didDowngrade = true;
                  details.push({ userId: user.id, action: 'stale_subscription_cleanup', from: user.plan, to: 'free' });
                  reconciled++;
                } else {
                  // Webhook (or another writer) flipped this user to a
                  // different plan between our SELECT and our UPDATE.
                  // Skip the email - whoever won the race owns the
                  // notification. No audit row: this is a no-op, not a
                  // state transition.
                  logger.info('cron.reconcile.plan_already_synced', {
                    user_id: user.id,
                    site: 'stale_subscription_404',
                    observed_plan: user.plan,
                  });
                }
              }
              await client.query(
                `UPDATE users SET settings = settings - 'subscription_id' - 'dodo_customer_id' - 'dodo_product_id' || '{"subscription_status":"not_found"}'::jsonb WHERE id = $1`,
                [user.id]
              );
              await client.query('COMMIT');
              logger.info('cron.reconcile.stale_subscription_cleaned', { user_id: user.id });
              await auditLog('system', 'cron_reconcile_stale_sub', 'user', user.id, {
                previousPlan: user.plan, subscriptionId, reason: 'subscription_not_found_404',
              }, 'cron').catch(() => {});
              // Fire-and-forget cancellation email (matches webhook
              // DOWNGRADE_EVENTS branch parity). Resend outage must not
              // roll back the cleanup - audit row above gives support a
              // paper trail to resend manually.
              if (didDowngrade && user.email) {
                // Use the SHARED cancellation idempotency-key helper so
                // the cron, webhook, and cancel route all generate the
                // same key for the same logical cancellation. Pre-fix,
                // this site computed `plan_email:${user.id}:${sub}:not_found:free`
                // while the webhook used `plan_cancellation:${user.id}:${sub}`
                // - different keys meant the email_outbox UNIQUE index
                // never collided, and a single cancellation observed by
                // both paths produced two duplicate emails (and a third
                // when the webhook then fired a remapped subscription.updated).
                const idempotencyKey = planCancellationIdempotencyKey(user.id, subscriptionId);
                sendPlanCancellationEmail(user.email, { previousPlan: user.plan }, idempotencyKey)
                  .then((res) => {
                    if (!res.sent) {
                      logger.warn('cron.reconcile.email_failed', {
                        user_id: user.id, kind: 'cancellation', site: 'stale_subscription_404', reason: res.reason,
                      });
                    }
                  })
                  .catch((err) => {
                    logger.error('cron.reconcile.email_error', {
                      user_id: user.id, kind: 'cancellation', site: 'stale_subscription_404', error: (err as Error).message,
                    });
                  });
              }
              continue;
            }
            logger.warn('cron.reconcile.fetch_failed', {
              subscription_id: subscriptionId,
              user_id: user.id,
              status: response.status,
            });
            errors++;
            continue;
          }

          const subscription = await response.json();
          const dodoStatus = subscription.status;
          // The plan comes from product_id only. Subscription metadata keeps
          // the plan name from the first checkout and is stale after a plan change.
          const dodoProductId = subscription.product_id;
          
          // Determine what plan the user should have based on Dodo data
          let expectedPlan = dodoProductId ? PLAN_MAP[dodoProductId] : null;
          
          // Only TERMINAL statuses drop the plan to free. A held status
          // (declined renewal that Dodo retries, a pause) or an unknown one
          // keeps the paid plan and only records the status, the same rule
          // the webhook and /api/payments/refresh follow. Before this, any
          // non-active status downgraded a paying user within 15 minutes of
          // one card decline and emailed them a cancellation.
          const isTerminal = TERMINAL_STATUSES.has(dodoStatus);
          if (isTerminal) {
            expectedPlan = 'free';
          } else if (dodoStatus !== 'active') {
            if (user.settings?.subscription_status !== dodoStatus) {
              await client.query(
                `UPDATE users SET settings = settings || $1::jsonb WHERE id = $2`,
                [JSON.stringify({ subscription_status: dodoStatus }), user.id]
              );
              logger.info('cron.reconcile.subscription_held', {
                user_id: user.id, plan: user.plan, dodo_status: dodoStatus,
              });
            }
            continue;
          }

          if (!expectedPlan && dodoStatus === 'active') {
            logger.warn('cron.reconcile.unknown_product_id', {
              dodo_product_id: dodoProductId,
              user_id: user.id,
            });
            errors++;
            continue;
          }

          // A plan an admin set on this subscription wins over the Dodo
          // plan, until the customer moves the subscription to another product.
          const pin = resolveAdminPin(user.settings, subscriptionId, dodoProductId);
          if (pin.stale) await client.query(CLEAR_ADMIN_PIN_SQL, [user.id]);
          if (pin.plan && !isTerminal) expectedPlan = pin.plan;

          // Check if the user current plan matches what Dodo says
          if (expectedPlan && user.plan !== expectedPlan) {
            logger.info('cron.reconcile.plan_mismatch', {
              user_id: user.id,
              db_plan: user.plan,
              dodo_plan: expectedPlan,
              dodo_status: dodoStatus,
            });

            // Conditional UPDATE on plan (`AND plan = $3`) - same race
            // protection as the 404 path. If a webhook flipped this
            // user between our SELECT and UPDATE, RETURNING is empty
            // and we skip the email so we don't double-send.
            await client.query('BEGIN');
            const updatedRows = await client.query(
              'UPDATE users SET plan = $1 WHERE id = $2 AND plan = $3 RETURNING id',
              [expectedPlan, user.id, user.plan]
            );

            if (updatedRows.rows.length === 0) {
              await client.query('ROLLBACK');
              logger.info('cron.reconcile.plan_already_synced', {
                user_id: user.id,
                site: 'plan_mismatch',
                observed_plan: user.plan,
                expected_plan: expectedPlan,
              });
              continue;
            }

            const settingsUpdate: Record<string, string> = {
              subscription_status: dodoStatus,
            };

            if (dodoProductId) {
              settingsUpdate.dodo_product_id = dodoProductId;
            }
            if (subscription.customer?.customer_id) {
              settingsUpdate.dodo_customer_id = subscription.customer.customer_id;
            }

            if (expectedPlan === 'free') {
              // The subscription is over: drop the binding too, but only if
              // it is still the one we checked (a new checkout may have
              // bound a fresh subscription meanwhile).
              await client.query(
                `UPDATE users
                    SET settings = settings - 'subscription_id' - 'dodo_customer_id' - 'dodo_product_id' || $1::jsonb
                  WHERE id = $2
                    AND settings->>'subscription_id' IS NOT DISTINCT FROM $3`,
                [JSON.stringify({ subscription_status: dodoStatus }), user.id, subscriptionId]
              );
            } else {
              await client.query(
                `UPDATE users SET settings = settings || $1::jsonb WHERE id = $2`,
                [JSON.stringify(settingsUpdate), user.id]
              );
            }
            const direction = expectedPlan === 'free' ? 'cancelled' : comparePlans(user.plan, expectedPlan);
            if (direction !== 'same') {
              await recordBillingEvent({
                client,
                userId: user.id,
                eventType: direction === 'cancelled' ? 'plan_cancelled'
                  : direction === 'upgrade' ? 'plan_upgraded' : 'plan_downgraded',
                fromPlan: user.plan,
                toPlan: expectedPlan,
                subscriptionId,
                source: 'reconcile',
                details: { dodoStatus, dodoProductId: dodoProductId || null },
              });
            }

            await client.query('COMMIT');

            reconciled++;
            details.push({
              userId: user.id,
              action: 'plan_updated',
              from: user.plan,
              to: expectedPlan,
            });

            logger.info('cron.reconcile.plan_fixed', {
              user_id: user.id,
              from: user.plan,
              to: expectedPlan,
            });

            await auditLog('system', 'cron_reconcile_plan', 'user', user.id, {
              previousPlan: user.plan,
              newPlan: expectedPlan,
              subscriptionId,
              dodoStatus,
              dodoProductId,
            }, 'cron').catch(() => {});

            // Dispatch the same plan-change confirmation email the
            // webhook would have sent. Two paths:
            //
            //   - expectedPlan === 'free' (Dodo status flipped to
            //     non-active): cancellation. Mirrors webhook
            //     DOWNGRADE_EVENTS branch (sendPlanCancellationEmail
            //     regardless of `comparePlans` direction).
            //
            //   - expectedPlan is a paid tier: route through
            //     `comparePlans` exactly like webhook upgrade branch
            //     (line 606-622). 'same' (renewal) -> no email.
            //
            // Fire-and-forget: a Resend outage must not roll back a
            // successful plan fix. Audit row above is the support trail.
            if (user.email) {
              const previousPlan = user.plan;
              // Cancellations get the SHARED key shape so the cron's
              // observation of a Dodo-side cancel collides with whatever
              // the webhook (or the cancel route) wrote first. Upgrade/
              // downgrade emails keep the per-event key shape - they're
              // not user-initiated and the dodoStatus segment is what
              // distinguishes a renew from a real plan move.
              const upgradeIdempotencyKey = `plan_email:${user.id}:${subscriptionId}:${dodoStatus}:${expectedPlan}`;
              const cancellationIdempotencyKey = planCancellationIdempotencyKey(user.id, subscriptionId);
              if (expectedPlan === 'free') {
                sendPlanCancellationEmail(user.email, { previousPlan }, cancellationIdempotencyKey)
                  .then((res) => {
                    if (!res.sent) {
                      logger.warn('cron.reconcile.email_failed', {
                        user_id: user.id, kind: 'cancellation', site: 'plan_mismatch', reason: res.reason,
                      });
                    }
                  })
                  .catch((err) => {
                    logger.error('cron.reconcile.email_error', {
                      user_id: user.id, kind: 'cancellation', site: 'plan_mismatch', error: (err as Error).message,
                    });
                  });
              } else {
                const direction = comparePlans(previousPlan, expectedPlan);
                if (direction === 'upgrade') {
                  sendPlanUpgradeEmail(user.email, { previousPlan, newPlan: expectedPlan }, upgradeIdempotencyKey)
                    .then((res) => {
                      if (!res.sent) {
                        logger.warn('cron.reconcile.email_failed', {
                          user_id: user.id, kind: 'upgrade', site: 'plan_mismatch', reason: res.reason,
                        });
                      }
                    })
                    .catch((err) => {
                      logger.error('cron.reconcile.email_error', {
                        user_id: user.id, kind: 'upgrade', site: 'plan_mismatch', error: (err as Error).message,
                      });
                    });
                } else if (direction === 'downgrade') {
                  sendPlanDowngradeEmail(user.email, { previousPlan, newPlan: expectedPlan }, upgradeIdempotencyKey)
                    .then((res) => {
                      if (!res.sent) {
                        logger.warn('cron.reconcile.email_failed', {
                          user_id: user.id, kind: 'downgrade', site: 'plan_mismatch', reason: res.reason,
                        });
                      }
                    })
                    .catch((err) => {
                      logger.error('cron.reconcile.email_error', {
                        user_id: user.id, kind: 'downgrade', site: 'plan_mismatch', error: (err as Error).message,
                      });
                    });
                }
                // 'same' direction: no email (renewal-shaped no-op).
              }
            }
          }

          // Keep the "cancels at period end" flag in step with Dodo, so a
          // cancel or an undo made in the customer portal shows in the app.
          if (dodoStatus === 'active' && user.plan !== 'free') {
            // Dates come from Dodo each run: a prorated plan change moves
            // next_billing_date, so a stored date goes stale.
            const dates = billingDatesPatch(subscription, subscriptionId, user.settings);
            if (Object.keys(dates.merge).length) {
              await client.query(
                `UPDATE users SET settings = settings || $1::jsonb
                  WHERE id = $2 AND settings->>'subscription_id' IS NOT DISTINCT FROM $3`,
                [JSON.stringify(dates.merge), user.id, subscriptionId]
              );
            }
            if (dates.clearScheduledCancel) {
              await client.query(
                `UPDATE users SET settings = settings - 'cancel_scheduled_sub' - 'plan_ends_at'
                  WHERE id = $1 AND settings->>'cancel_scheduled_sub' IS NOT DISTINCT FROM $2`,
                [user.id, subscriptionId]
              );
            }
          }

          // Also check if subscription_status in settings matches Dodo status
          const currentStatus = user.settings?.subscription_status;
          if (isTerminal && user.plan === expectedPlan) {
            // Already on free with a dead subscription still bound: drop the
            // binding so this user is not polled every run and is not
            // counted as an active subscription.
            await client.query(
              `UPDATE users
                  SET settings = settings - 'subscription_id' - 'dodo_customer_id' - 'dodo_product_id' || $1::jsonb
                WHERE id = $2
                  AND settings->>'subscription_id' IS NOT DISTINCT FROM $3`,
              [JSON.stringify({ subscription_status: dodoStatus }), user.id, subscriptionId]
            );
            logger.info('cron.reconcile.dead_subscription_unbound', {
              user_id: user.id, dodo_status: dodoStatus,
            });
          } else if (currentStatus !== dodoStatus && user.plan === expectedPlan) {
            await client.query(
              `UPDATE users SET settings = settings || $1::jsonb WHERE id = $2`,
              [JSON.stringify({ subscription_status: dodoStatus }), user.id]
            );
            logger.info('cron.reconcile.subscription_status_updated', {
              user_id: user.id,
              from: currentStatus,
              to: dodoStatus,
            });
          }

        } catch (userError) {
          logger.error('cron.reconcile.user_error', {
            user_id: user.id,
            error: (userError as Error)?.message || String(userError),
          });
          errors++;
          await client.query('ROLLBACK').catch(() => {});
        }
      }

      const summary = {
        checked,
        reconciled,
        errors,
        details,
        timestamp: new Date().toISOString(),
      };

      logger.info('cron.reconcile.complete', {
        checked,
        reconciled,
        errors,
        details_count: details.length,
      });

      return NextResponse.json(summary);

      } finally {
        client.release();
      }
    } finally {
      await lock.release();
    }

  } catch (e) {
    logger.error('cron.reconcile.fatal', { error: (e as Error)?.message || String(e) });
    return NextResponse.json({ error: 'Reconciliation failed' }, { status: 500 });
  }
}
