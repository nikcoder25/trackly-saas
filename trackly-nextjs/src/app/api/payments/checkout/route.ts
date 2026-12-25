import { pool, auditLog } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { checkUserIpRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { logError, serverError } from '@/lib/api-error';
import { logger } from '@/lib/logger';
import {
  annualAvailability,
  billingCycleForProduct,
  monthlyProductIds,
  parseBillingCycle,
  resolveCheckout,
} from '@/lib/dodo-products';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';
import { hasActivePaidSubscription } from '@/lib/plan-rank';
import {
  changeDodoPlan,
  previewDodoPlanChange,
  setDodoCancelAtPeriodEnd,
} from '@/lib/dodo-subscriptions';

// Subscription statuses where the card on file is not working. A plan
// change would try to charge it, so the customer fixes the card first.
const HELD_STATUSES = new Set(['on_hold', 'paused', 'failed', 'past_due']);
// Dodo answers 409 while an earlier plan change is still pending.
const PENDING_CHANGE = 'A plan change is already in progress. Wait a minute and reload.';

// Tells the billing UI which plans can be bought annually and which cycle
// the user is on now, so the Monthly/Annual toggle only shows when usable.
export async function GET(request: Request) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const result = await pool.query('SELECT plan, settings FROM users WHERE id = $1', [authResult.id]);
  const settings = (result.rows[0]?.settings ?? {}) as Record<string, unknown>;
  const nextBilling = settings.next_billing_date;
  return Response.json({
    annual: annualAvailability(),
    currentBilling: billingCycleForProduct(settings.dodo_product_id),
    // Next charge date as Dodo reports it. Null until a sync has stored one.
    nextBillingAt: hasActivePaidSubscription(result.rows[0]?.plan, settings) && typeof nextBilling === 'string' ? nextBilling : null,
  });
}

