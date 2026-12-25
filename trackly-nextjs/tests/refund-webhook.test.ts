/**
 * refund.succeeded through the real, signed webhook route.
 *
 *   full refund of a payment on the bound subscription -> Dodo cancel + Free
 *   part refund                                        -> plan untouched
 *   full refund of another subscription's payment      -> plan untouched
 *   provider cancel fails                              -> rollback + 500 (Dodo retries)
 *   payment lookup fails                               -> 500 before any write
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';

vi.hoisted(() => {
  const secretBase64 = Buffer.from('test_webhook_secret_value_12345').toString('base64');
  process.env.DODO_PAYMENTS_WEBHOOK_KEY = `whsec_${secretBase64}`;
  process.env.DODO_PAYMENTS_API_KEY = 'test_dodo_api_key';
  process.env.DODO_PAYMENTS_ENVIRONMENT = 'test_mode';
  process.env.DODO_PRO_PRODUCT_ID = 'prod_pro';
  process.env.DODO_STARTER_PRODUCT_ID = 'prod_starter';
  process.env.DODO_AGENCY_PRODUCT_ID = 'prod_agency';
});

const { safeConnectFn, poolQuery, sendCancellation } = vi.hoisted(() => ({
  safeConnectFn: vi.fn(),
  poolQuery: vi.fn(),
  sendCancellation: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  pool: { query: (sql: string, params: unknown[] = []) => poolQuery(sql, params) },
  safeConnect: () => safeConnectFn(),
  auditLog: vi.fn().mockResolvedValue(true),
  ensureColumns: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/lib/email', () => ({
  sendPlanUpgradeEmail: vi.fn().mockResolvedValue({ sent: true }),
  sendPlanDowngradeEmail: vi.fn().mockResolvedValue({ sent: true }),
  sendPlanCancellationEmail: (...a: unknown[]) => sendCancellation(...a),
  planCancellationIdempotencyKey: (userId: string, sub: string | null | undefined) =>
    `plan_cancellation:${userId}:${sub || 'no_sub'}`,
  tryEnqueueRecoveredCancellationEmail: vi.fn().mockResolvedValue(undefined),
}));

import { POST as webhookPost } from '@/app/api/payments/webhooks/dodopayments/route';

function signedRefund(data: Record<string, unknown>): Request {
  const id = `wh_${Math.random().toString(36).slice(2)}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const raw = JSON.stringify({ type: 'refund.succeeded', business_id: 'biz', timestamp: new Date().toISOString(), data });
  const key = Buffer.from(process.env.DODO_PAYMENTS_WEBHOOK_KEY!.slice(6), 'base64');
  const sig = crypto.createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest('base64');
  return new Request('http://t/api/payments/webhooks/dodopayments', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` },
    body: raw,
  });
}

interface Rec { sql: string; params: unknown[] }
function fakeDb(user: { id: string; email: string; plan: string; settings: Record<string, unknown> } | null) {
  const recorded: Rec[] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    recorded.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    if (/INSERT INTO webhook_events/.test(sql)) return { rows: [{ event_id: params[0] }] };
    if (/SELECT id, email, plan, settings FROM users WHERE id = \$1/.test(sql)) {
      return { rows: user && params[0] === user.id ? [user] : [] };
    }
    if (/settings->>'dodo_customer_id' = \$1/.test(sql)) {
      return { rows: user && user.settings.dodo_customer_id === params[0] ? [user] : [] };
    }
    if (/INSERT INTO billing_events/.test(sql)) return { rows: [{ id: 'be_1' }] };
    return { rows: [] };
  });
  return { query, release: vi.fn(), recorded };
}

interface Call { url: string; method: string; body: string }
let calls: Call[] = [];
const realFetch = globalThis.fetch;
function mockDodo(opts: { payment?: Record<string, unknown> | number; cancelStatus?: number }) {
  calls = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : '' });
    if (/\/payments\//.test(url)) {
      if (typeof opts.payment === 'number') return new Response('err', { status: opts.payment });
      return new Response(JSON.stringify(opts.payment ?? {}), { status: 200 });
    }
    if (/\/subscriptions\//.test(url) && method === 'PATCH') {
      return new Response('{}', { status: opts.cancelStatus ?? 200 });
    }
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
}

const proUser = () => ({
  id: 'user_A', email: 'a@test.com', plan: 'pro',
  settings: { subscription_id: 'sub_X', dodo_customer_id: 'cus_X', dodo_product_id: 'prod_pro' } as Record<string, unknown>,
});
const refund = (over: Record<string, unknown> = {}) => ({
  refund_id: 'ref_1', payment_id: 'pay_1', is_partial: false, amount: 4900, currency: 'USD',
  status: 'succeeded', customer: { customer_id: 'cus_X', email: 'a@test.com' }, metadata: {}, ...over,
});

beforeEach(() => {
  safeConnectFn.mockReset();
  poolQuery.mockReset();
  poolQuery.mockResolvedValue({ rows: [] });
  sendCancellation.mockReset();
  sendCancellation.mockResolvedValue({ sent: true });
});
afterEach(() => { globalThis.fetch = realFetch; });

describe('refund.succeeded webhook', () => {
  it('full refund of the current subscription payment cancels at Dodo and moves the user to Free', async () => {
    const db = fakeDb(proUser());
    safeConnectFn.mockResolvedValue(db);
    mockDodo({ payment: { payment_id: 'pay_1', subscription_id: 'sub_X', metadata: { userId: 'user_A' }, customer: { customer_id: 'cus_X' } } });

    const res = await webhookPost(signedRefund(refund()));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, refund: 'plan_ended' });

    const patch = calls.find(c => c.method === 'PATCH');
    expect(patch?.url).toMatch(/\/subscriptions\/sub_X$/);
    expect(JSON.parse(patch!.body)).toEqual({ status: 'cancelled' });

    expect(db.recorded.find(r => /UPDATE users SET plan = \$1/.test(r.sql))?.params).toEqual(['free', 'user_A']);
    expect(db.recorded.some(r => /settings - 'subscription_id' - 'dodo_customer_id' - 'dodo_product_id'/.test(r.sql))).toBe(true);
    const ev = db.recorded.find(r => /INSERT INTO billing_events/.test(r.sql));
    expect(ev?.params.slice(2, 5)).toEqual(['plan_cancelled', 'pro', 'free']);
    expect(db.recorded.some(r => /^COMMIT/.test(r.sql))).toBe(true);
    expect(sendCancellation).toHaveBeenCalledWith('a@test.com', { previousPlan: 'pro' }, 'plan_cancellation:user_A:sub_X');
  });

  it('finds the user by customer id when the payment carries no userId', async () => {
    const db = fakeDb(proUser());
    safeConnectFn.mockResolvedValue(db);
    mockDodo({ payment: { payment_id: 'pay_1', subscription_id: 'sub_X', metadata: {}, customer: { customer_id: 'cus_X' } } });
    const res = await webhookPost(signedRefund(refund()));
    expect((await res.json()).refund).toBe('plan_ended');
  });

  it('part refund keeps the plan and never cancels at Dodo', async () => {
    const db = fakeDb(proUser());
    safeConnectFn.mockResolvedValue(db);
    mockDodo({ payment: { subscription_id: 'sub_X', metadata: { userId: 'user_A' } } });

    const res = await webhookPost(signedRefund(refund({ is_partial: true, amount: 1000 })));
    expect(res.status).toBe(200);
    expect((await res.json()).refund).toBe('partial');
    expect(calls.some(c => c.method === 'PATCH')).toBe(false);
    expect(db.recorded.some(r => /UPDATE users SET plan/.test(r.sql))).toBe(false);
    expect(db.recorded.some(r => /settings - 'subscription_id'/.test(r.sql))).toBe(false);
    const ev = db.recorded.find(r => /INSERT INTO billing_events/.test(r.sql));
    expect(ev?.params[2]).toBe('payment_refunded');
    expect(sendCancellation).not.toHaveBeenCalled();
  });

  it('full refund of a payment on a different subscription keeps the plan', async () => {
    const db = fakeDb(proUser());
    safeConnectFn.mockResolvedValue(db);
    mockDodo({ payment: { payment_id: 'pay_old', subscription_id: 'sub_OLD', metadata: { userId: 'user_A' } } });

    const res = await webhookPost(signedRefund(refund({ payment_id: 'pay_old' })));
    expect((await res.json()).refund).toBe('full_other_payment');
    expect(calls.some(c => c.method === 'PATCH')).toBe(false);
    expect(db.recorded.some(r => /UPDATE users SET plan/.test(r.sql))).toBe(false);
  });

  it('never touches an owner account', async () => {
    const db = fakeDb({ ...proUser(), plan: 'owner' });
    safeConnectFn.mockResolvedValue(db);
    mockDodo({ payment: { subscription_id: 'sub_X', metadata: { userId: 'user_A' } } });
    const res = await webhookPost(signedRefund(refund()));
    expect((await res.json()).refund).toBe('full_other_payment');
    expect(db.recorded.some(r => /UPDATE users SET plan/.test(r.sql))).toBe(false);
  });

  it('provider cancel failure rolls back and answers 500 so Dodo retries', async () => {
    const db = fakeDb(proUser());
    safeConnectFn.mockResolvedValue(db);
    mockDodo({ payment: { subscription_id: 'sub_X', metadata: { userId: 'user_A' } }, cancelStatus: 500 });

    const res = await webhookPost(signedRefund(refund()));
    expect(res.status).toBe(500);
    expect(db.recorded.some(r => /UPDATE users SET plan/.test(r.sql))).toBe(false);
    expect(db.recorded.some(r => /^ROLLBACK/.test(r.sql))).toBe(true);
    expect(db.recorded.some(r => /^COMMIT/.test(r.sql))).toBe(false);
  });

  it('payment lookup failure answers 500 before any database write', async () => {
    const db = fakeDb(proUser());
    safeConnectFn.mockResolvedValue(db);
    mockDodo({ payment: 503 });
    const res = await webhookPost(signedRefund(refund()));
    expect(res.status).toBe(500);
    expect(db.recorded.length).toBe(0);
  });

  it('part refund with no customer in the payload finds the user through payment_id', async () => {
    const db = fakeDb(proUser());
    safeConnectFn.mockResolvedValue(db);
    mockDodo({ payment: { subscription_id: 'sub_X', metadata: { userId: 'user_A' } } });
    const res = await webhookPost(signedRefund({ refund_id: 'r', payment_id: 'pay_1', is_partial: true, status: 'succeeded', amount: 500, currency: 'USD' }));
    expect((await res.json()).refund).toBe('partial');
    expect(calls[0].url).toMatch(/\/payments\/pay_1$/);
  });

  it('part refund still answers 200 when the payment lookup fails', async () => {
    const db = fakeDb(proUser());
    safeConnectFn.mockResolvedValue(db);
    mockDodo({ payment: 503 });
    const res = await webhookPost(signedRefund(refund({ is_partial: true })));
    expect(res.status).toBe(200);
    expect((await res.json()).refund).toBe('partial');
  });

  it('a refund whose status is not succeeded changes nothing', async () => {
    const db = fakeDb(proUser());
    safeConnectFn.mockResolvedValue(db);
    mockDodo({});
    const res = await webhookPost(signedRefund(refund({ status: 'failed' })));
    expect(res.status).toBe(200);
    expect(calls.length).toBe(0);
    expect(db.recorded.length).toBe(0);
  });

  it('unknown customer is acknowledged, not retried forever', async () => {
    const db = fakeDb(null);
    safeConnectFn.mockResolvedValue(db);
    mockDodo({ payment: { subscription_id: 'sub_Z', metadata: {} } });
    const res = await webhookPost(signedRefund(refund()));
    expect(res.status).toBe(200);
    expect((await res.json()).refund).toBe('no_user');
  });
});
