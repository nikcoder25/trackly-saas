/**
 * Billing dates always come from Dodo, never from our own arithmetic.
 *
 * A prorated plan change restarts the billing cycle at the moment of the
 * change, so a date stored before it (the renewal date, or the "active
 * until" date of a scheduled cancel) is wrong afterwards. Every reader of a
 * Dodo subscription (webhook, refresh, reconcile job) passes it through here
 * and writes the result.
 */
export interface BillingDatesPatch {
  /** Keys to merge into users.settings. */
  merge: Record<string, unknown>;
  /** True when a locally stored scheduled cancel must be removed. */
  clearScheduledCancel: boolean;
}

export function billingDatesPatch(
  subscription: Record<string, unknown>,
  subscriptionId: string,
  settings: Record<string, unknown> | null | undefined,
): BillingDatesPatch {
  const merge: Record<string, unknown> = {};
  const raw = subscription.next_billing_date;
  const nextBilling = typeof raw === 'string' && !Number.isNaN(Date.parse(raw)) ? raw : null;
  if (nextBilling && settings?.next_billing_date !== nextBilling) merge.next_billing_date = nextBilling;

  const localScheduled = settings?.cancel_scheduled_sub === subscriptionId;
  let clearScheduledCancel = false;
  if (subscription.cancel_at_next_billing_date === true) {
    if (!localScheduled || (settings?.plan_ends_at ?? null) !== nextBilling) {
      merge.cancel_scheduled_sub = subscriptionId;
      merge.plan_ends_at = nextBilling;
    }
  } else if (subscription.cancel_at_next_billing_date === false && localScheduled) {
    clearScheduledCancel = true;
  }
  return { merge, clearScheduledCancel };
}
