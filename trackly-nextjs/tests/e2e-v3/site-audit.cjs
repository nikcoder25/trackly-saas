/**
 * Audits > Site audit (v3) at 1440x900, 1024 and 390: the empty, running,
 * failed, partial and results states, the page report, past audits, an own
 * website, and the old addresses.
 *
 * Setup as run.cjs (seeded local database, production build on :3000 started
 * with LIVESOV_CRAWL_GUARD=fail), then the site audit seed:
 *   DATABASE_URL=... npx tsx tests/e2e-v3/seed-site-audit.ts
 *   DATABASE_URL=... NODE_PATH=$(npm root -g) node tests/e2e-v3/site-audit.cjs
 *
 * SAFETY: no real website is read. The seed audits ran against a fixture
 * site on 127.0.0.1. The one press of "Run site audit" here goes to a server
 * whose crawler is switched off (the crawl guard), so that audit ends as
 * "failed" with the guard's reason, which is also how the failed state is
 * tested. Every number on the page is compared with the saved audit row.
 * The rows this suite adds (a running row, a failed row, one fix) are its
 * own and are removed at the end. No other API write is sent.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots).
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { Client } = require('pg');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 1024, height: 800 }, { width: 390, height: 844 }];
const OWNER = 'seed_owner_1';
const A = 'seed_brand_1'; // Cool Breeze HVAC: two finished audits
const B = 'seed_brand_2'; // Aspen Plumbing Co: no audit
const OWN_SITE = 'seed_site_old'; // oldagency-site.com, one of the owner's own websites
const RUNNING_ID = '00000000-0000-4000-8000-00000005a001';
const FAILED_ID = '00000000-0000-4000-8000-00000005a002';

const failures = [];
let passes = 0;
async function check(name, fn) {
  try { await fn(); passes++; console.log('  ok  ', name); } catch (e) { failures.push(`${name}: ${e.message.split('\n')[0]}`); console.log('  FAIL', name, e.message.split('\n')[0]); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
const plural = (n, w) => `${n} ${n === 1 ? w : w + 's'}`;

function measure() {
  const vw = document.documentElement.clientWidth;
  const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  const bad = [];
  const inScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === 'auto' || o === 'scroll' || o === 'hidden') return p.getBoundingClientRect().right <= vw + 1;
    }
    return false;
  };
  for (const el of document.querySelectorAll('.v3-main *')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.right <= vw + 1) continue;
    if (el.closest('[aria-hidden="true"], [role="dialog"], .v3-sr')) continue;
    if (inScroller(el)) continue;
    bad.push(`${el.tagName.toLowerCase()}.${String(el.className.baseVal ?? el.className ?? '').slice(0, 40)} right=${Math.round(r.right)}`);
  }
  return { vw, sw, bad: bad.slice(0, 5) };
}
async function noOverflow(page) {
  const m = await page.evaluate(measure);
  expect(m.sw <= m.vw + 1 && !m.bad.length, `overflow sw=${m.sw} vw=${m.vw} ${m.bad.join(' | ')}`);
}
async function clean(page) {
  const text = await page.locator('.v3-main').innerText();
  expect(!/[\u2014\u2013]/.test(text), 'em dash in UI copy');
  expect(!/\[[^\]]{2,30}\]/.test(text), `a mock-up placeholder is on the page: ${(text.match(/\[[^\]]{2,30}\]/) || [])[0]}`);
  expect(!/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/.test(text), 'numeric date in UI');
  expect(!/undefined|NaN|null/.test(text), `raw value in UI: ${(text.match(/.{20}(undefined|NaN|null).{20}/) || [])[0]}`);
  return text;
}

/* Only the site audit API may be written to, and only when a test says so. */
const writes = [];
let allowWrite = null;
let storageState = null;
let ctxCount = 0;
async function open(browser, vp, url, opts = {}) {
  ctxCount++;
  const ctx = await browser.newContext({ viewport: vp, reducedMotion: 'reduce', storageState: storageState || undefined, extraHTTPHeaders: { 'x-real-ip': `10.203.0.${ctxCount}` } });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: opts.ui || 'v3', url: BASE }]);
  const page = await ctx.newPage();
  await page.route(/\/api\//, async (route, req) => {
    const u = req.url();
    if (req.method() === 'GET' || /\/api\/auth\//.test(u)) return route.continue();
    writes.push(`${req.method()} ${u.replace(BASE, '')}`);
    if (allowWrite && allowWrite.test(u)) { allowWrite = null; return route.continue(); }
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
  if (!storageState) {
    const r = await page.request.post(BASE + '/api/auth/login', { data: { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error('login failed ' + r.status());
    storageState = await ctx.storageState();
  }
  if (url) await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  return { ctx, page };
}
const root = (state, extra = '') => `[data-testid="site-audit"][data-state="${state}"]${extra}`;
async function shot(page, name) { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name), fullPage: true }); }
const DATE = '(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \\d{1,2}(, \\d{4})?';

async function main() {
  const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/livesov' });
  await db.connect();
  const tidy = async () => {
    await db.query(`DELETE FROM site_audits WHERE id = ANY($1) OR (user_id = $2 AND started_by = 'manual' AND status = 'failed')`, [[RUNNING_ID, FAILED_ID], OWNER]);
    await db.query(`DELETE FROM site_audits WHERE user_id = $1 AND (brand_id = $2 OR site_id IS NOT NULL)`, [OWNER, B]);
    await db.query(`DELETE FROM recommendations WHERE brand_id = ANY($1) AND type = 'site_audit'`, [[A, B]]);
    await db.query(`UPDATE site_audits SET status = 'done', reason = NULL WHERE user_id = $1 AND brand_id = $2 AND status = 'partial'`, [OWNER, A]);
  };
  await tidy();
  const saved = (await db.query(`SELECT id, score, summary, pages_done, finished_at FROM site_audits WHERE user_id = $1 AND brand_id = $2 AND status = 'done' ORDER BY finished_at DESC`, [OWNER, A])).rows;
  if (saved.length !== 2) throw new Error(`run tests/e2e-v3/seed-site-audit.ts first (found ${saved.length} audits)`);
  const [now, old] = saved;
  const sum = now.summary;
  const FAIL_REASON = 'aspenplumbing.com closed the connection without answering our checker (LivesovBot). The site can still be up for visitors: a firewall may drop bots it does not know. Ask the site\'s host or firewall to allow LivesovBot, then run the audit again.';
  // Worst first: most errors, then most warnings, then the lowest page score. Legal pages last.
  const pagesDb = (await db.query(`SELECT id, url, score, errors, warnings, kind FROM site_audit_pages WHERE audit_id = $1`, [now.id])).rows
    .sort((a, b) => (a.kind === 'legal') - (b.kind === 'legal') || b.errors - a.errors || b.warnings - a.warnings || (a.score ?? 101) - (b.score ?? 101) || a.url.localeCompare(b.url));
  const listings = (await db.query(`SELECT score FROM nap_audits WHERE brand_id = $1 AND user_id = $2 AND score IS NOT NULL ORDER BY COALESCE(last_run_at, created_at) DESC LIMIT 1`, [A, OWNER])).rows[0];
  const before = (await db.query(`SELECT (SELECT COUNT(*)::int FROM site_audits) a, (SELECT COUNT(*)::int FROM site_audit_pages) p, (SELECT COUNT(*)::int FROM recommendations) r`)).rows[0];

  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

  for (const vp of VIEWPORTS) {
    const w = vp.width;
    const tag = `[${w}]`;
    console.log(`\n== ${w}x${vp.height}`);

    /* ───────── results ───────── */
    let { ctx, page } = await open(browser, vp, `/dashboard/audits?brand=${A}`);
    await page.waitForSelector(root('results', `[data-brand="${A}"]`), { timeout: 30000 });
    await page.waitForTimeout(400);

    await check(`${tag} results: Site audit is the first of four tabs and is the open one`, async () => {
      const labels = (await page.locator('.v3-tabs-wrap a').allInnerTexts()).map(s => s.trim());
      expect(JSON.stringify(labels) === JSON.stringify(['Site audit', 'Page check', 'By city', 'Listings']), `tabs ${labels}`);
      const on = norm(await page.locator('.v3-tabs-wrap a[aria-current="page"], .v3-tabs-wrap a.on, .v3-tabs-wrap a.active').first().innerText().catch(() => ''));
      expect(on === 'Site audit', `open tab "${on}"`);
      expect(norm(await page.locator('.v3-main h1').first().innerText()) === 'Audits', 'h1');
      expect(norm(await page.locator('[data-testid="client-chip"]').innerText()).includes('Cool Breeze HVAC'), 'client chip');
      expect(norm(await page.locator('.av3-sub').innerText()) === 'A full SEO and AI check of this client’s whole website, with a clear list of what to fix.', 'lede');
    });
    await check(`${tag} results: one primary button, with the real cost next to it`, async () => {
      expect(await page.locator('.v3-main .v3-btn-primary:visible').count() === 1, 'primary count');
      expect(norm(await page.locator('[data-testid="run-site-audit"]').innerText()) === 'Run site audit', 'button label');
      expect(norm(await page.locator('[data-testid="run-cost"]').innerText()) === 'Checks up to 200 pages. Uses no AI credits.', 'cost line');
    });
    await check(`${tag} results: site health ring and line are the saved audit's`, async () => {
      const ring = await page.locator('[data-testid="site-health"] svg.av3-ring').getAttribute('aria-label');
      expect(ring === `Site health: ${now.score} of 100`, `ring "${ring}"`);
      const line = norm(await page.locator('[data-testid="health-line"]').innerText());
      const up = now.score - old.score;
      expect(new RegExp(`^${plural(sum.pagesRead, 'page')} checked on ${DATE}\\. ${up > 0 ? 'Up' : 'Down'} ${plural(Math.abs(up), 'point')} since the last audit\\.$`).test(line), `line "${line}"`);
      expect(norm(await page.locator('.sa3-domain').innerText()) === 'coolbreezehvac.com', 'domain');
    });
    await check(`${tag} results: Errors, Warnings and Passed match the saved checks`, async () => {
      for (const [k, n, t] of [['errors', sum.counts.errors, 'Hurt rankings now'], ['warnings', sum.counts.warnings, 'Worth fixing soon'], ['passed', sum.counts.passed, 'Nothing to do']]) {
        const text = norm(await page.locator(`[data-testid="count-${k}"]`).innerText());
        expect(text.includes(String(n)) && text.includes(t), `${k}: "${text}"`);
      }
      const byStatus = s => sum.checks.filter(c => c.status === s).length;
      expect(byStatus('error') === sum.counts.errors && byStatus('warning') === sum.counts.warnings && byStatus('pass') === sum.counts.passed, 'saved counts disagree with saved checks');
    });
    await check(`${tag} results: four sub-scores plus the Listings score`, async () => {
      const names = (await page.locator('[data-testid="sub-scores"] .av3-hl-name').allInnerTexts()).map(norm);
      expect(JSON.stringify(names) === JSON.stringify(['Technical SEO', 'On-page', 'Local SEO', 'AI readiness', 'Listings']), `names ${names}`);
      for (const s of sum.subScores) {
        const label = await page.locator(`[data-testid="sub-scores"] svg[aria-label^="${s.label}:"]`).getAttribute('aria-label');
        expect(label === (s.score == null ? `${s.label}: no score` : `${s.label}: ${s.score} of 100`), `${s.label}: "${label}"`);
      }
      const l = norm(await page.locator('[data-testid="sub-listings"]').innerText());
      expect(listings ? new RegExp(`${Math.round(listings.score)} of 100, checked ${DATE}`).test(l) : /No listings check yet/.test(l), `listings "${l}"`);
    });
    await check(`${tag} results: Fix these first is sorted like the saved audit, five rows, then all`, async () => {
      const ids = async () => (await page.locator('[data-testid="fix-first"] li.sa3-issue').evaluateAll(els => els.map(e => e.getAttribute('data-testid').replace('issue-', ''))));
      expect(JSON.stringify(await ids()) === JSON.stringify(sum.fixFirst.slice(0, 5)), `first five ${await ids()}`);
      const more = page.locator('[data-testid="all-issues"]');
      expect(norm(await more.innerText()) === `See all ${sum.fixFirst.length} issues`, 'see all label');
      await more.click();
      expect(JSON.stringify(await ids()) === JSON.stringify(sum.fixFirst), 'all issues order');
      const head = norm(await page.locator('[data-testid="fix-first"] .av3-list-head').innerText());
      expect(head.includes('Fix these first') && head.includes('Sorted by how much each one helps. Ties to Fixes to make.'), `head "${head}"`);
      const first = sum.checks.find(c => c.id === sum.fixFirst[0]);
      const row = norm(await page.locator(`[data-testid="issue-${first.id}"]`).innerText());
      expect(row.includes(first.summary) && row.includes(first.why), `first row "${row}"`);
    });
    await check(`${tag} results: See pages lists the affected pages with how to fix`, async () => {
      const c = sum.fixFirst.map(id => sum.checks.find(x => x.id === id)).find(x => x.pages.length > 0);
      const row = page.locator(`[data-testid="issue-${c.id}"]`);
      expect(norm(await row.locator('.sa3-issue-n').innerText()) === plural(c.pages.length, 'page'), 'page count');
      await row.locator('button', { hasText: 'See pages' }).click();
      const d = norm(await page.locator(`[data-testid="issue-${c.id}"] [data-testid="check-detail-${c.id}"]`).innerText());
      expect(d.includes('How to fix: ' + c.fix), `fix line: ${d}`);
      expect(await page.locator(`[data-testid="issue-${c.id}"] .sa3-affected li`).count() === Math.min(10, c.pages.length), 'affected rows');
      await noOverflow(page);
      await row.locator('button', { hasText: 'Hide' }).click();
    });
    await check(`${tag} results: 8 groups, 37 checks, each with its saved status`, async () => {
      expect(await page.locator('[data-testid="groups"] .sa3-group').count() === 8, 'groups');
      const titles = (await page.locator('[data-testid="groups"] .sa3-group-t').allInnerTexts()).map(norm);
      expect(JSON.stringify(titles) === JSON.stringify(['Crawl and indexing', 'On-page', 'Links', 'Speed and mobile', 'Schema', 'Local SEO', 'Images', 'AI readiness']), `titles ${titles}`);
      const shown = await page.locator('[data-testid="groups"] .sa3-check').evaluateAll(els => els.map(e => [e.getAttribute('data-testid').replace('check-', ''), e.getAttribute('data-status')]));
      expect(shown.length === 37, `checks ${shown.length}`);
      for (const [id, st] of shown) expect(sum.checks.find(c => c.id === id).status === st, `${id} shows ${st}`);
      const head = norm(await page.locator('.sa3-groups-wrap > div').first().innerText());
      expect(head.includes('What the audit checks') && head.includes('8 groups. Each check shows pass, warning or error, the pages it affects and how to fix it.'), 'groups head');
    });
    await check(`${tag} results: Core Web Vitals say "Not measured" (no PageSpeed key), never a number`, async () => {
      const b = page.locator('[data-testid="check-cwv"]');
      expect(norm(await b.innerText()).endsWith('Not measured'), 'pill');
      expect(norm(await page.locator('[data-testid="why-cwv"]').innerText()) === 'The speed check is not set up. It needs a Google PageSpeed key (PAGESPEED_API_KEY) on the server.', 'the reason beside the row');
      await b.click();
      const d = norm(await page.locator('[data-testid="check-detail-cwv"]').innerText());
      expect(/^Not measured: the speed check is not set up\./.test(d) && !/\d+(\.\d+)? ?(s|ms)\b/.test(d), `detail "${d}"`);
      await b.click();
    });
    await check(`${tag} results: every "Not measured" row says why, beside the row`, async () => {
      const rows = page.locator('[data-testid="groups"] [data-status="not_measured"]');
      const n = await rows.count();
      expect(n > 0, 'no row to check');
      for (let i = 0; i < n; i++) {
        const id = (await rows.nth(i).getAttribute('data-testid')).replace('check-', '');
        const why = norm(await rows.nth(i).locator(`[data-testid="why-${id}"]`).innerText());
        expect(why.length > 20 && !/^not measured/i.test(why), `${id}: "${why}"`);
      }
      // A measured row carries no reason line.
      expect(await page.locator('[data-testid="groups"] [data-status="pass"] .sa3-check-why').count() === 0, 'a reason on a passed row');
      await noOverflow(page);
    });
    await check(`${tag} results: Pages are listed worst first, with search`, async () => {
      const rows = page.locator('[data-testid="page-rows"] li');
      expect(await rows.count() === pagesDb.length, `rows ${await rows.count()} of ${pagesDb.length}`);
      const urls = (await page.locator('[data-testid="page-rows"] .sa3-purl').evaluateAll(els => els.map(e => e.getAttribute('title'))));
      expect(JSON.stringify(urls) === JSON.stringify(pagesDb.map(p => p.url)), 'order differs from worst first');
      const first = norm(await rows.first().innerText());
      const p0 = pagesDb[0];
      expect(first.includes(`${p0.score} of 100`) && first.includes(`${plural(p0.errors, 'error')}, ${plural(p0.warnings, 'warning')}`) && first.includes('Open page report'), `first row "${first}"`);
      await page.locator('[data-testid="page-search"]').fill('/blog');
      const want = pagesDb.filter(p => p.url.includes('/blog')).length;
      expect(await rows.count() === want && want > 0, `search rows ${await rows.count()} of ${want}`);
      await page.locator('[data-testid="page-search"]').fill('zzz-no-such-page');
      expect(/No page matches/.test(await page.locator('[data-testid="pages"]').innerText()), 'no match note');
      await page.locator('[data-testid="page-search"]').fill('');
      expect(norm(await page.locator('[data-testid="pages"] .v3-card-sub').innerText()) === 'Worst pages first: most errors, then most warnings. Privacy and terms pages are last. Open a page for its full report.', 'pages note');
      expect(!/kept as it is|today.s Page check/i.test(await page.locator('.v3-main').innerText()), 'mock-up wording on the page');
      // The first row has the most errors, and no row with fewer errors comes before one with more.
      expect(pagesDb.every((p, i) => i === 0 || pagesDb[i - 1].kind === 'legal' === (p.kind === 'legal') ? i === 0 || pagesDb[i - 1].errors >= p.errors || p.kind === 'legal' : true), 'errors order');
      // Each row says what kind of page it is, from the stored class.
      const kinds = await page.locator('[data-testid="page-rows"] li').evaluateAll(els => els.map(e => [e.querySelector('.sa3-purl').getAttribute('title'), e.querySelector('[data-testid="page-kind"]')?.textContent || '']));
      const label = { home: 'Home', service: 'Service', location: 'Location', blog: 'Blog', legal: 'Legal', other: 'Other' };
      for (const [url, text] of kinds) { const k = pagesDb.find(p => p.url === url).kind; expect(text === label[k], `${url}: "${text}" for ${k}`); }
      const kindOf = path => pagesDb.find(p => new URL(p.url).pathname === path)?.kind;
      expect(kindOf('/') === 'home' && kindOf('/services/ac-repair-denver') === 'service' && kindOf('/blog/when-to-replace-a-furnace') === 'blog' && kindOf('/about') === 'other', `classes ${JSON.stringify(pagesDb.map(p => [new URL(p.url).pathname, p.kind]))}`);
      expect(await page.locator('[data-testid="audit-old-rules"]').count() === 0, 'old rules note on a new audit');
    });
    await check(`${tag} results: Past audits lists both audits with the score over time`, async () => {
      const box = page.locator('[data-testid="past-audits"]');
      expect(await box.locator('.av3-row').count() === 2, 'rows');
      const t = norm(await box.innerText());
      expect(t.includes(`${now.score} of 100`) && t.includes(`${old.score} of 100`), `scores: ${t}`);
      expect(t.includes('Each audit is saved, so the client can see the site health score go up. The score and top fixes also go into the client report PDF.'), 'copy');
      expect(t.includes('A re-check runs by itself every 30 days.'), 'auto note');
      const label = await box.locator('[data-testid="score-line"]').getAttribute('aria-label');
      expect(new RegExp(`^Site health score over time: ${old.score} on ${DATE}, ${now.score} on ${DATE}$`).test(label), `line "${label}"`);
    });
    await check(`${tag} results: no overflow, no em dash, no placeholder`, async () => { await noOverflow(page); await clean(page); });
    await shot(page, `site-audit-results-${w}.png`);

    await check(`${tag} results: nothing is added to Fixes to make until the button is pressed, then exactly one`, async () => {
      const count = async () => (await db.query(`SELECT COUNT(*)::int n FROM recommendations WHERE brand_id = $1 AND type = 'site_audit'`, [A])).rows[0].n;
      expect(await count() === 0, `fixes before: ${await count()}`);
      const id = sum.fixFirst[0];
      allowWrite = /\/api\/site-audits\/[^/]+\/fixes$/;
      await page.locator(`[data-testid="add-fix-${id}"]`).click();
      await page.locator(`[data-testid="issue-${id}"] a`, { hasText: 'In Fixes to make' }).waitFor({ timeout: 10000 });
      expect(await count() === 1, `fixes after: ${await count()}`);
      const row = (await db.query(`SELECT prompt, status, title, payload FROM recommendations WHERE brand_id = $1 AND type = 'site_audit'`, [A])).rows[0];
      expect(row.prompt === id && row.status === 'open' && row.title === sum.checks.find(c => c.id === id).summary && row.payload.auditId === now.id, `row ${JSON.stringify(row).slice(0, 200)}`);
      // A reload still shows it as added, and no second row can be made.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector(root('results'), { timeout: 30000 });
      await page.locator(`[data-testid="issue-${id}"] a`, { hasText: 'In Fixes to make' }).waitFor({ timeout: 10000 });
      expect(await page.locator(`[data-testid="add-fix-${id}"]`).count() === 0, 'button still there');
      await db.query(`DELETE FROM recommendations WHERE brand_id = $1 AND type = 'site_audit'`, [A]);
    });

    await check(`${tag} page report: opens from the list, with the site audit findings and the Page check report`, async () => {
      const worst = pagesDb[0];
      await page.locator('[data-testid="page-rows"] li').first().locator('a', { hasText: 'Open page report' }).click();
      await page.waitForURL(new RegExp(`/dashboard/audits/site/${now.id}/${worst.id}`), { timeout: 15000 });
      await page.waitForSelector('[data-testid="page-issues"]', { timeout: 30000 });
      expect(norm(await page.locator('.v3-main h1').first().innerText()) === 'Page report', 'h1');
      const ring = await page.locator('svg.av3-ring').first().getAttribute('aria-label');
      expect(ring === `Page score: ${worst.score} of 100`, `ring "${ring}"`);
      expect(await page.locator('[data-testid="page-issues"] li').count() === Number(worst.errors) + Number(worst.warnings), 'issue rows');
      const t = await page.locator('.v3-main').innerText();
      expect(/What to fix/.test(t) && /Scores by area/.test(t) && /same scoring as the Page check tab/.test(t), 'page check report missing');
      const on = norm(await page.locator('.v3-tabs-wrap a[aria-current="page"], .v3-tabs-wrap a.on, .v3-tabs-wrap a.active').first().innerText().catch(() => ''));
      expect(on === 'Site audit', `open tab "${on}"`);
      await noOverflow(page); await clean(page);
      await shot(page, `site-audit-page-${w}.png`);
    });
    await check(`${tag} past audit: opens read only, with its own numbers`, async () => {
      await page.goto(`${BASE}/dashboard/audits/site/${old.id}?brand=${A}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(`[data-testid="audit-results"][data-audit="${old.id}"]`, { timeout: 30000 });
      expect(await page.locator('[data-testid="site-health"] svg.av3-ring').getAttribute('aria-label') === `Site health: ${old.score} of 100`, 'ring');
      expect(await page.locator('[data-testid="run-site-audit"]').count() === 0, 'Run button on a past audit');
      // Stored before the rule change: its numbers are shown as stored, with a note, and no page class is made up for it.
      expect(norm(await page.locator('[data-testid="audit-old-rules"]').innerText()) === 'This audit used the earlier rules. Its score and results are kept as they were. The next audit uses the current rules. To check the site again now, press Run site audit on the Site audit tab.', 'old rules note');
      expect(await page.locator('[data-testid="page-kind"]').count() === 0, 'a page class on an audit that has none stored');
      expect(await page.locator('[data-testid="past-audits"]').count() === 0, 'past list on a past audit');
      expect(!/since the last audit/.test(await page.locator('[data-testid="health-line"]').innerText()), 'a change line on a past audit');
      await noOverflow(page); await clean(page);
    });
    await check(`${tag} another client cannot open this audit or its pages`, async () => {
      for (const u of [`/api/site-audits/${now.id}?brandId=${B}`, `/api/site-audits/${now.id}/pages/${pagesDb[0].id}?brandId=${B}`, `/api/site-audits/${now.id}?siteId=${OWN_SITE}`]) {
        const r = await page.request.get(BASE + u);
        expect(r.status() === 404, `${u} -> ${r.status()}`);
      }
      await page.goto(`${BASE}/dashboard/audits/site/${now.id}?brand=${B}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(`[data-testid="site-audit"][data-brand="${B}"][data-ready="yes"]`, { timeout: 30000 });
      await page.waitForTimeout(600);
      const t = await page.locator('.v3-main').innerText();
      expect(/not one of this website’s/.test(t) && !/coolbreezehvac/i.test(t) && await page.locator('[data-testid="audit-results"]').count() === 0, 'another client\'s audit is shown');
    });
    await check(`${tag} partial: the notice says what was checked`, async () => {
      await db.query(`UPDATE site_audits SET status = 'partial', reason = 'This site has more than 200 pages. The first 200 were checked.' WHERE id = $1`, [now.id]);
      await page.goto(`${BASE}/dashboard/audits?brand=${A}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="audit-partial"]', { timeout: 30000 });
      expect(norm(await page.locator('[data-testid="audit-partial"]').innerText()) === 'Part of the site was checked. This site has more than 200 pages. The first 200 were checked. The score covers what was read.', 'notice');
      expect(/part of the site/.test(await page.locator('[data-testid="past-audits"]').innerText()), 'past row');
      await noOverflow(page);
      await db.query(`UPDATE site_audits SET status = 'done', reason = NULL WHERE id = $1`, [now.id]);
    });
    await ctx.close();

    /* ───────── empty ───────── */
    ({ ctx, page } = await open(browser, vp, `/dashboard/audits?brand=${B}`));
    await check(`${tag} empty: an honest empty state, with the run button and no numbers`, async () => {
      await page.waitForSelector(root('empty', `[data-brand="${B}"]`), { timeout: 30000 });
      const t = norm(await page.locator('[data-testid="audit-empty"]').innerText());
      expect(/^No site audit yet for this client\. The first audit starts by itself\. It sets the starting score\./.test(t), `empty "${t}"`);
      // The line: a real count from the queue, never a made-up wait.
      const line = norm(await page.locator('[data-testid="audit-line"]').innerText());
      const api = await page.evaluate(async b => (await fetch(`/api/site-audits?brandId=${b}`)).json(), B);
      expect(api.line && api.line.auto === 'on' && typeof api.line.ahead === 'number', `line from the API ${JSON.stringify(api.line)}`);
      expect(api.line.ahead === 0 ? /next in line/.test(line) : new RegExp(`^${api.line.ahead.toLocaleString()} websites? (is|are) ahead`).test(line), `line "${line}" for ${api.line.ahead} ahead`);
      expect(/200 public pages of aspenplumbing\.com, uses no AI credits/.test(t), `cost line "${t}"`);
      // The page is not blank: the 8 groups and every check, with no score anywhere.
      const cat = page.locator('[data-testid="catalog"]');
      expect(await cat.locator('.sa3-group').count() === 8, 'eight groups');
      expect(await cat.locator('.sa3-check').count() === 37, `37 checks, got ${await cat.locator('.sa3-check').count()}`);
      const ct = norm(await cat.innerText());
      expect(/37 checks in 8 groups/.test(ct) && /Crawl and indexing/.test(ct) && /AI readiness/.test(ct), 'catalog wording');
      expect(!/\d+ of 100|\bPass\b|\bWarning\b|\bError\b/.test(ct), `a score or a result with no audit: ${(ct.match(/.{0,20}(\d+ of 100|Pass|Warning|Error).{0,20}/) || [''])[0]}`);
      await cat.locator('.sa3-check').first().click();
      expect(await cat.locator('.sa3-detail').count() === 1, 'a check opens its plain reason');
      await cat.locator('.sa3-check').first().click();
      expect(await page.locator('.v3-main svg.av3-ring').count() === 0, 'a ring with no audit');
      expect(await page.locator('[data-testid="past-audits"], [data-testid="audit-results"]').count() === 0, 'results with no audit');
      expect(await page.locator('.v3-main .v3-btn-primary:visible').count() === 1 && await page.locator('[data-testid="run-site-audit"]').isEnabled(), 'run button');
      expect(!/coolbreeze/i.test(await page.locator('.v3-main').innerText()), 'another client on the page');
      await noOverflow(page); await clean(page);
      await shot(page, `site-audit-empty-${w}.png`);
    });

    /* ───────── running ───────── */
    await check(`${tag} running: progress is shown, the button waits, and a reload changes nothing`, async () => {
      await db.query(
        `INSERT INTO site_audits (id, user_id, brand_id, domain, status, started_by, phase, pages_done, pages_total, started_at, heartbeat_at)
         VALUES ($1, $2, $3, 'aspenplumbing.com', 'running', 'auto_new', 'reading', 14, 40, NOW(), NOW())`, [RUNNING_ID, OWNER, B]);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector(root('running', `[data-brand="${B}"]`), { timeout: 30000 });
      const card = page.locator('[data-testid="audit-running"]');
      const t = norm(await card.innerText());
      expect(t.includes('Site audit is running') && t.includes('aspenplumbing.com. Started by itself when the website was added.'), `card "${t}"`);
      expect(norm(await page.locator('[data-testid="audit-progress"]').innerText()) === 'Reading the pages. 14 pages read of about 40 found so far.', 'progress line');
      expect(t.includes('You can leave or reload this page. The audit keeps running and the results show here when it is done.'), 'leave note');
      const bar = Number(await card.locator('[role="progressbar"]').getAttribute('aria-valuenow'));
      expect(bar > 0 && bar < 100, `bar ${bar}`);
      const btn = page.locator('[data-testid="run-site-audit"]');
      expect(await btn.isDisabled() && norm(await btn.innerText()) === 'Audit running…', 'button while running');
      await noOverflow(page); await clean(page);
      await shot(page, `site-audit-running-${w}.png`);
      // Reload: the same audit, still running.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector(root('running'), { timeout: 30000 });
      expect(norm(await page.locator('[data-testid="audit-progress"]').innerText()).includes('14 pages read'), 'progress after reload');
    });
    await check(`${tag} running: the page follows the audit by itself, then shows the end state`, async () => {
      await db.query(`UPDATE site_audits SET pages_done = 31, pages_total = 44, heartbeat_at = NOW() WHERE id = $1`, [RUNNING_ID]);
      await page.waitForFunction(() => /31 pages read of about 44/.test(document.querySelector('[data-testid="audit-progress"]')?.textContent || ''), null, { timeout: 15000 });
      await db.query(`UPDATE site_audits SET phase = 'scoring', heartbeat_at = NOW() WHERE id = $1`, [RUNNING_ID]);
      await page.waitForFunction(() => /Working out the score/.test(document.querySelector('[data-testid="audit-progress"]')?.textContent || ''), null, { timeout: 15000 });
      // The audit ends as failed (the site went down): the page shows it without a reload.
      await db.query(`UPDATE site_audits SET status = 'failed', phase = 'finished', reason = $2, cause = 'network:ECONNRESET', finished_at = NOW() WHERE id = $1`, [RUNNING_ID, FAIL_REASON]);
      await page.waitForSelector(root('failed'), { timeout: 15000 });
    });
    await check(`${tag} failed: the plain reason, and the button to run again`, async () => {
      const t = norm(await page.locator('[data-testid="audit-failed"]').innerText());
      expect(t.includes('The last audit could not be finished') && t.includes(FAIL_REASON) && t.includes('Nothing was changed on the site.'), `failed "${t}"`);
      expect(!/may be down/.test(t), 'a refusal worded as "may be down"');
      // The raw cause is on the page, and what happens next.
      expect(norm(await page.locator('[data-testid="audit-cause"]').innerText()) === 'Technical detail: network:ECONNRESET', 'cause');
      const next = norm(await page.locator('[data-testid="audit-retry"]').innerText());
      expect(/^It will be tried again by itself (within a few minutes|around .+) \(3 automatic tries left\)\. You can also run it with the button\.$/.test(next), `retry "${next}"`);
      expect(await page.locator('[data-testid="run-site-audit"]').isEnabled(), 'run button after a failure');
      expect(/Failed\. aspenplumbing\.com closed the connection/.test(await page.locator('[data-testid="past-audits"]').innerText()), 'past row');
      expect(await page.locator('.v3-main svg.av3-ring').count() === 0, 'a score after a failed first audit');
      await noOverflow(page); await clean(page);
      await shot(page, `site-audit-failed-${w}.png`);
    });
    await check(`${tag} waiting: a queued audit reads "waiting to start"`, async () => {
      await db.query(`UPDATE site_audits SET status = 'queued', phase = 'waiting', reason = NULL, finished_at = NULL, pages_done = 0, pages_total = 0, started_at = NULL WHERE id = $1`, [RUNNING_ID]);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector(root('running'), { timeout: 30000 });
      const t = norm(await page.locator('[data-testid="audit-running"]').innerText());
      expect(t.includes('Site audit is waiting to start') && t.includes('Waiting to start. No page read yet.'), `queued "${t}"`);
      await db.query(`DELETE FROM site_audits WHERE id = $1`, [RUNNING_ID]);
    });
    await check(`${tag} Run site audit: one press starts one audit; with the crawler off it ends as failed, never stuck`, async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector(root('empty'), { timeout: 30000 });
      const sent = writes.length;
      allowWrite = /\/api\/site-audits$/;
      await page.locator('[data-testid="run-site-audit"]').click();
      await page.waitForSelector(root('failed'), { timeout: 30000 });
      expect(writes.length === sent + 1, `writes ${writes.slice(sent)}`);
      const rows = (await db.query(`SELECT status, started_by, reason, pages_done FROM site_audits WHERE user_id = $1 AND brand_id = $2`, [OWNER, B])).rows;
      expect(rows.length === 1 && rows[0].status === 'failed' && rows[0].started_by === 'manual' && rows[0].pages_done === 0, `rows ${JSON.stringify(rows)}`);
      expect(/switched off on this server/.test(rows[0].reason), `reason "${rows[0].reason}"`);
      expect(norm(await page.locator('[data-testid="audit-failed"]').innerText()).includes(rows[0].reason), 'reason on the page');
      await db.query(`DELETE FROM site_audits WHERE user_id = $1 AND brand_id = $2`, [OWNER, B]);
    });
    await ctx.close();

    /* ───────── an own website ───────── */
    ({ ctx, page } = await open(browser, vp, `/dashboard/audits?site=${OWN_SITE}`));
    await check(`${tag} own website: the Site audit tab works without a client`, async () => {
      await page.waitForSelector(root('empty', `[data-site="${OWN_SITE}"]`), { timeout: 30000 });
      expect(norm(await page.locator('[data-testid="client-chip"]').innerText()).includes('oldagency-site.com'), 'chip');
      expect(/^No site audit yet for this website\. The first audit starts by itself\./.test(norm(await page.locator('[data-testid="audit-empty"]').innerText())), 'empty copy');
      expect(await page.locator('[data-testid="catalog"] .sa3-group').count() === 8, 'the 8 groups for an own website');
      expect(await page.locator('[data-testid="run-site-audit"]').isEnabled(), 'run button');
      expect(await page.locator('[data-testid="v3-own-site-state"]').count() === 0, 'the "no client" note instead of the tab');
      const t = await page.locator('.v3-main').innerText();
      expect(!/coolbreeze|aspenplumbing/i.test(t), 'a client on an own website page');
      await noOverflow(page); await clean(page);
    });
    await check(`${tag} own website: Page check keeps its own-website note`, async () => {
      await page.goto(`${BASE}/dashboard/audits/page?site=${OWN_SITE}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="v3-own-site-state"]', { timeout: 30000 });
      expect(await page.locator('[data-testid="site-audit"]').count() === 0, 'site audit under Page check');
    });
    await ctx.close();

    /* ───────── addresses ───────── */
    ({ ctx, page } = await open(browser, vp, `/dashboard/audits/page?brand=${A}`));
    await check(`${tag} Page check lives at /dashboard/audits/page; old addresses still work`, async () => {
      await page.waitForSelector(`.av3-page[data-tab="page"][data-brand="${A}"][data-ready="yes"]`, { timeout: 30000 });
      const on = norm(await page.locator('.v3-tabs-wrap a[aria-current="page"], .v3-tabs-wrap a.on, .v3-tabs-wrap a.active').first().innerText().catch(() => ''));
      expect(on === 'Page check', `open tab "${on}"`);
      for (const [from, to] of [['/dashboard/geo-audit', '/dashboard/audits/page'], ['/dashboard/geo-audits', '/dashboard/audits/city'], ['/dashboard/nap-audits', '/dashboard/audits/listings']]) {
        await page.goto(`${BASE}${from}?brand=${A}`, { waitUntil: 'domcontentloaded' });
        await page.waitForURL(u => new URL(u).pathname === to, { timeout: 15000 });
        expect(new URL(page.url()).searchParams.get('brand') === A, `${from} lost ?brand=`);
      }
      await page.goto(`${BASE}/dashboard/audits?brand=${A}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(root('results'), { timeout: 30000 });
    });
    await check(`${tag} switching the client swaps the whole tab`, async () => {
      await page.goto(`${BASE}/dashboard/audits?brand=${B}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(root('empty', `[data-brand="${B}"]`), { timeout: 30000 });
      expect(!/coolbreezehvac|of 100/i.test(await page.locator('.v3-main').innerText()), 'the other client\'s audit after a switch');
    });
    await ctx.close();
  }

  /* ── Earlier-rules note on the Site audit tab itself: the button is right above ── */
  for (const vp of [VIEWPORTS[0], VIEWPORTS[VIEWPORTS.length - 1]]) {
    const { ctx, page } = await open(browser, vp, null);
    // The stored audit is served as it is; only the "current rules" number is raised, as after a rule change.
    await page.route(u => u.pathname === '/api/site-audits' && !u.searchParams.get('lite'), async r => {
      if (r.request().method() !== 'GET') return r.continue();
      const res = await r.fetch();
      const body = await res.json();
      body.rules = (body.rules || 1) + 1;
      await r.fulfill({ response: res, body: JSON.stringify(body) });
    });
    await check(`[${vp.width}] earlier-rules note on the Site audit tab says "above"`, async () => {
      await page.goto(`${BASE}/dashboard/audits?brand=${A}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="audit-old-rules"]', { timeout: 30000 });
      expect(await page.locator('[data-testid="run-site-audit"]').count() === 1, 'Run button on the tab');
      expect(norm(await page.locator('[data-testid="audit-old-rules"]').innerText()) === 'This audit used the earlier rules. Its score and results are kept as they were. The next audit uses the current rules. To check the site again now, press Run site audit above.', `note: ${await page.locator('[data-testid="audit-old-rules"]').innerText()}`);
      const note = await page.locator('[data-testid="audit-old-rules"]').boundingBox();
      const btn = await page.locator('[data-testid="run-site-audit"]').boundingBox();
      expect(btn && note && btn.y < note.y, 'the button is above the note');
      await noOverflow(page); await clean(page);
      await shot(page, `site-audit-old-rules-tab-${vp.width}.png`);
    });
    await ctx.close();
  }

  /* ───────── classic UI and the write guard ───────── */
  {
    const { ctx, page } = await open(browser, VIEWPORTS[0], `/dashboard/audits?brand=${A}`, { ui: 'classic' });
    await check('classic UI: /dashboard/audits is unchanged (no Site audit tab there)', async () => {
      await page.waitForTimeout(2500);
      expect(await page.locator('[data-testid="site-audit"]').count() === 0, 'site audit in classic');
    });
    await ctx.close();
  }
  await check('writes: only the three this suite allowed reached the server', async () => {
    const odd = writes.filter(x => !/^POST \/api\/site-audits(\/[^/]+\/fixes)?$/.test(x));
    expect(odd.length === 0, `other writes: ${odd.join(', ')}`);
  });
  await tidy();
  await check('the database is as it was: no audit, page or fix left behind', async () => {
    const after = (await db.query(`SELECT (SELECT COUNT(*)::int FROM site_audits) a, (SELECT COUNT(*)::int FROM site_audit_pages) p, (SELECT COUNT(*)::int FROM recommendations) r`)).rows[0];
    expect(JSON.stringify(after) === JSON.stringify(before), `before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
  });

  await browser.close();
  await db.end();
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length) { console.log(failures.map(f => ' - ' + f).join('\n')); process.exit(1); }
}
main().catch(e => { console.error(e); process.exit(1); });
