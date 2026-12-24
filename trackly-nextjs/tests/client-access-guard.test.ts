/**
 * Client access, the server rule (PR B, B3).
 *
 * A client login (an agency's customer, invited to ONE client) may read
 * that client and nothing else. This file walks EVERY API route file in
 * src/app/api, with every method it exports, as a client login, through
 * the real edge middleware and through the real auth library, and proves:
 *
 *   - only the routes listed in ALLOWED below pass, and only for the
 *     login's own client id;
 *   - every write, every account route, the MCP endpoint and the public
 *     API answer 403;
 *   - the same request with another client's id answers 403;
 *   - one client login can never read another client's data.
 *
 * No database, no network, no email.
 */
import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret-unit-test-secret-123456';

import { middleware } from '@/middleware';
import { signAccessToken, verifyRequestAuth, requireVerifiedAuth, clientForbidden } from '@/lib/auth';
import { CLIENT_BRAND_HEADER, clientApiAllowed, clientPageAllowed, clientRouteList } from '@/lib/client-access/guard';

const ORIGIN = 'http://localhost:3000';
const OWN = 'brand_own';
const OTHER = 'brand_other';
const OWNER = 'owner_account';
const CSRF = 'csrf-token-value';

const clientToken = (brand = OWN, ca = 'ca_1') =>
  signAccessToken({ id: OWNER, email: 'pat@client.test', role: 'client', plan: 'agency', sid: 's1', ca, cb: brand });
const ownerToken = () => signAccessToken({ id: OWNER, email: 'owner@agency.test', role: 'user', plan: 'agency', sid: 's0' });

/* Every route file and the methods it exports. */
const API_DIR = path.resolve(__dirname, '../src/app/api');
function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : e.name === 'route.ts' ? [path.join(dir, e.name)] : []);
}
const ROUTES = walk(API_DIR).map(file => {
  const src = fs.readFileSync(file, 'utf8');
  const methods = new Set<string>();
  for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD)\b/g)) methods.add(m[1]);
  for (const m of src.matchAll(/export\s+const\s+(GET|POST|PUT|PATCH|DELETE|HEAD)\b/g)) methods.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) for (const n of m[1].split(',')) { const k = n.split(/\s+as\s+/).pop()!.trim(); if (/^(GET|POST|PUT|PATCH|DELETE|HEAD)$/.test(k)) methods.add(k); }
  const tpl = '/api/' + path.relative(API_DIR, path.dirname(file)).split(path.sep).join('/');
  return { tpl: tpl === '/api/' ? '/api' : tpl, methods: [...methods] };
}).filter(r => r.methods.length);

/** A concrete URL for a route template, scoped to one client id every way a route can be scoped. */
function urlFor(tpl: string, brand: string): string {
  const p = tpl.replace(/^\/api\/brands\/\[id\]/, `/api/brands/${brand}`).replace(/\[[^\]]+\]/g, 'x1');
  return `${ORIGIN}${p}?brandId=${brand}&brand=${brand}`;
}

/**
 * The whole allowlist, spelled out. Adding a route a client login can reach
 * means adding it here, on purpose.
 */
const BRAND_READS = ['', 'answers', 'competitor-analysis', 'competitor-stats', 'citation-analysis', 'engine-health', 'fanout', 'prompt-stats',
  'prompt-runs', 'prompt-map', 'recommendations', 'rivals', 'sources', 'sov-trend', 'accuracy', 'facts', 'tracked-prompts', 'run-status',
  'run-status/[runId]', 'report/page', 'report/progress', 'report/history', 'report/history/[hid]', 'report/pdf'];
