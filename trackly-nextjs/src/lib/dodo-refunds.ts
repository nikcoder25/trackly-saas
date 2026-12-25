/**
 * What a refund does to a plan.
 *
 *   full refund of a payment on the subscription the user is on
 *       -> the subscription is cancelled at Dodo and the plan moves to Free
 *   part refund, or a refund of any other payment (an older subscription,
 *   a one-off charge)
 *       -> the plan is untouched; the refund is only written to the ledger
 *
 * Dodo's refund payload names the payment and the customer but not the
 * subscription or our user, so the webhook looks the payment up first
 * (fetchDodoPayment) and passes the result in.
 */
import type { PoolClient } from 'pg';
import { recordBillingEvent } from './billing-events';
import { cancelDodoSubscription } from './dodo-subscriptions';

export interface RefundPayment {
  subscriptionId: string | null;
  userId: string | null;
  customerId: string | null;
}

export type RefundOutcome =
  | { kind: 'no_user' }
  | { kind: 'partial'; userId: string }
  | { kind: 'full_other_payment'; userId: string }
  | { kind: 'plan_ended'; userId: string; email: string | null; previousPlan: string; subscriptionId: string };

const PAID = new Set(['starter', 'pro', 'agency', 'enterprise']);

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export function refundIsPartial(eventData: Record<string, unknown>): boolean {
  return eventData.is_partial === true;
}

/**
 * Applies a `refund.succeeded` event inside the caller's open transaction.
 * Throws when the provider cancel fails, so the caller rolls back and Dodo
 * retries the webhook: a refunded customer must not be billed again.
 */
export async function applyRefund(
  client: { query: PoolClient['query'] },
  input: {
    eventId: string;
    eventData: Record<string, unknown>;
    /** null only for a part refund, which needs no payment lookup. */
    payment: RefundPayment | null;
    eventTimestamp: Date | null;
  },
): Promise<RefundOutcome> {
  const { eventId, eventData, payment } = input;
  const partial = refundIsPartial(eventData);
  const meta = (eventData.metadata && typeof eventData.metadata === 'object' ? eventData.metadata : {}) as Record<string, unknown>;
  const customer = (eventData.customer && typeof eventData.customer === 'object' ? eventData.customer : {}) as Record<string, unknown>;
  const userIdHint = payment?.userId ?? str(meta.userId) ?? str(meta.user_id);
  const customerId = payment?.customerId ?? str(customer.customer_id) ?? str(eventData.customer_id);

  let row: { id: string; email: string | null; plan: string; settings: Record<string, unknown> | null } | undefined;
  if (userIdHint) {
    row = (await client.query('SELECT id, email, plan, settings FROM users WHERE id = $1', [userIdHint])).rows[0];
  }
  if (!row && customerId) {
    const byCustomer = await client.query(
      `SELECT id, email, plan, settings FROM users WHERE settings->>'dodo_customer_id' = $1 LIMIT 2`,
      [customerId],
    );
    if (byCustomer.rows.length === 1) row = byCustomer.rows[0];
  }
  if (!row) return { kind: 'no_user' };

  const details = {
    refundId: str(eventData.refund_id),
    paymentId: str(eventData.payment_id),
    amount: typeof eventData.amount === 'number' ? eventData.amount : null,
    currency: str(eventData.currency),
    partial,
  };
  const settings = row.settings || {};
  const boundSub = str(settings.subscription_id);
  const endsPlan = !partial
    && !!boundSub
    && payment?.subscriptionId === boundSub
    && PAID.has(row.plan);

  if (!endsPlan) {
    await recordBillingEvent({
      client, userId: row.id, eventType: 'payment_refunded',
      subscriptionId: payment?.subscriptionId ?? null, dodoEventId: eventId, source: 'webhook', details,
    });
    return partial ? { kind: 'partial', userId: row.id } : { kind: 'full_other_payment', userId: row.id };
  }

  const cancel = await cancelDodoSubscription(boundSub);
  if (!cancel.ok) {
    throw new Error(`refund: could not cancel subscription at provider (${cancel.reason})`);
  }

  await client.query('UPDATE users SET plan = $1 WHERE id = $2', ['free', row.id]);
  const priorEvents = (settings.subscription_events && typeof settings.subscription_events === 'object'
    ? settings.subscription_events : {}) as Record<string, unknown>;
  const merge = {
    subscription_status: 'cancelled',
    subscription_events: {
      ...priorEvents,
      [boundSub]: {
        status: 'cancelled',
        last_event_at: (input.eventTimestamp ?? new Date()).toISOString(),
        last_event_id: eventId,
      },
    },
  };
  await client.query(
    `UPDATE users SET settings = settings - 'subscription_id' - 'dodo_customer_id' - 'dodo_product_id' - 'cancel_scheduled_sub' - 'plan_ends_at' || $1::jsonb WHERE id = $2`,
    [JSON.stringify(merge), row.id],
  );
  await recordBillingEvent({
    client, userId: row.id, eventType: 'plan_cancelled', fromPlan: row.plan, toPlan: 'free',
    subscriptionId: boundSub, dodoEventId: eventId, source: 'webhook',
    details: { ...details, reason: 'full_refund' },
  });
  return { kind: 'plan_ended', userId: row.id, email: row.email, previousPlan: row.plan, subscriptionId: boundSub };
}
