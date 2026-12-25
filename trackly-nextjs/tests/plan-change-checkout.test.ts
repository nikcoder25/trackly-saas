/**
 * POST /api/payments/checkout for a customer who already has a subscription:
 * the SAME subscription is changed with proration, never a second checkout.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.DODO_PAYMENTS_API_KEY = 'test_dodo_api_key';
  process.env.DODO_PAYMENTS_ENVIRONMENT = 'test_mode';
  process.env.DODO_STARTER_PRODUCT_ID = 'prod_starter';
  process.env.DODO_PRO_PRODUCT_ID = 'prod_pro';
  process.env.DODO_AGENCY_PRODUCT_ID = 'prod_agency';
  process.env.DODO_PRO_ANNUAL_PRODUCT_ID = 'prod_pro_year';
  process.env.APP_URL = 'https://app.test';
});

const { poolQuery, auditLogFn } = vi.hoisted(() => ({ poolQuery: vi.fn(), auditLogFn: vi.fn() }));

vi.mock('@/lib/db', () => ({
  pool: { query: (sql: string, params: unknown[] = []) => poolQuery(sql, params) },
  auditLog: (...a: unknown[]) => auditLogFn(...a),
}));
vi.mock('@/lib/auth', () => ({
  requireVerifiedAuth: async () => ({ id: 'user_A', email: 'a@test.com' }),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkUserIpRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
  getClientIp: () => '127.0.0.1',
  rateLimitResponse: () => Response.json({ error: 'Rate limited' }, { status: 429 }),
}));
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { POST as checkoutPost } from '@/app/api/payments/checkout/route';

interface Call { url: string; method: string; body: Record<string, unknown> }
let calls: Call[] = [];
const realFetch = globalThis.fetch;
function mockDodo(handler?: (c: Call) => Response | undefined) {
  calls = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), method: init?.method || 'GET', body: init?.body ? JSON.parse(String(init.body)) : {} };
    calls.push(call);
    const custom = handler?.(call);
    if (custom) return custom;
    if (/\/change-plan\/preview$/.test(call.url)) {
      return new Response(JSON.stringify({ immediate_charge: { summary: { total_amount: 2150, currency: 'USD' } } }), { status: 200 });
    }
    if (/\/change-plan$/.test(call.url)) return new Response(JSON.stringify({ payment_id: 'pay_9' }), { status: 200 });
    if (/\/checkouts$/.test(call.url)) return new Response(JSON.stringify({ checkout_url: 'https://pay.test/c', session_id: 'cs_1' }), { status: 200 });
    if (/\/subscriptions\/[^/]+$/.test(call.url)) return new Response(JSON.stringify({ status: 'active' }), { status: 200 });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
}

function setUser(plan: string, settings: Record<string, unknown>) {
  poolQuery.mockImplementation(async (sql: string) => {
    if (/SELECT email, name, plan, settings FROM users/.test(sql)) {
      return { rows: [{ email: 'a@test.com', name: 'A', plan, settings }] };
    }
    return { rows: [] };
  });
}
const post = (body: Record<string, unknown>) => checkoutPost(new Request('http://t/api/payments/checkout', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}));
const starterSub = { subscription_id: 'sub_X', dodo_product_id: 'prod_starter', subscription_status: 'active' };

beforeEach(() => { poolQuery.mockReset(); auditLogFn.mockReset(); auditLogFn.mockResolvedValue(true); });
afterEach(() => { globalThis.fetch = realFetch; });

describe('checkout: plan change on the same subscription', () => {
  it('a free user still gets a checkout link', async () => {
    setUser('free', {});
    mockDodo();
    const res = await post({ plan: 'pro' });
    expect(await res.json()).toMatchObject({ url: 'https://pay.test/c' });
    expect(calls.map(c => c.url).join()).toMatch(/\/checkouts$/);
  });

  it('first call for a subscriber returns the prorated charge and changes nothing', async () => {
    setUser('starter', starterSub);
    mockDodo();
    const res = await post({ plan: 'pro' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ preview: { plan: 'pro', billing: 'monthly', amountDue: 2150, currency: 'USD' } });
    expect(calls.length).toBe(1);
    expect(calls[0].url).toMatch(/\/subscriptions\/sub_X\/change-plan\/preview$/);
    expect(calls[0].body).toMatchObject({ product_id: 'prod_pro', proration_billing_mode: 'prorated_immediately' });
  });

  it('confirm changes the same subscription with proration and opens no checkout', async () => {
    setUser('starter', starterSub);
    mockDodo();
    const res = await post({ plan: 'pro', confirm: true });
    expect(await res.json()).toEqual({ changed: true, plan: 'pro', billing: 'monthly' });
    expect(calls.length).toBe(1);
    expect(calls[0].url).toMatch(/\/subscriptions\/sub_X\/change-plan$/);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].body).toEqual({
      product_id: 'prod_pro', quantity: 1,
      proration_billing_mode: 'prorated_immediately', effective_at: 'immediately',
      on_payment_failure: 'prevent_change',
      metadata: { userId: 'user_A', plan: 'pro', billing: 'monthly' },
    });
    expect(calls.some(c => /\/checkouts$/.test(c.url))).toBe(false);
    // The plan is written by the webhook after payment, not here.
    expect(poolQuery.mock.calls.some(c => /UPDATE users SET plan/.test(String(c[0])))).toBe(false);
  });

  it('monthly to annual on the same plan moves to the annual product', async () => {
    setUser('pro', { subscription_id: 'sub_X', dodo_product_id: 'prod_pro', subscription_status: 'active' });
    mockDodo();
    const res = await post({ plan: 'pro', billing: 'annual', confirm: true });
    expect(await res.json()).toMatchObject({ changed: true, billing: 'annual' });
    expect(calls[0].url).toMatch(/\/change-plan$/);
    expect(calls[0].body.product_id).toBe('prod_pro_year');
  });

  it('a cancellation set for period end is undone before the change', async () => {
    setUser('starter', { ...starterSub, cancel_scheduled_sub: 'sub_X', plan_ends_at: '2027-03-01T00:00:00Z' });
    mockDodo();
    const res = await post({ plan: 'pro', confirm: true });
    expect(res.status).toBe(200);
    expect(calls.map(c => [c.method, c.url.replace(/^https:\/\/[^/]+/, '')])).toEqual([
      ['PATCH', '/subscriptions/sub_X'],
      ['POST', '/subscriptions/sub_X/change-plan'],
    ]);
    expect(calls[0].body).toEqual({ cancel_at_next_billing_date: false });
    expect(poolQuery.mock.calls.some(c => /settings - 'cancel_scheduled_sub'/.test(String(c[0])))).toBe(true);
  });

  it('a subscription with a failing card is sent to the portal, with no provider call', async () => {
    setUser('starter', { ...starterSub, subscription_status: 'on_hold' });
    mockDodo();
    const res = await post({ plan: 'pro', confirm: true });
    expect(res.status).toBe(409);
    expect(calls.length).toBe(0);
  });

  it('a downgrade is still refused', async () => {
    setUser('pro', { subscription_id: 'sub_X', dodo_product_id: 'prod_pro', subscription_status: 'active' });
    mockDodo();
    const res = await post({ plan: 'starter', confirm: true });
    expect(res.status).toBe(400);
    expect(calls.length).toBe(0);
  });

  it('a failed change reports that nothing was charged', async () => {
    setUser('starter', starterSub);
    mockDodo(c => (/\/change-plan$/.test(c.url) ? new Response('card_declined', { status: 402 }) : undefined));
    const res = await post({ plan: 'pro', confirm: true });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/Nothing was charged/);
  });

  it('a pending change also blocks the price preview with 409', async () => {
    setUser('starter', starterSub);
    mockDodo(c => (/\/preview$/.test(c.url) ? new Response('pending', { status: 409 }) : undefined));
    const res = await post({ plan: 'pro' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already in progress/);
  });

  it('a past_due subscription is sent to the portal', async () => {
    setUser('starter', { ...starterSub, subscription_status: 'past_due' });
    mockDodo();
    expect((await post({ plan: 'pro' })).status).toBe(409);
    expect(calls.length).toBe(0);
  });

  it('a pending change at the provider reads as in progress', async () => {
    setUser('starter', starterSub);
    mockDodo(c => (/\/change-plan$/.test(c.url) ? new Response('pending', { status: 409 }) : undefined));
    const res = await post({ plan: 'pro', confirm: true });
    expect(res.status).toBe(409);
  });
});
