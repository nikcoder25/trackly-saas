/**
 * "My own websites" (v3): a tracked website that belongs to no client.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) DATABASE_URL=... node tests/e2e-v3/own-sites.cjs
 * It seeds rank rows itself (seed-rank.cjs: oldagency-site.com has no
 * client), one more own website for the owner (my-side-project.io) and one
 * for the 19-client account of seed-clients.cjs (igmetallrechner.de, 35
 * keywords), and removes its own extras at the end.
 *
 * At 1440, 1024 and 390 it asserts:
 *   - the website is absent from every unrelated client's Rank tracking page
 *     (no row, no "Link to" button),
 *   - it is listed under "My own websites" in the top-left switcher with its
 *     keyword count, and the panel stays inside the window,
 *   - picking it opens Rank tracking for that website alone, the switcher
 *     shows the domain, and `?site=<id>` stays in the URL on every tab change,
 *     on in-app navigation and on reload (never `?brand=`),
 *   - the AI visibility pages show the calm note and no client's data, and
 *     "Track AI visibility for this site" opens the Add client flow with the
 *     domain filled in without creating anything,
 *   - no sideways scroll, one primary button per view, no em dashes.
 * Plus: search finds own websites (19-client account), the keyboard picks
 * one, an own website is not counted as a client, and "Whose site is this?"
 * in the website settings moves only the link (keywords, checks and
 * schedules are compared before and after).
 *
 * SAFETY: no rank check, no scan, no credit, no email. Every write to the
 * API is refused with 503 in the browser, except sign-in/refresh and the
 * website settings PATCH on the suite's own seeded website. Any other write
 * the pages attempt fails the run.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots), DATABASE_URL.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { Client } = require('pg');
const { seedRank, removeExtras } = require('./seed-rank.cjs');
const clients = require('./seed-clients.cjs');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const DB_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/livesov';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 390, height: 844, phone: true },
];
const OWNER = { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd', id: 'seed_owner_1' };
const OLD = { id: 'seed_site_old', domain: 'oldagency-site.com', keywords: 1 };
const MINE = { id: 'seed_site_mine', domain: 'my-side-project.io', keywords: 3 };
const BIG = { id: 'seed_site_many_own', domain: 'igmetallrechner.de', keywords: 35 };
const LINE = 'This is one of your own websites. It has Google rank tracking only.';
const TABS = [
  { label: 'Websites', path: '/dashboard/rank-tracking', title: 'Rank tracking', id: 'rk-websites' },
  { label: 'Overview', path: '/dashboard/rank-tracking/overview', title: 'Overview', id: 'rk-overview' },
  { label: 'Alerts', path: '/dashboard/rank-tracking/alerts', title: 'Alerts', id: 'rk-alerts' },
  { label: 'Reports', path: '/dashboard/rank-tracking/reports', title: 'Reports', id: 'rk-reports' },
];
const AI_PAGES = [
  ['/dashboard', 'Overview'], ['/dashboard/prompts', 'Prompts & answers'], ['/dashboard/competitors', 'Competitors'],
  ['/dashboard/citations', 'Sources AI cites'], ['/dashboard/recommendations', 'Fixes to make'], ['/dashboard/reports', 'Reports'],
  ['/dashboard/audits/page', 'Audits'],
];

const failures = [];
let passes = 0;
async function check(name, fn) {
  try { await fn(); passes++; console.log('  ok  ', name); } catch (e) { failures.push(`${name}: ${e.message.split('\n')[0]}`); console.log('  FAIL', name, e.message.split('\n')[0]); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

function measure() {
  const vw = document.documentElement.clientWidth;
  const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  const main = document.querySelector('.v3-main');
  const inScroller = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === 'auto' || o === 'scroll') return true;
    }
    return false;
  };
  const bad = [];
  for (const el of document.querySelectorAll('.v3-main *')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.right <= vw + 1) continue;
    if (el.closest('[aria-hidden="true"], [role="dialog"]')) continue;
    if (inScroller(el)) continue;
    bad.push(`${el.tagName.toLowerCase()}.${String(el.className || '').slice(0, 40)} right=${Math.round(r.right)}`);
  }
  return { vw, sw, mainSw: main ? main.scrollWidth : 0, mainCw: main ? main.clientWidth : 0, bad: bad.slice(0, 5) };
}

/** Every write the pages tried, and the ones let through. */
const WRITES = [];
const ALLOWED_WRITE = new RegExp(`^PATCH /api/rank-tracking/websites/${MINE.id}$`);
async function guard(ctx) {
  await ctx.route(/\/api\//, (route, req) => {
    const p = new URL(req.url()).pathname;
    if (req.method() === 'GET' || /^\/api\/auth\/(login|refresh)$/.test(p)) return route.continue();
    const key = `${req.method()} ${p}`;
    WRITES.push(key);
    if (ALLOWED_WRITE.test(key)) return route.continue();
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
}

const sessions = {};
async function newPage(browser, vp, user = OWNER) {
  const ctx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height }, reducedMotion: 'reduce', storageState: sessions[user.email] || undefined,
    ...(vp.phone ? { hasTouch: true, isMobile: true } : {}),
  });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  await guard(ctx);
  const page = await ctx.newPage();
  // One access token gets 300 API calls a minute. open() waits out a 429
  // and loads the page again, so a burst never reads as "no clients".
  page.on('response', r => {
    if (r.status() !== 429 || !/\/api\//.test(r.url())) return;
    page.__retryAfter = Math.max(page.__retryAfter || 0, Number(r.headers()['retry-after']) || 10);
  });
  // A fresh access token per context (refresh, not login: login allows 10 a minute).
  const r = sessions[user.email]
    ? await page.request.post(BASE + '/api/auth/refresh', { headers: { Origin: BASE } })
    : await page.request.post(BASE + '/api/auth/login', { data: { email: user.email, password: user.password }, headers: { Origin: BASE } });
  if (!r.ok()) throw new Error(`sign-in failed ${r.status()} for ${user.email}`);
  sessions[user.email] = await ctx.storageState();
  return { ctx, page };
}

