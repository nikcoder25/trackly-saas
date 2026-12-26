/**
 * Rank tracking against a real Postgres and a stub DataForSEO server:
 * add keywords, queue page 1, collect, early-stop on later pages, store the
 * checks, read them back, fire an alert, build reports, import a Serpfox
 * CSV and open a client view. Skipped without DATABASE_URL (CI has one).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const RANKS: Record<string, number> = { 'ac repair austin': 4, 'furnace repair austin': 17 };
const tasks = new Map<string, { task: Record<string, unknown>; collected: boolean }>();
let server: http.Server;

/** One task = the whole check: `depth` organic results. Google wraps some links (google.com/goto); the site is in the breadcrumb. */
function serp(task: Record<string, unknown>) {
  const pos = RANKS[String(task.keyword)];
  const depth = Number(task.depth) || 10;
  const items: Record<string, unknown>[] = [{ type: 'paid', rank_group: 1, url: 'https://www.example.com/ad', domain: 'www.example.com' }];
  for (let i = 1; i <= depth; i++) {
    const mine = i === pos;
    if (mine && task.keyword === 'furnace repair austin') {
      items.push({ type: 'organic', rank_group: i, url: 'https://google.com/goto?url=CAESabc', domain: 'google.com', breadcrumb: `https://www.example.com › p${i}` });
      continue;
    }
    items.push({ type: 'organic', rank_group: i, url: mine ? `https://www.example.com/p${i}/` : `https://other${i}.com/`, domain: mine ? 'www.example.com' : `other${i}.com` });
  }
  return { items };
}
/** Keywords whose first task fails with 40102 (to test the repost). */
const FAIL_ONCE = new Set(['ghost keyword']);
let posts = 0;

const DB = !!process.env.DATABASE_URL;