export async function POST(request: Request) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;

  // Each checkout call hits DodoPayments; bound spend + API chatter.
  const rl = await checkUserIpRateLimit('payments_checkout', user.id, getClientIp(request), {
    user: { max: 10, windowMs: 60 * 60 * 1000 },
    ip: { max: 20, windowMs: 60 * 60 * 1000 },
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);

  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  const { plan: rawPlan, billing: rawBilling } = body;
  const plan = typeof rawPlan === 'string' ? rawPlan.toLowerCase() : '';
  if (!plan || !monthlyProductIds()[plan]) return Response.json({ error: 'Invalid plan' }, { status: 400 });
  const billing = parseBillingCycle(rawBilling);
  if (!billing) return Response.json({ error: 'Invalid billing cycle' }, { status: 400 });

  const apiKey = process.env.DODO_PAYMENTS_API_KEY;
  if (!apiKey) return Response.json({ error: 'Payment system not configured' }, { status: 503 });

  try {
    const userResult = await pool.query('SELECT email, name, plan, settings FROM users WHERE id = $1', [user.id]);
    const u = userResult.rows[0];
    if (!u) return Response.json({ error: 'User not found' }, { status: 404 });

    // Picks the monthly or annual product and blocks downgrades via
    // checkout. A monthly -> annual switch of the same plan is allowed.
    const decision = resolveCheckout({
      plan,
      billing,
      currentPlan: u.plan,
      currentProductId: u.settings?.dodo_product_id,
    });
    if (!decision.ok) return Response.json({ error: decision.error }, { status: 400 });

    // A customer who already has a live subscription changes THAT
    // subscription. Dodo credits the unused time on the old plan against
    // the new one and charges only the rest, to the card on file. Opening a
    // second checkout (the old behaviour) charged full price and threw the
    // unused time away: an annual Starter customer moving to Pro lost up to
    // 11 prepaid months. Two steps: the first call returns what will be
    // charged, the second (`confirm: true`) makes the change.
    const subscriptionId = u.settings?.subscription_id;
    if (hasActivePaidSubscription(u.plan, u.settings) && typeof subscriptionId === 'string') {
      if (HELD_STATUSES.has(String(u.settings?.subscription_status || ''))) {
        return Response.json({
          error: 'Your last payment did not go through. Update your card in the customer portal, then change plan.',
        }, { status: 409 });
      }

      if (body.confirm !== true) {
        const preview = await previewDodoPlanChange(subscriptionId, decision.productId);
        if (!preview.ok) {
          logger.error('payments.plan_change.preview_failed', {
            userId: user.id, reason: preview.reason,
            status: preview.reason === 'provider_error' ? preview.status : undefined,
          });
          if (preview.reason === 'provider_error' && preview.status === 409) {
            return Response.json({ error: PENDING_CHANGE }, { status: 409 });
          }
          return serverError({ message: 'Could not work out the price of this change. Please try again.' });
        }
        return Response.json({
          preview: { plan, billing, amountDue: preview.amountDue, currency: preview.currency },
        });
      }

      // Changing plan means staying: undo a cancellation set for period end.
      if (u.settings?.cancel_scheduled_sub === subscriptionId) {
        const undo = await setDodoCancelAtPeriodEnd(subscriptionId, false);
        if (!undo.ok || undo.alreadyCancelled) {
          return serverError({ message: 'Could not change your plan. Please try again.' });
        }
        await pool.query(
          `UPDATE users SET settings = settings - 'cancel_scheduled_sub' - 'plan_ends_at' WHERE id = $1`,
          [user.id],
        );
      }

      const change = await changeDodoPlan(subscriptionId, decision.productId, { userId: user.id, plan, billing });
      if (!change.ok) {
        const status = change.reason === 'provider_error' ? change.status : undefined;
        logger.error('payments.plan_change.failed', { userId: user.id, reason: change.reason, status });
        if (status === 409) {
          return Response.json({ error: PENDING_CHANGE }, { status: 409 });
        }
        return serverError({
          message: 'Could not change your plan. Nothing was charged. Check your card in the customer portal or try again.',
        });
      }
      // The cycle restarts at the change, so the stored renewal date is
      // stale. Drop it; the webhook or refresh writes Dodo's new one.
      await pool.query(`UPDATE users SET settings = settings - 'next_billing_date' WHERE id = $1`, [user.id]).catch(() => {});
      auditLog(user.id, 'plan_change_requested', 'user', user.id, {
        fromPlan: u.plan, toPlan: plan, billing, subscriptionId, paymentId: change.paymentId,
      }, getClientIp(request)).catch(() => {});
      // The plan itself is written by the `subscription.plan_changed`
      // webhook (or /api/payments/refresh, or the reconcile job) once Dodo
      // has taken the payment: with `prevent_change` a failed charge leaves
      // the customer on the old plan.
      return Response.json({ changed: true, plan, billing });
    }

    const env = process.env.DODO_PAYMENTS_ENVIRONMENT || 'test_mode';
    const baseUrl = env === 'live_mode' ? 'https://live.dodopayments.com' : 'https://test.dodopayments.com';
    const appBase = (process.env.DODO_PAYMENTS_RETURN_URL || process.env.APP_URL || '').replace(/\/+$/, '');
    // Pass the user's pre-checkout plan back via the return URL so the
    // dashboard's success banner can detect when the upgrade hasn't
    // applied yet (Dodo webhook still in flight) and render
    // "Payment received, upgrade processing…" instead of the wrong
    // "Welcome to {currentPlan}!" message that Bug 1 in the
    // mnpwyu6r8730ddlda847 timeline was producing.
    // A monthly -> annual switch keeps the same plan, so `from` would leave
    // the banner stuck on "processing"; omit it for that case.
    const fromPlanParam = encodeURIComponent(u.plan || 'free');
    const returnUrl = plan === u.plan
      ? `${appBase}/dashboard?payment=success`
      : `${appBase}/dashboard?payment=success&from=${fromPlanParam}`;

    const resp = await fetch(`${baseUrl}/checkouts`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        payment_link: true,
        product_cart: [
          { product_id: decision.productId, quantity: 1 },
        ],
        customer: { email: u.email, name: u.name || u.email },
        metadata: { userId: user.id, plan, billing },
        return_url: returnUrl,
      }),
    });

    if (!resp.ok) {
      // Provider response body may echo the checkout payload (customer
      // email/name, metadata). Log only the status + a short preview so
      // PII can't leak into Sentry or App Platform logs.
      const text = await resp.text().catch(() => '');
      logger.error('payments.checkout.provider_error', {
        status: resp.status,
        body_preview: text.slice(0, 200),
      });
      return serverError({ message: 'Failed to create checkout. Please try again.' });
    }

    const data = await resp.json();
    return Response.json({ url: data.checkout_url, checkoutId: data.session_id });
  } catch (e) {
    logError('payments.checkout.failed', e);
    return serverError({ message: 'Payment processing failed' });
  }
}
