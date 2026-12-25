/**
 * Shared Dodo Payments subscription cancel call.
 *
 * Used by /api/payments/cancel (user-initiated cancel) and by account
 * deletion (src/lib/delete-user.ts), so both paths speak to Dodo the same
 * way and agree on what counts as "already cancelled".
 */

// Dodo statuses that mean "already cancelled / not found at provider".
// They are idempotent end-states, not real errors: treat them as success.
export const ALREADY_CANCELLED_STATUSES = new Set([404, 409, 410]);

export type DodoCancelResult =
  | { ok: true; status: number; alreadyCancelled: boolean }
  | { ok: false; reason: 'not_configured' }
  | { ok: false; reason: 'network_error'; error: string }
  | { ok: false; reason: 'provider_error'; status: number; bodyPreview: string };

export function dodoBaseUrl(): string {
  const env = process.env.DODO_PAYMENTS_ENVIRONMENT || 'test_mode';
  return env === 'live_mode'
    ? 'https://live.dodopayments.com'
    : 'https://test.dodopayments.com';
}

/** PATCH /subscriptions/{id} with status='cancelled'. Never throws. */
export async function cancelDodoSubscription(subscriptionId: string): Promise<DodoCancelResult> {
  const apiKey = process.env.DODO_PAYMENTS_API_KEY;
  if (!apiKey) return { ok: false, reason: 'not_configured' };

  let resp: Response;
  try {
    resp = await fetch(`${dodoBaseUrl()}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
      method: 'PATCH',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'cancelled' }),
    });
  } catch (e) {
    return { ok: false, reason: 'network_error', error: (e as Error).message };
  }

  if (resp.ok) return { ok: true, status: resp.status, alreadyCancelled: false };
  if (ALREADY_CANCELLED_STATUSES.has(resp.status)) {
    return { ok: true, status: resp.status, alreadyCancelled: true };
  }
  const text = await resp.text().catch(() => '');
  return { ok: false, reason: 'provider_error', status: resp.status, bodyPreview: text.slice(0, 200) };
}

export type DodoScheduleResult =
  | {
      ok: true;
      status: number;
      /** 404/409/410: the subscription is already gone at the provider. */
      alreadyCancelled: boolean;
      /** Provider status after the change ('active', 'on_hold', ...), when it sent one. */
      subscriptionStatus: string | null;
      /** End of the paid period (Dodo `next_billing_date`), when it sent one. */
      endsAt: string | null;
    }
  | Exclude<DodoCancelResult, { ok: true }>;

/**
 * PATCH /subscriptions/{id} with `cancel_at_next_billing_date`. With `true`
 * the subscription stays active until the end of the period already paid for
 * and then ends without another charge; `false` undoes that. Never throws.
 */
export async function setDodoCancelAtPeriodEnd(
  subscriptionId: string,
  cancelAtPeriodEnd: boolean,
): Promise<DodoScheduleResult> {
  const apiKey = process.env.DODO_PAYMENTS_API_KEY;
  if (!apiKey) return { ok: false, reason: 'not_configured' };

  let resp: Response;
  try {
    resp = await fetch(`${dodoBaseUrl()}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
      method: 'PATCH',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ cancel_at_next_billing_date: cancelAtPeriodEnd }),
    });
  } catch (e) {
    return { ok: false, reason: 'network_error', error: (e as Error).message };
  }

  if (resp.ok) {
    const data = await resp.json().catch(() => null) as Record<string, unknown> | null;
    const endsAt = typeof data?.next_billing_date === 'string' && !Number.isNaN(Date.parse(data.next_billing_date))
      ? data.next_billing_date : null;
    return {
      ok: true,
      status: resp.status,
      alreadyCancelled: false,
      subscriptionStatus: typeof data?.status === 'string' ? data.status : null,
      endsAt,
    };
  }
  if (ALREADY_CANCELLED_STATUSES.has(resp.status)) {
    return { ok: true, status: resp.status, alreadyCancelled: true, subscriptionStatus: null, endsAt: null };
  }
  const text = await resp.text().catch(() => '');
  return { ok: false, reason: 'provider_error', status: resp.status, bodyPreview: text.slice(0, 200) };
}

type ProviderFailure = Exclude<DodoCancelResult, { ok: true }>;

