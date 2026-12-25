// Browser side of a plan change. One call shape for every billing screen:
//   new customer        -> { kind: 'redirect' }  go to the Dodo checkout page
//   existing subscriber -> { kind: 'preview' }   show what will be charged,
//                          then call again with confirm=true -> { kind: 'changed' }

export type PlanChangeStep =
  | { kind: 'redirect'; url: string }
  | { kind: 'preview'; amountDue: number; currency: string }
  | { kind: 'changed' };

export async function requestPlanChange(
  plan: string,
  billing: 'monthly' | 'annual',
  confirm = false,
): Promise<PlanChangeStep> {
  const res = await fetch('/api/payments/checkout', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(confirm ? { plan, billing, confirm: true } : { plan, billing }),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || 'Failed to start checkout. Please try again.');
  if (d.changed) return { kind: 'changed' };
  if (d.preview && typeof d.preview.amountDue === 'number') {
    return { kind: 'preview', amountDue: d.preview.amountDue, currency: String(d.preview.currency || 'USD') };
  }
  if (typeof d.url === 'string' && d.url) return { kind: 'redirect', url: d.url };
  throw new Error('No checkout link came back. Please try again.');
}

/** Minor units (cents) to "$12.34". */
export function formatCharge(amountMinor: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amountMinor / 100);
  } catch {
    return `${(amountMinor / 100).toFixed(2)} ${currency}`;
  }
}

/** The sentence every screen shows before the card is charged. */
export function planChangeSummary(planLabel: string, billing: 'monthly' | 'annual', amountDue: number, currency: string): string {
  const cycle = billing === 'annual' ? 'yearly' : 'monthly';
  const charge = amountDue > 0
    ? `Your card on file is charged ${formatCharge(amountDue, currency)} now. That is the new price minus the unused time on your current plan.`
    : 'Nothing is charged now. The unused time on your current plan covers it.';
  return `Switch to ${planLabel}, billed ${cycle}. ${charge}`;
}

/** After a change: pull the new plan from the provider, then reload. */
export async function finishPlanChange(): Promise<void> {
  await fetch('/api/payments/refresh', { method: 'POST', credentials: 'include' }).catch(() => {});
  window.location.reload();
}
