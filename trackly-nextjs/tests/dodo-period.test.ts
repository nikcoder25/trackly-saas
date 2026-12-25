import { describe, it, expect } from 'vitest';
import { billingDatesPatch } from '@/lib/dodo-period';

describe('billingDatesPatch: dates come from Dodo', () => {
  it('stores a moved next_billing_date (a prorated plan change restarts the cycle)', () => {
    const p = billingDatesPatch({ next_billing_date: '2027-01-25T10:00:00Z' }, 'sub_X', { next_billing_date: '2027-01-10T00:00:00Z' });
    expect(p).toEqual({ merge: { next_billing_date: '2027-01-25T10:00:00Z' }, clearScheduledCancel: false });
  });
  it('writes nothing when the date is unchanged', () => {
    expect(billingDatesPatch({ next_billing_date: 'x' }, 'sub_X', {}).merge).toEqual({});
    expect(billingDatesPatch({ next_billing_date: '2027-01-25T10:00:00Z' }, 'sub_X', { next_billing_date: '2027-01-25T10:00:00Z' }).merge).toEqual({});
  });
  it('a scheduled cancel takes its end date from Dodo, and follows it when it moves', () => {
    const s = { cancel_at_next_billing_date: true, next_billing_date: '2027-02-25T10:00:00Z' };
    expect(billingDatesPatch(s, 'sub_X', {}).merge).toMatchObject({ cancel_scheduled_sub: 'sub_X', plan_ends_at: '2027-02-25T10:00:00Z' });
    expect(billingDatesPatch(s, 'sub_X', { cancel_scheduled_sub: 'sub_X', plan_ends_at: '2027-01-25T00:00:00Z' }).merge.plan_ends_at).toBe('2027-02-25T10:00:00Z');
    expect(billingDatesPatch(s, 'sub_X', { cancel_scheduled_sub: 'sub_X', plan_ends_at: '2027-02-25T10:00:00Z', next_billing_date: '2027-02-25T10:00:00Z' }).merge).toEqual({});
  });
  it('an undo at Dodo clears the local flag; a missing field changes nothing', () => {
    const local = { cancel_scheduled_sub: 'sub_X' };
    expect(billingDatesPatch({ cancel_at_next_billing_date: false }, 'sub_X', local).clearScheduledCancel).toBe(true);
    expect(billingDatesPatch({}, 'sub_X', local).clearScheduledCancel).toBe(false);
    expect(billingDatesPatch({ cancel_at_next_billing_date: false }, 'sub_X', { cancel_scheduled_sub: 'sub_OTHER' }).clearScheduledCancel).toBe(false);
  });
});
