/**
 * Competitors (v3): Rivals, Trend, Engine health at 1440x900, 1024 and 390.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/competitors.cjs
 *
 * Asserts per viewport: no horizontal overflow, at most one primary button
 * per view, sticky tab row, client chip, no em dashes. Then: the rivals saved
 * as web addresses are counted and flagged, "Fix names first" until names are
 * fixed, Fix names changes the read (no scan), Not rivals group and moving a
 * host back, Track and Remove (with confirm) against the real endpoint, plan
 * limit message, Trend from the first scan with the brand's goal and the same
 * change as the Overview, Engine health counts, old URLs redirect with
 * ?brand=, and the sidebar switcher swaps every number.
 * Never starts a scan: POSTs to run/scan/audit routes are blocked, and every
 * change made here is put back at the end.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots).
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const BRAND = 'seed_brand_3';
const URL_RIVALS = ['bryant.com/en/us', 'aireserv.com/billings', 'aireserv.com/'];
const NOT_RIVALS = ['book.housecallpro.com', 'markets.financialcontent.com', 'todayshomeowner.com', 'lennox.com'];
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 390, height: 844 },
];

// What /engine-health returns (summarizeEngines) for a scan shaped like a
// real one: Google AI Overview timed out on 11 of 20 calls and showed no AI
// Overview for 2 of the 9 that answered; Grok was stopped by a rejected key.
const eng = (name, sov, answered, failed, extra = {}) => ({
  name, state: answered ? 'ok' : 'no-answers', total: 20, answered, failed, mentions: Math.round((sov / 100) * answered),
  sov, delta: 0, hasPrev: false, spark: [sov], failure: null, partial: false, notShown: 0, ...extra,
});
const HEALTH_H = {
  brandId: BRAND, scanTime: '2026-12-24T06:20:11.408Z',
  engines: [
    eng('Gemini', 55, 20, 0),
    eng('Google AI Overview', 33, 9, 11, {
      partial: true, notShown: 2,
      failure: { kind: 'timeout', detail: 'Google AI Overview timed out after 180004ms', text: 'Google AI Overview took too long to answer 11 of 20 questions in the scan.', fix: 'Nothing to change. The next scan asks again. If it repeats on every scan, check the service that reads Google AI Overview.' },
    }),
    eng('Google AI Mode', 31, 16, 4),
    eng('ChatGPT', 0, 20, 0), eng('Claude', 0, 20, 0),
    eng('Perplexity', 0, 0, 20, { failure: { kind: 'credits', detail: 'You exceeded your current quota', text: 'The Perplexity account used for your scans is out of credits or hit its spending limit, so Perplexity refused every question. This is not your plan or your brand.', fix: 'Top up the Perplexity account or raise its spending limit. The next scan picks it up.' } }),
    eng('Grok', 0, 0, 20, { failure: { ours: true, kind: 'stopped', detail: 'Circuit breaker open for API key - too many auth failures', text: 'Grok rejected the key or account used for your scans several times in a row (a bad key, or the account is out of credit), so we stopped asking it and every question went unanswered. This is not your plan or your brand.', fix: "Check the Grok account balance first, then its API key. Grok's exact words were not saved for this scan. The next scan saves them." } }),
  ],
};

const failures = [];
let passes = 0;
async function check(name, fn) {
  try { await fn(); passes++; console.log('  ok  ', name); } catch (e) { failures.push(`${name}: ${e.message.split('\n')[0]}`); console.log('  FAIL', name, e.message.split('\n')[0]); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

function measure() {
  const vw = document.documentElement.clientWidth;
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
  const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  return { vw, sw, mainSw: main ? main.scrollWidth : 0, mainCw: main ? main.clientWidth : 0, bad: bad.slice(0, 5) };
}

let storageState = null;
async function open(browser, vp, url, opts = {}) {
  const ctx = await browser.newContext({ viewport: vp, reducedMotion: 'reduce', storageState: opts.fresh ? undefined : storageState || undefined });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: opts.ui || 'v3', url: BASE }]);
  const page = await ctx.newPage();
  await page.route(/\/api\/brands\/[^/]+\/(run|scan|audit|fixes\/scan|reprocess-competitors)/, (route, req) => req.method() === 'GET'
    ? route.continue()
    : route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' }));
  const email = opts.email || 'owner@test.dev';
  if (opts.fresh || !storageState) {
    const r = await page.request.post(BASE + '/api/auth/login', { data: { email, password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error('login failed ' + r.status());
    if (!opts.fresh) storageState = await ctx.storageState();
  }
  if (url) await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  return { ctx, page };
}

async function ready(page, tab) {
  await page.waitForSelector(`.cv3-page[data-tab="${tab}"]`, { timeout: 30000 });
  await page.waitForTimeout(300);
}

async function common(page, tag, tab) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `competitors-${tab}-${tag.replace(/\W/g, '')}.png`), fullPage: false });
  await check(`${tag} no horizontal overflow`, async () => {
    const m = await page.evaluate(measure);
    expect(m.sw <= m.vw + 1 && m.mainSw <= m.mainCw + 1 && m.bad.length === 0, `overflow vw=${m.vw} sw=${m.sw} main=${m.mainSw}/${m.mainCw} ${m.bad.join(', ')}`);
  });
  await check(`${tag} at most one primary button`, async () => {
    const n = await page.locator('.v3-main .v3-btn-primary:visible').count();
    expect(n <= 1, `${n} primary buttons`);
  });
  await check(`${tag} client chip under the title, no em dashes`, async () => {
    const chip = await page.locator('[data-testid="client-chip"]').innerText();
    const side = await page.locator('.v3-brand-name').first().innerText();
    expect(chip.trim() && side.includes(chip.trim().split('\n').pop()), `chip "${chip}" vs sidebar "${side}"`);
    expect(!/\u2014/.test(await page.locator('.v3-main').innerText()), 'em dash in page');
  });
  await check(`${tag} three tabs, sticky while scrolling`, async () => {
    const labels = (await page.locator('.v3-tabs-wrap a').allInnerTexts()).map(s => s.trim());
    expect(JSON.stringify(labels) === JSON.stringify(['Rivals', 'Trend', 'Engine health']), `tabs ${labels}`);
    const before = await page.locator('.v3-tabs-wrap').evaluate(el => el.getBoundingClientRect().top);
    await page.locator('.v3-main').evaluate(el => { el.scrollTo({ top: 600, behavior: 'instant' }); });
    await page.waitForTimeout(300);
    const pos = await page.locator('.v3-tabs-wrap').evaluate(el => ({ top: el.getBoundingClientRect().top, sticky: getComputedStyle(el).position }));
    const canScroll = await page.locator('.v3-main').evaluate(el => el.scrollHeight > el.clientHeight + 20);
    await page.locator('.v3-main').evaluate(el => { el.scrollTo({ top: 0, behavior: 'instant' }); });
    expect(pos.sticky === 'sticky', `position ${pos.sticky}`);
    if (canScroll) expect(pos.top >= 54 && pos.top <= 66, `tab row scrolled away: top ${pos.top} (was ${before})`);
  });
}

async function api(page, method, url, data) {
  const csrf = (await page.context().cookies(BASE)).find(c => /livesov_csrf$/.test(c.name));
  const headers = { Origin: BASE, ...(method !== 'GET' && csrf ? { 'x-csrf-token': csrf.value } : {}) };
  const r = await page.request.fetch(BASE + url, { method, data, headers });
  if (method !== 'GET' && !r.ok()) throw new Error(`${method} ${url} ${r.status()}`);
  return { status: r.status(), body: await r.json().catch(() => ({})) };
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  const restore = [];
  try {
    for (const vp of VIEWPORTS) {
      const tag = `[${vp.width}]`;
      const { ctx, page } = await open(browser, vp, `/dashboard/competitors?brand=${BRAND}`);
      await ready(page, 'rivals');
      await common(page, `${tag} Rivals`, 'rivals');
      await check(`${tag} Rivals: URL-saved rivals counted, flagged, share held back`, async () => {
        await page.waitForSelector('[data-testid="leaderboard"]');
        const notice = await page.locator('[data-testid="names-notice"]').innerText();
        expect(/3 tracked rivals were saved as web addresses/.test(notice), `notice: ${notice}`);
        for (const r of URL_RIVALS) {
          const row = page.locator(`tr[data-rival="${r}"]`);
          expect(await row.count() === 1, `row ${r}`);
          expect(/Name needs fixing/.test(await row.innerText()), `${r} not flagged`);
        }
        const bryant = await page.locator('tr[data-rival="bryant.com/en/us"] td').first().innerText();
        expect(/^\d+%$/.test(bryant.trim()) && bryant.trim() !== '0%', `bryant named ${bryant}`);
        const me = await page.locator('tr.cv3-me').innerText();
        expect(/Fix names first/.test(me) && /You/.test(me), `brand row: ${me}`);
        expect(await page.locator('[data-testid="wins"]').count() === 0, 'wins shown before names fixed');
      });
      await check(`${tag} Rivals: brands, booking and news sites sit in Not rivals`, async () => {
        const cited = await page.locator('.cv3-cited').innerText();
        for (const h of NOT_RIVALS) expect(!cited.includes(h), `${h} listed as a rival`);
        expect(cited.includes('frostyairbillings.com'), 'local rival missing');
        expect(/polarairpros\.com/.test(await page.locator('.cv3-watch').innerText()), 'rival to watch');
        await page.locator('[data-testid="not-rivals-toggle"]').click();
        const nr = await page.locator('[data-testid="not-rivals"]').innerText();
        for (const h of NOT_RIVALS) expect(nr.includes(h), `${h} missing from Not rivals`);
        await page.locator('[data-testid="not-rivals-toggle"]').click();
      });
      await ctx.close();

      for (const [url, tab] of [['/dashboard/competitors/trend', 'trend'], ['/dashboard/competitors/engines', 'engines']]) {
        const o = await open(browser, vp, `${url}?brand=${BRAND}`);
        await ready(o.page, tab);
        await common(o.page, `${tag} ${tab}`, tab);
        await o.ctx.close();
      }
    }

    // Trend: first scan, goal, change identical to the Overview.
    {
      const { ctx, page } = await open(browser, VIEWPORTS[0], `/dashboard/competitors/trend?brand=${BRAND}`);
      await ready(page, 'trend');
      await check('[1440] Trend starts at the first scan, one subtitle, brand goal, 7/30/90', async () => {
        const t = (await api(page, 'GET', `/api/brands/${BRAND}/sov-trend`)).body;
        const ps = await api(page, 'GET', `/api/brands/${BRAND}/rivals`);
        expect(ps.status === 200, 'rivals api');
        expect(t.points.length >= 7, `points ${t.points.length}`);
        const firstRow = Date.now() - t.firstScan;
        expect(firstRow > 26 * 86400_000, `chart starts ${Math.round(firstRow / 86400_000)} days ago, archived scans missing`);
        expect(t.goal === 60, `goal ${t.goal}`);
        expect((await page.locator('.cv3-goal-t').textContent()).trim() === 'Goal 60%', 'goal line');
        expect((await page.locator('.cv3-sub').count()) === 1, 'one subtitle');
        const n7 = Number(await page.locator('[data-testid="trend-chart"]').getAttribute('data-points'));
        await page.getByRole('button', { name: '30 days' }).click();
        const n30 = Number(await page.locator('[data-testid="trend-chart"]').getAttribute('data-points'));
        expect(n30 === t.points.length && n7 < n30, `7d ${n7}, 30d ${n30}, all ${t.points.length}`);
        const labels = await page.locator('.cv3-chart text.cv3-tick').allTextContents();
        expect(labels.some(l => /^[A-Z][a-z]{2} \d{1,2}$/.test(l)), `date labels ${labels}`);
        expect(labels.filter(l => /^[A-Z][a-z]{2} \d{1,2}$/.test(l)).length <= 6, 'too many date labels');
      });
      await check('[1440] Trend change matches the Overview', async () => {
        const text = await page.locator('[data-testid="trend-change"]').innerText();
        const sov = Number((text.match(/(\d+)% in the last scan/) || [])[1]);
        const m = text.match(/(Up|Down) (\d+) points?/);
        const delta = m ? (m[1] === 'Up' ? 1 : -1) * Number(m[2]) : 0;
        await page.goto(`${BASE}/dashboard?brand=${BRAND}`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-testid="v3-hero-score"]', { timeout: 30000 });
        await page.waitForTimeout(800);
        const hero = await page.locator('[data-testid="v3-hero-score"]').getAttribute('aria-label');
        const main = await page.locator('.v3-main').innerText();
        const om = main.match(/(Up|Down) (\d+) points? since your last scan/);
        const odelta = om ? (om[1] === 'Up' ? 1 : -1) * Number(om[2]) : 0;
        expect(hero === `${sov}%`, `overview ${hero}, trend ${sov}%`);
        expect(odelta === delta, `overview change ${odelta}, trend ${delta}`);
      });
      await ctx.close();
    }

    // Engine health.
    {
      const { ctx, page } = await open(browser, VIEWPORTS[0], `/dashboard/competitors/engines?brand=${BRAND}`);
      await ready(page, 'engines');
      await check('[1440] Engine health: N of M answering, failed engine not called Worst, See why', async () => {
        const sub = await page.locator('[data-testid="engines-answering"]').innerText();
        expect(/^6 of 7 engines answering/.test(sub.trim()), `sub ${sub}`);
        const rows = await page.locator('[data-testid="engine-table"] tbody tr').count();
        const names = await page.locator('[data-testid="engine-table"] tbody tr').evaluateAll(t => t.map(r => r.getAttribute('data-engine')));
        expect(rows === 7 && new Set(names).size === 7, `rows ${names}`);
        expect((await page.locator('.cv3-ei svg').count()) >= 7, 'engine icons');
        const grok = await page.locator('tr[data-engine="Grok"]').innerText();
        expect(/Not answering/.test(grok) && /4 of 4 calls failed/.test(grok), `grok row ${grok}`);
        expect(!/Worst/i.test(await page.locator('.v3-main').innerText()), 'Worst shown');
        await page.locator('tr[data-engine="Grok"] button', { hasText: 'See why' }).click();
        await page.waitForTimeout(200);
        expect(/rate limit/i.test(await page.locator('.v3-main').innerText()), 'See why reason');
      });
      await ctx.close();
    }

    // Engine health states (PR H), shaped like a real stored scan: an engine
    // that timed out on 11 of 20 calls, Google answers with no AI Overview,
    // and an engine stopped by a rejected key. The page is fed the stored
    // summary; nothing is scanned.
    for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
      const { ctx, page } = await open(browser, vp, null);
      await page.route('**/api/brands/*/engine-health*', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(HEALTH_H) }));
      await page.goto(`${BASE}/dashboard/competitors/engines?brand=${BRAND}`, { waitUntil: 'domcontentloaded' });
      await ready(page, 'engines');
      await check(`[${vp.width}] Engine health: Partly answering with the count, no AI Overview note, true cause in See why`, async () => {
        const aio = page.locator('tr[data-engine="Google AI Overview"]');
        const t = await aio.innerText();
        expect(/Partly answering/.test(t) && !/Working/.test(t), `aio chip: ${t}`);
        expect(/9 of 20 calls answered, 11 failed/.test(t), `aio count: ${t}`);
        expect(/No AI Overview shown for 2 of 20 questions/.test(t) && /not a failed call/.test(t), `aio note: ${t}`);
        expect((await aio.getAttribute('data-state')) === 'partial', 'aio state');
        const mode = await page.locator('tr[data-engine="Google AI Mode"]').innerText();
        expect(/Working/.test(mode) && /16 of 20 calls answered, 4 failed/.test(mode) && !/See why/.test(mode), `mode row: ${mode}`);
        await aio.locator('button', { hasText: 'See why' }).click();
        await page.waitForTimeout(200);
        let pop = await page.locator('.v3-why-pop').innerText();
        expect(/took too long to answer 11 of 20 questions/.test(pop), `aio why: ${pop}`);
        await page.keyboard.press('Escape');
        const grok = page.locator('tr[data-engine="Grok"]');
        expect(/Not answering/.test(await grok.innerText()) && /20 of 20 calls failed/.test(await grok.innerText()), 'grok row');
        await grok.locator('button', { hasText: 'See why' }).click();
        await page.waitForTimeout(200);
        pop = await page.locator('.v3-why-pop').innerText();
        expect(/rejected the key or account used for your scans several times in a row/.test(pop), `grok why: ${pop}`);
        expect(/What to do:/.test(pop) && /Check the Grok account balance first/.test(pop), `grok fix: ${pop}`);
        // Our own stop text is labelled as ours, never as the provider's words.
        expect(/Our note:\s*Circuit breaker open/.test(pop) && !/Provider said/.test(pop), `grok label: ${pop}`);
        await page.keyboard.press('Escape');
        await page.locator('tr[data-engine="Perplexity"] button', { hasText: 'See why' }).click();
        await page.waitForTimeout(200);
        pop = await page.locator('.v3-why-pop').innerText();
        expect(/Provider said:\s*You exceeded your current quota/.test(pop) && !/Our note/.test(pop), `perplexity label: ${pop}`);
        await page.keyboard.press('Escape');
        const all = await page.locator('.v3-main').innerText();
        expect(!/\u2014/.test(all), 'em dash');
        const m = await page.evaluate(measure);
        expect(m.bad.length === 0, `overflow ${m.bad.slice(0, 3).join('; ')}`);
      });
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `engine-health-h-${vp.width}.png`), fullPage: true });
      await ctx.close();
    }

    // Old URLs redirect in v3 and keep ?brand=; classic keeps its pages.
    {
      const { ctx, page } = await open(browser, VIEWPORTS[0], null);
      await check('old URLs redirect to the new tabs and keep ?brand=', async () => {
        for (const [from, to] of [['/dashboard/trends', '/dashboard/competitors/trend'], ['/dashboard/volatility', '/dashboard/competitors/trend'], ['/dashboard/platforms', '/dashboard/competitors/engines']]) {
          await page.goto(`${BASE}${from}?brand=${BRAND}`, { waitUntil: 'domcontentloaded' });
          const u = new URL(page.url());
          expect(u.pathname === to && u.searchParams.get('brand') === BRAND, `${from} -> ${page.url()}`);
        }
      });
      await ctx.close();
      const c = await open(browser, VIEWPORTS[0], `/dashboard/trends?brand=${BRAND}`, { ui: 'classic' });
      await check('classic keeps the old pages', async () => {
        await c.page.waitForTimeout(2500);
        expect(new URL(c.page.url()).pathname === '/dashboard/trends', `classic redirected to ${c.page.url()}`);
        await c.page.goto(`${BASE}/dashboard/competitors`, { waitUntil: 'domcontentloaded' });
        await c.page.waitForTimeout(2500);
        expect((await c.page.locator('.cv3-page').count()) === 0, 'v3 page in classic');
      });
      await c.ctx.close();
    }

    // Switcher swaps all data, and only the selected client is ever requested.
    {
      const { ctx, page } = await open(browser, VIEWPORTS[0], `/dashboard/competitors?brand=${BRAND}`);
      await ready(page, 'rivals');
      await page.waitForSelector('[data-testid="leaderboard"]');
      await check('[1440] sidebar switcher swaps every list and number', async () => {
        const before = await page.locator('.cv3-page').innerText();
        const seen = [];
        page.on('request', r => { const m = r.url().match(/\/api\/brands\/([^/?]+)\/(rivals|sov-trend|engine-health)/); if (m) seen.push(m[1]); });
        await page.locator('.v3-side-col .v3-brand-btn').click();
        await page.locator('.v3-brand-menu [role="option"]', { hasText: 'Cool Breeze HVAC' }).click();
        await page.waitForFunction(() => /Cool Breeze/.test(document.querySelector('[data-testid="client-chip"]')?.textContent || ''), null, { timeout: 15000 });
        await page.waitForSelector('[data-testid="leaderboard"]', { timeout: 15000 });
        const after = await page.locator('.cv3-page').innerText();
        expect(after !== before, 'page did not change');
        expect(/Polar Air Pros/.test(after) && !/bryant\.com/.test(after) && !/Big Sky/.test(after), 'old client data left on the page');
        expect(seen.length > 0 && seen.every(id => id === 'seed_brand_1'), `requests for ${seen}`);
        await page.locator('.v3-tabs-wrap a', { hasText: 'Engine health' }).click();
        await ready(page, 'engines');
        expect(/Cool Breeze/.test(await page.locator('[data-testid="client-chip"]').innerText()), 'chip on engine tab');
        expect(/^6 of 7 engines answering/.test((await page.locator('[data-testid="engines-answering"]').innerText()).trim()), 'brand 1 engines');
      });
      await ctx.close();
    }

    // Owner actions: Fix names, Track, Remove, Move to rivals. All put back after.
    {
      const { ctx, page } = await open(browser, VIEWPORTS[0], `/dashboard/competitors?brand=${BRAND}`);
      await ready(page, 'rivals');
      await page.waitForSelector('[data-testid="leaderboard"]');
      const orig = (await api(page, 'GET', `/api/brands/${BRAND}`)).body.brand || {};
      restore.push(async () => api(page, 'PUT', `/api/brands/${BRAND}`, { competitors: orig.competitors, competitorNames: orig.competitorNames || {}, rivalHostOverrides: orig.rivalHostOverrides || {} }));
      await check('[1440] Fix names: saving names changes the read, no scan, answers untouched', async () => {
        const scansBefore = (await api(page, 'GET', `/api/brands/${BRAND}/sov-trend`)).body.points.length;
        const puts = [];
        page.on('request', r => { if (r.method() !== 'GET' && /\/api\//.test(r.url())) puts.push(`${r.method()} ${new URL(r.url()).pathname}`); });
        await page.getByRole('button', { name: 'Fix names' }).click();
        const dlg = page.getByRole('dialog');
        const names = ['Bryant', 'Aire Serv of Billings', 'Aire Serv'];
        const inputs = dlg.locator('input');
        for (let i = 0; i < 3; i++) await inputs.nth(i).fill(names[i]);
        await dlg.getByRole('button', { name: 'Save names' }).click();
        await page.waitForSelector('[data-testid="wins"]', { timeout: 15000 });
        expect(await page.locator('[data-testid="names-notice"]').count() === 0, 'notice still shown');
        const me = await page.locator('tr.cv3-me').innerText();
        expect(!/Fix names first/.test(me) && /\d+%/.test(me), `brand row ${me}`);
        expect((await page.locator('tr[data-rival="bryant.com/en/us"]').innerText()).includes('Bryant'), 'name shown');
        expect(puts.every(p => p === `PUT /api/brands/${BRAND}`), `unexpected writes ${puts}`);
        const scansAfter = (await api(page, 'GET', `/api/brands/${BRAND}/sov-trend`)).body.points.length;
        expect(scansAfter === scansBefore, 'scan count changed');
      });
      await check('[1440] Track this rival, then Remove from the ... menu with a confirm', async () => {
        await page.getByTestId('track-watch').click();
        await page.waitForSelector('tr[data-rival="polarairpros.com"]', { timeout: 15000 });
        const row = page.locator('tr[data-rival="polarairpros.com"]');
        await row.getByRole('button', { name: /More for/ }).click();
        await page.getByRole('menuitem', { name: 'Remove rival' }).click();
        expect(/Remove .* from tracked rivals\?/.test(await page.locator('.cv3-pop').innerText()), 'confirm text');
        await page.locator('.cv3-pop').getByRole('button', { name: 'Remove' }).click();
        await page.waitForSelector('tr[data-rival="polarairpros.com"]', { state: 'detached', timeout: 15000 });
        const comps = (await api(page, 'GET', `/api/brands/${BRAND}`)).body.brand.competitors;
        expect(JSON.stringify(comps) === JSON.stringify(URL_RIVALS), `competitors ${comps}`);
      });
      await check('[1440] Move a Not-rivals host back to rivals', async () => {
        await page.locator('[data-testid="not-rivals-toggle"]').click();
        await page.getByRole('button', { name: 'Move lennox.com to rivals' }).click();
        await page.waitForFunction(() => /lennox\.com/.test(document.querySelector('.cv3-cited')?.textContent || ''), null, { timeout: 15000 });
      });
      for (const fn of restore.splice(0)) await fn();
      await check('[1440] state put back', async () => {
        const b = (await api(page, 'GET', `/api/brands/${BRAND}`)).body.brand;
        expect(JSON.stringify(b.competitors) === JSON.stringify(URL_RIVALS), 'competitors');
        expect(Object.keys(b.competitorNames || {}).length === 0, 'names');
      });
      await ctx.close();
    }

    // Plan limit: free plan cannot track rivals; the page says so plainly.
    {
      const { ctx, page } = await open(browser, VIEWPORTS[2], '/dashboard/competitors', { fresh: true, email: 'free@test.dev' });
      await ready(page, 'rivals');
      await check('[390] plan limit message on a plan without rivals', async () => {
        const add = page.getByRole('button', { name: 'Add a rival' });
        if (await add.count()) {
          await add.click();
          expect(/Starter plan/.test(await page.locator('.cv3-board').innerText()), 'limit message');
        }
        const m = await page.evaluate(measure);
        expect(m.sw <= m.vw + 1 && m.bad.length === 0, `overflow ${m.bad}`);
      });
      await ctx.close();
    }
  } finally {
    for (const fn of restore) await fn().catch(() => {});
    await browser.close();
  }
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length) { for (const f of failures) console.log(' -', f); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