const ALLOWED = new Set<string>([
  'GET /api/brands',
  ...BRAND_READS.map(s => `GET /api/brands/[id]${s ? '/' + s : ''}`),
  'POST /api/brands/[id]/report/pdf',
  'GET /api/page-audits', 'GET /api/page-audits/[id]', 'GET /api/geo-audits', 'GET /api/geo-audits/[id]',
  'GET /api/nap-audits', 'GET /api/nap-audits/[id]', 'GET /api/nap-audits/[id]/pdf',
  // Site audit: results only. Starting one and "Add to fixes" are not here, so they are refused.
  'GET /api/site-audits', 'GET /api/site-audits/[id]', 'GET /api/site-audits/[id]/pages/[pageId]',
  'GET /api/rank/sites', 'GET /api/rank/sites/[id]/keywords', 'GET /api/rank/keywords/[id]/history',
  'GET /api/rank-tracking/websites', 'GET /api/rank-tracking/websites/[id]', 'GET /api/rank-tracking/overview', 'GET /api/rank-tracking/keywords/[id]/history',
  'GET /api/auth/me', 'POST /api/auth/logout', 'POST /api/auth/refresh', 'GET /api/auth/resume',
  'GET /api/rank-tracking/logo/[accountId]', 'GET /api/health',
]);
/** Allowed routes that carry no client id: the handler narrows them itself. */
const NO_BRAND = new Set(['GET /api/brands', 'GET /api/auth/me', 'POST /api/auth/logout', 'POST /api/auth/refresh', 'GET /api/auth/resume',
  'GET /api/rank-tracking/logo/[accountId]', 'GET /api/health']);

const cookies = (token: string) => `livesov_token=${token}; livesov_csrf=${CSRF}`;
function request(method: string, url: string, token: string): NextRequest {
  const unsafe = method !== 'GET' && method !== 'HEAD';
  return new NextRequest(url, {
    method,
    headers: { cookie: cookies(token), origin: ORIGIN, 'x-csrf-token': CSRF, 'x-real-ip': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, ...(unsafe ? { 'content-type': 'application/json' } : {}) },
    body: unsafe ? '{}' : undefined,
  });
}
const bearer = (method: string, url: string, token: string) => new Request(url, { method, headers: { authorization: `Bearer ${token}` } });

const CASES = ROUTES.flatMap(r => r.methods.map(m => ({ key: `${m} ${r.tpl}`, method: m, tpl: r.tpl })));