describe.skipIf(!DB)('rank tracking with a database', () => {
  // Loaded after the stub is listening, so DATAFORSEO_BASE_URL is set first.
  let m: {
    db: typeof import('@/lib/db');
    schema: typeof import('@/lib/rank-tracking/schema');
    kw: typeof import('@/lib/rank-tracking/keywords');
    sched: typeof import('@/lib/rank-tracking/scheduler');
    q: typeof import('@/lib/rank-tracking/queries');
    rep: typeof import('@/lib/rank-tracking/reports');
    imp: typeof import('@/lib/rank-tracking/import');
    cl: typeof import('@/lib/rank-tracking/clients');
    acc: typeof import('@/lib/rank-tracking/access');
  };
  const user = 'rt_test_' + Date.now();
  const brand = 'rt_brand_' + Date.now();

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const send = (o: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
        const url = req.url || '';
        const t = body ? JSON.parse(body)[0] : {};
        if (url.endsWith('/serp/google/organic/task_post')) {
          posts++;
          const all = JSON.parse(body) as Record<string, unknown>[];
          return send({ status_code: 20000, tasks: all.map((task) => {
            const id = 'task-' + Math.random().toString(36).slice(2);
            tasks.set(id, { task, collected: false });
            return { id, status_code: 20100, cost: 0.0006, data: task };
          }) });
        }
        if (url.endsWith('/serp/google/organic/tasks_ready')) {
          return send({ status_code: 20000, tasks: [{ status_code: 20000, result: [...tasks].filter(([, v]) => !v.collected).map(([id, v]) => ({ id, tag: v.task.tag })) }] });
        }
        const get = url.match(/task_get\/advanced\/(.+)$/);
        if (get) {
          const rec = tasks.get(decodeURIComponent(get[1]));
          if (!rec) return send({ status_code: 20000, tasks: [{ status_code: 40400, status_message: 'not found' }] });
          rec.collected = true;
          const kw = String(rec.task.keyword);
          if (FAIL_ONCE.has(kw)) {
            FAIL_ONCE.delete(kw);
            return send({ status_code: 20000, tasks: [{ id: get[1], status_code: 40102, status_message: 'No Search Results.', cost: 0, data: rec.task, result: null }] });
          }
          return send({ status_code: 20000, tasks: [{ id: get[1], status_code: 20000, cost: 0.0006, data: rec.task, result: [{ items: serp(rec.task).items }] }] });
        }
        if (url.endsWith('/serp/google/organic/live/advanced')) return send({ status_code: 20000, tasks: [{ status_code: 20000, cost: 0.002, result: [{ items: serp(t).items }] }] });
        if (url.endsWith('/serp/google/locations')) {
          return send({ status_code: 20000, tasks: [{ status_code: 20000, result: [
            { location_code: 1026201, location_name: 'Austin,Texas,United States', country_iso_code: 'US', location_type: 'City' },
            { location_code: 1020536, location_name: 'Austin,Minnesota,United States', country_iso_code: 'US', location_type: 'City' },
            { location_code: 1014221, location_name: 'Denver,Colorado,United States', country_iso_code: 'US', location_type: 'City' },
          ] }] });
        }
        if (url.endsWith('/keywords_data/google_ads/search_volume/live')) {
          return send({ status_code: 20000, tasks: [{ status_code: 20000, cost: 0.05, result: (t.keywords as string[]).map((k) => ({ keyword: k, search_volume: 880 })) }] });
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    process.env.DATAFORSEO_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.DATAFORSEO_LOGIN = 'test';
    process.env.DATAFORSEO_PASSWORD = 'test';
    process.env.RANK_SERP_FALLBACK = 'none';
    // CI's Postgres service has no TLS; the app pool only skips TLS when told to.
    const dbUrl = process.env.DATABASE_URL || '';
    if (!/sslmode=/.test(dbUrl) && /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl)) {
      process.env.DATABASE_URL = dbUrl + (dbUrl.includes('?') ? '&' : '?') + 'sslmode=disable';
    }
    m = {
      db: await import('@/lib/db'),
      schema: await import('@/lib/rank-tracking/schema'),
      kw: await import('@/lib/rank-tracking/keywords'),
      sched: await import('@/lib/rank-tracking/scheduler'),
      q: await import('@/lib/rank-tracking/queries'),
      rep: await import('@/lib/rank-tracking/reports'),
      imp: await import('@/lib/rank-tracking/import'),
      cl: await import('@/lib/rank-tracking/clients'),
      acc: await import('@/lib/rank-tracking/access'),
    };
    await m.db.ensureColumns();
    await m.schema.ensureRankSchema();
    await m.db.pool.query(`INSERT INTO users (id, email, plan) VALUES ($1, $2, 'pro')`, [user, `${user}@test.local`]);
    await m.db.pool.query(`INSERT INTO brands (id, user_id, data) VALUES ($1, $2, $3)`, [brand, user, JSON.stringify({ name: 'Example', website: 'https://www.example.com', queries: [] })]);
    await m.db.pool.query(
      `INSERT INTO prompt_runs (id, brand_id, prompt, platform, mentioned, recommended, success) VALUES ($1, $2, 'best ac repair austin', 'chatgpt', TRUE, FALSE, TRUE)`,
      ['pr_' + user, brand]);
  }, 30_000);

  afterAll(async () => {
    if (m) {
      await m.db.pool.query(`DELETE FROM rt_websites WHERE account_id = $1`, [user]);
      await m.db.pool.query(`DELETE FROM rt_alert_rules WHERE account_id = $1`, [user]);
      await m.db.pool.query(`DELETE FROM prompt_runs WHERE brand_id = $1`, [brand]);
      await m.db.pool.query(`DELETE FROM brands WHERE id = $1`, [brand]);
      await m.db.pool.query(`DELETE FROM users WHERE id = $1`, [user]);
    }
    server?.close();
  });

  let websiteId = '';

  it('adds keywords from a city, with volume and AI prompts', async () => {
    const r = await m.kw.addKeywords({
      accountId: user, plan: 'pro', domain: 'https://www.example.com/', keywords: ['ac repair austin', 'furnace repair austin', 'ghost keyword'],
      location: { name: 'Austin, TX' }, device: 'desktop', frequency: 'weekly', depth: 30, checkAi: true,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    websiteId = r.websiteId;
    expect(r.added).toHaveLength(3);
    expect(r.location).toBe('Austin,Texas,United States');
    expect(r.ai?.added).toBe(3);
    const vol = await m.db.pool.query(`SELECT volume, location_code FROM rt_keywords WHERE website_id = $1`, [websiteId]);
    expect(vol.rows.every((x) => x.volume === 880 && x.location_code === 1026201)).toBe(true);
    const again = await m.kw.addKeywords({ accountId: user, plan: 'pro', domain: 'example.com', keywords: ['ac repair austin'], location: { code: 1026201 }, device: 'desktop', frequency: 'weekly', depth: 30 });
    expect(again.ok && again.added.length).toBe(0);
  });

  it('refuses keywords past the plan limit', async () => {
    const many = Array.from({ length: 1001 }, (_, i) => `kw ${i}`);
    const r = await m.kw.addKeywords({ accountId: user, plan: 'pro', domain: 'example.com', keywords: many, location: { code: 1026201 }, device: 'desktop', frequency: 'weekly', depth: 30 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(402);
  });

  it('checks through the Standard queue: one task per keyword, batched, reposted on 40102', async () => {
    // Only this test's keywords: the database is shared with other tests and
    // the e2e seed, whose due keywords would otherwise be posted here too.
    const own = (await m.db.pool.query(`SELECT id FROM rt_keywords WHERE website_id = $1`, [websiteId])).rows.map((r) => r.id);
    const d = await m.sched.dispatchDue(50, own);
    expect(d.queued).toBe(3);
    expect(posts).toBe(1); // all three keywords in one task_post
    const posted = [...tasks.values()].map((t) => t.task);
    expect(posted.every((t) => t.depth === 30 && t.priority === 1 && typeof t.tag === 'string' && !('search_param' in t))).toBe(true);
    // A keyword with a cached task id is never posted again.
    expect((await m.sched.dispatchDue(50, (await m.db.pool.query(`SELECT id FROM rt_keywords WHERE website_id = $1`, [websiteId])).rows.map((r) => r.id))).claimed).toBe(0);
    // Two collectors at once (cron + a first check) must not store a check twice.
    for (let i = 0; i < 4; i++) await Promise.all([m.sched.collectReady(), m.sched.collectReady()]);
    const rows = await m.db.pool.query(
      `SELECT k.keyword, c.rank, c.url, c.pages_fetched, c.cost_usd::float AS cost, c.credits, c.provider, k.pending_task_id, k.next_check_at
         FROM rt_checks c JOIN rt_keywords k ON k.id = c.keyword_id WHERE k.website_id = $1 ORDER BY k.keyword`, [websiteId]);
    const by = Object.fromEntries(rows.rows.map((r) => [r.keyword, r]));
    expect(by['ac repair austin']).toMatchObject({ rank: 4, pages_fetched: 3, credits: 1, url: 'https://www.example.com/p4/', provider: 'dataforseo' });
    // Google-wrapped link: matched through the breadcrumb.
    expect(by['furnace repair austin']).toMatchObject({ rank: 17, url: 'https://www.example.com/p17' });
    // 40102 on the first task: posted again, both posts paid.
    expect(by['ghost keyword']).toMatchObject({ rank: null });
    expect(by['ghost keyword'].cost).toBeCloseTo(0.0012);
    expect(rows.rows.every((r) => r.pending_task_id === null)).toBe(true);
    expect(rows.rows).toHaveLength(3);
    const gap = new Date(by['ac repair austin'].next_check_at).getTime() - Date.now();
    expect(gap).toBeGreaterThan(6 * 86400e3);
    const spend = await m.db.pool.query(`SELECT COUNT(*)::int AS n, SUM(cost_usd)::float AS usd FROM rt_spend WHERE account_id = $1 AND kind = 'serp'`, [user]);
    expect(spend.rows[0]).toMatchObject({ n: 4 });
    expect(spend.rows[0].usd).toBeCloseTo(0.0024);
  });

  it('reads back ranks, AI status and the summary', async () => {
    const d = await m.q.websiteDetail(user, websiteId, 'last');
    expect(d?.stats).toMatchObject({ total: 3, ranking: 2, top10: 1 });
    const ac = d?.keywords.find((k) => k.keyword === 'ac repair austin');
    expect(ac).toMatchObject({ rank: 4, ai: 'mentioned', city: 'Austin, TX', volume: 880 });
    const s = await m.q.rankSummary(user, 'pro', 'last');
    expect(s.spread).toEqual([0, 1, 1, 0, 1]);
    expect(s.websites[0]).toMatchObject({ domain: 'example.com', keywords: 3, avg: 10.5, sov: 100 });
    expect(s.credits).toMatchObject({ allowance: 4000, committed: 12, usedThisMonth: 3 });
  });

  it('marks the first check after a location change so it is not compared', async () => {
    const k = await m.db.pool.query(`SELECT id FROM rt_keywords WHERE website_id = $1 AND keyword = 'furnace repair austin'`, [websiteId]);
    const id = k.rows[0].id;
    const fixes = await import('@/lib/rank-tracking/data-fixes');
    const moved = await fixes.applyRankDataFixes([{ id: 'test-' + user, domain: 'example.com', fromLocation: 'Austin%', rules: [{ contains: 'furnace', code: 1014221, name: 'Denver,Colorado,United States' }] }]);
    expect(moved['test-' + user]).toBe(1);
    // Applied once only.
    expect(await fixes.applyRankDataFixes([{ id: 'test-' + user, domain: 'example.com', fromLocation: 'Austin%', rules: [] }])).toEqual({});
    await m.db.pool.query(`UPDATE rt_keywords SET next_check_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [id]);
    await m.sched.dispatchDue(50, [id]);
    for (let i = 0; i < 2; i++) await m.sched.collectReady();
    const d = await m.q.websiteDetail(user, websiteId, 'last');
    const kw = d?.keywords.find((x) => x.id === id);
    expect(kw).toMatchObject({ rank: 17, hasPrev: false, change: 0, locationName: 'Denver,Colorado,United States' });
    const hist = await m.db.pool.query(`SELECT location_change FROM rt_checks WHERE keyword_id = $1 ORDER BY checked_at`, [id]);
    expect(hist.rows.map((r) => r.location_change)).toEqual([false, true]);
  });

  it('fires a rule when a later check enters the top 3', async () => {
    // Rank alerts are an Agency and Enterprise feature.
    await m.db.pool.query(`UPDATE users SET plan = 'agency' WHERE id = $1`, [user]);
    await m.db.pool.query(`INSERT INTO rt_alert_rules (id, account_id, type, threshold, channels) VALUES ($1, $2, 'enters_top', 3, ARRAY['email'])`, ['rule_' + user, user]);
    const k = await m.db.pool.query(
      `SELECT k.id, k.website_id, w.account_id, w.domain, k.keyword, k.location_code, k.location_name, k.device, k.language, k.frequency, k.depth, k.fail_count,
              k.pending_provider, k.pending_task_id, k.pending_page, k.pending_cost, k.pending_pages
         FROM rt_keywords k JOIN rt_websites w ON w.id = k.website_id WHERE k.website_id = $1 AND k.keyword = 'ac repair austin'`, [websiteId]);
    await m.sched.finalizeCheck(k.rows[0], { rank: 2, url: 'https://www.example.com/p2/', pagesFetched: 1, provider: 'dataforseo', cost: 0.0006 });
    const log = await m.db.pool.query(`SELECT message FROM rt_alert_log WHERE account_id = $1 AND kind = 'alert'`, [user]);
    expect(log.rows.map((r) => r.message)).toEqual(['ac repair austin entered the top 3 on example.com (now #2)']);
    const ov = await m.q.rankOverview(user, 'last');
    expect(ov.gainers[0]).toMatchObject({ keyword: 'ac repair austin', change: 2 });
    await m.db.pool.query(`UPDATE users SET plan = 'pro' WHERE id = $1`, [user]);
  });

  it('builds every report format', async () => {
    for (const format of m.rep.REPORT_FORMATS) {
      const r = await m.rep.createReport(user, { title: 'Example rankings', format, websiteId, groupId: null, starredOnly: false, includeAi: true, useLogo: true, start: null, end: null, schedule: null, recipients: [] });
      const f = await m.rep.buildReport(r);
      if (format.startsWith('csv')) expect(String(f.body)).toContain('ac repair austin');
      if (format.startsWith('html')) expect(String(f.body)).toContain('<table>');
      if (format.startsWith('pdf')) expect((f.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    }
  });

  it('imports a Serpfox CSV with history', async () => {
    const parsed = m.imp.readSerpfoxCsv('Keyword,URL,Location,2026-10-12,2026-10-19\nplumber denver,https://example.com/plumbing,"Denver, CO",12,9\n');
    const r = await m.imp.importKeywords(user, 'pro', parsed.keywords, '');
    expect(r).toMatchObject({ ok: true, keywords: 1, checks: 2 });
  });

  it('shows a client only what they were given', async () => {
    const created = await m.cl.createClientUser(user, { name: 'Client', email: null, scope: 'starred', websiteIds: [websiteId], groupIds: [] });
    const token = created.url.split('/client/')[1];
    const c = await m.cl.clientByToken(token);
    expect(c?.status).toBe('active');
    await m.db.pool.query(`UPDATE rt_keywords SET starred = TRUE WHERE website_id = $1 AND keyword = 'ac repair austin'`, [websiteId]);
    const d = await m.q.websiteDetail(user, websiteId, 'last', m.acc.clientScopeSql(c!, 1));
    expect(d?.keywords.map((k) => k.keyword)).toEqual(['ac repair austin']);
    expect(await m.cl.clientByToken('not-a-real-token-at-all-123')).toBeNull();
  });

  it('changes the device of chosen keywords', async () => {
    const k = await m.db.pool.query(`SELECT id FROM rt_keywords WHERE website_id = $1 AND keyword = 'ghost keyword'`, [websiteId]);
    const r = await m.kw.updateKeywords(user, 'pro', [k.rows[0].id], { device: 'mobile' });
    expect(r.ok).toBe(true);
    const after = await m.db.pool.query(`SELECT device FROM rt_keywords WHERE id = $1`, [k.rows[0].id]);
    expect(after.rows[0].device).toBe('mobile');
    await m.kw.updateKeywords(user, 'pro', [k.rows[0].id], { device: 'desktop' });
  });

  it('scopes the summary to one brand domain', async () => {
    expect((await m.q.rankSummary(user, 'pro', 'last', 'example.com')).websites.map((w) => w.domain)).toEqual(['example.com']);
    expect((await m.q.rankSummary(user, 'pro', 'last', 'other.com')).websites).toEqual([]);
    expect((await m.q.rankSummary(user, 'pro', 'last', '')).stats.keywords).toBe(0);
  });

  it('falls back to the bundled city list without DataForSEO', async () => {
    const loc = await import('@/lib/rank-tracking/locations');
    const login = process.env.DATAFORSEO_LOGIN;
    await m.db.pool.query(`DELETE FROM rt_locations`);
    delete process.env.DATAFORSEO_LOGIN;
    try {
      const hits = await loc.searchLocations('London', 3);
      expect(hits[0]).toMatchObject({ name: 'London,England,United Kingdom', type: 'City' });
      expect(hits[0].code).toBeLessThan(0);
      expect((await loc.resolveLocation({ name: 'Toronto' }))?.name).toBe('Toronto,Ontario,Canada');
      const r = await m.kw.addKeywords({
        accountId: user, plan: 'pro', domain: 'example.co.uk', keywords: ['boiler repair london'],
        location: { code: hits[0].code }, device: 'desktop', frequency: 'weekly', depth: 30,
      });
      expect(r.ok && r.location).toBe('London,England,United Kingdom');
      // Countries and states can be picked, and are found before their cities.
      expect((await loc.searchLocations('United Kingdom', 3))[0]).toMatchObject({ name: 'United Kingdom', type: 'Country' });
      expect((await loc.searchLocations('Texas', 5)).map((h) => h.name)).toContain('Texas,United States');
      const uk = await m.kw.addKeywords({
        accountId: user, plan: 'pro', domain: 'example.co.uk', keywords: ['ai consulting', 'ai consulting edinburgh', 'ai consulting austin'],
        location: { name: 'United Kingdom' }, device: 'desktop', frequency: 'weekly', depth: 30,
      });
      expect(uk.ok).toBe(true);
      if (uk.ok) {
        expect(uk.location).toBe('United Kingdom');
        expect(uk.localized).toEqual([
          { keyword: 'ai consulting edinburgh', location: 'Edinburgh,Scotland,United Kingdom' },
          { keyword: 'ai consulting austin', location: 'Austin,Texas,United States' },
        ]);
        const rows = await m.db.pool.query(`SELECT keyword, location_name FROM rt_keywords WHERE website_id = $1 ORDER BY keyword`, [uk.websiteId]);
        expect(Object.fromEntries(rows.rows.map((x) => [x.keyword, x.location_name]))).toMatchObject({
          'ai consulting': 'United Kingdom', 'ai consulting edinburgh': 'Edinburgh,Scotland,United Kingdom', 'ai consulting austin': 'Austin,Texas,United States',
        });
      }
    } finally {
      process.env.DATAFORSEO_LOGIN = login;
    }
    // A DataForSEO load replaces the bundled rows.
    await loc.refreshLocations();
    const n = await m.db.pool.query(`SELECT COUNT(*)::int AS n FROM rt_locations WHERE code < 0`);
    expect(n.rows[0].n).toBe(0);
  }, 30_000);
});
