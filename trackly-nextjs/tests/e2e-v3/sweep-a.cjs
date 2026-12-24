/**
 * Sweep A: checks for five things seen live, at 1440x900 and 390x844.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/sweep-a.cjs
 *
 *  A1 Reports: the positive line counts the tracked rivals, the same count
 *     the Rivals page shows.
 *  A2 Overview "Your rank": each rival reads exactly as on the Rivals
 *     leaderboard (saved business name, else the plain domain).
 *  A3 Reports: "Send your client a win" only with a real gain.
 *  A4 Audits and Rivals: a skeleton while the client list loads, never the
 *     "pick a client" note or another site's check.
 *  A5 Rank tracking: one 401 on first load is renewed and retried; the
 *     user never reads "Authentication required".
 *
 * Where a state needs data the seed does not hold, the real API response is
 * fetched and only that part is changed. Never starts a scan, an audit or a
 * rank check: every write except sign-in and session refresh is blocked.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { Client } = require('pg');
const { seedRank } = require('./seed-rank.cjs');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
const A = 'seed_brand_1';
const EMAIL = 'owner@test.dev';
const PASSWORD = 'Passw0rd!Passw0rd';
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

const failures = [];
let passes = 0;
async function check(name, fn) {
  try { await fn(); passes++; console.log('  ok  ', name); } catch (e) { failures.push(`${name}: ${String(e.message).split('\n')[0]}`); console.log('  FAIL', name, String(e.message).split('\n')[0]); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
async function noOverflow(page) {
  const m = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const main = document.querySelector('.v3-main');
    return { vw, sw: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth), mainSw: main ? main.scrollWidth : 0, mainCw: main ? main.clientWidth : 0 };
  });
  expect(m.sw <= m.vw + 1 && m.mainSw <= m.mainCw + 1, `overflow vw=${m.vw} doc=${m.sw} main=${m.mainSw}/${m.mainCw}`);
}
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name), fullPage: true }); } };

let storageState = null;
let ipN = 0;
const WRITES = [];
async function context(browser, vp) {
  const ctx = await browser.newContext({
    viewport: vp, timezoneId: 'UTC', storageState: storageState || undefined,
    extraHTTPHeaders: { 'x-real-ip': `10.230.${vp.width === 390 ? 1 : 0}.${++ipN}` },
  });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  const page = await ctx.newPage();
  await page.route(/\/api\//, (route, req) => {
    if (req.method() === 'GET' || req.method() === 'HEAD' || /\/api\/auth\//.test(req.url())) return route.fallback();
    WRITES.push(`${req.method()} ${new URL(req.url()).pathname}`);
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
  if (!storageState) {
    const r = await page.request.post(BASE + '/api/auth/login', { data: { email: EMAIL, password: PASSWORD }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error('login failed ' + r.status());
    storageState = await ctx.storageState();
  }
  return { ctx, page };
}
async function patchJson(page, pattern, change) {
  await page.route(pattern, async (route, req) => {
    if (req.method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    let json;
    try { json = await res.json(); } catch { return route.fulfill({ response: res }); }
    change(json);
    return route.fulfill({ response: res, json });
  });
}
const go = (page, p) => page.goto(BASE + p, { waitUntil: 'domcontentloaded', timeout: 60000 });

/** The Rivals leaderboard: label and web address of every tracked rival. */
async function board(page, brand) {
  await go(page, `/dashboard/competitors?brand=${brand}`);
  await page.waitForSelector('.cv3-biz-name', { timeout: 30000 });
  return page.evaluate(() => [...document.querySelectorAll('tr[data-rival]')].map(tr => ({ label: tr.querySelector('.cv3-biz-name').textContent.trim(), me: false })));
}

async function rivalsAndRank(browser, vp, brand, what) {
  const tag = `[${vp.width}] A2 ${what}:`;
  const { ctx, page } = await context(browser, vp);
  const rows = await board(page, brand);
  const rivals = rows.filter(r => !r.me).map(r => r.label);
  await go(page, `/dashboard?brand=${brand}`);
  await page.waitForSelector('section[aria-labelledby="v3-rivals-t"] .v3-list2 li', { timeout: 30000 });
  const card = await page.evaluate(() => [...document.querySelectorAll('section[aria-labelledby="v3-rivals-t"] .v3-list2 li:not(.me) .v3-list2-name')].map(n => n.textContent.trim()));
  await check(`${tag} every rival on "Your rank" reads as on the Rivals leaderboard`, async () => {
    expect(rivals.length > 0 && card.length === rivals.length, `card ${card.length}, board ${rivals.length}`);
    expect(JSON.stringify([...card].sort()) === JSON.stringify([...rivals].sort()), `card ${card.join(' | ')} vs board ${rivals.join(' | ')}`);
    const big = norm(await page.locator('.v3-rank2-big b').innerText());
    expect(big.endsWith(`of ${rivals.length + 1}`), `rank line "${big}" with ${rivals.length} rivals`);
    await noOverflow(page);
  });
  await shot(page, `sweep-a2-${what.replace(/\W+/g, '-')}-${vp.width}.png`);
  await ctx.close();
  return rivals;
}

