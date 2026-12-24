/**
 * The site audit job queue against a real Postgres and local fixture sites.
 * Skipped without DATABASE_URL.
 *
 * "Working properly" proven: an audit of a site that is down, slow, blocks
 * bots, redirects to another host, has no sitemap or has too many pages
 * always ends as done, partial or failed with a plain reason. A worker that
 * dies is picked up again, and a job that cannot go on is closed by the
 * sweeper. No test reads a real website: the fetcher only reaches
 * 127.0.0.1, and the live fetcher throws under LIVESOV_CRAWL_GUARD=fail.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { page, startSite, testDeps, type Site } from './site-audit/fixture-site';

const DB = !!process.env.DATABASE_URL;
const T = 'sa_' + Date.now();
const OWNER = T + '_owner', FREE = T + '_free';

describe.skipIf(!DB)('site audit jobs (database)', () => {
  let pool: import('pg').Pool;
  let store: typeof import('@/lib/site-audit/store');
  let run: typeof import('@/lib/site-audit/run');
  let auto: typeof import('@/lib/site-audit/auto');
  const open: Site[] = [];
  const site = async (...a: Parameters<typeof startSite>) => { const s = await startSite(...a); open.push(s); return s; };
  let n = 0;
  const brand = async (website: string, extra: Record<string, unknown> = {}, owner = OWNER) => {
    const id = `${T}_b${++n}`;
    await pool.query(`INSERT INTO brands (id, user_id, data) VALUES ($1, $2, $3)`, [id, owner, JSON.stringify({ name: 'Platinum HVAC LLC', website, city: 'Billings, MT', nearbyAreas: ['Laurel'], ...extra })]);
    return id;
  };
  const queue = async (website: string, by: import('@/lib/site-audit/store').StartedBy = 'manual') => {
    const brandId = await brand(website);
    const t = (await store.brandTarget(OWNER, brandId))!;
    // Fixture sites are plain http on a port: the audit is given the full address.
    const { audit } = await store.enqueueSiteAudit({ ...t, domain: website }, by);
    return { id: audit.id, brandId, target: { ...t, domain: website } };
  };
  const row = async (id: string) => (await pool.query(`SELECT * FROM site_audits WHERE id = $1`, [id])).rows[0];
  const opts = (over: Partial<import('@/lib/site-audit/crawler').CrawlDeps> = {}) => ({ deps: testDeps(over), measureSpeed: async () => ({ cwv: null, note: 'Not measured.' }) });

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL || '';
    if (!/sslmode=/.test(dbUrl) && /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl)) process.env.DATABASE_URL = dbUrl + (dbUrl.includes('?') ? '&' : '?') + 'sslmode=disable';
    const db = await import('@/lib/db');
    pool = db.pool as unknown as import('pg').Pool;
    await db.ensureColumns();
    store = await import('@/lib/site-audit/store');
    run = await import('@/lib/site-audit/run');
    auto = await import('@/lib/site-audit/auto');
    await store.ensureSiteAuditSchema();
    await pool.query(`INSERT INTO users (id, email, password_hash, name, plan, email_verified) VALUES ($1, $2, 'x', 'Agency', 'agency', true), ($3, $4, 'x', 'Left', 'free', true)`, [OWNER, `${OWNER}@agency.test`, FREE, `${FREE}@agency.test`]);
  });
  afterEach(async () => { await Promise.all(open.splice(0).map(s => s.close())); });
  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM brands WHERE user_id IN ($1, $2)`, [OWNER, FREE]);
    await pool.query(`DELETE FROM site_audits WHERE user_id IN ($1, $2)`, [OWNER, FREE]);
    await pool.query(`DELETE FROM users WHERE id IN ($1, $2)`, [OWNER, FREE]);
  });

  it('a healthy site ends as done, with a score, the checks and its pages', async () => {
    const s = await site({
      '/': page({ links: ['/services/furnace-repair', '/about'], canonical: '{ORIGIN}/' }),
      '/services/furnace-repair': page({ links: ['/'], title: 'Furnace Repair in Billings by Platinum HVAC LLC', canonical: '{ORIGIN}/services/furnace-repair', seed: 'svc' }),
      '/about': page({ links: ['/gone'], title: 'About Platinum HVAC LLC of Billings Montana', h1: 'About Platinum HVAC', canonical: '{ORIGIN}/about', seed: 'about' }),
      '/robots.txt': 'User-agent: *\nAllow: /\nSitemap: {ORIGIN}/sitemap.xml\n',
      '/sitemap.xml': '<urlset><url><loc>{ORIGIN}/</loc></url><url><loc>{ORIGIN}/about</loc></url></urlset>',
    });
    const { id, target } = await queue(s.origin);
    expect(await run.processSiteAudit(id, opts())).toBe('finished');
    const a = (await store.getAudit(target, id))!;
    expect(a.status).toBe('done');
    expect(a.reason).toBeNull();
    expect(a.finishedAt).not.toBeNull();
    expect(a.summary!.checks.length).toBe(37);
    expect(a.score).toBe(a.summary!.score);
    expect(a.score).toBeGreaterThan(0);
    expect(a.summary!.pagesRead).toBe(4);
    expect(a.summary!.checks.find(c => c.id === 'cwv')!.status).toBe('not_measured');
    expect(a.summary!.checks.find(c => c.id === 'http_errors')).toMatchObject({ status: 'error', pages: [{ url: `${s.origin}/gone`, note: 'HTTP 404' }] });
    expect(a.summary!.checks.find(c => c.id === 'broken_internal')!.pages[0].url).toBe(`${s.origin}/about`);
    expect(a.summary!.fixFirst.length).toBeGreaterThan(0);
    // The saved city reached the local checks.
    expect(a.summary!.checks.find(c => c.id === 'service_city')!.status).toBe('pass');
    const pages = await store.auditPages(id);
    expect(pages.length).toBe(4);
    // Worst pages first: most errors, then most warnings.
    expect(pages.map(p => p.errors)).toEqual([...pages.map(p => p.errors)].sort((x, y) => y - x));
    expect(pages.find(p => p.url === `${s.origin}/gone`)).toMatchObject({ status: 404, score: null });
    // Each page of a new audit has its class, and the audit says which rules it used.
    expect(pages.find(p => p.url === `${s.origin}/`)!.kind).toBe('home');
    expect(pages.every(p => p.kind)).toBe(true);
    expect(a.summary!.rules).toBe(2);
    const about = pages.find(p => p.url.endsWith('/about'))!;
    expect(about.errors).toBeGreaterThan(0);
    const report = (await store.auditPage(id, about.id))!;
    expect(report.report!.overallScore).toBe(about.score);
    expect(report.report!.categories.length).toBe(5);
    expect((await row(id)).state).toBeNull();   // the crawl state is dropped at the end
  });

  it('down, unknown, slow, blocking and moved sites all end as failed with a plain reason', async () => {
    const down = await site({ '/': page() }); await down.close();
    const slow = await site({ '/': () => {} });
    const blocks = await site({ '/': 403 });
    const elsewhere = await site({ '/': page() });
    const moved = await site({ '/': (_q, res) => { res.writeHead(301, { location: `${elsewhere.origin}/` }); res.end(); } });
    const cases: [string, RegExp][] = [
      [down.origin, /refused the connection\. The web server may be down/],
      ['http://127.0.0.1:1', /^We could not connect to 127\.0\.0\.1:1|refused the connection/],
      [slow.origin, /took longer than \d+ seconds to answer/],
      [blocks.origin, /refused our checker \(HTTP 403\)/],
      [moved.origin, /sends visitors to 127\.0\.0\.1:\d+\./],
    ];
    for (const [origin, reason] of cases) {
      const { id } = await queue(origin);
      expect(await run.processSiteAudit(id, opts({ timeoutMs: 300 }))).toBe('finished');
      const r = await row(id);
      expect(r.status, origin).toBe('failed');
      expect(r.reason, origin).toMatch(reason);
      expect(r.finished_at).not.toBeNull();
    }
    expect(elsewhere.hits).toEqual([]);
  });

  it('a site with thousands of pages ends as partial at the cap', async () => {
    let i = 0;
    const s = await site({}, (req, res) => {
      if (/\.(txt|xml)$/.test(req.url!)) { res.writeHead(404); return void res.end(); }
      const k = ++i;
      res.writeHead(200, { 'content-type': 'text/html' }); res.end(page({ links: [`/p${k}a`, `/p${k}b`], seed: `s${k}` }));
    });
    const { id, target } = await queue(s.origin);
    expect(await run.processSiteAudit(id, opts({ pageCap: 9 }))).toBe('finished');
    const a = (await store.getAudit(target, id))!;
    expect(a).toMatchObject({ status: 'partial', reason: 'This site has more than 9 pages. The first 9 were checked.', pagesDone: 9 });
    expect(a.summary!.checks.find(c => c.id === 'orphans')!.status).toBe('not_measured');
    expect(a.score).not.toBeNull();
  });

  it('a site with no sitemap is audited from its links and the sitemap check says so', async () => {
    const s = await site({ '/': page({ links: ['/a'] }), '/a': page({ seed: 'a' }) });
    const { id, target } = await queue(s.origin);
    await run.processSiteAudit(id, opts());
    const a = (await store.getAudit(target, id))!;
    expect(a.status).toBe('done');
    expect(a.summary!.checks.find(c => c.id === 'sitemap')).toMatchObject({ status: 'error', summary: 'No XML sitemap was found.' });
  });

  it('runs in slices: a slice that runs out of time hands the audit back, the next one finishes it, no page is read twice', async () => {
    const s = await site({ '/': page({ links: ['/a', '/b', '/c', '/d', '/e'] }), '/a': page(), '/b': page(), '/c': page(), '/d': page(), '/e': page() });
    const { id, target } = await queue(s.origin);
    let ticks = 0;
    const t0 = Date.now();
    // The clock jumps past the budget after a few reads.
    const first = await run.processSiteAudit(id, { ...opts({ now: () => t0 + (++ticks > 14 ? 10_000_000 : 0) }), budgetMs: 1000 });
    expect(first).toBe('more');
    const mid = await row(id);
    expect(mid.status).toBe('queued');
    expect(mid.state).not.toBeNull();
    expect(mid.pages_done).toBeGreaterThan(0);
    expect(mid.pages_done).toBeLessThan(6);
    await run.runSiteAuditToEnd(id, opts());
    const a = (await store.getAudit(target, id))!;
    expect(a.status).toBe('done');
    expect((await store.auditPages(id)).length).toBe(6);
    for (const p of ['/a', '/b', '/c', '/d', '/e']) expect(s.hits.filter(h => h === `GET ${p}`).length, p).toBe(1);
  });

  it('one website has one audit at a time, and only one worker can take it', async () => {
    const s = await site({ '/': page() });
    const { id, target } = await queue(s.origin);
    const again = await store.enqueueSiteAudit(target, 'auto_changed');
    expect(again).toMatchObject({ created: false, audit: { id } });
    const [a, b] = await Promise.all([store.claimSiteAudit(id), store.claimSiteAudit(id)]);
    expect([a, b].filter(Boolean).length).toBe(1);
    expect(await run.processSiteAudit(id, opts())).toBe('skipped');   // someone else holds it
    await store.failSiteAudit(id, 'test over');
    expect((await store.enqueueSiteAudit(target, 'manual')).created).toBe(true);
  });

  it('a worker that died: the audit is picked up again and finished', async () => {
    const s = await site({ '/': page({ links: ['/a'] }), '/a': page() });
    const { id, target } = await queue(s.origin);
    await store.claimSiteAudit(id);
    await pool.query(`UPDATE site_audits SET heartbeat_at = NOW() - INTERVAL '10 minutes' WHERE id = $1`, [id]);
    const swept = await auto.sweepSiteAudits();
    expect(swept.resumable).toContain(id);
    expect(await run.processSiteAudit(id, opts())).toBe('finished');
    expect((await store.getAudit(target, id))!.status).toBe('done');
  });

  it('the sweeper closes an audit that cannot go on: partial with its pages, failed with none', async () => {
    const s = await site({ '/': page({ links: ['/a', '/b'] }), '/a': page(), '/b': page() });
    // Read part of the site, then the worker dies for good.
    const withPages = await queue(s.origin);
    let ticks = 0;
    const t0 = Date.now();
    await run.processSiteAudit(withPages.id, { ...opts({ now: () => t0 + (++ticks > 12 ? 10_000_000 : 0) }), budgetMs: 1000 });
    await store.claimSiteAudit(withPages.id);
    await pool.query(`UPDATE site_audits SET heartbeat_at = NOW() - INTERVAL '10 minutes', attempts = 99 WHERE id = $1`, [withPages.id]);
    // Never got anywhere, and far too old.
    const none = await queue('http://127.0.0.1:1');
    await store.claimSiteAudit(none.id);
    await pool.query(`UPDATE site_audits SET heartbeat_at = NOW() - INTERVAL '10 minutes', started_at = NOW() - INTERVAL '3 hours' WHERE id = $1`, [none.id]);

    const swept = await auto.sweepSiteAudits();
    expect(swept.closed).toBeGreaterThanOrEqual(2);
    const a = await row(withPages.id);
    expect(a.status).toBe('partial');
    expect(a.reason).toMatch(/^The audit stopped and could not be finished\. \d+ pages? (was|were) checked before that\.$/);
    expect(a.score).not.toBeNull();
    const b = await row(none.id);
    expect(b).toMatchObject({ status: 'failed', reason: 'The audit stopped and could not be finished.' });
    // Nothing is left on "running".
    const left = await pool.query(`SELECT 1 FROM site_audits WHERE user_id = $1 AND status = 'running' AND heartbeat_at < NOW() - INTERVAL '4 minutes'`, [OWNER]);
    expect(left.rows.length).toBe(0);
  });

  it('an unexpected error in the middle still ends the audit', async () => {
    const s = await site({ '/': page({ links: ['/a'] }), '/a': page() });
    const { id } = await queue(s.origin);
    const r = await run.processSiteAudit(id, { ...opts(), measureSpeed: async () => { throw new Error('boom'); } });
    expect(r).toBe('finished');
    const a = await row(id);
    expect(a.status).toBe('partial');
    expect(a.reason).toBe('The audit hit an unexpected error and stopped. 2 pages were checked before that.');
  });

  it('with the crawl guard on, the live fetcher reads nothing and the audit ends as failed', async () => {
    expect(process.env.LIVESOV_CRAWL_GUARD).toBe('fail');
    const { id } = await queue('https://example.com');
    expect(await run.processSiteAudit(id)).toBe('finished');
    expect(await row(id)).toMatchObject({ status: 'failed', reason: run.CRAWL_GUARD_REASON });
    await expect(run.liveDeps().fetcher('https://example.com/', { method: 'GET', timeoutMs: 1000, maxBytes: 1000 })).rejects.toThrow(/LIVESOV_CRAWL_GUARD/);
  });

  it('automatic audits: queued for a client with a website, never for one without, and a failure cannot throw', async () => {
    const withSite = await brand('platinumhvac.test');
    const without = await brand('');
    const id = await auto.queueBrandAudit(OWNER, withSite, 'auto_new');
    expect(id).not.toBeNull();
    expect(await row(id!)).toMatchObject({ status: 'queued', started_by: 'auto_new', domain: 'platinumhvac.test', brand_id: withSite });
    expect(await auto.queueBrandAudit(OWNER, without, 'auto_new')).toBeNull();
    expect(await auto.queueBrandAudit(OWNER, 'no-such-client', 'auto_new')).toBeNull();
    expect(await auto.queueBrandAudit('no-such-owner', withSite, 'auto_changed')).toBeNull();
    expect(auto.sameWebsite('https://www.Site.com/contact', 'site.com')).toBe(true);
    expect(auto.sameWebsite('site.com', 'other.com')).toBe(false);
    await store.failSiteAudit(id!, 'test over');
  });

  it('the cron tick works on one audit at a time, then queues the next site that is due', async () => {
    // Close everything this suite left waiting, so the tick starts clean.
    await pool.query(`UPDATE site_audits SET status = 'failed', reason = 'test over', finished_at = NOW() WHERE user_id = $1 AND status IN ('queued','running')`, [OWNER]);
    const s = await site({ '/': page() });
    const first = await queue(s.origin);
    const second = await queue(s.origin, 'auto_first');
    const t1 = await auto.siteAuditTick(opts(), OWNER);
    expect(t1).toMatchObject({ worked: first.id, result: 'finished', busy: false });   // a person's audit goes first
    expect((await row(second.id)).status).toBe('queued');
    // A worker is busy: this tick starts nothing.
    await store.claimSiteAudit(second.id);
    const busy = await auto.siteAuditTick(opts(), OWNER);
    expect(busy).toMatchObject({ busy: true, worked: null });
    await store.failSiteAudit(second.id, 'test over');
  });

  it('saving a client can never fail because of the audit, and SITE_AUDIT_AUTO=off stops the automatic ones', async () => {
    const count = async (b: string) => (await pool.query(`SELECT COUNT(*)::int AS n FROM site_audits WHERE brand_id = $1`, [b])).rows[0].n;
    // Nothing to audit, an unknown client, an unknown owner: each returns quietly.
    await expect(auto.autoAuditBrand(OWNER, 'no-such-client', 'auto_new')).resolves.toBeUndefined();
    await expect(auto.autoAuditBrand('no-such-owner', await brand('x.test', {}, FREE), 'auto_changed')).resolves.toBeUndefined();
    await expect(auto.autoAuditOwnSite(OWNER, 'no-such-site')).resolves.toBeUndefined();
    const b = await brand('auto-new.test');
    process.env.SITE_AUDIT_AUTO = 'off';
    try {
      await auto.autoAuditBrand(OWNER, b, 'auto_new');
      expect(await count(b)).toBe(0);
    } finally { delete process.env.SITE_AUDIT_AUTO; }
    // On: one audit is queued, outside a request nothing else happens (the cron tick starts it).
    await auto.autoAuditBrand(OWNER, b, 'auto_new');
    await auto.autoAuditBrand(OWNER, b, 'auto_changed');
    expect(await count(b)).toBe(1);
    expect((await pool.query(`SELECT status, started_by FROM site_audits WHERE brand_id = $1`, [b])).rows[0]).toEqual({ status: 'queued', started_by: 'auto_new' });
    await pool.query(`UPDATE site_audits SET status = 'failed', reason = 'test over', finished_at = NOW() WHERE brand_id = $1`, [b]);
  });

  it('a failed audit keeps its raw cause and is tried again by itself, with a growing wait, as a new audit', async () => {
    await pool.query(`UPDATE site_audits SET status = 'failed', reason = 'test over', cause = 'guard', finished_at = NOW() WHERE user_id = $1 AND status IN ('queued','running')`, [OWNER]);
    // Every other test audit of this account is older than the retry window, so only this site is looked at.
    await pool.query(`UPDATE site_audits SET created_at = NOW() - INTERVAL '5 days' WHERE user_id = $1`, [OWNER]);
    let up = false;
    const s = await site({}, (req, res) => {
      if (!up) return void req.socket.destroy();                       // hangs up on every name, like a firewall
      if (/\.(txt|xml)$/.test(req.url!)) { res.writeHead(404); return void res.end(); }
      res.writeHead(200, { 'content-type': 'text/html' }); res.end(page());
    });
    const first = await queue(s.origin, 'auto_new');
    // The brand's saved website is the fixture address, so the retry audits the same site.
    expect(await run.processSiteAudit(first.id, opts())).toBe('finished');
    const failed = await row(first.id);
    expect(failed).toMatchObject({ status: 'failed', pages_done: 0 });
    expect(failed.cause).toMatch(/^network:/);
    expect(failed.reason).toContain('closed the connection without answering our checker');
    expect(failed.reason).not.toContain('may be down');
    const audits = async () => (await pool.query(`SELECT id, status, started_by, cause FROM site_audits WHERE brand_id = $1 ORDER BY created_at`, [first.brandId])).rows;

    // Not yet: the first wait is 10 minutes.
    expect(await auto.nextRetryTarget(OWNER)).toBeNull();
    expect((await auto.auditLine(first.target)).retry).toMatchObject({ tries: 1, left: 3 });
    const t0 = await auto.siteAuditTick(opts(), OWNER);
    expect((await audits()).length).toBe(1);
    expect(t0.queued === null || !(await audits()).some(a => a.id === t0.queued)).toBe(true);

    // 11 minutes later the tick tries again: a new audit, the failed one is kept as it was.
    const age = (min: number) => pool.query(`UPDATE site_audits SET finished_at = NOW() - make_interval(mins => $2), created_at = created_at - make_interval(mins => $2) WHERE brand_id = $1`, [first.brandId, min]);
    await age(11);
    const t1 = await auto.siteAuditTick(opts(), OWNER);
    expect(t1.result).toBe('finished');
    let all = await audits();
    expect(all.map(a => [a.status, a.started_by])).toEqual([['failed', 'auto_new'], ['failed', 'auto_retry']]);
    expect(all[0].id).toBe(first.id);
    // The second wait is an hour: 11 minutes is not enough.
    await age(11);
    expect(await auto.nextRetryTarget(OWNER)).toBeNull();
    await age(60);
    await auto.siteAuditTick(opts(), OWNER);
    await age(361);
    await auto.siteAuditTick(opts(), OWNER);
    all = await audits();
    expect(all.map(a => a.started_by)).toEqual(['auto_new', 'auto_retry', 'auto_retry', 'auto_retry']);
    // 1 audit and 3 retries: after that it waits for the monthly re-check.
    await age(2000);
    expect(await auto.nextRetryTarget(OWNER)).toBeNull();
    expect((await auto.auditLine(first.target)).retry).toMatchObject({ tries: 4, nextAt: null });

    // A site that comes back is audited on the next try.
    up = true;
    const back = await queue(s.origin, 'auto_new');
    up = false;
    expect(await run.processSiteAudit(back.id, opts())).toBe('finished');
    up = true;
    await pool.query(`UPDATE site_audits SET finished_at = NOW() - INTERVAL '11 minutes' WHERE brand_id = $1`, [back.brandId]);
    const t2 = await auto.siteAuditTick(opts(), OWNER);
    expect(t2.result).toBe('finished');
    const ok = (await pool.query(`SELECT status, started_by, cause FROM site_audits WHERE brand_id = $1 ORDER BY created_at`, [back.brandId])).rows;
    expect(ok.map(a => [a.status, a.started_by])).toEqual([['failed', 'auto_new'], ['done', 'auto_retry']]);
    expect(ok[1].cause).toBeNull();
  });

  it('a site that refuses the checker (403) is not asked again by itself', async () => {
    await pool.query(`UPDATE site_audits SET created_at = NOW() - INTERVAL '5 days' WHERE user_id = $1`, [OWNER]);
    const s = await site({ '/': 403 });
    const a = await queue(s.origin, 'auto_new');
    expect(await run.processSiteAudit(a.id, opts())).toBe('finished');
    expect(await row(a.id)).toMatchObject({ status: 'failed', cause: 'http:403' });
    await pool.query(`UPDATE site_audits SET finished_at = NOW() - INTERVAL '3 hours' WHERE id = $1`, [a.id]);
    expect(await auto.nextRetryTarget(OWNER)).toBeNull();
    expect(s.hits.filter(h => h === 'GET /').length).toBe(1);
  });

  it('F5: an audit stored before the rule change is served exactly as it was stored', async () => {
    const brandId = await brand('old-rules.test');
    const t = (await store.brandTarget(OWNER, brandId))!;
    const id = (await pool.query(`SELECT gen_random_uuid() AS id`)).rows[0].id as string;
    // A stored audit in the old shape: no rules version, no page classes, a blog post counted as a service page.
    const oldCheck = { id: 'service_city', group: 'onpage', label: 'Service plus city in the title and H1', weight: 3, status: 'error', summary: '80 of 106 service pages do not name a city in the title and the H1.', why: 'w', fix: 'f', pages: [{ url: 'https://old-rules.test/why-retro-installs/', note: 'No city in the title or the H1' }] };
    const summary = { score: 63, counts: { errors: 5, warnings: 12, passed: 17, notMeasured: 3 }, subScores: [], groups: [], checks: [oldCheck], fixFirst: ['service_city'], pagesRead: 2, pageCap: 200, sitemapPages: 2 };
    await pool.query(`INSERT INTO site_audits (id, user_id, brand_id, domain, status, started_by, phase, score, summary, pages_done, pages_total, started_at, finished_at) VALUES ($1, $2, $3, 'old-rules.test', 'done', 'auto_first', 'finished', 63, $4::jsonb, 2, 2, NOW() - INTERVAL '1 day', NOW() - INTERVAL '1 day')`, [id, OWNER, brandId, JSON.stringify(summary)]);
    const oldFacts = { url: 'https://old-rules.test/why-retro-installs/', status: 200, firstAnswerAt: 1898 };
    await pool.query(`INSERT INTO site_audit_pages (audit_id, url, status, score, title, errors, warnings, facts) VALUES ($1, 'https://old-rules.test/why-retro-installs/', 200, 71, 'Why retro installs', 2, 1, $2::jsonb), ($1, 'https://old-rules.test/privacy-policy/', 200, 40, 'Privacy', 0, 0, '{}'::jsonb)`, [id, JSON.stringify(oldFacts)]);
    const before = (await pool.query(`SELECT score, summary::text AS summary, status, reason, cause FROM site_audits WHERE id = $1`, [id])).rows[0];
    const pagesBefore = (await pool.query(`SELECT url, score, errors, warnings, kind, facts::text AS facts FROM site_audit_pages WHERE audit_id = $1 ORDER BY url`, [id])).rows;

    // Everything the app does on a deploy and on a page view: set up the tables, read the audit, read its pages, read the line.
    await store.ensureSiteAuditSchema();
    const a = (await store.getAudit(t, id))!;
    const pages = await store.auditPages(id);
    await store.auditHistory(t);
    await auto.auditLine(t);
    expect(a.score).toBe(63);
    expect(a.summary!.checks).toEqual([oldCheck]);
    expect(a.summary!.rules).toBeUndefined();                    // the screen then says it used the earlier rules
    expect(pages.map(p => [new URL(p.url).pathname, p.score, p.errors, p.kind])).toEqual([['/why-retro-installs/', 71, 2, null], ['/privacy-policy/', 40, 0, null]]);
    // Not one stored value changed.
    expect((await pool.query(`SELECT score, summary::text AS summary, status, reason, cause FROM site_audits WHERE id = $1`, [id])).rows[0]).toEqual(before);
    expect((await pool.query(`SELECT url, score, errors, warnings, kind, facts::text AS facts FROM site_audit_pages WHERE audit_id = $1 ORDER BY url`, [id])).rows).toEqual(pagesBefore);
  });

  it('a client with a site audit: Reports offers "Site health" and the PDF prints the real score and top fixes', async () => {
    const { reportPageData } = await import('@/lib/client-report-data');
    const { buildReportData } = await import('@/lib/report/ai-visibility-data');
    const { renderReportHtml } = await import('@/lib/report/ai-visibility-render');
    const { nestadu } = await import('../scripts/report-fixtures/fixtures');
    const s = await site({
      '/': page({ links: ['/services/furnace-repair', '/about'], canonical: '{ORIGIN}/' }),
      '/services/furnace-repair': page({ links: ['/'], title: 'Furnace Repair in Billings by Platinum HVAC LLC', canonical: '{ORIGIN}/services/furnace-repair', seed: 'svc' }),
      '/about': page({ links: ['/gone'], title: 'About Platinum HVAC LLC of Billings Montana', h1: 'About Platinum HVAC', canonical: '{ORIGIN}/about', seed: 'about' }),
      '/robots.txt': 'User-agent: *\nAllow: /\nSitemap: {ORIGIN}/sitemap.xml\n',
      '/sitemap.xml': '<urlset><url><loc>{ORIGIN}/</loc></url><url><loc>{ORIGIN}/about</loc></url></urlset>',
    });
    const { id, brandId, target } = await queue(s.origin);
    // Before the audit: nothing to offer, and asking for the section prints nothing.
    expect(await store.reportSiteHealth(brandId)).toBeNull();
    const brandRow = { id: brandId, userId: OWNER, name: 'Platinum HVAC LLC', website: s.origin };
    expect((await reportPageData(brandRow, 'owner', 30)).siteHealth).toBeNull();

    expect(await run.processSiteAudit(id, opts())).toBe('finished');
    const audit = (await store.getAudit(target, id))!;
    const health = (await store.reportSiteHealth(brandId))!;
    // The Reports page: the toggle is offered, with the audit's own score.
    const pageData = await reportPageData(brandRow, 'owner', 30);
    expect(pageData.siteHealth).toEqual({ score: audit.score, checkedAt: health.checkedAt });
    // The numbers are the audit's own.
    expect(health.score).toBe(audit.score);
    expect(health.pagesRead).toBe(audit.summary!.pagesRead);
    expect(health.counts).toEqual({ errors: audit.summary!.counts.errors, warnings: audit.summary!.counts.warnings, passed: audit.summary!.counts.passed });
    expect(health.previousScore).toBeNull();
    const top = audit.summary!.fixFirst.slice(0, 5).map(cid => audit.summary!.checks.find(c => c.id === cid)!);
    expect(top.length).toBeGreaterThan(0);
    expect(health.fixes.map(f => f.title)).toEqual(top.map(c => c.summary));
    expect(top.every(c => c.status === 'error' || c.status === 'warning')).toBe(true);

    // The PDF, with the section switched on.
    const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const html = renderReportHtml(buildReportData(nestadu(), { sections: ['score', 'site'], siteHealth: health }));
    const sec = html.slice(html.indexOf('data-sec="site"'), html.indexOf('data-sec="plan"'));
    expect(html).toContain('data-sec="site"');
    expect(sec).toContain(`${audit.score} of 100`);
    expect(sec).toContain(`${health.counts.errors} error`);
    for (const c of top) {
      const title = esc(c.summary);
      expect(sec.includes(title) || sec.includes(c.summary), c.summary).toBe(true);
    }
    // Switched off (or the old default PDF): not printed.
    expect(renderReportHtml(buildReportData(nestadu(), { sections: ['score'], siteHealth: health }))).not.toContain('data-sec="site"');
    expect(renderReportHtml(buildReportData(nestadu(), { siteHealth: health }))).not.toContain('data-sec="site"');
  });

  it('the line: says where a site stands, from real rows only', async () => {
    const mine = await brand('line-a.test');
    const t = (await store.brandTarget(OWNER, mine))!;
    const base = await auto.auditLine(t);
    expect(base.auto).toBe('on');
    expect(base.queued).toBe(false);
    expect(typeof base.ahead).toBe('number');
    // One more audit waiting anywhere puts one more site ahead of a never-audited one.
    const other = await brand('line-b.test');
    const waiting = (await store.enqueueSiteAudit((await store.brandTarget(OWNER, other))!, 'auto_first')).audit.id;
    expect((await auto.auditLine(t)).ahead).toBe((base.ahead as number) + 1);
    // Queued by a new website: it goes before the ones the schedule queued.
    const id = (await store.enqueueSiteAudit(t, 'auto_new')).audit.id;
    const q = await auto.auditLine(t);
    expect(q.queued).toBe(true);
    const behind = await auto.auditLine((await store.brandTarget(OWNER, other))!);
    expect(behind.queued).toBe(true);
    expect(behind.ahead as number).toBeGreaterThan(q.ahead as number);
    // A free account gets no automatic audit, and the line says so.
    const free = await brand('line-free.test', {}, FREE);
    expect(await auto.auditLine((await store.brandTarget(FREE, free))!)).toMatchObject({ auto: 'no_plan', ahead: null });
    process.env.SITE_AUDIT_AUTO = 'off';
    const off = await brand('line-off.test');
    try { expect((await auto.auditLine((await store.brandTarget(OWNER, off))!)).auto).toBe('off'); }
    finally { delete process.env.SITE_AUDIT_AUTO; }
    // This test's own rows only, so the next test starts from a clean line.
    await pool.query(`DELETE FROM site_audits WHERE id = ANY($1)`, [[id, waiting]]);
    await pool.query(`DELETE FROM brands WHERE id = ANY($1)`, [[mine, other, free, off]]);
  });

  it('the worker tick runs behind the cron lock and never overlaps', async () => {
    const { acquireCronLock } = await import('@/lib/cron-lock');
    const held = await acquireCronLock('site_audits', 4);
    expect(held).toBeTruthy();
    try { expect(await auto.runSiteAuditCronJob({ ...opts(), budgetMs: 1000 })).toBeNull(); }
    finally { await held!.release(); }
  });

  it('first audits and monthly re-checks: one site at a time, live accounts only, not again inside the interval', async () => {
    await pool.query(`UPDATE site_audits SET status = 'failed', reason = 'test over', finished_at = NOW() WHERE user_id = $1 AND status IN ('queued','running')`, [OWNER]);
    // Every client of this suite so far has an audit from today: none is due.
    const dueNow = () => auto.nextDueTarget(OWNER);
    const never = await brand('never-audited.test');
    const left = await brand('left-account.test', {}, FREE);
    const d1 = await dueNow();
    expect(d1).toMatchObject({ startedBy: 'auto_first', target: { brandId: never, domain: 'never-audited.test' } });
    const q = await store.enqueueSiteAudit(d1!.target, d1!.startedBy);
    expect((await dueNow())).toBeNull();                    // waiting: not queued twice
    await store.failSiteAudit(q.audit.id, 'test over');
    expect((await dueNow())).toBeNull();                    // done today: not again inside the interval
    await pool.query(`UPDATE site_audits SET finished_at = NOW() - INTERVAL '31 days', created_at = NOW() - INTERVAL '31 days' WHERE id = $1`, [q.audit.id]);
    expect(await dueNow()).toMatchObject({ startedBy: 'auto_monthly', target: { brandId: never } });
    // The account on the free plan is never picked.
    expect((await pool.query(`SELECT 1 FROM site_audits WHERE brand_id = $1`, [left])).rows.length).toBe(0);
    expect(await auto.nextDueTarget(FREE)).toBeNull();
    await pool.query(`UPDATE site_audits SET finished_at = NOW(), created_at = NOW() WHERE id = $1`, [q.audit.id]);
  });

  it('deleting a client removes its audits and their pages; nothing else is touched', async () => {
    const s = await site({ '/': page() });
    const a = await queue(s.origin);
    const b = await queue(s.origin);
    await run.processSiteAudit(a.id, opts());
    await run.processSiteAudit(b.id, opts());
    await pool.query(`DELETE FROM brands WHERE id = $1`, [a.brandId]);
    expect(await row(a.id)).toBeUndefined();
    expect((await pool.query(`SELECT 1 FROM site_audit_pages WHERE audit_id = $1`, [a.id])).rows.length).toBe(0);
    expect((await row(b.id)).status).toBe('done');
    // One client cannot read another client's audit.
    expect(await store.getAudit(a.target, b.id)).toBeNull();
    expect(await store.getAudit({ ...b.target, userId: FREE }, b.id)).toBeNull();
  });
});
