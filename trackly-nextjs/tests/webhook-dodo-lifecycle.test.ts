/**
 * Webhook behaviour checked against the Dodo docs:
 *   - past_due is a grace period: the plan stays
 *   - subscription.reactivated / cancel_at_next_billing_date keep the
 *     "cancelled, active until" state in step with Dodo
 *   - subscription.renewed also fires for usage-only charges: only a moved
 *     next_billing_date is logged as a renewal
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';

vi.hoisted(() => {
  process.env.DODO_PAYMENTS_WEBHOOK_KEY = `whsec_${Buffer.from('test_webhook_secret_value_12345').toString('base64')}`;
  process.env.DODO_PRO_PRODUCT_ID = 'prod_pro';
  process.env.DODO_STARTER_PRODUCT_ID = 'prod_starter';
  process.env.DODO_AGENCY_PRODUCT_ID = 'prod_agency';
});

const { safeConnectFn, poolQuery, sendCancellation } = vi.hoisted(() => ({
  safeConnectFn: vi.fn(), poolQuery: vi.fn(), sendCancellation: vi.fn(),
}));
vi.mock('@/lib/db', () => ({
  pool: { query: (sql: string, params: unknown[] = []) => poolQuery(sql, params) },
  safeConnect: () => safeConnectFn(),
  auditLog: vi.fn().mockResolvedValue(true),
  ensureColumns: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/email', () => ({
  sendPlanUpgradeEmail: vi.fn().mockResolvedValue({ sent: true }),
  sendPlanDowngradeEmail: vi.fn().mockResolvedValue({ sent: true }),
  sendPlanCancellationEmail: (...a: unknown[]) => sendCancellation(...a),
  planCancellationIdempotencyKey: (u: string, s: string | null | undefined) => `plan_cancellation:${u}:${s || 'no_sub'}`,
  tryEnqueueRecoveredCancellationEmail: vi.fn().mockResolvedValue(undefined),
}));

import { POST as webhookPost } from '@/app/api/payments/webhooks/dodopayments/route';

function signed(type: string, data: Record<string, unknown>): Request {
  const id = `wh_${Math.random().toString(36).slice(2)}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const raw = JSON.stringify({ type, business_id: 'biz', timestamp: new Date().toISOString(), data });
  const key = Buffer.from(process.env.DODO_PAYMENTS_WEBHOOK_KEY!.slice(6), 'base64');
  const sig = crypto.createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest('base64');
  return new Request('http://t/api/payments/webhooks/dodopayments', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` },
    body: raw,
  });
}

interface Rec { sql: string; params: unknown[] }
function fakeDb(settings: Record<string, unknown>) {
  const user = { id: 'user_A', email: 'a@test.com', plan: 'pro', settings };
  const recorded: Rec[] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    recorded.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    if (/INSERT INTO webhook_events/.test(sql)) return { rows: [{ event_id: params[0] }] };
    if (/settings->>'subscription_id' AS sub/.test(sql)) return { rows: [{ sub: settings.subscription_id }] };
    if (/SELECT settings FROM users WHERE id = \$1/.test(sql)) return { rows: [{ settings }] };
    if (/FROM users/.test(sql) && /^SELECT/i.test(sql.trim())) return { rows: [user] };
    if (/INSERT INTO billing_events/.test(sql)) return { rows: [{ id: 'be' }] };
    return { rows: [] };
  });
  return { query, release: vi.fn(), recorded };
}
const bound = (over: Record<string, unknown> = {}) => ({
  subscription_id: 'sub_X', dodo_customer_id: 'cus_X', dodo_product_id: 'prod_pro', subscription_status: 'active', ...over,
});
const sub = (over: Record<string, unknown> = {}) => ({
  subscription_id: 'sub_X', product_id: 'prod_pro', status: 'active',
  customer: { customer_id: 'cus_X' }, metadata: { userId: 'user_A' }, ...over,
});
const planWrites = (db: { recorded: Rec[] }) => db.recorded.filter(r => /UPDATE users SET plan/.test(r.sql));
const merged = (db: { recorded: Rec[] }) => db.recorded
  .filter(r => /UPDATE users SET settings = settings \|\| \$1::jsonb/.test(r.sql))
  .map(r => JSON.parse(String(r.params[0])) as Record<string, unknown>);
const eventsOf = (db: { recorded: Rec[] }) => db.recorded.filter(r => /INSERT INTO billing_events/.test(r.sql)).map(r => r.params[2]);

beforeEach(() => {
  safeConnectFn.mockReset(); poolQuery.mockReset(); poolQuery.mockResolvedValue({ rows: [] });
  sendCancellation.mockReset(); sendCancellation.mockResolvedValue({ sent: true });
});

describe('past_due is a grace period', () => {
  for (const [label, type] of [['subscription.past_due event', 'subscription.past_due'], ['subscription.updated with status past_due', 'subscription.updated']] as const) {
    it(`${label}: plan and binding stay, status is past_due`, async () => {
      const db = fakeDb(bound());
      safeConnectFn.mockResolvedValue(db);
      const res = await webhookPost(signed(type, sub({ status: 'past_due' })));
      expect(res.status).toBe(200);
      expect(planWrites(db).some(r => r.params[0] === 'free')).toBe(false);
      expect(db.recorded.some(r => /settings - 'subscription_id'/.test(r.sql))).toBe(false);
      expect(db.recorded.some(r => /"subscription_status":"past_due"/.test(r.sql))).toBe(true);
      expect(merged(db).some(m => m.subscription_status === 'active')).toBe(false);
      expect(eventsOf(db)).toEqual(['subscription_past_due']);
      expect(sendCancellation).not.toHaveBeenCalled();
    });
  }

  it('past_due for a subscription the user is not on is ignored', async () => {
    const db = fakeDb(bound());
    safeConnectFn.mockResolvedValue(db);
    await webhookPost(signed('subscription.past_due', sub({ subscription_id: 'sub_OLD', status: 'past_due' })));
    expect(db.recorded.some(r => /"subscription_status":"past_due"/.test(r.sql))).toBe(false);
  });
});

describe('scheduled cancel stays in step with Dodo', () => {
  it('subscription.reactivated clears the scheduled cancel and keeps the plan', async () => {
    const db = fakeDb(bound({ cancel_scheduled_sub: 'sub_X', plan_ends_at: '2027-02-01T00:00:00Z' }));
    safeConnectFn.mockResolvedValue(db);
    const res = await webhookPost(signed('subscription.reactivated', sub({ cancel_at_next_billing_date: false })));
    expect(res.status).toBe(200);
    expect(db.recorded.some(r => /settings - 'cancel_scheduled_sub' - 'plan_ends_at' WHERE id = \$1/.test(r.sql))).toBe(true);
    expect(planWrites(db).some(r => r.params[0] === 'free')).toBe(false);
  });

  it('subscription.updated with cancel_at_next_billing_date true records the end date', async () => {
    const db = fakeDb(bound());
    safeConnectFn.mockResolvedValue(db);
    await webhookPost(signed('subscription.updated', sub({ cancel_at_next_billing_date: true, next_billing_date: '2027-02-01T00:00:00Z' })));
    expect(merged(db).some(m => m.cancel_scheduled_sub === 'sub_X' && m.plan_ends_at === '2027-02-01T00:00:00Z')).toBe(true);
    expect(planWrites(db).some(r => r.params[0] === 'free')).toBe(false);
    expect(sendCancellation).not.toHaveBeenCalled();
  });
});

describe('subscription.renewed', () => {
  it('a usage-only charge (same next_billing_date) is not logged as a renewal', async () => {
    const db = fakeDb(bound({ next_billing_date: '2027-02-01T00:00:00Z' }));
    safeConnectFn.mockResolvedValue(db);
    const res = await webhookPost(signed('subscription.renewed', sub({ next_billing_date: '2027-02-01T00:00:00Z' })));
    expect(res.status).toBe(200);
    expect(eventsOf(db)).not.toContain('plan_renewed');
  });

  it('a real renewal (next_billing_date moved) is logged once and stored', async () => {
    const db = fakeDb(bound({ next_billing_date: '2027-02-01T00:00:00Z' }));
    safeConnectFn.mockResolvedValue(db);
    await webhookPost(signed('subscription.renewed', sub({ next_billing_date: '2027-03-01T00:00:00Z' })));
    expect(eventsOf(db)).toEqual(['plan_renewed']);
    expect(merged(db).some(m => m.next_billing_date === '2027-03-01T00:00:00Z')).toBe(true);
  });
});

describe('plan comes from product_id, never from stale metadata', () => {
  // Seen in Dodo test mode: after Pro -> Agency on the same subscription,
  // metadata.plan still says "pro" while product_id is the Agency product.
  const agencyUser = () => bound({ dodo_product_id: 'prod_agency' });
  const stale = (over: Record<string, unknown> = {}) => sub({
    product_id: 'prod_agency', metadata: { userId: 'user_A', plan: 'pro', billing: 'monthly' }, ...over,
  });

  it('plan_changed with metadata pro and product agency moves the user to agency', async () => {
    const db = fakeDb(bound());
    safeConnectFn.mockResolvedValue(db);
    const res = await webhookPost(signed('subscription.plan_changed', stale({ next_billing_date: '2027-01-25T10:00:00Z' })));
    expect(res.status).toBe(200);
    expect(planWrites(db).map(r => r.params[0])).toEqual(['agency']);
    const m = merged(db);
    expect(m.some(x => x.dodo_product_id === 'prod_agency' && x.next_billing_date === '2027-01-25T10:00:00Z')).toBe(true);
  });

  for (const type of ['subscription.renewed', 'subscription.updated', 'subscription.active', 'payment.succeeded']) {
    it(`${type} with metadata pro and product agency keeps an agency user on agency`, async () => {
      const db = fakeDb(agencyUser());
      (db as unknown as { user?: unknown }).user = undefined;
      db.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
        db.recorded.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
        if (/INSERT INTO webhook_events/.test(sql)) return { rows: [{ event_id: params[0] }] };
        if (/SELECT settings FROM users WHERE id = \$1/.test(sql)) return { rows: [{ settings: agencyUser() }] };
        if (/FROM users/.test(sql) && /^\s*SELECT/i.test(sql)) return { rows: [{ id: 'user_A', email: 'a@test.com', plan: 'agency', settings: agencyUser() }] };
        if (/INSERT INTO billing_events/.test(sql)) return { rows: [{ id: 'be' }] };
        return { rows: [] };
      });
      safeConnectFn.mockResolvedValue(db);
      const res = await webhookPost(signed(type, stale()));
      expect(res.status).toBe(200);
      expect(planWrites(db).some(r => r.params[0] !== 'agency')).toBe(false);
      expect(merged(db).some(x => x.dodo_product_id === 'prod_pro')).toBe(false);
    });
  }
});

describe('hold and pause events only touch the subscription the user is on', () => {
  for (const [type, status, flag] of [
    ['subscription.on_hold', 'on_hold', 'on_hold'],
    ['subscription.paused', 'paused', 'paused'],
    ['subscription.updated', 'on_hold', 'on_hold'],
  ] as const) {
    it(`${type} (${status}) for an old, replaced subscription does not flag the current one`, async () => {
      const db = fakeDb(bound());
      safeConnectFn.mockResolvedValue(db);
      const res = await webhookPost(signed(type, sub({ subscription_id: 'sub_OLD', status })));
      expect(res.status).toBe(200);
      expect(db.recorded.some(r => new RegExp(`"subscription_status":"${flag}"`).test(r.sql))).toBe(false);
      expect(eventsOf(db)).toEqual([]);
    });

    it(`${type} (${status}) for the current subscription still flags it`, async () => {
      const db = fakeDb(bound());
      safeConnectFn.mockResolvedValue(db);
      await webhookPost(signed(type, sub({ status })));
      expect(db.recorded.some(r => new RegExp(`"subscription_status":"${flag}"`).test(r.sql))).toBe(true);
      expect(planWrites(db).some(r => r.params[0] === 'free')).toBe(false);
    });
  }
});