/** Rivals saved as web addresses, one with a business name: the real client, with only its rival list changed. */
async function savedNames(browser, vp) {
  const tag = `[${vp.width}] A2`;
  const { ctx, page } = await context(browser, vp);
  await patchJson(page, new RegExp(`/api/brands/${A}(\\?|$)`), (json) => {
    const b = json.brand || json;
    b.competitors = ['firstcalljewel.com', 'https://www.easymixconcrete.com/', 'a1heating.co.uk', 'BlueFlame HVAC'];
    b.competitorNames = { 'https://www.easymixconcrete.com/': 'EasyMix Concrete UK Ltd' };
  });
  await go(page, `/dashboard?brand=${A}`);
  await page.waitForSelector('section[aria-labelledby="v3-rivals-t"] .v3-list2 li', { timeout: 30000 });
  await check(`${tag} the saved business name exactly, else the plain domain, never a guessed name`, async () => {
    const card = await page.evaluate(() => [...document.querySelectorAll('section[aria-labelledby="v3-rivals-t"] .v3-list2 li:not(.me)')].map(li => ({
      name: li.querySelector('.v3-list2-name').textContent.trim(), sub: (li.querySelector('.v3-list2-sub') || { textContent: '' }).textContent.trim() })));
    const by = Object.fromEntries(card.map(c => [c.name, c.sub]));
    expect(JSON.stringify(Object.keys(by).sort()) === JSON.stringify(['BlueFlame HVAC', 'EasyMix Concrete UK Ltd', 'a1heating.co.uk', 'firstcalljewel.com']), `names: ${Object.keys(by).join(' | ')}`);
    expect(by['EasyMix Concrete UK Ltd'] === 'easymixconcrete.com', `second line "${by['EasyMix Concrete UK Ltd']}"`);
    expect(by['firstcalljewel.com'] === '' && by['a1heating.co.uk'] === '', 'a domain printed twice');
    const text = await page.locator('.v3-main').innerText();
    expect(!/Firstc|A1heating|Easymix Concrete(?! UK)|Jewel\b/.test(text), 'a guessed name is on the page');
    expect(/of 5/.test(await page.locator('.v3-rank2-big b').innerText()), 'rank counts the 4 tracked rivals');
    await noOverflow(page);
  });
  await shot(page, `sweep-a2-saved-names-${vp.width}.png`);
  await ctx.close();
}