describe('client access: every API route, as a client login', () => {
  it('finds the route files', () => {
    expect(ROUTES.length).toBeGreaterThan(200);
    expect(CASES.length).toBeGreaterThan(300);
  });

  it('every allowed route exists (no stale entry in the allowlist)', () => {
    const have = new Set(CASES.map(c => c.key));
    for (const a of ALLOWED) expect(have.has(a), `allowlisted route is gone: ${a}`).toBe(true);
  });

  it('the edge middleware answers 403 for every route that is not on the allowlist', async () => {
    const token = clientToken();
    const wrong: string[] = [];
    for (const c of CASES) {
      const res = await middleware(request(c.method, urlFor(c.tpl, OWN), token));
      const refused = res.status === 403 && /client access/.test(JSON.stringify(await res.clone().json().catch(() => ({}))));
      if (ALLOWED.has(c.key) ? res.status === 403 : !refused) wrong.push(`${c.key} -> ${res.status}`);
    }
    expect(wrong).toEqual([]);
  });

  it('the auth library refuses the same requests inside the handlers (second layer)', async () => {
    const token = clientToken();
    const wrong: string[] = [];
    const pool = { query: async () => ({ rows: [{ email_verified: true }] }) };
    for (const c of CASES) {
      const req = bearer(c.method, urlFor(c.tpl, OWN), token);
      const user = verifyRequestAuth(req);
      const verified = await requireVerifiedAuth(bearer(c.method, urlFor(c.tpl, OWN), token), pool as never);
      const denied = clientForbidden(req);
      if (ALLOWED.has(c.key)) {
        if (!user || verified instanceof Response || denied) wrong.push(`${c.key} should pass`);
      } else if (user || !(verified instanceof Response) || verified.status !== 403 || denied?.status !== 403) {
        wrong.push(`${c.key} should be refused`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('another client id is refused on every route that takes one', async () => {
    const token = clientToken(OWN);
    const wrong: string[] = [];
    for (const c of CASES) {
      if (NO_BRAND.has(c.key)) continue;
      const url = urlFor(c.tpl, OTHER);
      const res = await middleware(request(c.method, url, token));
      if (res.status !== 403 || verifyRequestAuth(bearer(c.method, url, token))) wrong.push(`${c.key} -> ${res.status}`);
    }
    expect(wrong).toEqual([]);
  });

  it('no write passes, except building the report PDF and the session routes', () => {
    const writes = [...ALLOWED].filter(a => !a.startsWith('GET '));
    expect(writes.sort()).toEqual(['POST /api/auth/logout', 'POST /api/auth/refresh', 'POST /api/brands/[id]/report/pdf']);
    for (const m of ['PUT', 'PATCH', 'DELETE']) {
      for (const c of CASES) expect(clientApiAllowed(m, new URL(urlFor(c.tpl, OWN)).pathname, new URLSearchParams(`brandId=${OWN}&brand=${OWN}`), OWN), `${m} ${c.tpl}`).toBe(false);
    }
  });

  it('account, billing, team, keys, settings, scans, audits runs, rank checks, MCP and the public API are all refused', () => {
    const q = new URLSearchParams(`brandId=${OWN}&brand=${OWN}`);
    const refused: Array<[string, string]> = [
      ['GET', '/api/settings'], ['GET', '/api/credits/status'], ['GET', '/api/team'], ['POST', '/api/team/invite'], ['GET', '/api/api-keys'],
      ['POST', '/api/api-keys'], ['GET', '/api/auth/sessions'], ['POST', '/api/auth/change-password'], ['DELETE', '/api/auth/account'],
      ['POST', '/api/payments/checkout'], ['GET', '/api/payments/history'], ['GET', `/api/brands/${OWN}/settings`], ['PUT', `/api/brands/${OWN}`],
      ['DELETE', `/api/brands/${OWN}`], ['POST', '/api/brands'], ['POST', `/api/brands/${OWN}/run`], ['POST', '/api/page-audits'],
      ['POST', '/api/geo-audits'], ['POST', '/api/nap-audits'], ['POST', '/api/rank/keywords/recheck'], ['POST', '/api/rank-tracking/keywords'],
      ['GET', '/api/rank-tracking/keywords'], ['GET', '/api/rank-tracking/own-sites'], ['GET', '/api/rank-tracking/clients'],
      ['GET', '/api/rank-tracking/branding'], ['POST', `/api/brands/${OWN}/tracked-prompts`], ['PUT', `/api/brands/${OWN}/recommendations`],
      ['POST', `/api/brands/${OWN}/sources/fixes`], ['PUT', `/api/brands/${OWN}/report/schedule`], ['GET', `/api/brands/${OWN}/client-access`],
      ['POST', `/api/brands/${OWN}/client-access`], ['POST', '/api/mcp'], ['GET', '/api/mcp'], ['POST', '/api/v1/tools/list_brands'], ['GET', '/api/v1'],
      ['GET', '/api/admin/users'], ['GET', '/api/export/brand/' + OWN], ['GET', '/api/search'], ['GET', '/api/notifications'],
    ];
    for (const [m, p] of refused) expect(clientApiAllowed(m, p, q, OWN), `${m} ${p}`).toBe(false);
  });

  it('scope tricks do not widen the view', () => {
    const allow = (m: string, p: string, qs = '') => clientApiAllowed(m, p, new URLSearchParams(qs), OWN);
    // The unlinked list, an own website, a bare domain, two ids, no id.
    expect(allow('GET', '/api/page-audits', `brandId=${OWN}`)).toBe(true);
    expect(allow('GET', '/api/page-audits', `brandId=${OWN}&unlinked=1`)).toBe(false);
    expect(allow('GET', '/api/page-audits', 'unlinked=1')).toBe(false);
    // Site audit: its own client's results, never an own website, never a run.
    expect(allow('GET', '/api/site-audits', `brandId=${OWN}`)).toBe(true);
    expect(allow('GET', '/api/site-audits/a1/pages/7', `brandId=${OWN}`)).toBe(true);
    expect(allow('GET', '/api/site-audits', 'siteId=w1')).toBe(false);
    expect(allow('GET', '/api/site-audits', `brandId=${OWN}&siteId=w1`)).toBe(false);
    expect(allow('GET', '/api/site-audits/a1/pages/7', 'siteId=w1')).toBe(false);
    expect(allow('POST', '/api/site-audits', `brandId=${OWN}`)).toBe(false);
    expect(allow('POST', '/api/site-audits/a1/fixes', `brandId=${OWN}`)).toBe(false);
    expect(allow('GET', '/api/cron/site-audits', '')).toBe(false);
    expect(allow('GET', '/api/nap-audits/a1')).toBe(false);
    expect(allow('GET', '/api/nap-audits/a1', `brandId=${OWN}&brandId=${OTHER}`)).toBe(false);
    expect(allow('GET', '/api/rank/sites', `brand=${OWN}`)).toBe(true);
    expect(allow('GET', '/api/rank/sites')).toBe(false);
    expect(allow('GET', '/api/rank/sites', `brand=${OWN}&site=w1`)).toBe(false);
    expect(allow('GET', '/api/rank/sites', 'site=w1')).toBe(false);
    expect(allow('GET', '/api/rank-tracking/overview', `brand=${OWN}&domain=other.com`)).toBe(false);
    // Path tricks.
    expect(allow('GET', `/api/brands/${OWN}/../${OTHER}`)).toBe(false);
    expect(allow('GET', `/api/brands/${OWN}%2F..%2F${OTHER}`)).toBe(false);
    expect(allow('GET', `/api/brands//${OWN}`)).toBe(false);
    expect(allow('GET', `/api/brands/${OWN}/answers/`)).toBe(true);
    expect(allow('GET', `/api/brands/${OWN}/answers/extra`)).toBe(false);
    // A token with no client id reaches nothing.
    expect(clientApiAllowed('GET', '/api/brands', new URLSearchParams(), '')).toBe(false);
  });

  it('one client login cannot read another client', async () => {
    const a = clientToken('client_a', 'ca_a');
    const b = clientToken('client_b', 'ca_b');
    for (const sub of BRAND_READS.filter(s => !s.includes('['))) {
      const tail = sub ? '/' + sub : '';
      for (const [token, own, other] of [[a, 'client_a', 'client_b'], [b, 'client_b', 'client_a']] as const) {
        expect((await middleware(request('GET', `${ORIGIN}/api/brands/${own}${tail}`, token))).status, `own ${tail}`).not.toBe(403);
        expect((await middleware(request('GET', `${ORIGIN}/api/brands/${other}${tail}`, token))).status, `other ${tail}`).toBe(403);
        expect(verifyRequestAuth(bearer('GET', `${ORIGIN}/api/brands/${other}${tail}`, token))).toBeNull();
      }
    }
    for (const p of ['/api/page-audits', '/api/geo-audits', '/api/nap-audits', '/api/page-audits/x', '/api/geo-audits/x', '/api/nap-audits/x',
      '/api/site-audits', '/api/site-audits/x', '/api/site-audits/x/pages/1']) {
      expect((await middleware(request('GET', `${ORIGIN}${p}?brandId=client_b`, a))).status).toBe(403);
      expect((await middleware(request('GET', `${ORIGIN}${p}?brandId=client_a`, a))).status).not.toBe(403);
    }
    for (const p of ['/api/rank/sites', '/api/rank-tracking/websites', '/api/rank-tracking/overview', '/api/rank/sites/w/keywords', '/api/rank/keywords/k/history']) {
      expect((await middleware(request('GET', `${ORIGIN}${p}?brand=client_b`, a))).status).toBe(403);
      expect((await middleware(request('GET', `${ORIGIN}${p}?brand=client_a`, a))).status).not.toBe(403);
    }
  });

  it('a client token sent as a Bearer header is refused the same way', async () => {
    const res = await middleware(new NextRequest(`${ORIGIN}/api/settings`, { headers: { authorization: `Bearer ${clientToken()}` } }));
    expect(res.status).toBe(403);
    const mcp = await middleware(new NextRequest(`${ORIGIN}/api/mcp`, { method: 'POST', headers: { authorization: `Bearer ${clientToken()}`, 'content-type': 'application/json' }, body: '{}' }));
    expect(mcp.status).toBe(403);
  });

  it('tells handlers which client the login is tied to, and never trusts that header from outside', async () => {
    const forwarded = (res: Response) => res.headers.get(`x-middleware-request-${CLIENT_BRAND_HEADER}`);
    const client = await middleware(request('GET', `${ORIGIN}/api/brands/${OWN}`, clientToken()));
    expect(forwarded(client)).toBe(OWN);
    // An account's own session with a forged header: the header is dropped.
    const forged = new NextRequest(`${ORIGIN}/api/brands/${OWN}`, { headers: { cookie: cookies(ownerToken()), [CLIENT_BRAND_HEADER]: OTHER } });
    const owner = await middleware(forged);
    expect(owner.status).not.toBe(403);
    expect(forwarded(owner)).toBeNull();
  });

  it('an account session is not touched by the client rule', async () => {
    const token = ownerToken();
    for (const p of ['/api/settings', '/api/team', `/api/brands/${OTHER}/settings`, '/api/rank-tracking/own-sites']) {
      expect((await middleware(request('GET', ORIGIN + p, token))).status).not.toBe(403);
      expect(verifyRequestAuth(bearer('GET', ORIGIN + p, token))?.id).toBe(OWNER);
    }
  });

  it('documents every reachable route', () => {
    const doc = clientRouteList().join('\n');
    for (const a of ALLOWED) {
      const [m, tpl] = a.split(' ');
      const shown = tpl.replace('/api/brands/[id]', '/api/brands/:own').replace(/\[[^\]]+\]/g, m2 => (m2 === '[accountId]' ? ':accountId' : ':id'));
      expect(doc, a).toContain(`${m} ${shown}`);
    }
  });
});

describe('client access: pages', () => {
  it('opens the read pages only', () => {
    for (const p of ['/dashboard', '/dashboard/rank-tracking', '/dashboard/rank-tracking/overview', '/dashboard/prompts', '/dashboard/mentions', '/dashboard/proof',
      '/dashboard/fanout', '/dashboard/competitors', '/dashboard/competitors/trend', '/dashboard/competitors/engines', '/dashboard/citations',
      '/dashboard/recommendations', '/dashboard/accuracy', '/dashboard/reports', '/dashboard/audits', '/dashboard/audits/city', '/dashboard/audits/listings',
      '/dashboard/audits/page', '/dashboard/audits/page/a1', '/dashboard/audits/site/a1', '/dashboard/audits/site/a1/7', '/dashboard/geo-audits/a1', '/dashboard/nap-audits/a1', '/dashboard/geo-audits', '/dashboard/nap-audits']) expect(clientPageAllowed(p), p).toBe(true);
    for (const p of ['/dashboard/settings/client', '/dashboard/settings/access', '/dashboard/settings/plan', '/dashboard/settings/profile', '/dashboard/billing',
      '/dashboard/account', '/dashboard/setup', '/dashboard/admin', '/dashboard/rank-tracking/alerts', '/dashboard/rank-tracking/reports',
      '/dashboard/rank-tracking/clients', '/dashboard/rank-tracking/add', '/dashboard/connect', '/dashboard/fixes', '/dashboard/activity', '/onboarding',
      '/admin-backend', '/oauth/authorize']) expect(clientPageAllowed(p), p).toBe(false);
    // Pages outside the app are not its concern.
    expect(clientPageAllowed('/login')).toBe(true);
    expect(clientPageAllowed('/pricing')).toBe(true);
  });

  it('the middleware sends a client login away from account pages', async () => {
    const page = (p: string, token: string) => middleware(new NextRequest(ORIGIN + p, { headers: { cookie: `livesov_token=${token}` } }));
    for (const p of ['/dashboard/settings/plan', '/dashboard/settings/access', '/dashboard/billing', '/admin-backend', '/oauth/authorize?client_id=x', '/onboarding']) {
      const res = await page(p, clientToken());
      expect(res.status, p).toBe(307);
      expect(new URL(res.headers.get('location')!).pathname, p).toBe('/dashboard');
    }
    expect((await page('/dashboard/reports', clientToken())).status).toBe(200);
    expect((await page('/dashboard/settings/plan', ownerToken())).status).toBe(200);
  });
});
