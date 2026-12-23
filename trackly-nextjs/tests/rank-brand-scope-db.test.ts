/**
 * Per-client scoping through the real rank tracking API routes, against a
 * real Postgres: client A never sees or changes client B's website,
 * keywords, history, alerts, reports or logins. Also: linking by domain,
 * the unlinked list, and the one-off alert-log fix for the Dec 22 token
 * checks. Nothing here checks ranks or sends anything (no provider keys,
 * and the recheck route is only asked to queue ids it must refuse).
 * Skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const USER = 'rt_scope_' + Date.now();
const OTHER = USER + '_x';
let caller = USER;

vi.mock('@/lib/auth', async (orig) => {
  const real = await orig<typeof import('@/lib/auth')>();
  return { ...real, requireVerifiedAuth: async () => ({ id: caller, email: `${caller}@test.dev` }) };
});
vi.mock('@/lib/helpers', async (orig) => {
  const real = await orig<typeof import('@/lib/helpers')>();
  return { ...real, getUserEffectivePlan: async () => 'agency' };
});

const DB = !!process.env.DATABASE_URL;
const BASE = 'http://localhost';
const req = (path: string, method = 'GET', body?: unknown) =>
  new Request(BASE + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe.skipIf(!DB)('rank tracking per client (API routes)', () => {
  let pool: import('pg').Pool;
  const A = `${USER}_a`, B = `${USER}_b`, C = `${USER}_c`, X = `${USER}_xb`;
  const WA = `${USER}_wa`, WB = `${USER}_wb`, WU = `${USER}_wu`;

  beforeAll(async () => {
    // A local Postgres (CI service) has no TLS: same rule as rank-tracking-db.test.ts, set before the pool loads.
    const dbUrl = process.env.DATABASE_URL || '';
    if (!/sslmode=/.test(dbUrl) && /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl)) {
      process.env.DATABASE_URL = dbUrl + (dbUrl.includes('?') ? '&' : '?') + 'sslmode=disable';
    }
    pool = (await import('@/lib/db')).pool;
    await (await import('@/lib/rank-tracking/schema')).ensureRankSchema();
    const brand = (id: string, user: string, name: string, website: string) =>
      pool.query(`INSERT INTO brands (id, user_id, data) VALUES ($1, $2, $3)`, [id, user, JSON.stringify({ name, website })]);
    await brand(A, USER, 'Alpha Pumps', 'https://www.alpha-pumps.test/');
    await brand(B, USER, 'Beta Roofing', 'beta-roofing.test');
    await brand(C, USER, 'Gamma Empty', 'gamma.test');
    await brand(X, OTHER, 'Other account', 'alpha-pumps.test');
    // A and the unmatched site start unlinked; B is linked.
    await pool.query(`INSERT INTO rt_websites (id, account_id, domain, brand_id) VALUES ($1,$4,'alpha-pumps.test',NULL), ($2,$4,'beta-roofing.test',$5), ($3,$4,'nobody.test',NULL)`,
      [WA, WB, WU, USER, B]);
    let n = 0;
    for (const [site, words] of [[WA, ['alpha one', 'alpha two']], [WB, ['beta one']], [WU, ['lost one']]] as const) {
      for (const w of words) {
        const id = `${USER}_k${n++}`;
        await pool.query(`INSERT INTO rt_keywords (id, website_id, keyword, location_code, location_name, next_check_at) VALUES ($1,$2,$3,2840,'United States', NOW() + interval '7 days')`, [id, site, w]);
        await pool.query(`INSERT INTO rt_checks (keyword_id, checked_at, rank, provider) VALUES ($1, NOW() - interval '8 days', 5, 'seed'), ($1, NOW() - interval '1 day', 3, 'seed')`, [id]);
      }
    }
    await pool.query(`INSERT INTO rt_alert_rules (id, account_id, type, threshold, website_id) VALUES ($1,$3,'enters_top',3,$2)`, [`${USER}_rb`, WB, USER]);
    await pool.query(`INSERT INTO rt_alert_log (account_id, keyword_id, kind, message) VALUES ($1,$2,'alert','alpha one entered the top 3'), ($1,$3,'alert','beta one entered the top 3')`, [USER, `${USER}_k0`, `${USER}_k2`]);
    await pool.query(`INSERT INTO rt_reports (id, account_id, title, format, website_id) VALUES ($1,$3,'Beta report','csv',$2)`, [`${USER}_repb`, WB, USER]);
    await pool.query(`INSERT INTO rt_client_users (id, account_id, name, scope, website_ids, token_hash) VALUES ($1,$3,'Beta login','websites',ARRAY[$2],$1)`, [`${USER}_cub`, WB, USER]);
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM rt_alert_log WHERE account_id = $1`, [USER]);
    await pool.query(`DELETE FROM rt_alert_rules WHERE account_id = $1`, [USER]);
    await pool.query(`DELETE FROM rt_reports WHERE account_id = $1`, [USER]);
    await pool.query(`DELETE FROM rt_client_users WHERE account_id = $1`, [USER]);
    await pool.query(`DELETE FROM rt_websites WHERE account_id = $1`, [USER]);
    await pool.query(`DELETE FROM brands WHERE user_id = ANY($1::text[])`, [[USER, OTHER]]);
  });

  it('links an unlinked site to the one brand with its domain, and leaves the unmatched one', async () => {
    const { GET } = await import('@/app/api/rank/sites/route');
    const r = await (await GET(req(`/api/rank/sites?brand=${A}`))).json();
    expect(r.sites.map((s: { domain: string }) => s.domain)).toEqual(['alpha-pumps.test']);
    const w = await pool.query(`SELECT id, brand_id FROM rt_websites WHERE account_id = $1 ORDER BY id`, [USER]);
    expect(Object.fromEntries(w.rows.map((x) => [x.id, x.brand_id]))).toEqual({ [WA]: A, [WB]: B, [WU]: null });
  });

  it('a site with no client is not listed on an unrelated client, and cannot be linked from it', async () => {
    const { GET } = await import('@/app/api/rank-tracking/websites/route');
    const r = await (await GET(req(`/api/rank-tracking/websites?brand=${C}`))).json();
    expect(r.websites).toEqual([]);
    expect(r.unlinked).toEqual([]);
    const { POST } = await import('@/app/api/rank-tracking/websites/[id]/link/route');
    expect((await POST(req(`/api/rank-tracking/websites/${WU}/link?brand=${C}`, 'POST'), ctx(WU))).status).toBe(404);
    expect((await pool.query(`SELECT brand_id FROM rt_websites WHERE id = $1`, [WU])).rows[0].brand_id).toBeNull();
  });

  it('it is one of the owner\'s own websites, with its keywords kept and its own scope', async () => {
    const own = await (await (await import('@/app/api/rank-tracking/own-sites/route')).GET(req('/api/rank-tracking/own-sites'))).json();
    expect(own.sites).toEqual([{ id: WU, domain: 'nobody.test', keywords: 1 }]);
    const sites = await (await (await import('@/app/api/rank/sites/route')).GET(req(`/api/rank/sites?site=${WU}`))).json();
    expect(sites.sites.map((s: { domain: string }) => s.domain)).toEqual(['nobody.test']);
    const ov = await (await (await import('@/app/api/rank-tracking/overview/route')).GET(req(`/api/rank-tracking/overview?site=${WU}`))).json();
    expect(ov.stats.total).toBe(1);
    expect(JSON.stringify(ov)).not.toMatch(/alpha|beta/);
    // The own scope reaches that website only; a client's website is not an own website.
    const site = await import('@/app/api/rank-tracking/websites/[id]/route');
    expect((await site.GET(req(`/api/rank-tracking/websites/${WU}?site=${WU}`), ctx(WU))).status).toBe(200);
    expect((await site.GET(req(`/api/rank-tracking/websites/${WB}?site=${WU}`), ctx(WB))).status).toBe(404);
    expect((await (await import('@/app/api/rank/sites/route')).GET(req(`/api/rank/sites?site=${WB}`))).status).toBe(404);
    caller = OTHER;
    expect((await (await import('@/app/api/rank/sites/route')).GET(req(`/api/rank/sites?site=${WU}`))).status).toBe(404);
    caller = USER;
  });

  it('"Whose site is this?" moves only the link: keywords, checks and schedules stay', async () => {
    const site = await import('@/app/api/rank-tracking/websites/[id]/route');
    const snap = async () => (await pool.query(
      `SELECT k.id, k.keyword, k.next_check_at, k.frequency, (SELECT COUNT(*)::int FROM rt_checks c WHERE c.keyword_id = k.id) AS checks
         FROM rt_keywords k WHERE k.website_id = ANY($1::text[]) ORDER BY k.id`, [[WA, WU]])).rows;
    const before = await snap();
    const patch = (id: string, q: string, body: unknown) => site.PATCH(req(`/api/rank-tracking/websites/${id}${q}`, 'PATCH', body), ctx(id));

    // An own website goes to a client, and back.
    expect((await patch(WU, `?site=${WU}`, { owner: 'client', brandId: C })).status).toBe(200);
    expect((await pool.query(`SELECT brand_id, owner_kind FROM rt_websites WHERE id = $1`, [WU])).rows[0]).toEqual({ brand_id: C, owner_kind: null });
    expect((await patch(WU, `?brand=${C}`, { owner: 'own' })).status).toBe(200);
    expect((await pool.query(`SELECT brand_id, owner_kind FROM rt_websites WHERE id = $1`, [WU])).rows[0]).toEqual({ brand_id: null, owner_kind: 'own' });

    // A client's website set as "My own website" stays own: the domain match does not link it again.
    expect((await patch(WA, `?brand=${A}`, { owner: 'own' })).status).toBe(200);
    const sitesA = await (await (await import('@/app/api/rank/sites/route')).GET(req(`/api/rank/sites?brand=${A}`))).json();
    expect(sitesA.sites).toEqual([]);
    const linkable = await (await (await import('@/app/api/rank-tracking/websites/route')).GET(req(`/api/rank-tracking/websites?brand=${A}`))).json();
    expect(linkable.unlinked).toEqual([]);
    const own = await (await (await import('@/app/api/rank-tracking/own-sites/route')).GET(req('/api/rank-tracking/own-sites'))).json();
    expect(own.sites.map((s: { id: string }) => s.id).sort()).toEqual([WA, WU].sort());

    // Refused: another client's view, another account's client, a bad body.
    expect((await patch(WB, `?brand=${A}`, { owner: 'own' })).status).toBe(404);
    expect((await patch(WA, '', { owner: 'client', brandId: X })).status).toBe(404);
    expect((await patch(WA, '', { owner: 'client' })).status).toBe(400);
    expect((await patch(WA, '', {})).status).toBe(400);

    // Back to where the other tests expect it.
    expect((await patch(WA, `?site=${WA}`, { owner: 'client', brandId: A })).status).toBe(200);
    expect(await snap()).toEqual(before);
  });

  it('a site with the client\'s own domain and no client yet can be linked from that client', async () => {
    // Two clients share the domain, so it is not linked on its own.
    const D = `${USER}_d`, WD = `${USER}_wd`;
    await pool.query(`INSERT INTO brands (id, user_id, data) VALUES ($1, $2, $3)`, [D, USER, JSON.stringify({ name: 'Gamma Twin', website: 'https://www.gamma.test/' })]);
    await pool.query(`INSERT INTO rt_websites (id, account_id, domain, brand_id) VALUES ($1, $2, 'gamma.test', NULL)`, [WD, USER]);
    const { GET } = await import('@/app/api/rank-tracking/websites/route');
    const r = await (await GET(req(`/api/rank-tracking/websites?brand=${C}`))).json();
    expect(r.unlinked).toEqual([{ id: WD, domain: 'gamma.test', keywords: 0 }]);
    expect((await (await GET(req(`/api/rank-tracking/websites?brand=${A}`))).json()).unlinked).toEqual([]);
    const { POST } = await import('@/app/api/rank-tracking/websites/[id]/link/route');
    expect((await POST(req(`/api/rank-tracking/websites/${WD}/link?brand=${A}`, 'POST'), ctx(WD))).status).toBe(404);
    expect((await POST(req(`/api/rank-tracking/websites/${WD}/link?brand=${C}`, 'POST'), ctx(WD))).status).toBe(200);
    expect((await pool.query(`SELECT brand_id FROM rt_websites WHERE id = $1`, [WD])).rows[0].brand_id).toBe(C);
    await pool.query(`DELETE FROM rt_websites WHERE id = $1`, [WD]);
    await pool.query(`DELETE FROM brands WHERE id = $1`, [D]);
  });

  it('client A never sees client B website, keywords or history', async () => {
    const site = await import('@/app/api/rank-tracking/websites/[id]/route');
    expect((await site.GET(req(`/api/rank-tracking/websites/${WB}?brand=${A}`), ctx(WB))).status).toBe(404);
    expect((await site.GET(req(`/api/rank-tracking/websites/${WA}?brand=${A}`), ctx(WA))).status).toBe(200);
    const kws = await import('@/app/api/rank/sites/[id]/keywords/route');
    expect((await kws.GET(req(`/api/rank/sites/${WB}/keywords?brand=${A}`), ctx(WB))).status).toBe(404);
    const hist = await import('@/app/api/rank/keywords/[id]/history/route');
    expect((await hist.GET(req(`/api/rank/keywords/${USER}_k2/history?brand=${A}`), ctx(`${USER}_k2`))).status).toBe(404);
    const ov = await (await (await import('@/app/api/rank-tracking/overview/route')).GET(req(`/api/rank-tracking/overview?brand=${A}`))).json();
    expect(ov.stats.total).toBe(2);
    expect(JSON.stringify(ov)).not.toMatch(/beta|lost one/);
  });

  it('client A cannot change client B keywords or site', async () => {
    const kw = await import('@/app/api/rank-tracking/keywords/route');
    const del = await (await kw.DELETE(req(`/api/rank-tracking/keywords?brand=${A}`, 'DELETE', { ids: [`${USER}_k2`] }))).json();
    expect(del.deleted ?? 0).toBe(0);
    const add = await kw.POST(req(`/api/rank-tracking/keywords?brand=${A}`, 'POST', { websiteId: WB, keywords: 'x', locationCode: 2840, locationName: 'United States' }));
    expect(add.status).toBe(404);
    const site = await import('@/app/api/rank-tracking/websites/[id]/route');
    expect((await site.DELETE(req(`/api/rank-tracking/websites/${WB}?brand=${A}`, 'DELETE'), ctx(WB))).status).toBe(404);
    const recheck = await import('@/app/api/rank/keywords/recheck/route');
    const rr = await recheck.POST(req(`/api/rank/keywords/recheck?brand=${A}`, 'POST', { ids: [`${USER}_k2`] }));
    expect(rr.status).toBe(200);
    expect((await rr.json()).queued).toBe(0);
    const due = await pool.query(`SELECT next_check_at > NOW() AS later FROM rt_keywords WHERE id = $1`, [`${USER}_k2`]);
    expect(due.rows[0].later).toBe(true);
    expect((await pool.query(`SELECT 1 FROM rt_keywords WHERE id = $1`, [`${USER}_k2`])).rows.length).toBe(1);
  });

  it('alerts, reports and logins are per client', async () => {
    const alerts = await (await (await import('@/app/api/rank-tracking/alerts/route')).GET(req(`/api/rank-tracking/alerts?activity=1&brand=${A}`))).json();
    expect(alerts.rules).toEqual([]);
    expect(alerts.log.map((l: { message: string }) => l.message)).toEqual(['alpha one entered the top 3']);
    const rep = await (await (await import('@/app/api/rank-tracking/reports/route')).GET(req(`/api/rank-tracking/reports?brand=${A}`))).json();
    expect([...rep.saved, ...rep.scheduled]).toEqual([]);
    const repB = await (await (await import('@/app/api/rank-tracking/reports/route')).GET(req(`/api/rank-tracking/reports?brand=${B}`))).json();
    expect(repB.saved.map((x: { title: string }) => x.title)).toEqual(['Beta report']);
    const cl = await (await (await import('@/app/api/rank-tracking/clients/route')).GET(req(`/api/rank-tracking/clients?brand=${A}`))).json();
    expect(cl.clients).toEqual([]);
    const repDel = await (await import('@/app/api/rank-tracking/reports/[id]/route')).DELETE(req(`/api/rank-tracking/reports/${USER}_repb?brand=${A}`, 'DELETE'), ctx(`${USER}_repb`));
    expect(repDel.status).toBe(404);
  });

  it('an alert rule added for client A always watches client A site', async () => {
    const { POST } = await import('@/app/api/rank-tracking/alerts/route');
    const r = await POST(req(`/api/rank-tracking/alerts?brand=${A}`, 'POST', { type: 'new_best', websiteId: WB, channels: ['email'] }));
    // Asking for B's site from A's view is refused or forced onto A's site, never B's.
    const rows = await pool.query(`SELECT website_id FROM rt_alert_rules WHERE account_id = $1 AND type = 'new_best'`, [USER]);
    expect(rows.rows.every((x) => x.website_id === WA)).toBe(true);
    expect([200, 404]).toContain(r.status);
    const none = await POST(req(`/api/rank-tracking/alerts?brand=${C}`, 'POST', { type: 'new_best', channels: ['email'] }));
    expect(none.status).toBe(400);
  });

  it('a brand of another account is not found', async () => {
    const { GET } = await import('@/app/api/rank/sites/route');
    expect((await GET(req(`/api/rank/sites?brand=${X}`))).status).toBe(404);
    caller = OTHER;
    const r = await (await GET(req(`/api/rank/sites?brand=${X}`))).json();
    caller = USER;
    expect(r.sites).toEqual([]);
  });
  it('the Dec 22 fix removes alerts whose check was deleted, and keeps real ones', async () => {
    const k = `${USER}_k0`;
    await pool.query(`INSERT INTO rt_checks (keyword_id, checked_at, rank, provider) VALUES ($1, '2026-12-22T11:00:00Z', 4, 'seed')`, [k]);
    const ins = (at: string, msg: string) => pool.query(`INSERT INTO rt_alert_log (account_id, keyword_id, kind, message, created_at) VALUES ($1,$2,'event',$3,$4)`, [USER, k, msg, at]);
    await ins('2026-12-22T11:00:01Z', 'real move');
    await ins('2026-12-22T11:30:00Z', 'alpha one left the top 10 (now not in the top 30)');
    await ins('2026-12-22T09:00:00Z', 'before the window');
    const { applyRankDataFixes, TOKEN_ALERTS_FIX_ID, LITESCRAPE_TOKEN_FIX_ID } = await import('@/lib/rank-tracking/data-fixes');
    await pool.query(`CREATE TABLE IF NOT EXISTS rt_data_fixes (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), changed INTEGER NOT NULL DEFAULT 0)`);
    // The window ends when the bad checks were removed; make sure that is after these rows.
    await pool.query(`INSERT INTO rt_data_fixes (id, applied_at) VALUES ($1, '2026-12-22T12:00:00Z') ON CONFLICT (id) DO NOTHING`, [LITESCRAPE_TOKEN_FIX_ID]);
    const prev = await pool.query(`DELETE FROM rt_data_fixes WHERE id = $1 RETURNING applied_at, changed`, [TOKEN_ALERTS_FIX_ID]);
    try {
      await applyRankDataFixes();
      const left = await pool.query(`SELECT message FROM rt_alert_log WHERE account_id = $1 AND kind = 'event' ORDER BY created_at`, [USER]);
      expect(left.rows.map((r) => r.message)).toEqual(['before the window', 'real move']);
    } finally {
      if (prev.rows[0]) await pool.query(`UPDATE rt_data_fixes SET applied_at = $2, changed = $3 WHERE id = $1`, [TOKEN_ALERTS_FIX_ID, prev.rows[0].applied_at, prev.rows[0].changed]);
    }
  });
});