async function reports(browser, vp, tracked) {
  const tag = `[${vp.width}]`;
  // A1: the neutral heading shows the positive line; it must count the tracked rivals.
  {
    const { ctx, page } = await context(browser, vp);
    let positive = null;
    await patchJson(page, /\/api\/brands\/[^/]+\/report\/page/, (json) => { positive = json.positive; json.lastChange = -5; json.progress.state = 'baseline'; json.progress.delta = null; });
    await go(page, `/dashboard/reports?brand=${A}`);
    await page.locator('[data-testid="hero-title"]').waitFor({ timeout: 30000 });
    await check(`${tag} A1 the Reports line counts the ${tracked} tracked rivals`, async () => {
      const m = String(positive || '').match(/all (\d+) tracked rivals|#2 of (\d+) against/);
      if (m) expect(Number(m[1] || m[2] - 1) === tracked, `"${positive}" but ${tracked} rivals are tracked`);
      if (positive) expect(norm(await page.locator('[data-testid="hero-positive"]').innerText()) === positive, 'the line on the page is not the data');
    });
    await check(`${tag} A3 down since the last scan, baseline still being set: the neutral heading`, async () => {
      expect(norm(await page.locator('[data-testid="hero-title"]').innerText()) === 'Send your client this month’s report', 'heading');
      expect(!/Send your client a win/.test(await page.locator('.v3-main').innerText()), '"a win" on the page');
      await noOverflow(page);
    });
    await shot(page, `sweep-a3-reports-${vp.width}.png`);
    await ctx.close();
  }
  for (const [name, change, want] of [['up since the last scan', 4, 'Send your client a win'], ['no change', 0, 'Send your client this month’s report'], ['one scan', null, 'Send your client this month’s report']]) {
    const { ctx, page } = await context(browser, vp);
    await patchJson(page, /\/api\/brands\/[^/]+\/report\/page/, (json) => { json.lastChange = change; json.progress.state = 'baseline'; json.progress.delta = null; });
    await go(page, `/dashboard/reports?brand=${A}`);
    await page.locator('[data-testid="hero-title"]').waitFor({ timeout: 30000 });
    await check(`${tag} A3 ${name}: "${want}"`, async () => {
      expect(norm(await page.locator('[data-testid="hero-title"]').innerText()) === want, `heading "${await page.locator('[data-testid="hero-title"]').innerText()}"`);
    });
    await ctx.close();
  }
}

async function loadingState(browser, vp) {
  const tag = `[${vp.width}] A4`;
  for (const [p, ready, name] of [
    ['/dashboard/audits/page', `.av3-page[data-brand="${A}"][data-ready="yes"]`, 'Audits'],
    ['/dashboard/audits/listings', `.av3-page[data-brand="${A}"]`, 'Listings'],
    ['/dashboard/competitors', '.cv3-biz-name', 'Rivals'],
  ]) {
    const { ctx, page } = await context(browser, vp);
    // The client list takes 3 seconds, as on a cold start.
    let release;
    const held = new Promise(r => { release = r; });
    await page.route(/\/api\/brands(\?|$)/, async (route) => { await held; return route.fallback(); });
    await go(page, `${p}?brand=${A}`);
    await page.waitForSelector('.v3-main', { timeout: 30000 });
    await page.waitForTimeout(2500);
    await check(`${tag} ${name}: a skeleton while the client list loads, no "pick a client", no other site`, async () => {
      const text = await page.locator('.v3-main').innerText();
      expect(!/Pick a client/i.test(text), '"Pick a client" while loading');
      expect(!/livesov\.com|not linked to a client/i.test(text), 'an unlinked check while loading');
      expect(await page.locator('[data-testid="unlinked"]').count() === 0, 'unlinked block while loading');
      expect(await page.locator('.v3-main .v3-skel').count() > 0, 'no skeleton');
    });
    await shot(page, `sweep-a4-${name}-loading-${vp.width}.png`);
    release();
    await check(`${tag} ${name}: then the picked client, with no unlinked block`, async () => {
      await page.waitForSelector(ready, { timeout: 30000 });
      const text = await page.locator('.v3-main').innerText();
      expect(!/Pick a client/i.test(text) && !/livesov\.com/.test(text), 'no-client state after load');
      if (p === '/dashboard/audits/page') {
        expect(await page.locator('.v3-main input[type="url"], .v3-main input[type="text"]').first().inputValue() !== '', 'the Check this page box is not prefilled');
        expect(norm(await page.locator('.v3-main .v3-btn-primary:visible').first().innerText()) === 'Check this page', 'primary button');
      }
      await noOverflow(page);
    });
    await ctx.close();
  }
}

async function rankAuth(browser, vp) {
  const tag = `[${vp.width}] A5`;
  const { ctx, page } = await context(browser, vp);
  // The access cookie ran out between the session check and the page's first request.
  let failed = 0, refreshed = 0;
  await page.route(/\/api\/rank\/sites(\?|$)/, (route) => {
    if (failed++ === 0) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Authentication required"}' });
    return route.fallback();
  });
  page.on('request', (r) => { if (/\/api\/auth\/refresh/.test(r.url())) refreshed++; });
  let sawError = false;
  await page.exposeFunction('__sawAuthError', () => { sawError = true; });
  await page.addInitScript(() => {
    new MutationObserver(() => { if (/Authentication required/.test(document.body ? document.body.innerText : '')) window.__sawAuthError(); })
      .observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  });
  await go(page, `/dashboard/rank-tracking?brand=${A}`);
  await check(`${tag} a 401 on the first request is renewed and retried; the page loads`, async () => {
    await page.locator('[data-testid="rk-site-change"]').first().waitFor({ timeout: 30000 });
    expect(failed >= 2, `the request was not sent again (${failed})`);
    expect(refreshed >= 1, 'the session was not renewed');
    expect(!sawError, '"Authentication required" was on the screen');
    expect(!/Authentication required|Try again/.test(await page.locator('.v3-main').innerText()), 'error card on the page');
    await noOverflow(page);
  });
  await ctx.close();
}

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/livesov' });
  await db.connect();
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    { const { ctx, page } = await context(browser, VIEWPORTS[0]); await page.request.get(BASE + '/api/rank/sites'); await ctx.close(); }
    await seedRank(db);
    for (const vp of VIEWPORTS) {
      const tracked = await rivalsAndRank(browser, vp, A, 'named rivals');
      await savedNames(browser, vp);
      await reports(browser, vp, tracked.length);
      await loadingState(browser, vp);
      await rankAuth(browser, vp);
    }
  } finally {
    await db.end();
    await browser.close();
  }
  console.log(`\nsweep-a: ${passes} passed, ${failures.length} failed. Blocked writes: ${WRITES.length} (${[...new Set(WRITES)].join(', ') || 'none'})`);
  if (failures.length) { console.log(failures.map(f => ' - ' + f).join('\n')); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