async function dodoPost(path: string, body: unknown): Promise<{ ok: true; data: Record<string, unknown> | null } | ProviderFailure> {
  const apiKey = process.env.DODO_PAYMENTS_API_KEY;
  if (!apiKey) return { ok: false, reason: 'not_configured' };
  let resp: Response;
  try {
    resp = await fetch(`${dodoBaseUrl()}${path}`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    return { ok: false, reason: 'network_error', error: (e as Error).message };
  }
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    return { ok: false, reason: 'provider_error', status: resp.status, bodyPreview: text.slice(0, 200) };
  }
  const data = await resp.json().catch(() => null) as Record<string, unknown> | null;
  return { ok: true, data };
}

/**
 * How a plan change on an existing subscription is billed. `prorated_immediately`
 * credits the unused time on the old plan against the new one and charges the
 * rest now, to the card on file. `prevent_change` keeps the customer on the
 * old plan when that charge fails.
 */
function planChangeBody(productId: string) {
  return {
    product_id: productId,
    quantity: 1,
    proration_billing_mode: 'prorated_immediately' as const,
    effective_at: 'immediately' as const,
    // Dodo's default is the business setting, so always say it.
    on_payment_failure: 'prevent_change' as const,
  };
}

export type PlanChangePreview =
  | { ok: true; amountDue: number; currency: string }
  | ProviderFailure;

/** What the customer would be charged now. Amount is in minor units (cents). Never throws. */
export async function previewDodoPlanChange(subscriptionId: string, productId: string): Promise<PlanChangePreview> {
  const res = await dodoPost(`/subscriptions/${encodeURIComponent(subscriptionId)}/change-plan/preview`, planChangeBody(productId));
  if (!res.ok) return res;
  const charge = res.data?.immediate_charge as { summary?: Record<string, unknown> } | undefined;
  const summary = charge?.summary;
  const amount = Number(summary?.total_amount);
  if (!summary || !Number.isFinite(amount) || typeof summary.currency !== 'string') {
    return { ok: false, reason: 'provider_error', status: 200, bodyPreview: 'preview had no charge summary' };
  }
  return { ok: true, amountDue: Math.max(0, amount), currency: summary.currency };
}

export type PlanChangeResult = { ok: true; paymentId: string | null } | ProviderFailure;

/** Moves the same subscription to another product, with proration. Never throws. */
export async function changeDodoPlan(
  subscriptionId: string,
  productId: string,
  metadata: Record<string, string>,
): Promise<PlanChangeResult> {
  const res = await dodoPost(`/subscriptions/${encodeURIComponent(subscriptionId)}/change-plan`, {
    ...planChangeBody(productId),
    metadata,
  });
  if (!res.ok) return res;
  return { ok: true, paymentId: typeof res.data?.payment_id === 'string' ? res.data.payment_id : null };
}

export type DodoPaymentLookup =
  | { ok: true; subscriptionId: string | null; userId: string | null; customerId: string | null }
  | ProviderFailure;

/** GET /payments/{id}: which subscription and which of our users a payment belongs to. Never throws. */
export async function fetchDodoPayment(paymentId: string): Promise<DodoPaymentLookup> {
  const apiKey = process.env.DODO_PAYMENTS_API_KEY;
  if (!apiKey) return { ok: false, reason: 'not_configured' };
  let resp: Response;
  try {
    resp = await fetch(`${dodoBaseUrl()}/payments/${encodeURIComponent(paymentId)}`, {
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    });
  } catch (e) {
    return { ok: false, reason: 'network_error', error: (e as Error).message };
  }
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    return { ok: false, reason: 'provider_error', status: resp.status, bodyPreview: text.slice(0, 200) };
  }
  const data = await resp.json().catch(() => null) as Record<string, unknown> | null;
  const meta = (data?.metadata && typeof data.metadata === 'object' ? data.metadata : {}) as Record<string, unknown>;
  const customer = (data?.customer && typeof data.customer === 'object' ? data.customer : {}) as Record<string, unknown>;
  const userId = meta.userId ?? meta.user_id;
  return {
    ok: true,
    subscriptionId: typeof data?.subscription_id === 'string' && data.subscription_id ? data.subscription_id : null,
    userId: typeof userId === 'string' && userId ? userId : null,
    customerId: typeof customer.customer_id === 'string' && customer.customer_id ? customer.customer_id : null,
  };
}
