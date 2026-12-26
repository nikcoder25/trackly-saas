/**
 * Features locked to the plans on the public pricing page:
 *   rank share links      Pro, Agency, Enterprise (trials get what Pro gets)
 *   REST API access       Agency, Enterprise
 *   white-label reports   Agency, Enterprise
 *   rank alerts           Agency, Enterprise
 * Owner accounts keep everything. Nothing is deleted on a lower plan: it
 * stops working with an upgrade message and works again after an upgrade.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  plan: 'pro' as string,
  trialEndsAt: null as string | null,
  settings: {} as Record<string, unknown>,
  sql: [] as Array<{ sql: string; params: unknown[] }>,
  extra: null as null | ((sql: string, params: unknown[]) => { rows: unknown[]; rowCount?: number } | undefined),
  mcpPost: vi.fn(),
  keyOwner: null as null | Record<string, unknown>,
  enqueue: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  pool: {
    query: async (sql: string, params: unknown[] = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      h.sql.push({ sql: s, params });
      const x = h.extra?.(s, params);
      if (x) return x;
      if (/FROM users WHERE id = \$1/.test(s)) return { rows: [{ plan: h.plan, trial_ends_at: h.trialEndsAt, settings: h.settings }] };
      return { rows: [], rowCount: 0 };
    },
  },
  auditLog: async () => {},
}));
vi.mock('@/lib/auth', () => ({
  requireVerifiedAuth: async () => ({ id: 'acct', email: 'a@test.com' }),
  hashToken: (t: string) => 'h:' + t,
}));
vi.mock('@/lib/rank-tracking/schema', () => ({ ensureRankSchema: async () => {} }));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/email-outbox', () => ({ enqueueEmail: (...a: unknown[]) => h.enqueue(...a) }));
vi.mock('@/app/api/mcp/route', () => ({ POST: (...a: unknown[]) => h.mcpPost(...a) }));
vi.mock('@/lib/api-keys', () => ({ resolveApiKey: async () => h.keyOwner, looksLikeApiKey: () => true }));
vi.mock('@/lib/oauth', () => ({ resolveAccessToken: async () => h.keyOwner, issuerFor: () => 'https://t' }));

import { planHasFeature, featureLockMessage } from '@/lib/plan-features';
import { POST as alertsPost, GET as alertsGet } from '@/app/api/rank-tracking/alerts/route';
import { POST as clientsPost } from '@/app/api/rank-tracking/clients/route';
import { PUT as brandingPut, GET as brandingGet } from '@/app/api/rank-tracking/branding/route';
import { getBranding } from '@/lib/rank-tracking/reports';
import { evaluateAlertsForCheck } from '@/lib/rank-tracking/alerts';
import { clientLinkByToken } from '@/lib/rank-tracking/clients';
import { POST as restPost } from '@/app/api/v1/tools/[name]/route';

const req = (url: string, method = 'GET', body?: unknown) => new Request('http://t' + url, {
  method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
});
const future = () => new Date(Date.now() + 5 * 86400e3).toISOString();
const past = () => new Date(Date.now() - 86400e3).toISOString();

beforeEach(() => {
  h.plan = 'pro'; h.trialEndsAt = null; h.settings = {}; h.sql = []; h.extra = null; h.keyOwner = null;
  h.mcpPost.mockReset(); h.enqueue.mockReset();
});

describe('who gets what', () => {
  const row = (f: Parameters<typeof planHasFeature>[1]) =>
    ['free', 'starter', 'trial', 'pro', 'agency', 'enterprise', 'owner'].filter((p) => planHasFeature(p, f));
  it('matches the pricing page', () => {
    expect(row('rankShareLinks')).toEqual(['trial', 'pro', 'agency', 'enterprise', 'owner']);
    expect(row('apiAccess')).toEqual(['agency', 'enterprise', 'owner']);
    expect(row('whiteLabel')).toEqual(['agency', 'enterprise', 'owner']);
    expect(row('rankAlerts')).toEqual(['agency', 'enterprise', 'owner']);
  });
  it('unknown or missing plans get nothing', () => {
    expect(planHasFeature(null, 'apiAccess')).toBe(false);
    expect(planHasFeature('weird', 'rankShareLinks')).toBe(false);
  });
  it('the message names the plan to move to', () => {
    expect(featureLockMessage('rankShareLinks')).toMatch(/Pro/);
    expect(featureLockMessage('apiAccess')).toMatch(/Agency/);
  });
});

describe('rank alerts', () => {
  const rule = { type: 'loses', threshold: 3, channels: ['email'] };
  it('a Pro account cannot add a rule and is told to upgrade', async () => {
    const res = await alertsPost(req('/api/rank-tracking/alerts', 'POST', rule));
    expect(res.status).toBe(403);
    const d = await res.json();
    expect(d.planLimit).toBe(true);
    expect(d.error).toMatch(/Agency/);
    expect(h.sql.some((q) => q.sql.startsWith('INSERT INTO rt_alert_rules'))).toBe(false);
  });
  it('an Agency account can', async () => {
    h.plan = 'agency';
    h.extra = (s) => (s.startsWith('SELECT COUNT(*)') ? { rows: [{ n: 0 }] } : undefined);
    const res = await alertsPost(req('/api/rank-tracking/alerts', 'POST', rule));
    expect(res.status).toBe(200);
    expect(h.sql.some((q) => q.sql.startsWith('INSERT INTO rt_alert_rules'))).toBe(true);
  });
  it('saved rules stay listed on a lower plan, marked as paused', async () => {
    h.extra = (s) => (s.includes('FROM rt_alert_rules r') ? { rows: [{ id: 'r1', type: 'loses', threshold: 3, channels: ['email'] }] } : undefined);
    const d = await (await alertsGet(req('/api/rank-tracking/alerts'))).json();
    expect(d.rules).toHaveLength(1);
    expect(d.planLock).toMatch(/Agency/);
  });
  it('saved rules do not fire on a lower plan, and fire again after an upgrade', async () => {
    const event = { accountId: 'acct', keywordId: 'k1', keyword: 'plumber', domain: 'x.com', prevRank: 3, rank: 12, depth: 30 };
    h.extra = (s) => {
      if (s.startsWith('SELECT id, website_id, group_id, starred FROM rt_keywords')) return { rows: [{ id: 'k1', website_id: 'w1', group_id: null, starred: false }] };
      if (s.includes('FROM rt_alert_rules')) return { rows: [{ id: 'r1', type: 'loses', threshold: 3, channels: [], website_id: null, group_id: null, starred_only: false }] };
      if (s.startsWith('SELECT MIN(rank)')) return { rows: [{ best: 3, worst: 3, n: 1 }] };
      if (s.includes("'alert'") && s.startsWith('SELECT')) return { rows: [] };
      return undefined;
    };
    const alertRows = () => h.sql.filter((q) => q.sql.startsWith('INSERT INTO rt_alert_log') && q.sql.includes("'alert'")).length;
    expect(await evaluateAlertsForCheck(event as never)).toBe(0);
    expect(alertRows()).toBe(0);
    h.plan = 'agency'; h.sql = [];
    expect(await evaluateAlertsForCheck(event as never)).toBe(1);
    expect(alertRows()).toBe(1);
  });
});

describe('rank share links', () => {
  const body = { name: 'Client', scope: 'websites', websiteIds: ['w1'] };
  it('a Starter account cannot create one', async () => {
    h.plan = 'starter';
    const res = await clientsPost(req('/api/rank-tracking/clients', 'POST', body));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/Pro/);
    expect(h.sql.some((q) => q.sql.startsWith('INSERT INTO rt_client_users'))).toBe(false);
  });
  it.each([['pro', null], ['trial', 'future']])('a %s account can', async (plan, t) => {
    h.plan = plan; h.trialEndsAt = t ? future() : null;
    h.extra = (s) => (s.startsWith('SELECT id FROM rt_websites') ? { rows: [{ id: 'w1' }] } : undefined);
    const res = await clientsPost(req('/api/rank-tracking/clients', 'POST', body));
    expect(res.status).toBe(200);
    expect(h.sql.some((q) => q.sql.startsWith('INSERT INTO rt_client_users'))).toBe(true);
  });
  it('an ended trial cannot', async () => {
    h.plan = 'trial'; h.trialEndsAt = past();
    expect((await clientsPost(req('/api/rank-tracking/clients', 'POST', body))).status).toBe(403);
  });
  it('an existing link is paused on a lower plan, not deleted, and works again after an upgrade', async () => {
    const client = { id: 'c1', account_id: 'acct', name: 'Client', scope: 'websites', website_ids: ['w1'], group_ids: [], status: 'active' };
    h.extra = (s) => (s.includes('rt_client_users') ? { rows: [client] } : undefined);
    h.plan = 'starter';
    const paused = await clientLinkByToken('t'.repeat(32));
    expect(paused).toEqual({ state: 'paused' });
    expect(h.sql.some((q) => /^(UPDATE|DELETE)/.test(q.sql))).toBe(false);
    h.plan = 'pro';
    const live = await clientLinkByToken('t'.repeat(32));
    expect(live.state).toBe('active');
  });
});

describe('white-label reports', () => {
  const saved = { rankBranding: { agencyName: 'Acme SEO', logoUrl: 'https://x/logo.png', primaryColor: '#ff0000', customDomain: 'r.acme.com' } };
  it('saved branding is not used on a Pro account, and is used again on Agency', async () => {
    h.settings = saved;
    expect(await getBranding('acct')).toEqual({ agencyName: '', logoUrl: '', primaryColor: '#4f46e5', customDomain: '' });
    h.plan = 'agency';
    expect((await getBranding('acct')).agencyName).toBe('Acme SEO');
    h.plan = 'owner';
    expect((await getBranding('acct')).logoUrl).toBe('https://x/logo.png');
  });
  it('a Pro account cannot save branding, and the saved values are left alone', async () => {
    h.settings = saved;
    const res = await brandingPut(req('/api/rank-tracking/branding', 'PUT', { agencyName: 'New' }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/Agency/);
    expect(h.sql.some((q) => q.sql.startsWith('UPDATE users'))).toBe(false);
  });
  it('the settings form still shows the saved values with a lock note', async () => {
    h.settings = saved;
    const d = await (await brandingGet(req('/api/rank-tracking/branding'))).json();
    expect(d.agencyName).toBe('Acme SEO');
    expect(d.planLock).toMatch(/Agency/);
  });
  it('an Agency account saves as before', async () => {
    h.plan = 'agency';
    const res = await brandingPut(req('/api/rank-tracking/branding', 'PUT', { agencyName: 'New' }));
    expect(res.status).toBe(200);
    expect(h.sql.some((q) => q.sql.startsWith('UPDATE users'))).toBe(true);
  });
});

describe('REST API access', () => {
  const call = () => restPost(
    new Request('http://t/api/v1/tools/list_brands', { method: 'POST', headers: { authorization: 'Bearer lsv_key', 'content-type': 'application/json' }, body: '{}' }),
    { params: Promise.resolve({ name: 'list_brands' }) },
  );
  const owner = (plan: string) => ({ keyId: 'k', userId: 'acct', email: 'a@test.com', role: null, plan, emailVerified: true });
  beforeEach(() => {
    h.mcpPost.mockResolvedValue(Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"brands":[]}' }] } }));
  });
  it('a key on a Pro account is refused with an upgrade message, and is not deleted', async () => {
    h.keyOwner = owner('pro');
    const res = await call();
    expect(res.status).toBe(403);
    const d = await res.json();
    expect(d.error).toMatch(/Agency/);
    expect(d.planLimit).toBe(true);
    expect(h.mcpPost).not.toHaveBeenCalled();
    expect(h.sql.some((q) => /^(UPDATE|DELETE)/.test(q.sql))).toBe(false);
  });
  it.each(['agency', 'enterprise', 'owner'])('a key on an %s account works', async (plan) => {
    h.keyOwner = owner(plan); h.plan = plan;
    const res = await call();
    expect(res.status).toBe(200);
    expect(h.mcpPost).toHaveBeenCalledTimes(1);
  });
  it('an unknown key still gets the normal sign-in answer from the MCP layer', async () => {
    h.keyOwner = null;
    h.mcpPost.mockResolvedValue(Response.json({ error: 'nope' }, { status: 401 }));
    await call();
    expect(h.mcpPost).toHaveBeenCalledTimes(1);
  });
});
