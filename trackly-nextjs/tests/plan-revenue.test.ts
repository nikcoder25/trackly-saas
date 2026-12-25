import { describe, it, expect, beforeAll } from 'vitest';
import { summarizePlanRevenue } from '@/lib/plan-revenue';

beforeAll(() => {
  process.env.DODO_PRO_PRODUCT_ID = 'prod_pro';
  process.env.DODO_PRO_ANNUAL_PRODUCT_ID = 'prod_pro_year';
  process.env.DODO_STARTER_PRODUCT_ID = 'prod_starter';
});

describe('summarizePlanRevenue', () => {
  it('uses the public price list, with annual subscribers at the annual monthly price', () => {
    const rows = summarizePlanRevenue([
      { plan: 'pro', product_id: 'prod_pro', count: 2 },
      { plan: 'pro', product_id: 'prod_pro_year', count: 1 },
      { plan: 'starter', product_id: 'prod_starter', count: 3 },
    ]);
    expect(rows).toEqual([
      { plan: 'pro', count: 3, price_per_user: 45.67, estimated_mrr: 2 * 49 + 39 },
      { plan: 'starter', count: 3, price_per_user: 19, estimated_mrr: 57 },
    ]);
  });

  it('counts enterprise users without inventing a price', () => {
    expect(summarizePlanRevenue([{ plan: 'enterprise', product_id: null, count: 1 }]))
      .toEqual([{ plan: 'enterprise', count: 1, price_per_user: 0, estimated_mrr: 0 }]);
  });
});

import { scheduledCancellation } from '@/lib/plan-rank';

describe('scheduledCancellation', () => {
  const s = { subscription_id: 'sub_A', cancel_scheduled_sub: 'sub_A', plan_ends_at: '2027-03-01T00:00:00Z' };
  it('reports the end date for the bound subscription', () => {
    expect(scheduledCancellation('pro', s)).toEqual({ endsAt: '2027-03-01T00:00:00Z' });
  });
  it('ignores a flag left from an older subscription', () => {
    expect(scheduledCancellation('pro', { ...s, subscription_id: 'sub_B' })).toBeNull();
  });
  it('is null on free, and when nothing is scheduled', () => {
    expect(scheduledCancellation('free', s)).toBeNull();
    expect(scheduledCancellation('pro', { subscription_id: 'sub_A' })).toBeNull();
  });
});
