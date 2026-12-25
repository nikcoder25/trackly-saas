/**
 * Admin plan changes on an account that pays through a Dodo subscription.
 *
 * Two things used to go wrong:
 *
 *   1. Any plan the admin set was put back to the Dodo plan by the next
 *      sync (reconcile job every 15 minutes, /api/payments/refresh, and
 *      the renewal webhook). The admin's choice is now pinned to the
 *      subscription: while that subscription stays on the same product,
 *      the pinned plan wins. The pin ends by itself when the customer
 *      moves the subscription to another product or it ends.
 *
 *   2. Setting the plan to Free left the Dodo subscription running, so the
 *      customer kept paying (and the next sync put the paid plan back).
 *      Free now cancels the subscription at Dodo first, and only after the
 *      admin has confirmed it.
 */
import { pool } from './db';
import { logger } from './logger';
import { recordBillingEvent } from './billing-events';
import { cancelDodoSubscription } from './dodo-subscriptions';

const ENDED = new Set(['cancelled', 'canceled', 'expired', 'not_found']);
const PINNABLE = new Set(['starter', 'pro', 'agency', 'enterprise', 'owner']);

type Settings = Record<string, unknown> | null | undefined;

/** The subscription that is still billing this user, or null. */
export function liveSubscriptionId(settings: Settings): string | null {
  const id = settings?.subscription_id;
  if (typeof id !== 'string' || !id) return null;
  return ENDED.has(String(settings?.subscription_status ?? '')) ? null : id;
}

/**
 * The plan an admin pinned to this subscription, if it still applies.
 * `stale` is true when a pin exists but is for another subscription or
 * product: the caller should delete it.
 */
export function resolveAdminPin(
  settings: Settings,
  subscriptionId: string | null | undefined,
  productId: string | null | undefined,
): { plan: string | null; stale: boolean } {
  const pin = settings?.admin_plan_override;
  if (!pin || typeof pin !== 'object') return { plan: null, stale: false };
  const p = pin as Record<string, unknown>;
  const matches = typeof p.plan === 'string' && PINNABLE.has(p.plan)
    && !!subscriptionId && p.subscription_id === subscriptionId
    && (!p.product_id || !productId || p.product_id === productId);
  return matches ? { plan: p.plan as string, stale: false } : { plan: null, stale: true };
}

export const CLEAR_ADMIN_PIN_SQL = `UPDATE users SET settings = settings - 'admin_plan_override' WHERE id = $1`;

export type AdminPlanChange =
  /** Refuse or fail: send this response, write nothing. */
  | { proceed: false; response: Response }
  /** Go on with the plan UPDATE, then call `after()`. */
  | { proceed: true; after: () => Promise<void> };

/**
 * Call before an admin writes `plan` on a user. Does the provider work the
 * change needs and says whether to go on.
 */
export async function beforeAdminPlanChange(input: {
  userId: string;
  newPlan: string;
  /** The admin ticked "yes, cancel the subscription". */
  confirmCancel: boolean;
  adminId: string;
}): Promise<AdminPlanChange> {
  const { userId, newPlan, confirmCancel, adminId } = input;
  const found = await pool.query('SELECT id, plan, settings FROM users WHERE id = $1', [userId]);
  const row = found.rows[0] as { plan: string; settings: Settings } | undefined;
  const noop = { proceed: true as const, after: async () => {} };
  if (!row) return noop; // the caller's UPDATE reports 404
  const subscriptionId = liveSubscriptionId(row.settings);
  if (!subscriptionId) return noop;

  if (newPlan !== 'free') {
    return {
      proceed: true,
      after: async () => {
        await pool.query(
          `UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) || $1::jsonb WHERE id = $2`,
          [JSON.stringify({
            admin_plan_override: {
              plan: newPlan,
              subscription_id: subscriptionId,
              product_id: typeof row.settings?.dodo_product_id === 'string' ? row.settings.dodo_product_id : null,
              by: adminId,
              at: new Date().toISOString(),
            },
          }), userId],
        );
      },
    };
  }

  if (!confirmCancel) {
    return {
      proceed: false,
      response: Response.json({
        error: `This user pays for the ${row.plan} plan through an active subscription. Setting them to Free cancels that subscription now. They are not charged again and no refund is made. Confirm to continue.`,
        code: 'subscription_cancel_confirm',
        needsConfirm: true,
        currentPlan: row.plan,
      }, { status: 409 }),
    };
  }

  const cancel = await cancelDodoSubscription(subscriptionId);
  if (!cancel.ok) {
    logger.error('admin.plan_change.provider_cancel_failed', { userId, reason: cancel.reason });
    return {
      proceed: false,
      response: Response.json({
        error: 'Could not cancel the subscription at the payment provider. Nothing was changed. Try again.',
        code: 'subscription_cancel_failed',
      }, { status: 502 }),
    };
  }

  return {
    proceed: true,
    after: async () => {
      await pool.query(
        `UPDATE users SET settings = settings - 'subscription_id' - 'dodo_customer_id' - 'dodo_product_id' - 'cancel_scheduled_sub' - 'plan_ends_at' - 'next_billing_date' - 'admin_plan_override' || '{"subscription_status":"cancelled"}'::jsonb WHERE id = $1`,
        [userId],
      );
      await recordBillingEvent({
        userId, eventType: 'plan_cancelled', fromPlan: row.plan, toPlan: 'free',
        subscriptionId, source: 'admin', details: { adminId },
      });
    },
  };
}
