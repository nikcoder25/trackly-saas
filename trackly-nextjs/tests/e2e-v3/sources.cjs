/**
 * Sources AI cites (v3, /dashboard/citations) at 1440x900, 1024 and 390.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/sources.cjs
 *
 * Asserts: no horizontal overflow (also with a row open), title and client
 * chip, 30 day range said on the page, wins from the API, type chips with
 * real counts, search (merged hosts too), sort, 25 rows per page with one
 * pager, sources cited once folded, a row opens its real answers with links
 * into Prompts & answers, long domains not cut, top places with the real NAP
 * result, Add to fixes with a confirm and no duplicates, the mix-up callout
 * and See the answers, one primary button, no em dashes, the 7/90 day
 * ranges, and that switching the client in the sidebar swaps every number.
 * Never starts a scan: POSTs other than Add to fixes are blocked. The fixes
 * it adds to the local seed are removed at the end.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots),
 * DATABASE_URL (local seed, for the clean up).
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const DB_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/livesov';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 390, height: 844 },
];
const A = 'seed_brand_1';
const B = 'seed_brand_2';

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
  const bad = [];
  for (const el of document.querySelectorAll('.v3-main *')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.right <= vw + 1) continue;
    if (el.closest('[aria-hidden="true"], [role="dialog"], .v3-sr')) continue;
    bad.push(`${el.tagName.toLowerCase()}.${String(el.className || '').slice(0, 40)} right=${Math.round(r.right)}`);
  }
  return { vw, sw, mainSw: main ? main.scrollWidth : 0, mainCw: main ? main.clientWidth : 0, bad: bad.slice(0, 5) };
}

let storageState = null;
async function open(browser, vp, brand = A) {
  const ctx = await browser.newContext({ viewport: vp, storageState: storageState || undefined });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  const page = await ctx.newPage();
  const apiCalls = [];
  page.on('request', r => { if (/\/api\/brands\/[^/]+\/sources/.test(r.url())) apiCalls.push(r.url()); });
  // Never a scan, an audit or any other write, except Add to fixes.
  await page.route(/\/api\//, (route, req) => (req.method() === 'GET' || /\/api\/auth\//.test(req.url()) || /\/sources\/fixes$/.test(req.url())
    ? route.continue()
    : route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' })));
  if (!storageState) {
    const r = await page.request.post(BASE + '/api/auth/login', { data: { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error('login failed ' + r.status());
    storageState = await ctx.storageState();
  }
  await page.goto(`${BASE}/dashboard/citations?brand=${brand}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector(`.v3-src[data-brand="${brand}"] .v3-src-table tbody tr`, { timeout: 30000 });
  await page.waitForTimeout(500);
  return { ctx, page, apiCalls };
}

async function api(page, brand, q = 'days=30') {
  const r = await page.request.get(`${BASE}/api/brands/${brand}/sources?${q}`);
  expect(r.ok(), `api ${r.status()}`);
  return r.json();
}

const rowSites = (page) => page.locator('.v3-src-table tbody tr:not(.v3-src-panel-row) th .v3-src-dom').allInnerTexts();

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  for (const vp of VIEWPORTS) {
    const tag = `[${vp.width}]`;
    const { ctx, page } = await open(browser, vp);
    const rep = await api(page, A);

    await check(`${tag} no horizontal overflow`, async () => {
      const m = await page.evaluate(measure);
      expect(m.sw <= m.vw + 1 && m.mainSw <= m.mainCw + 1 && !m.bad.length, `vw=${m.vw} doc=${m.sw} main=${m.mainSw}/${m.mainCw} ${m.bad.join(' | ')}`);
    });

    await check(`${tag} title, client chip from the sidebar client, range said`, async () => {
      expect((await page.locator('.v3-main h1').innerText()).trim() === 'Sources AI cites', 'title');
      expect(!/Citation Analysis/.test(await page.locator('.v3-main').innerText()), 'old title shown');
      const chip = (await page.locator('[data-testid="client-chip"]').innerText()).trim();
      expect(chip.endsWith('Cool Breeze HVAC'), `chip ${chip}`);
      expect(/^Last 30 days, [A-Z][a-z]{2} \d{1,2} to [A-Z][a-z]{2} \d{1,2}$/.test((await page.locator('[data-testid="range"]').innerText()).trim()), 'range text');
      expect((await page.locator('.v3-src-range button[aria-pressed="true"]').innerText()).trim() === '30 days', '30 days not default');
    });

    await check(`${tag} wins strip from real data`, async () => {
      const t = await page.locator('[data-testid="wins"]').innerText();
      expect(rep.own && t.includes(`#${rep.own.rank}`) && t.includes(String(rep.own.cites)) && t.includes(`${rep.own.share}%`) && t.includes(String(rep.totalSources)), `wins ${t}`);
    });

    await check(`${tag} type chips show real counts and filter`, async () => {
      const count = (type) => rep.sources.filter(s => type === 'all' || s.type === type).length;
      for (const [label, type] of [['All', 'all'], ['You', 'you'], ['Rivals', 'rival'], ['Directories', 'directory'], ['Other', 'other']]) {
        const txt = (await page.locator('.v3-src-chips button', { hasText: label }).first().innerText()).trim();
        expect(txt === `${label} ${count(type)}`, `${label}: ${txt} vs ${count(type)}`);
      }
      await page.locator('.v3-src-chips button', { hasText: 'Directories' }).click();
      const types = await page.locator('.v3-src-table tbody tr:not(.v3-src-panel-row) .c-type').allInnerTexts();
      expect(types.length > 0 && types.every(t => t.trim() === 'Directory'), `types ${types.join(',')}`);
      await page.locator('.v3-src-chips button', { hasText: 'All' }).click();
    });

    await check(`${tag} search finds merged hosts with a note`, async () => {
      const box = page.getByRole('searchbox', { name: 'Search sources' });
      await box.fill('m.yelp');
      expect(JSON.stringify(await rowSites(page)) === '["yelp.com"]', `rows ${await rowSites(page)}`);
      expect(/includes m\.yelp\.com/.test(await page.locator('.v3-src-table tbody').innerText()), 'no merge note');
      await box.fill('housecallpro');
      expect(/includes book\.housecallpro\.com, pro\.housecallpro\.com/.test(await page.locator('.v3-src-table tbody').innerText()), 'housecallpro not merged');
      await box.fill('');
    });

    await check(`${tag} 25 rows per page, one pager, sort`, async () => {
      expect((await page.locator('.v3-src-pager').count()) === 1, 'pager count');
      expect((await rowSites(page)).length === 25, `rows ${(await rowSites(page)).length}`);
      const first = (await rowSites(page))[0];
      expect(first === rep.sources[0].site, `first ${first} vs ${rep.sources[0].site}`);
      await page.getByRole('button', { name: 'Next' }).click();
      expect(/Page 2 of \d+/.test(await page.locator('.v3-src-pager').innerText()), 'page 2');
      const p2 = await rowSites(page);
      expect(p2.length > 0 && !p2.includes(first), 'page 2 rows');
      await page.getByRole('button', { name: 'Previous' }).click();
      await page.getByLabel('Sort sources').selectOption('az');
      const az = await rowSites(page);
      expect(JSON.stringify(az) === JSON.stringify([...az].sort((a, b) => a.localeCompare(b))), 'not A to Z');
      await page.getByLabel('Sort sources').selectOption('most');
    });

    await check(`${tag} sources cited once are folded`, async () => {
      const once = rep.sources.filter(s => s.cites === 1).map(s => s.site);
      expect(once.length > 0, 'seed has no one-cite sites');
      const btn = page.locator('.v3-src-once');
      expect((await btn.innerText()).includes(`Show sources cited once (${once.length})`), `button ${await btn.innerText()}`);
      const all = [];
      for (let i = 0; i < 5; i++) { all.push(...await rowSites(page)); const next = page.getByRole('button', { name: 'Next' }); if (await next.isDisabled()) break; await next.click(); }
      expect(!all.some(s => once.includes(s)), 'one-cite site shown while folded');
      await btn.click();
      const last = page.getByRole('button', { name: 'Next' });
      while (!(await last.isDisabled())) await last.click();
      expect((await rowSites(page)).some(s => once.includes(s)), 'one-cite sites not shown after opening');
      await page.locator('.v3-src-once').click();
    });

    await check(`${tag} a row opens full width with its real answers`, async () => {
      const ans = await api(page, A, 'days=30&sites=bbb.org');
      const row = page.locator('.v3-src-table tbody tr', { has: page.locator('th', { hasText: /^bbb\.org$/ }) });
      await row.locator('th').click();
      const panel = page.locator('.v3-src-panel-row [data-testid="answers"]');
      await panel.waitFor({ timeout: 10000 });
      expect((await row.locator('button[aria-expanded="true"]').count()) === 1, 'aria-expanded');
      const items = panel.locator('li');
      const want = Math.min(ans.answers.length, 10);
      expect((await items.count()) === want, `answers ${await items.count()} vs ${want}`);
      const t = await items.first().innerText();
      const a = ans.answers[0];
      expect(t.includes(a.engine) && t.includes(a.prompt), `first answer ${t}`);
      expect(/[A-Z][a-z]{2} \d{1,2}/.test(t), `date ${t}`);
      const href = await items.first().locator('a').getAttribute('href');
      expect(href.startsWith('/dashboard/results?prompt=') && href.includes('model='), `link ${href}`);
      const pw = await panel.evaluate(el => el.getBoundingClientRect().width);
      const tw = await page.locator('.v3-src-all').evaluate(el => el.getBoundingClientRect().width);
      expect(pw > tw * 0.8, `panel ${pw} of ${tw}`);
      const m = await page.evaluate(measure);
      expect(m.sw <= m.vw + 1 && !m.bad.length, `overflow with row open: ${m.bad.join(' | ')}`);
      await row.locator('button[aria-expanded="true"]').click();
    });

    await check(`${tag} long domains are never cut`, async () => {
      const box = page.getByRole('searchbox', { name: 'Search sources' });
      await box.fill('legendoz');
      const dom = page.locator('.v3-src-table .v3-src-dom', { hasText: 'legendoztransportationservicesdetroitmetro.com' });
      expect((await dom.count()) === 1, 'long domain row');
      const cut = await dom.evaluate(el => el.scrollWidth > el.clientWidth + 1 || getComputedStyle(el).textOverflow === 'ellipsis');
      expect(!cut, 'long domain cut');
      await box.fill('');
    });

    await check(`${tag} top places to get listed with the real NAP result`, async () => {
      const items = page.locator('.v3-src-places-list li');
      expect((await items.count()) === rep.directories.length && rep.directories.length === 4, 'four directories');
      const text = await page.locator('.v3-src-places').innerText();
      expect(/bbb\.org[\s\S]*Listing matches/.test(text), 'bbb.org result');
      expect(/thumbtack\.com[\s\S]*Listing: wrong phone/.test(text), 'thumbtack result');
      expect((text.match(/Listing not checked/g) || []).length === rep.directories.filter(d => d.listing.state === 'not_checked').length, 'unchecked count');
      const link = items.first().getByRole('link', { name: /Open site/ });
      expect((await link.getAttribute('target')) === '_blank' && /^https:\/\//.test(await link.getAttribute('href')), 'open site link');
    });

    await check(`${tag} one primary button, no em dashes`, async () => {
      expect((await page.locator('.v3-main .v3-btn-primary').count()) === 1, `primary ${await page.locator('.v3-main .v3-btn-primary').count()}`);
      expect(!(await page.locator('.v3-main').innerText()).includes('\u2014'), 'em dash');
    });

    await check(`${tag} mix-up callout and See the answers`, async () => {
      const mix = page.locator('[data-testid="mixup"]');
      const t = await mix.innerText();
      expect(/AI may mix you up with other Cool Breeze firms/.test(t), `title ${t}`);
      for (const m of rep.mixups) expect(t.includes(m.site), `missing ${m.site}`);
      expect(rep.mixups.map(m => m.site).sort().join() === 'coolbreezeairtx.com,coolbreezeheatingdallas.com', `mixups ${rep.mixups.map(m => m.site)}`);
      await mix.getByRole('button', { name: 'See the answers' }).click();
      await page.locator('.v3-src-mixanswers [data-testid="answers"]').waitFor({ timeout: 10000 });
      expect(JSON.stringify((await rowSites(page)).sort()) === JSON.stringify(rep.mixups.map(m => m.site).sort()), 'table not filtered');
      const ans = await api(page, A, `days=30&sites=${rep.mixups.map(m => m.site).join(',')}`);
      expect((await page.locator('.v3-src-mixanswers li').count()) === Math.min(10, ans.answers.length), 'mix answers count');
      const m = await page.evaluate(measure);
      expect(m.sw <= m.vw + 1 && !m.bad.length, `overflow: ${m.bad.join(' | ')}`);
      await page.getByRole('button', { name: 'Show all sources' }).click();
    });

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `sources-${vp.width}.png`), fullPage: true });
      const row = page.locator('.v3-src-table tbody tr', { has: page.locator('th', { hasText: /^bbb\.org$/ }) });
      await row.locator('th').click();
      await page.locator('.v3-src-panel-row [data-testid="answers"] li').first().waitFor();
      await page.screenshot({ path: path.join(SHOTS, `sources-${vp.width}-open.png`), fullPage: true });
    }
    await ctx.close();
  }

  // Time range: 7 and 90 days change every number, and say so.
  {
    const { ctx, page } = await open(browser, VIEWPORTS[0]);
    await check('[1440] 90 days adds the site cited 40 days ago, 7 days drops it', async () => {
      expect(!(await api(page, A)).sources.some(s => s.site === 'cited-forty-days-ago.com'), '30 day data has it');
      await page.locator('.v3-src-range button', { hasText: '90 days' }).click();
      await page.waitForFunction(() => /Last 90 days/.test(document.querySelector('[data-testid="range"]')?.textContent || ''));
      await page.getByRole('searchbox', { name: 'Search sources' }).fill('forty');
      expect(JSON.stringify(await rowSites(page)) === '["cited-forty-days-ago.com"]', '90 days');
      await page.locator('.v3-src-range button', { hasText: '7 days' }).click();
      await page.waitForFunction(() => /Last 7 days/.test(document.querySelector('[data-testid="range"]')?.textContent || ''));
      const r7 = await api(page, A, 'days=7');
      expect((await page.locator('[data-testid="wins"]').innerText()).includes(String(r7.totalSources)), '7 day total');
    });
    await ctx.close();
  }

  // Add to fixes: confirm lists what is added, real rows for this client only, no duplicates.
  {
    const { ctx, page } = await open(browser, VIEWPORTS[0]);
    const recs = async (brand) => ((await (await page.request.get(`${BASE}/api/brands/${brand}/recommendations`)).json()).recommendations || []).filter(r => r.type === 'get_listed');
    await check('[1440] Add to fixes creates real fixes for this client, once', async () => {
      const beforeB = (await recs(B)).length;
      const rep = await api(page, A);
      await page.locator('.v3-src-places').getByRole('button', { name: 'Add to fixes' }).click();
      const dlg = page.locator('[role="dialog"].v3-src-modal');
      await dlg.waitFor();
      const t = await dlg.innerText();
      for (const d of rep.directories) expect(t.includes(`Get listed on ${d.site}`), `confirm misses ${d.site}`);
      const post = page.waitForResponse(r => /\/sources\/fixes$/.test(r.url()) && r.request().method() === 'POST');
      await dlg.getByRole('button', { name: /^Add \d+ fix/ }).click();
      const res = await post;
      expect(res.ok(), `POST ${res.status()}`);
      const body = await res.json();
      expect(body.brandId === A && body.added.length === rep.directories.length, `added ${JSON.stringify(body)}`);
      await dlg.waitFor({ state: 'detached' });
      const a = await recs(A);
      expect(a.length === rep.directories.length, `rows ${a.length}`);
      expect((await recs(B)).length === beforeB, 'client B changed');
      await page.waitForFunction(() => (document.querySelectorAll('.v3-src-places .in-fixes').length === 4));
      expect(await page.locator('.v3-src-places').getByRole('button', { name: 'Add to fixes' }).isDisabled(), 'button still enabled');
      // A second POST adds nothing.
      const j = await page.evaluate(async ([id, sites]) => (await fetch(`/api/brands/${id}/sources/fixes`, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sites }),
      })).json(), [A, rep.directories.map(d => d.site)]);
      expect(j.added.length === 0 && j.already.length === rep.directories.length, `second add ${JSON.stringify(j)}`);
      expect((await recs(A)).length === rep.directories.length, 'duplicate created');
    });
    await ctx.close();
  }

  // The sidebar switcher is the only client picker: changing it swaps all data.
  for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
    const { ctx, page, apiCalls } = await open(browser, vp);
    await check(`[${vp.width}] switching the client in the sidebar swaps every number`, async () => {
      const repB = await api(page, B);
      // Phones show the same switcher at the top of the screen.
      const btn = page.locator('.v3-brand-btn:visible').first();
      await btn.click();
      apiCalls.length = 0;
      await page.locator('.v3-brand-menu [role="menuitemradio"]', { hasText: 'Aspen Plumbing Co' }).click();
      await page.waitForSelector(`.v3-src[data-brand="${B}"] .v3-src-table tbody tr`, { timeout: 20000 });
      await page.keyboard.press('Escape').catch(() => {});
      expect((await page.locator('[data-testid="client-chip"]').innerText()).trim().endsWith('Aspen Plumbing Co'), 'chip');
      const sites = await rowSites(page);
      expect(!sites.includes('coolbreezehvac.com') && !sites.some(s => s.startsWith('denver-home-guide')), `A rows after switch: ${sites}`);
      expect(sites.includes('boulder-only-source-b.com'), 'B rows missing');
      expect(JSON.stringify(sites.slice().sort()) === JSON.stringify(repB.sources.filter(s => s.cites > 1 || repB.sources.every(x => x.cites === 1)).map(s => s.site).sort()), 'rows differ from API');
      const w = await page.locator('[data-testid="wins"]').innerText();
      expect(/was not cited in the last 30 days/.test(w) && !/most cited source/.test(w), `honest empty state: ${w}`);
      expect((await page.locator('[data-testid="mixup"]').count()) === 0, 'mix-up card shown for B');
      expect(apiCalls.length > 0 && apiCalls.every(u => u.includes(`/brands/${B}/`)), `calls ${apiCalls.join(' ')}`);
      const m = await page.evaluate(measure);
      expect(m.sw <= m.vw + 1 && !m.bad.length, `overflow: ${m.bad.join(' | ')}`);
    });
    // Leave the session on client A for the next suite.
    await page.goto(`${BASE}/dashboard/citations?brand=${A}`, { waitUntil: 'domcontentloaded' });
    await ctx.close();
  }

  await browser.close();

  // Remove the fixes this suite added to the local seed.
  try {
    const { Client } = require('pg');
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    await db.query("DELETE FROM recommendations WHERE brand_id = $1 AND type = 'get_listed'", [A]);
    await db.end();
  } catch (e) { console.log('  note: clean up skipped', e.message); }

  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length) { for (const f of failures) console.log('  -', f); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
