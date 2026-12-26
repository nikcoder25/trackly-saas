/**
 * Owner decision: used credits do NOT reset when the plan changes. Moving
 * from Pro to Agency mid-month keeps what was used and only raises the
 * allowance. Only the month rolling over resets the counter.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../src/lib/db', () => ({ pool: { query: (...a: unknown[]) => query(...a) } }));
vi.mock('@/lib/db', () => ({ pool: { query: (...a: unknown[]) => query(...a) } }));

import { getCreditStatus } from '@/lib/credits';
import { PLAN_CREDITS } from '@/lib/plan-limits';

const USED = 120;
beforeEach(() => {
  query.mockReset();
  query.mockImplementation(async (sql: string) => {
    if (/INSERT INTO usage_counters/.test(sql)) {
      return { rows: [{ user_id: 'u1', period_month: '2026-12-01', daily_date: '2026-12-26', monthly_used: USED, manual_daily_used: 0, rolled_over_month: false }] };
    }
    if (/FROM tenant_cost_events/.test(sql)) return { rows: [{ c: USED }] };
    return { rows: [] };
  });
});

describe('credits on a plan change', () => {
  it('the used count carries over; only the allowance changes', async () => {
    const now = new Date('2026-12-26T10:00:00Z');
    const pro = await getCreditStatus('u1', 'pro', now);
    const agency = await getCreditStatus('u1', 'agency', now);
    expect(pro.monthlyUsed).toBe(USED);
    expect(agency.monthlyUsed).toBe(USED);
    expect(pro.remaining).toBe(PLAN_CREDITS.pro.monthlyCredits - USED);
    expect(agency.remaining).toBe(PLAN_CREDITS.agency.monthlyCredits - USED);
  });

  it('a downgrade does not hand the credits back either', async () => {
    const starter = await getCreditStatus('u1', 'starter', new Date('2026-12-26T10:00:00Z'));
    expect(starter.monthlyUsed).toBe(USED);
    expect(starter.remaining).toBe(Math.max(0, PLAN_CREDITS.starter.monthlyCredits - USED));
  });

  // Every place that changes a plan. None of them may touch the counter.
  it.each([
    'src/app/api/payments/webhooks/dodopayments/route.ts',
    'src/app/api/payments/checkout/route.ts',
    'src/app/api/payments/refresh/route.ts',
    'src/app/api/payments/cancel/route.ts',
    'src/app/api/cron/reconcile-payments/route.ts',
    'src/app/api/admin/users/[id]/route.ts',
    'src/app/api/admin-backend/users/[id]/route.ts',
    'src/lib/admin-plan-change.ts',
    'src/lib/dodo-refunds.ts',
  ])('%s does not write to the credit counter', (file) => {
    const src = readFileSync(join(process.cwd(), file), 'utf8');
    expect(src).not.toMatch(/usage_counters/);
    expect(src).not.toMatch(/monthly_used\s*=/);
  });
});
