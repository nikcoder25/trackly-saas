/**
 * Admin plan changes on an account that has a live Dodo subscription.
 *
 *   to another plan -> the choice is pinned to that subscription, so the
 *                      sync paths do not put the Dodo plan back
 *   to Free         -> refused until the admin confirms, then the Dodo
 *                      subscription is cancelled BEFORE the plan drops, so
 *                      the customer is not billed for a plan they lost
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.DODO_PAYMENTS_API_KEY = 'test_dodo_api_key';
  process.env.DODO_PAYMENTS_ENVIRONMENT = 'test_mode';
});

const { poolQuery, auditLogFn } = vi.hoisted(() => ({ poolQuery: vi.fn(), auditLogFn: vi.fn() }));
vi.mock('@/lib/db', () => ({
  pool: { query: (sql: string, params: unknown[] = []) => poolQuery(sql, params) },
  auditLog: (...a: unknown[]) => auditLogFn(...a),
}));
vi.mock('@/lib/admin-auth', () => ({ requireAdmin: async () => ({ id: 'admin_1', email: 'admin@test.com' }) }));
vi.mock('@/lib/auth', () => ({
  requireVerifiedAuth: async () => ({ id: 'admin_1', email: 'admin@test.com' }),
  revokeAllSessions: vi.fn(),
  validatePasswordComplexity: () => null,
}));
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: async () => ({ allowed: true, retryAfter: 0 }),
  rateLimitResponse: () => Response.json({ error: 'Rate limited' }, { status: 429 }),
  getClientIp: () => '127.0.0.1',
}));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/delete-user', () => ({ deleteUserAccount: vi.fn() }));

import { PUT as backendPut } from '@/app/api/admin-backend/users/[id]/route';
import { PUT as legacyPut } from '@/app/api/admin/users/[id]/route';

interface Rec { sql: string; params: unknown[] }
let recorded: Rec[] = [];
function setUser(plan: string, settings: Record<string, unknown>) {
  recorded = [];
  poolQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
    const flat = sql.replace(/\s+/g, ' ').trim();
    recorded.push({ sql: flat, params });
    if (/SELECT role FROM users/.test(flat)) return { rows: [{ role: 'admin' }] };
    if (/^SELECT/i.test(flat) && /FROM users/.test(flat)) {
      return { rows: [{ id: 'user_A', email: 'a@test.com', username: 'a', name: 'A', plan, settings, role: null, email_verified: true }] };
    }
    if (/^UPDATE users/i.test(flat)) return { rows: [{ id: 'user_A', email: 'a@test.com', name: 'A', plan, role: null, email_verified: true }] };
    if (/INSERT INTO billing_events/.test(flat)) return { rows: [{ id: 'be' }] };
    return { rows: [] };
  });
}
interface Call { url: string; method: string; body: string }
let calls: Call[] = [];
const realFetch = globalThis.fetch;
function mockDodo(status = 200) {
  calls = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method || 'GET', body: typeof init?.body === 'string' ? init.body : '' });
    return new Response('{}', { status });
  }) as typeof fetch;
}
const put = (handler: typeof backendPut, body: Record<string, unknown>) => handler(
  new Request('http://t/api/admin/users/user_A', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  { params: Promise.resolve({ id: 'user_A' }) },
);
const sub = { subscription_id: 'sub_X', dodo_customer_id: 'cus_X', dodo_product_id: 'prod_starter', subscription_status: 'active' };
const planWrites = () => recorded.filter(r => /^UPDATE users SET/.test(r.sql) && /\bplan = /.test(r.sql));

beforeEach(() => { poolQuery.mockReset(); auditLogFn.mockReset(); auditLogFn.mockResolvedValue(true); });
afterEach(() => { globalThis.fetch = realFetch; });

for (const [label, handler] of [['admin-backend', backendPut], ['dashboard admin', legacyPut]] as const) {
  describe(`${label}: plan change on a subscriber`, () => {
    it('to Free without confirm: refused, nothing cancelled, nothing written', async () => {
      setUser('starter', sub);
      mockDodo();
      const res = await put(handler, { plan: 'free' });
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.code).toBe('subscription_cancel_confirm');
      expect(body.error).toMatch(/cancel/i);
      expect(calls.length).toBe(0);
      expect(recorded.some(r => /^UPDATE users/.test(r.sql))).toBe(false);
    });

    it('to Free with confirm: cancels at Dodo first, then drops the plan and the binding', async () => {
      setUser('starter', sub);
      mockDodo();
      const res = await put(handler, { plan: 'free', confirmCancelSubscription: true });
      expect(res.status).toBe(200);
      expect(calls.map(c => [c.method, c.url.replace(/^https:\/\/[^/]+/, ''), c.body])).toEqual([
        ['PATCH', '/subscriptions/sub_X', JSON.stringify({ status: 'cancelled' })],
      ]);
      expect(planWrites().length).toBe(1);
      expect(recorded.some(r => /settings - 'subscription_id'/.test(r.sql))).toBe(true);
      const ev = recorded.find(r => /INSERT INTO billing_events/.test(r.sql));
      expect(ev?.params.slice(2, 5)).toEqual(['plan_cancelled', 'starter', 'free']);
    });

    it('to Free with confirm, Dodo refuses: plan untouched, clear error', async () => {
      setUser('starter', sub);
      mockDodo(500);
      const res = await put(handler, { plan: 'free', confirmCancelSubscription: true });
      expect(res.status).toBe(502);
      expect(recorded.some(r => /^UPDATE users/.test(r.sql))).toBe(false);
    });

    it('to another paid plan: pins the choice to the subscription', async () => {
      setUser('starter', sub);
      mockDodo();
      const res = await put(handler, { plan: 'agency' });
      expect(res.status).toBe(200);
      expect(calls.length).toBe(0);
      const pin = recorded.find(r => /admin_plan_override/.test(String(r.params[0])));
      expect(JSON.parse(String(pin?.params[0])).admin_plan_override).toMatchObject({
        plan: 'agency', subscription_id: 'sub_X', product_id: 'prod_starter',
      });
    });

    it('a user with no subscription is changed with no confirm and no Dodo call', async () => {
      setUser('pro', {});
      mockDodo();
      const res = await put(handler, { plan: 'free' });
      expect(res.status).toBe(200);
      expect(calls.length).toBe(0);
      expect(planWrites().length).toBe(1);
    });
  });
}
