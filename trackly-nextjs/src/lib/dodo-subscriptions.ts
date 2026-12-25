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