/** The page is ready: its marker is there, the switcher has a name, no skeleton is left. */
async function settle(page, selector) {
  await page.waitForSelector(selector, { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('.v3-main [aria-busy="true"], .v3-main .v3-skel, .v3-brand-name.v3-skel'), null, { timeout: 15000 });
}

async function open(page, url, selector) {
  for (let attempt = 0; ; attempt++) {
    page.__retryAfter = 0;
    await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    try {
      await settle(page, selector);
      if (!page.__retryAfter) return;
    } catch (e) {
      if (!page.__retryAfter || attempt >= 2) throw e;
    }
    if (attempt >= 2) return;
    await page.waitForTimeout(Math.min(page.__retryAfter, 65) * 1000);
  }
}

const PANEL = '[data-testid="v3-client-panel"]';
const triggerName = (page, vp) => page.locator(`${vp.phone ? '.v3-top-brand' : '.v3-side-col'} [data-testid="v3-brand-name"]`).innerText();
const mainText = (page) => page.locator('.v3-main').innerText();
const query = (page) => new URL(page.url()).searchParams;

async function openPanel(page, vp) {
  await page.locator(`${vp.phone ? '.v3-top-brand' : '.v3-side-col'} [data-testid="v3-client-trigger"]`).click();
  await page.locator(PANEL).waitFor({ state: 'visible', timeout: 5000 });
  // The drawer slides in on phones; measure once it has stopped.
  if (vp.phone) await page.waitForFunction(() => Math.abs(document.querySelector('#v3-drawer').getBoundingClientRect().left) < 1, null, { timeout: 5000 });
}

/** Wait for the URL to carry this selection (the app writes it after it renders). */
const waitSelection = (page, param, id) => page.waitForFunction(([p, v, other]) => {
  const q = new URLSearchParams(location.search);
  return q.get(p) === v && !q.has(other);
}, [param, id, param === 'site' ? 'brand' : 'site'], { timeout: 15000 });

async function pickSite(page, vp, site) {
  await openPanel(page, vp);
  await page.locator(`${PANEL} [data-site-id="${site.id}"]`).click();
  await waitSelection(page, 'site', site.id);
}

async function viewChecks(page, t) {
  await check(`${t}: no sideways scroll`, async () => {
    const m = await page.evaluate(measure);
    expect(m.sw <= m.vw + 1 && m.mainSw <= m.mainCw + 1 && !m.bad.length, `vw=${m.vw} doc=${m.sw} main=${m.mainSw}/${m.mainCw} ${m.bad.join(' | ')}`);
  });
  await check(`${t}: one primary button, no em dash`, async () => {
    const n = await page.locator('.v3-main .v3-btn-primary:visible').count();
    expect(n === 1, `primary buttons: ${n}`);
    expect(!(await mainText(page)).includes('\u2014'), 'em dash in copy');
  });
}

async function seedExtras(db) {
  await clients.seed(DB_URL);
  await db.query(`DELETE FROM rt_websites WHERE id = ANY($1::text[])`, [[MINE.id, BIG.id]]);
  const site = (s, account) => db.query(`INSERT INTO rt_websites (id, account_id, domain, brand_id, created_at) VALUES ($1, $2, $3, NULL, NOW() - interval '60 days')`, [s.id, account, s.domain]);
  const keywords = async (s) => {
    for (let i = 0; i < s.keywords; i++) {
      const id = `${s.id}_kw_${i}`;
      // Never due here (next check in 6 days), so no scheduler run picks them up.
      await db.query(
        `INSERT INTO rt_keywords (id, website_id, keyword, location_code, location_name, device, frequency, depth, next_check_at, created_at)
         VALUES ($1, $2, $3, 2276, 'Germany', 'desktop', 'weekly', 30, NOW() + interval '6 days', NOW() - interval '60 days')`, [id, s.id, `${s.domain.split('.')[0]} keyword ${i + 1}`]);
      await db.query(
        `INSERT INTO rt_checks (keyword_id, checked_at, rank, url, pages_fetched, provider, cost_usd, credits) VALUES
         ($1, NOW() - interval '8 days', $2, $3, 1, 'seed', 0, 0), ($1, NOW() - interval '1 day', $4, $3, 1, 'seed', 0, 0)`,
        [id, 4 + (i % 20), `https://${s.domain}/page-${i + 1}/`, 2 + (i % 20)]);
    }
  };
  await site(MINE, OWNER.id); await keywords(MINE);
  await site(BIG, clients.MANY.id); await keywords(BIG);
}

/** The stored rows the website settings must never touch. */
const snapshot = async (db, siteId) => (await db.query(
  `SELECT k.id, k.keyword, k.frequency, k.next_check_at::text, k.location_name, (SELECT COUNT(*)::int FROM rt_checks c WHERE c.keyword_id = k.id) AS checks,
          (SELECT MAX(c.checked_at)::text FROM rt_checks c WHERE c.keyword_id = k.id) AS last_check
     FROM rt_keywords k WHERE k.website_id = $1 ORDER BY k.id`, [siteId])).rows;

(async () => {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  const browser = await chromium.launch({ executablePath: CHROME });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, name) }) : null);
  try {
    // One rank request creates the tables; then the rows.
    {
      const { ctx, page } = await newPage(browser, VIEWPORTS[0]);
      const r = await page.request.get(BASE + '/api/rank/sites');
      if (!r.ok()) throw new Error('rank sites ' + r.status());
      await ctx.close();
    }
    await seedRank(db);
    await seedExtras(db);
    const storedBefore = await db.query(`SELECT id, brand_id, owner_kind FROM rt_websites WHERE id = ANY($1::text[]) ORDER BY id`, [[OLD.id, MINE.id]]);

    // API: who sees what.
    {
      const { ctx, page } = await newPage(browser, VIEWPORTS[0]);
      const get = async (p) => { const r = await page.request.get(BASE + p); return { status: r.status(), json: r.ok() ? await r.json() : null }; };
      await check('API: a website with no client is not offered on an unrelated client', async () => {
        for (const b of ['seed_brand_1', 'seed_brand_2', 'seed_brand_3']) {
          const r = await get(`/api/rank-tracking/websites?brand=${b}`);
          expect(r.json && Array.isArray(r.json.unlinked) && !r.json.unlinked.length, `${b}: ${JSON.stringify(r.json && r.json.unlinked)}`);
          expect(!JSON.stringify(r.json).includes('oldagency'), `${b} lists oldagency`);
        }
      });
      await check('API: own websites are listed apart, with keyword counts', async () => {
        const r = await get('/api/rank-tracking/own-sites');
        expect(JSON.stringify(r.json && r.json.sites) === JSON.stringify([MINE, OLD]), JSON.stringify(r.json));
      });
      await check('API: an own website is not a client and does not count on the plan', async () => {
        const r = await get('/api/brands');
        expect(r.json.brands.length === 3 && !r.json.brands.some(b => /oldagency|side-project/.test(JSON.stringify([b.name, b.website]))), `brands: ${r.json.brands.map(b => b.name)}`);
      });
      await check('API: its scope is that website alone; reading it changes no stored row', async () => {
        const s = await get(`/api/rank/sites?site=${OLD.id}`);
        expect(s.json.sites.map(x => x.domain).join() === OLD.domain, JSON.stringify(s.json));
        expect((await get(`/api/rank-tracking/websites/seed_site_cool?site=${OLD.id}`)).status === 404, 'reaches a client website');
        expect((await get('/api/rank/sites?site=seed_site_cool')).status === 404, 'a client website opened as an own website');
        const a = (await get(`/api/rank-tracking/alerts?activity=1&site=${OLD.id}`)).json;
        expect(a.log.length === 1 && /oldagency/.test(a.log[0].message), 'alert log: ' + JSON.stringify(a.log));
        const now = await db.query(`SELECT id, brand_id, owner_kind FROM rt_websites WHERE id = ANY($1::text[]) ORDER BY id`, [[OLD.id, MINE.id]]);
        expect(JSON.stringify(now.rows) === JSON.stringify(storedBefore.rows) && now.rows.every(x => x.brand_id == null && x.owner_kind == null), JSON.stringify(now.rows));
      });
      await ctx.close();
    }

    for (const vp of VIEWPORTS) {
      const tag = `[${vp.width}]`;
      const { ctx, page } = await newPage(browser, vp);

      // 1. Absent from unrelated clients' pages.
      for (const [brand, name] of [['seed_brand_3', 'Summit Roofing'], ['seed_brand_1', 'Cool Breeze HVAC']]) {
        await open(page, `/dashboard/rank-tracking?brand=${brand}`, '[data-testid="rk-websites"]');
        await check(`${tag} ${name}: the unlinked website is not on this client's page`, async () => {
          const text = await mainText(page);
          expect(new RegExp(name).test(await page.locator('[data-testid="rk-client-chip"]').innerText()), 'client chip');
          expect(!/oldagency|my-side-project/i.test(text), 'own website shown on a client page');
          expect(!/Link to |not linked to any client/i.test(text), 'link offer shown');
        });
      }
      if (vp.width !== 1024) await shot(page, `own-client-page-${vp.width}.png`);

      // 2. Listed under "My own websites" in the switcher.
      await open(page, '/dashboard/rank-tracking?brand=seed_brand_3', '[data-testid="rk-empty"]');
      await viewChecks(page, `${tag} client with no website`);
      await openPanel(page, vp);
      await check(`${tag} switcher: My own websites lists the website and its keyword count`, async () => {
        const group = page.locator(`${PANEL} [data-testid="v3-own-sites"]`);
        expect(await group.count() === 1 && /My own websites/i.test(await group.innerText()), 'group missing');
        const rows = await group.locator('[role="option"]').evaluateAll(els => els.map(e => [e.dataset.siteId, e.querySelector('.v3-cs-name').textContent, e.querySelector('[data-testid="v3-site-keywords"]').textContent, e.getAttribute('aria-selected')]));
        expect(JSON.stringify(rows) === JSON.stringify([[MINE.id, MINE.domain, '3', 'false'], [OLD.id, OLD.domain, '1', 'false']]), JSON.stringify(rows));
        // Clients come first and none of them is an own website.
        const clientRows = await page.locator(`${PANEL} [data-client-id]`).allInnerTexts();
        expect(clientRows.length === 3 && !clientRows.some(r => /oldagency|side-project/.test(r)), `client rows: ${clientRows.length}`);
        expect(/Your clients · 3/i.test(await page.locator('[data-testid="v3-client-caption"]').innerText()), 'client count changed');
      });
      await check(`${tag} switcher: the panel stays inside the window`, async () => {
        const g = await page.evaluate((sel) => {
          const r = document.querySelector(sel).getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vw: window.innerWidth, vh: window.innerHeight };
        }, PANEL);
        expect(g.top >= 0 && g.left >= 0 && g.bottom <= g.vh + 0.5 && g.right <= g.vw + 0.5, JSON.stringify(g));
      });
      if (vp.width !== 1024) await shot(page, `own-switcher-${vp.width}.png`);

      // 3. Picking it opens its own rank view.
      await page.locator(`${PANEL} [data-site-id="${OLD.id}"]`).click();
      await waitSelection(page, 'site', OLD.id);
      await settle(page, '[data-testid="rk-wins"]');
      await check(`${tag} own website: opens Rank tracking for that website alone`, async () => {
        expect((await triggerName(page, vp)).trim() === OLD.domain, `switcher shows "${await triggerName(page, vp)}"`);
        expect(new URL(page.url()).pathname === '/dashboard/rank-tracking', 'page changed');
        const chip = await page.locator('[data-testid="rk-client-chip"]').innerText();
        expect(chip.includes(OLD.domain), `chip: ${chip}`);
        const text = await mainText(page);
        expect(/old agency keyword/.test(text) && /Showing 1 of 1 keyword/.test(text), 'its keyword list');
        expect(!/Cool Breeze|coolbreezehvac|Aspen|aspenplumbing|Summit Roofing|my-side-project/i.test(text), 'another client or website shown');
        expect(await page.locator('[data-testid="rk-empty"]').count() === 0, 'empty state shown');
      });
      if (vp.width !== 1024) await shot(page, `own-rank-websites-${vp.width}.png`);

      // Same tabs as a client; the URL keeps the selection on every tab change.
      for (const tab of [...TABS.slice(1), TABS[0]]) {
        await page.locator('.v3-tabs a', { hasText: new RegExp(`^${tab.label}$`) }).click();
        await page.waitForURL(u => new URL(u).pathname === tab.path, { timeout: 15000 });
        await settle(page, `[data-testid="${tab.id}"]`);
        await waitSelection(page, 'site', OLD.id);
        const t = `${tag} own website, ${tab.label}`;
        await check(`${t}: URL keeps ?site= and the switcher keeps the domain`, async () => {
          const q = query(page);
          expect(q.get('site') === OLD.id && !q.has('brand'), page.url());
          expect((await triggerName(page, vp)).trim() === OLD.domain, 'switcher');
          expect((await page.locator('.v3-main h1').first().innerText()).trim() === tab.title, 'title');
          expect((await page.locator('[data-testid="rk-client-chip"]').innerText()).includes(OLD.domain), 'chip');
          const text = await mainText(page);
          expect(!/Cool Breeze|coolbreezehvac|Aspen|aspenplumbing|my-side-project/i.test(text), 'another client or website shown');
          expect(!/Pick a client first|Client not found|Website not found/i.test(text), 'error or no-client state');
        });
        await viewChecks(page, t);
        if (tab.id === 'rk-overview' && vp.width !== 1024) await shot(page, `own-rank-overview-${vp.width}.png`);
      }
      // Client access moved to Settings. The old address lands there and still works for an own website (no client needed).
      await check(`${tag} own website, Client access: the old address opens Settings > Client access for the website`, async () => {
        await page.goto(`${BASE}/dashboard/rank-tracking/clients?site=${OLD.id}`, { waitUntil: 'domcontentloaded' });
        await page.waitForURL(u => new URL(u).pathname === '/dashboard/settings/access', { timeout: 15000 });
        await settle(page, '[data-testid="rk-clients"]');
        expect(query(page).get('site') === OLD.id && !query(page).has('brand'), page.url());
        expect(await page.locator('[data-testid="rk-clients"] .v3-btn-primary:visible').isEnabled(), 'Add login disabled');
        expect(await page.locator('[data-testid="ca-people"]').count() === 0, 'an own website has no client to invite people to');
        const text = await mainText(page);
        expect(!/Cool Breeze|coolbreezehvac|Aspen|aspenplumbing|my-side-project/i.test(text), 'another client or website shown');
      });
      await viewChecks(page, `${tag} own website, Client access`);
      await page.goto(`${BASE}/dashboard/rank-tracking?site=${OLD.id}`, { waitUntil: 'domcontentloaded' });
      await settle(page, '[data-testid="rk-websites"]');

      // Reload keeps it (URL), and so does a link without the parameter (this tab's pick).
      await page.locator('.v3-tabs a', { hasText: /^Reports$/ }).click();
      await page.waitForURL(u => new URL(u).pathname === '/dashboard/rank-tracking/reports', { timeout: 15000 });
      await settle(page, '[data-testid="rk-reports"]');
      await waitSelection(page, 'site', OLD.id);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await settle(page, '[data-testid="rk-reports"]');
      await check(`${tag} own website: reload keeps the selection`, async () => {
        await waitSelection(page, 'site', OLD.id);
        expect((await triggerName(page, vp)).trim() === OLD.domain, `switcher shows "${await triggerName(page, vp)}"`);
        expect((await page.locator('[data-testid="rk-client-chip"]').innerText()).includes(OLD.domain), 'chip');
      });
      await check(`${tag} own website: the switcher marks it as current`, async () => {
        await openPanel(page, vp);
        const sel = await page.locator(`${PANEL} [role="option"][aria-selected="true"]`).evaluateAll(els => els.map(e => e.dataset.siteId || e.dataset.clientId));
        expect(sel.join() === OLD.id, `selected: ${sel}`);
        await page.keyboard.press('Escape');
        if (vp.phone) { await page.locator('.v3-drawer-close').click(); await page.locator('#v3-drawer.open').waitFor({ state: 'detached' }).catch(() => {}); }
      });

      // 4. AI visibility pages: the calm note, no client's data.
      for (const [route, title] of AI_PAGES) {
        await open(page, route, '[data-testid="v3-own-site-state"]');
        await waitSelection(page, 'site', OLD.id);
        const t = `${tag} ${route}`;
        await check(`${t}: calm own-website note, no client data`, async () => {
          const text = await mainText(page);
          expect(text.includes(LINE), 'the line is missing');
          expect((await page.locator('.v3-main h1').first().innerText()).trim() === title, `title: ${await page.locator('.v3-main h1').first().innerText()}`);
          expect((await page.locator('[data-testid="v3-own-site-domain"]').innerText()).trim() === OLD.domain, 'domain');
          expect(!/Cool Breeze|Aspen Plumbing|Summit Roofing|share of voice|%/i.test(text), 'client data shown');
          expect(await page.getByRole('button', { name: 'Track AI visibility for this site' }).count() === 1, 'secondary action');
          expect((await triggerName(page, vp)).trim() === OLD.domain, 'switcher');
        });
        await viewChecks(page, t);
        if (route === '/dashboard' && vp.width !== 1024) await shot(page, `own-ai-overview-${vp.width}.png`);
      }

      await check(`${tag} Track AI visibility: opens Add client with the domain filled in, creates nothing`, async () => {
        const before = WRITES.length;
        await page.getByRole('button', { name: 'Track AI visibility for this site' }).click();
        const field = page.locator('input[placeholder="yourbrand.com"]');
        await field.waitFor({ state: 'visible', timeout: 5000 });
        expect(await field.inputValue() === OLD.domain, `website field: "${await field.inputValue()}"`);
        if (vp.width !== 1024) await shot(page, `own-add-client-${vp.width}.png`);
        await page.locator('.add-brand-box button').first().click();
        await field.waitFor({ state: 'detached', timeout: 5000 });
        // Closing leaves nothing behind: the next plain "Add client" starts empty.
        const drafts = await page.evaluate(() => Object.keys(localStorage).filter(k => (localStorage.getItem(k) || '').includes('oldagency')));
        expect(!drafts.length, `draft kept: ${drafts}`);
        expect(WRITES.length === before, `writes: ${WRITES.slice(before)}`);
        expect((await db.query(`SELECT COUNT(*)::int AS n FROM brands WHERE user_id = $1`, [OWNER.id])).rows[0].n === 3, 'a client was created');
      });

      // Settings: client sections say the same; account sections work as before.
      await open(page, '/dashboard/settings/client', '[data-testid="st-section-client"]');
      await check(`${tag} settings: This client shows the note, Your account still works`, async () => {
        expect((await page.locator('[data-testid="st-section-client"]').innerText()).includes(LINE), 'note missing');
        await page.locator('[data-testid="st-nav-plan"]').click();
        await settle(page, '[data-testid="st-section-plan"]');
        await waitSelection(page, 'site', OLD.id);
        expect(!(await page.locator('[data-testid="st-section-plan"]').innerText()).includes(LINE), 'note on an account section');
      });

      // Back to a client: the URL turns to ?brand=.
      await open(page, '/dashboard/rank-tracking', '[data-testid="rk-websites"]');
      await openPanel(page, vp);
      await page.locator(`${PANEL} [data-client-id="seed_brand_2"]`).click();
      await check(`${tag} picking a client again leaves the website`, async () => {
        await waitSelection(page, 'brand', 'seed_brand_2');
        await page.waitForFunction(() => /Aspen Plumbing/.test(document.querySelector('[data-testid="rk-client-chip"]')?.textContent || ''), null, { timeout: 15000 });
        expect((await triggerName(page, vp)).trim() === 'Aspen Plumbing Co', `switcher shows "${await triggerName(page, vp)}"`);
        await page.waitForFunction(() => /aspenplumbing\.com/.test(document.querySelector('.v3-main')?.textContent || ''), null, { timeout: 15000 });
        expect(!/oldagency/.test(await mainText(page)), 'own website still shown');
      });
      await ctx.close();
    }

    // "Whose site is this?" in the website settings (desktop). Real PATCH on the suite's own website.
    {
      const vp = VIEWPORTS[0];
      const { ctx, page } = await newPage(browser, vp);
      const before = await snapshot(db, MINE.id);
      const rules = async () => (await db.query(`SELECT COUNT(*)::int AS n FROM rt_alert_rules WHERE account_id = $1`, [OWNER.id])).rows[0].n;
      const rulesBefore = await rules();
      await open(page, `/dashboard/rank-tracking?site=${MINE.id}`, '[data-testid="rk-wins"]');
      const openSettings = async () => {
        await page.getByRole('button', { name: 'More actions' }).click();
        await page.getByRole('menuitem', { name: 'Website settings' }).click();
        await page.locator('[data-testid="rk-owner"]').waitFor({ state: 'visible' });
      };
      await check('website settings: Whose site is this? defaults to My own website', async () => {
        expect((await triggerName(page, vp)).trim() === MINE.domain, 'opened from ?site=');
        await openSettings();
        const box = page.locator('[data-testid="rk-owner"]');
        expect(/Whose site is this\?/.test(await box.innerText()), 'question');
        expect(await box.getByRole('radio', { name: /My own website/ }).isChecked(), 'own not checked');
        expect(!(await box.getByRole('radio', { name: /A client/ }).isChecked()), 'client checked');
        expect((await db.query(`SELECT owner_kind FROM rt_websites WHERE id = $1`, [MINE.id])).rows[0].owner_kind == null, 'decided at read time: nothing stored');
        await shot(page, 'own-website-settings-1440.png');
      });
      await check('website settings: move it to a client, only the link changes', async () => {
        const box = page.locator('[data-testid="rk-owner"]');
        await box.getByRole('radio', { name: /A client/ }).check();
        await box.getByLabel('Pick the client').selectOption('seed_brand_3');
        await page.locator('.rk-modal').getByRole('button', { name: 'Save' }).click();
        await waitSelection(page, 'brand', 'seed_brand_3');
        await page.waitForFunction((d) => document.querySelector('.v3-main')?.textContent.includes(d) && /Summit Roofing/.test(document.querySelector('[data-testid="rk-client-chip"]')?.textContent || ''), MINE.domain, { timeout: 15000 });
        expect((await triggerName(page, vp)).trim() === 'Summit Roofing', 'switcher');
        expect(/now belongs to Summit Roofing/.test(await mainText(page)), 'confirmation');
        const row = (await db.query(`SELECT brand_id, owner_kind FROM rt_websites WHERE id = $1`, [MINE.id])).rows[0];
        expect(row.brand_id === 'seed_brand_3' && row.owner_kind == null, JSON.stringify(row));
        expect(JSON.stringify(await snapshot(db, MINE.id)) === JSON.stringify(before), 'keywords, checks or schedules changed');
        await openPanel(page, vp);
        const own = await page.locator(`${PANEL} [data-site-id]`).evaluateAll(els => els.map(e => e.dataset.siteId));
        expect(own.join() === OLD.id, `own websites now: ${own}`);
        await page.keyboard.press('Escape');
      });
      await check('website settings: back to My own website, it leaves the client and is not linked again', async () => {
        await settle(page, '[data-testid="rk-wins"]');
        await openSettings();
        const box = page.locator('[data-testid="rk-owner"]');
        expect(await box.getByRole('radio', { name: /A client/ }).isChecked(), 'client not checked');
        await box.getByRole('radio', { name: /My own website/ }).check();
        await page.locator('.rk-modal').getByRole('button', { name: 'Save' }).click();
        await waitSelection(page, 'site', MINE.id);
        await page.waitForFunction((d) => (document.querySelector('[data-testid="rk-client-chip"]')?.textContent || '').includes(d), MINE.domain, { timeout: 15000 });
        expect((await triggerName(page, vp)).trim() === MINE.domain, 'switcher');
        const row = (await db.query(`SELECT brand_id, owner_kind FROM rt_websites WHERE id = $1`, [MINE.id])).rows[0];
        expect(row.brand_id == null && row.owner_kind === 'own', JSON.stringify(row));
        expect(JSON.stringify(await snapshot(db, MINE.id)) === JSON.stringify(before), 'keywords, checks or schedules changed');
        expect(await rules() === rulesBefore, 'alert rules changed');
        // The client it left has no website again and is not offered this one.
        const r = await (await page.request.get(`${BASE}/api/rank-tracking/websites?brand=seed_brand_3`)).json();
        expect(!r.websites.length && !r.unlinked.length, JSON.stringify(r));
      });
      await ctx.close();
    }

    // Search finds own websites; the keyboard picks one (19 clients, one own website with 35 keywords).
    for (const vp of [{ width: 1440, height: 720 }, { width: 390, height: 844, phone: true }]) {
      const tag = `[${vp.width}x${vp.height}]`;
      const { ctx, page } = await newPage(browser, vp, { email: clients.MANY.email, password: clients.PASSWORD });
      await open(page, '/dashboard/rank-tracking', '[data-testid="rk-websites"]');
      await openPanel(page, vp);
      await check(`${tag} 19 clients: the group sits under the client list, panel inside the window`, async () => {
        const g = await page.evaluate((sel) => {
          const panel = document.querySelector(sel), list = panel.querySelector('.v3-cs-list');
          const r = panel.getBoundingClientRect();
          const opts = [...panel.querySelectorAll('[role="option"]')].map(o => (o.dataset.siteId ? 'site' : 'client'));
          return { bottom: r.bottom, right: r.right, vw: window.innerWidth, vh: window.innerHeight, opts: opts.join(), scrolls: list.scrollHeight > list.clientHeight,
            placeholder: panel.querySelector('.v3-cs-search input')?.placeholder };
        }, PANEL);
        expect(g.bottom <= g.vh + 0.5 && g.right <= g.vw + 0.5, JSON.stringify(g));
        expect(g.opts === [...Array(19).fill('client'), 'site'].join(), g.opts);
        expect(g.scrolls, 'the list should scroll');
        expect(g.placeholder === 'Search 19 clients and 1 website', `placeholder: ${g.placeholder}`);
      });
      await check(`${tag} search finds the own website by part of its domain`, async () => {
        await page.locator(`${PANEL} .v3-cs-search input`).fill('METALL');
        await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [role="option"]`).length === 1, PANEL, { timeout: 5000 });
        const row = page.locator(`${PANEL} [role="option"]`);
        expect(await row.getAttribute('data-site-id') === BIG.id, 'not the website');
        expect((await row.innerText()).replace(/\s+/g, ' ').trim() === `${BIG.domain} 35`, await row.innerText());
        expect(/0 of 19 clients/i.test(await page.locator('[data-testid="v3-client-caption"]').innerText()), 'caption');
        expect(await page.locator('[data-testid="v3-client-empty"]').count() === 0, 'empty state shown with a match');
        const g = await page.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return r.bottom <= window.innerHeight + 0.5 && r.top >= 0; }, PANEL);
        expect(g, 'panel left the window');
        await shot(page, `own-switcher-search-${vp.width}.png`);
      });
      await check(`${tag} ${vp.phone ? 'a tap' : 'Enter'} picks it; the page stays and the URL carries it`, async () => {
        if (vp.phone) await page.locator(`${PANEL} [data-site-id="${BIG.id}"]`).click(); else await page.keyboard.press('Enter');
        await waitSelection(page, 'site', BIG.id);
        await settle(page, '[data-testid="rk-wins"]');
        expect(new URL(page.url()).pathname === '/dashboard/rank-tracking', 'page changed');
        expect((await triggerName(page, vp)).trim() === BIG.domain, 'switcher');
        expect(/Showing 10 of 35 keywords/.test(await mainText(page)), 'keyword list');
        if (!vp.phone) expect(/Your own website · 35 keywords/.test(await page.locator('.v3-side-col [data-testid="v3-client-meta"]').innerText()), 'meta line');
      });
      await viewChecks(page, `${tag} own website with 35 keywords`);
      await shot(page, `own-rank-35-keywords-${vp.width}.png`);
      await check(`${tag} a search with no client and no website says so`, async () => {
        await openPanel(page, vp);
        await page.locator(`${PANEL} .v3-cs-search input`).fill('zzzz');
        const e = page.locator('[data-testid="v3-client-empty"]');
        await e.waitFor({ state: 'visible', timeout: 5000 });
        expect(/No client or website matches/.test(await e.innerText()), await e.innerText());
      });
      await ctx.close();
    }

    await check('no rank check, scan, credit spend or email: the only write was the website settings', async () => {
      const other = WRITES.filter(w => !ALLOWED_WRITE.test(w));
      expect(!other.length, `unexpected writes: ${[...new Set(other)].join(', ')}`);
      expect(WRITES.filter(w => ALLOWED_WRITE.test(w)).length === 2, `settings saves: ${WRITES.length}`);
      const due = await db.query(`SELECT COUNT(*)::int AS n FROM rt_keywords k JOIN rt_websites w ON w.id = k.website_id WHERE w.id = ANY($1::text[]) AND k.next_check_at <= NOW()`, [[OLD.id, MINE.id, BIG.id]]);
      expect(due.rows[0].n === 0, 'a keyword became due');
    });
  } finally {
    await db.query(`DELETE FROM rt_websites WHERE id = ANY($1::text[])`, [[MINE.id, BIG.id]]).catch(() => {});
    await removeExtras(db).catch(() => {});
    await db.end();
    await browser.close();
  }
  console.log(`\nown-sites: ${passes} passed, ${failures.length} failed. Writes seen: ${WRITES.length}`);
  if (failures.length) { console.log(failures.map(f => ' - ' + f).join('\n')); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
