/**
 * v3 polish pass: one check per fixed item, at 1440x900 and 390x844.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/polish.cjs
 *
 *  1. Proof: the featured quote is a full sentence, never a heading fragment;
 *     with only fragments the calm empty state shows.
 *  2. Sources AI cites: the mix-up card lists 5 sites, then "Show N more".
 *  3. Reports: no dead gap in the hero or above "Save schedule".
 *  4. Overview: the score shows its real value at once (no count up); a date
 *     is printed once on the chart when two scans share a day.
 *  5. City check: the engine count and the credit estimate come from the
 *     engine list the API returns (the list the run uses).
 *  6. Auth: a valid session is never sent to /login on a deep link; no
 *     session still means /login, and a real login returns to the page
 *     asked for with its query.
 *
 * Where a state needs data the seed does not hold (10 or more mix-up sites,
 * two scans on one day, an answer whose only mention is a heading), the real
 * API response is fetched and only that part is changed, so the shape is the
 * real one. Never starts a scan or an audit: every write except sign-in is
 * blocked. Env: BASE (default http://localhost:3000), SHOTS, ONLY (1..6).
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
const want = (n) => !ONLY.length || ONLY.includes(String(n));
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
const A = 'seed_brand_1';
const B = 'seed_brand_2';
const EMAIL = 'owner@test.dev';
const PASSWORD = 'Passw0rd!Passw0rd';
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

const failures = [];
let passes = 0;
async function check(name, fn) {
  try { await fn(); passes++; console.log('  ok  ', name); } catch (e) { failures.push(`${name}: ${String(e.message).split('\n')[0]}`); console.log('  FAIL', name, String(e.message).split('\n')[0]); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const words = (s) => String(s).split(/\s+/).filter(w => /[A-Za-z0-9]/.test(w));

async function noOverflow(page) {
  const m = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const main = document.querySelector('.v3-main');
    return { vw, sw: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth), mainSw: main ? main.scrollWidth : 0, mainCw: main ? main.clientWidth : 0 };
  });
  expect(m.sw <= m.vw + 1 && m.mainSw <= m.mainCw + 1, `overflow vw=${m.vw} doc=${m.sw} main=${m.mainSw}/${m.mainCw}`);
}
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name), fullPage: true }); } };

// Log in once and reuse the session: the login route is rate limited.
let storageState = null;
let ipN = 0;
async function context(browser, vp, { signedIn = true, reducedMotion = 'no-preference' } = {}) {
  // A distinct client IP per context keeps the per-IP limiters out of the way.
  const ctx = await browser.newContext({
    viewport: vp, timezoneId: 'UTC', reducedMotion, storageState: signedIn ? storageState || undefined : undefined,
    extraHTTPHeaders: { 'x-real-ip': `10.210.${vp.width === 390 ? 1 : 0}.${++ipN}` },
  });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  const page = await ctx.newPage();
  const writes = [];
  // Never a scan, an audit, an email or any other write. Sign-in only.
  await page.route(/\/api\//, (route, req) => {
    if (req.method() === 'GET' || req.method() === 'HEAD' || /\/api\/auth\//.test(req.url())) return route.fallback();
    writes.push({ method: req.method(), url: req.url(), body: req.postData() || '' });
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
  if (signedIn && !storageState) {
    const r = await page.request.post(BASE + '/api/auth/login', { data: { email: EMAIL, password: PASSWORD }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error('login failed ' + r.status());
    storageState = await ctx.storageState();
  }
  return { ctx, page, writes };
}

/** Serve the real GET response with one part changed. */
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

/* ─────────────────────────── 1. Proof ─────────────────────────── */

const HEADING = (name) => `## ${name} Customer Experience`;
const PARA = (name) => `Customers say ${name} shows up on time and explains every repair before starting work. Most reviews mention fair pricing.`;

async function proof(browser, vp) {
  const tag = `[${vp.width}] 1 Proof:`;
  const named = (a) => a.mentioned && !a.error && !a.errorMessage;

  // Real seeded answers.
  {
    const { ctx, page } = await context(browser, vp);
    await page.goto(`${BASE}/dashboard/proof?brand=${A}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('.pa-page[data-tab="proof"] .pa-featured .pa-quote', { timeout: 30000 });
    await check(`${tag} the featured quote of the seeded scan has at least 6 words`, async () => {
      const q = (await page.locator('.pa-featured .pa-quote').innerText()).trim();
      expect(words(q).length >= 6, `featured "${q}"`);
    });
    await ctx.close();
  }

  // A markdown heading that names the client, then a paragraph: the top
  // ranked answer is a heading alone, the others have the paragraph.
  {
    const { ctx, page } = await context(browser, vp);
    let name = '';
    await patchJson(page, new RegExp(`/api/brands/${A}/answers`), (j) => {
      name = j.brand.name;
      let first = true;
      for (const a of j.answers) {
        if (!named(a)) continue;
        // The first recommended + positive answer ranks first on the page.
        if (first && a.recommended && a.sentiment === 'positive') { a.text = `${HEADING(name)}\n\n### Pricing`; first = false; } else a.text = `${HEADING(name)}\n\n${PARA(name)}`;
      }
    });
    await page.goto(`${BASE}/dashboard/proof?brand=${A}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('.pa-page[data-tab="proof"] .pa-featured .pa-quote', { timeout: 30000 });
    await shot(page, `polish-proof-heading-${vp.width}.png`);
    await check(`${tag} heading then paragraph: the featured quote is the full sentence, not the heading`, async () => {
      const q = (await page.locator('.pa-featured .pa-quote').innerText()).trim();
      expect(q === `Customers say ${name} shows up on time and explains every repair before starting work.`, `featured "${q}"`);
      expect(!/Customer Experience\.?$/.test(q), 'heading fragment featured');
      expect(words(q).length >= 8, `only ${words(q).length} words`);
    });
    await check(`${tag} heading then paragraph: no overflow`, () => noOverflow(page));
    await ctx.close();
  }

  // Every mention is a heading fragment: the calm empty state, never a
  // fragment under 6 words as the featured quote.
  {
    const { ctx, page } = await context(browser, vp);
    await patchJson(page, new RegExp(`/api/brands/${A}/answers`), (j) => {
      for (const a of j.answers) if (named(a)) a.text = `${HEADING(j.brand.name)}\n\n### Pricing\n\n### Service area`;
    });
    await page.goto(`${BASE}/dashboard/proof?brand=${A}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-testid="pa-featured-none"]', { timeout: 30000 });
    await shot(page, `polish-proof-fragments-${vp.width}.png`);
    await check(`${tag} only heading fragments: calm empty state, no featured quote`, async () => {
      expect(await page.locator('.pa-featured').count() === 0, 'a fragment was featured');
      const t = await page.locator('[data-testid="pa-featured-none"]').innerText();
      expect(/No full quote in this scan/.test(t), `empty state "${t}"`);
      expect(!/[\u2014\u2013]/.test(t), 'dash in copy');
      expect(await page.locator('.pa-t-proof tbody tr').count() > 0, 'mentions list missing');
    });
    await check(`${tag} only heading fragments: no overflow`, () => noOverflow(page));
    await ctx.close();
  }
}

/* ─────────────────────────── 2. Mix-up card ─────────────────────────── */

async function mixup(browser, vp) {
  const tag = `[${vp.width}] 2 Sources:`;
  const rows = (page) => page.locator('[data-testid="mixup"] .v3-src-mix-list li').count();

  {
    const { ctx, page } = await context(browser, vp);
    await page.goto(`${BASE}/dashboard/citations?brand=${A}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-testid="mixup"]', { timeout: 30000 });
    await check(`${tag} 5 or fewer mix-up sites: all listed, no toggle`, async () => {
      const n = await rows(page);
      expect(n > 0 && n <= 5, `rows ${n}`);
      expect(await page.locator('[data-testid="mixup-more"]').count() === 0, 'toggle shown with nothing to show');
    });
    await ctx.close();
  }

  {
    const { ctx, page } = await context(browser, vp);
    let total = 0;
    // The seeded report plus 10 more sites of the same shape.
    await patchJson(page, new RegExp(`/api/brands/${A}/sources(\\?|$)`), (j) => {
      if (!Array.isArray(j.mixups)) return;
      for (let i = 1; i <= 10; i++) j.mixups.push({ site: `coolbreeze-city${i}.com`, cites: 11 - i });
      total = j.mixups.length;
    });
    await page.goto(`${BASE}/dashboard/citations?brand=${A}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-testid="mixup-more"]', { timeout: 30000 });
    await page.waitForTimeout(600);
    await shot(page, `polish-mixup-${vp.width}.png`);
    const height = () => page.locator('[data-testid="mixup"]').evaluate(el => Math.round(el.getBoundingClientRect().height));
    await check(`${tag} 12 mix-up sites: 5 listed, then "Show 7 more", which opens and closes`, async () => {
      expect(total === 12, `total ${total}`);
      expect(await rows(page) === 5, `rows ${await rows(page)}`);
      const more = page.locator('[data-testid="mixup-more"]');
      expect((await more.innerText()).trim() === `Show ${total - 5} more`, `label ${await more.innerText()}`);
      expect(await more.getAttribute('aria-expanded') === 'false', 'aria-expanded');
      const closed = await height();
      await more.click();
      expect(await rows(page) === total, `open rows ${await rows(page)}`);
      expect((await more.innerText()).trim() === 'Show less' && await more.getAttribute('aria-expanded') === 'true', 'open state');
      expect(await height() > closed, 'card did not grow');
      await more.click();
      expect(await rows(page) === 5 && await height() === closed, 'did not close');
    });
    if (vp.width >= 1024) {
      await check(`${tag} the collapsed card is no longer far taller than the card beside it`, async () => {
        const h = await page.evaluate(() => ({ mix: document.querySelector('[data-testid="mixup"]').getBoundingClientRect().height, places: document.querySelector('.v3-src-places').getBoundingClientRect().height }));
        expect(h.mix <= h.places + 130, `mix ${Math.round(h.mix)} vs places ${Math.round(h.places)}`);
      });
    }
    await check(`${tag} no overflow`, () => noOverflow(page));
    await ctx.close();
  }
}

/* ─────────────────────────── 3. Reports ─────────────────────────── */

async function reports(browser, vp) {
  const tag = `[${vp.width}] 3 Reports:`;
  const { ctx, page } = await context(browser, vp);
  const load = async () => {
    await page.goto(`${BASE}/dashboard/reports?brand=${A}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('.v3-rep-hero', { timeout: 20000 });
  };
  // The page route creates the report tables on its first call.
  try { await load(); } catch { await load(); }
  await page.waitForTimeout(900);
  await shot(page, `polish-reports-${vp.width}.png`);
  const g = await page.evaluate(() => {
    const box = (s) => document.querySelector(s).getBoundingClientRect();
    const copyRight = Math.max(...[...document.querySelectorAll('.v3-rep-hero-copy > *')].map(e => e.getBoundingClientRect().right));
    const hero = box('.v3-rep-hero'), stage = box('.v3-rep-stage'), pv = box('.v3-rep-preview'), foot = box('.v3-rep-auto-f'), auto = box('.v3-rep-auto');
    const before = document.querySelector('.v3-rep-auto-f').previousElementSibling.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(document.querySelector('.v3-rep-hero')).paddingRight);
    return {
      gap: Math.round(stage.left - copyRight), rightGap: Math.round(hero.right - pad - stage.right), stacked: stage.top >= box('.v3-rep-hero-copy').bottom - 1,
      inStage: pv.left >= stage.left && pv.right <= stage.right + 1, aboveSave: Math.round(foot.top - before.bottom), belowSave: Math.round(auto.bottom - foot.bottom),
    };
  });
  if (vp.width >= 1024) {
    await check(`${tag} hero: no dead gap between the copy and the preview`, async () => {
      expect(!g.stacked, 'hero stacked on desktop');
      expect(g.gap >= 0 && g.gap <= 80, `gap ${g.gap}px`);
      expect(Math.abs(g.rightGap) <= 2, `space right of the preview stage ${g.rightGap}px`);
      expect(g.inStage, 'preview outside its stage');
    });
  } else {
    await check(`${tag} hero stacks: copy, then the preview`, async () => { expect(g.stacked && g.inStage, JSON.stringify(g)); });
  }
  await check(`${tag} schedule: no dead gap above or below "Save schedule"`, async () => {
    expect(g.aboveSave >= 0 && g.aboveSave <= 24, `above ${g.aboveSave}px`);
    expect(g.belowSave <= 28, `below ${g.belowSave}px`);
    expect(await page.getByRole('button', { name: 'Save schedule' }).count() === 1, 'button missing');
  });
  await check(`${tag} no overflow`, () => noOverflow(page));
  await ctx.close();
}

/* ─────────────────────────── 4. Overview ─────────────────────────── */

async function overview(browser, vp) {
  const tag = `[${vp.width}] 4 Overview:`;
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const { ctx, page } = await context(browser, vp, { reducedMotion });
    // Every text the score ever shows, from the first paint on.
    await page.addInitScript(() => {
      window.__score = [];
      new MutationObserver(() => {
        const el = document.querySelector('[data-testid="v3-hero-score"]');
        if (el && window.__score[window.__score.length - 1] !== el.textContent) window.__score.push(el.textContent);
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await page.goto(`${BASE}/dashboard?brand=${A}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-testid="v3-hero-score"]', { timeout: 30000 });
    await page.waitForTimeout(1500);
    await check(`${tag} the score shows its real value at once${reducedMotion === 'reduce' ? ' (reduced motion)' : ''}`, async () => {
      const real = await page.locator('[data-testid="v3-hero-score"]').getAttribute('aria-label');
      const seen = await page.evaluate(() => window.__score);
      expect(/^\d+%$/.test(real || ''), `aria-label ${real}`);
      expect(seen.length === 1 && seen[0] === real, `values shown: ${seen.join(' ')} (real ${real})`);
    });
    await ctx.close();
  }

  // Two scans on one day: the seeded history plus a second scan one minute
  // before the latest one.
  {
    const { ctx, page } = await context(browser, vp);
    let scans = 0, sameDay = true;
    await patchJson(page, new RegExp(`/api/brands/${A}(\\?|$)`), (j) => {
      const runs = j && j.brand && j.brand.runs;
      if (!Array.isArray(runs) || runs.length < 2) return;
      const last = runs[runs.length - 1];
      const t = new Date(new Date(last.time).getTime() - 60_000);
      sameDay = t.toISOString().slice(0, 10) === new Date(last.time).toISOString().slice(0, 10);
      const twin = { ...runs[runs.length - 2], id: `${last.id}_same_day`, time: t.toISOString(), date: t.toISOString() };
      runs.splice(runs.length - 1, 0, twin);
      scans = runs.length;
    });
    await page.goto(`${BASE}/dashboard?brand=${A}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('.v3-chart', { timeout: 30000 });
    await page.getByRole('button', { name: '90 days' }).click();
    await page.waitForTimeout(700);
    await shot(page, `polish-overview-same-day-${vp.width}.png`);
    await check(`${tag} two scans on one day: the date is printed once, both points stay`, async () => {
      expect(sameDay, 'the seeded latest scan is within a minute of midnight UTC: seed again');
      const labels = await page.$$eval('.v3-chart text[data-xtick]', els => els.map(e => e.textContent));
      expect(labels.length > 0 && new Set(labels).size === labels.length, `x labels ${labels.join(', ')}`);
      const aria = await page.locator('.v3-chart').getAttribute('aria-label');
      expect(new RegExp(`, ${scans} scans,`).test(aria || ''), `chart ${aria} (want ${scans} scans)`);
      const d = await page.locator('.v3-chart-line').getAttribute('d');
      expect((d.match(/[ML]/g) || []).length === scans, `line has ${(d.match(/[ML]/g) || []).length} points, want ${scans}`);
    });
    await check(`${tag} no overflow`, () => noOverflow(page));
    await ctx.close();
  }
}

/* ─────────────────────────── 5. City check ─────────────────────────── */

async function city(browser, vp) {
  const tag = `[${vp.width}] 5 City check:`;
  const num = (s) => Number(String(s).replace(/,/g, ''));
  const read = async (page) => {
    await page.goto(`${BASE}/dashboard/audits/city?brand=${B}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector(`.av3-page[data-tab="city"][data-brand="${B}"][data-ready="yes"] [data-testid="city-engines"]`, { timeout: 30000 });
    const line = (await page.locator('.av3-city-p').last().innerText()).trim();
    const m = /Asks your ([\d,]+) tracked questions? in ([\d,]+) cit(?:y|ies), on ([\d,]+) AI engines? \(([^)]+)\)/.exec(line);
    expect(m, `line "${line}"`);
    const cost = /Uses ([\d,]+) credits?/.exec(await page.locator('[data-testid="cost"]').innerText());
    expect(cost, 'no credit estimate');
    return { line, prompts: num(m[1]), cities: num(m[2]), engines: num(m[3]), names: m[4], cost: num(cost[1]) };
  };

  {
    const { ctx, page, writes } = await context(browser, vp);
    const api = await (await page.request.get(`${BASE}/api/geo-audits?brandId=${B}`)).json();
    const s = await read(page);
    await shot(page, `polish-city-${vp.width}.png`);
    await check(`${tag} the engine count and names are the list the API returns`, async () => {
      expect(Array.isArray(api.engines) && api.engines.length > 0, `api engines ${JSON.stringify(api.engines)}`);
      expect(s.engines === api.engines.length, `page says ${s.engines}, API has ${api.engines.length}`);
      for (const e of api.engines) expect(s.names.includes(e), `engine ${e} not named in "${s.names}"`);
    });
    await check(`${tag} the credit estimate is cities x questions x engines`, async () => {
      expect(s.cost === s.cities * s.prompts * api.engines.length, `${s.cost} vs ${s.cities} x ${s.prompts} x ${api.engines.length}`);
    });
    await check(`${tag} the confirm states the same engines; the run asks for that many answers`, async () => {
      await page.locator('[data-testid="primary"]').click();
      const t = await page.locator('[data-testid="audit-confirm"]').innerText();
      expect(t.includes(`${api.engines.length} AI engines`) && api.engines.every(e => t.includes(e)), `confirm "${t}"`);
      expect(t.includes(`${s.cost} credits`), `confirm cost "${t}"`);
      await page.locator('[data-testid="audit-confirm-go"]').click();
      await page.waitForTimeout(600);
      const w = writes.find(x => /\/api\/geo-audits$/.test(x.url));
      expect(w && w.method === 'POST', 'no start request (it is blocked here, nothing runs)');
      const body = JSON.parse(w.body);
      expect(body.brandId === B && body.regions.length * body.prompts.length * api.engines.length === s.cost, `request ${w.body}`);
    });
    await check(`${tag} no overflow`, () => noOverflow(page));
    await ctx.close();
  }

  // Not a fixed word: a different list from the API changes the number, the
  // names and the estimate.
  {
    const { ctx, page } = await context(browser, vp);
    await patchJson(page, /\/api\/geo-audits\?brandId=/, (j) => { j.engines = ['ChatGPT', 'Gemini', 'Claude']; });
    const s = await read(page);
    await check(`${tag} a 3 engine list from the API shows 3 engines and a 3x estimate`, async () => {
      expect(s.engines === 3 && s.names === 'ChatGPT, Gemini and Claude', `line "${s.line}"`);
      expect(s.cost === s.cities * s.prompts * 3, `cost ${s.cost}`);
    });
    await ctx.close();
  }
}

/* ─────────────────────────── 6. Auth ─────────────────────────── */

async function auth(browser, vp) {
  const tag = `[${vp.width}] 6 Auth:`;
  const DEEP = `/dashboard/proof?brand=${B}`;
  const rel = (u) => u.replace(BASE, '');
  const track = (page) => {
    const hops = [];
    page.on('response', r => { if (r.request().isNavigationRequest() && r.request().frame() === page.mainFrame()) hops.push(`${r.status()} ${rel(r.url())}`); });
    return hops;
  };

  // A valid session whose 15 minute access token is gone.
  {
    // The shared session, with fresh tokens (refresh is not on the login
    // limit of 10 per account per 15 minutes).
    const { ctx, page } = await context(browser, vp);
    const r = await page.request.post(BASE + '/api/auth/refresh', { headers: { Origin: BASE } });
    expect(r.ok(), `refresh ${r.status()}`);
    const all = await ctx.cookies();
    await ctx.clearCookies();
    await ctx.addCookies(all.filter(c => !/livesov_token$/.test(c.name)));
    const hops = track(page);
    const answers = page.waitForResponse(x => x.url().includes(`/api/brands/${B}/answers`) && x.status() === 200, { timeout: 30000 });
    await page.goto(BASE + DEEP, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await check(`${tag} deep link with an expired access token opens the page, never /login`, async () => {
      await page.waitForSelector('.pa-page[data-tab="proof"]', { timeout: 30000 });
      await answers;
      expect(rel(page.url()) === DEEP, `ended on ${rel(page.url())}`);
      expect(!hops.some(h => /\/login/.test(h)), `hops ${hops.join(' > ')}`);
      expect(hops.some(h => /^307 \/api\/auth\/resume\?to=/.test(h)), `no resume hop: ${hops.join(' > ')}`);
      expect((await ctx.cookies()).some(c => /livesov_token$/.test(c.name)), 'no new access cookie');
    });
    await check(`${tag} the next deep link needs no extra hop`, async () => {
      hops.length = 0;
      await page.goto(`${BASE}/dashboard/citations?brand=${B}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      expect(hops.length === 1 && /^200 /.test(hops[0]), `hops ${hops.join(' > ')}`);
    });
    // The resume rotated the refresh token: later contexts need the new one.
    storageState = await ctx.storageState();
    await ctx.close();
  }

  // No session: /login as before, and a real login returns to the page.
  {
    const { ctx, page } = await context(browser, vp, { signedIn: false });
    const hops = track(page);
    await page.goto(BASE + DEEP, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await check(`${tag} no session: /login, with the page and its query remembered`, async () => {
      await page.waitForSelector('#password', { timeout: 30000 });
      expect(rel(page.url()) === `/login?redirect=${encodeURIComponent(DEEP)}`, `ended on ${rel(page.url())}`);
      expect(!hops.some(h => /\/api\/auth\/resume/.test(h)), 'resume tried with no refresh cookie');
      await page.waitForTimeout(1500);
      expect(/^\/login/.test(rel(page.url())), 'left /login without signing in');
    });
    await check(`${tag} a real login returns to the page asked for, brand included`, async () => {
      await page.fill('#email', EMAIL);
      await page.fill('#password', PASSWORD);
      const answers = page.waitForResponse(x => x.url().includes(`/api/brands/${B}/answers`) && x.status() === 200, { timeout: 30000 });
      await page.locator('form button[type="submit"]').click();
      await page.waitForURL(u => u.pathname === '/dashboard/proof', { timeout: 30000 });
      await page.waitForSelector('.pa-page[data-tab="proof"]', { timeout: 30000 });
      await answers;
      expect(rel(page.url()) === DEEP, `ended on ${rel(page.url())}`);
    });
    await ctx.close();
  }

  // A refresh cookie the server does not know: no page, /login.
  {
    const { ctx, page } = await context(browser, vp, { signedIn: false });
    await ctx.addCookies([{ name: '__Host-livesov_refresh', value: 'f'.repeat(80), url: BASE.replace('http://', 'https://'), secure: true, httpOnly: true }]
      .concat([{ name: 'livesov_refresh', value: 'f'.repeat(80), url: BASE, httpOnly: true }]));
    const hops = track(page);
    await page.goto(BASE + DEEP, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await check(`${tag} an unknown refresh token gets no session and ends on /login`, async () => {
      await page.waitForSelector('#password', { timeout: 30000 });
      await page.waitForTimeout(1500);
      expect(rel(page.url()) === `/login?redirect=${encodeURIComponent(DEEP)}`, `ended on ${rel(page.url())} via ${hops.join(' > ')}`);
      expect(!hops.some(h => /^200 \/dashboard/.test(h)), `a dashboard page was served: ${hops.join(' > ')}`);
      expect(!(await ctx.cookies()).some(c => /livesov_token$/.test(c.name)), 'an access cookie was issued');
      expect(hops.filter(h => /\/api\/auth\/resume/.test(h)).length <= 1, `resume loop: ${hops.join(' > ')}`);
    });
    await ctx.close();
  }
}

(async () => {
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  for (const vp of VIEWPORTS) {
    for (const [n, fn] of [[1, proof], [2, mixup], [3, reports], [4, overview], [5, city], [6, auth]]) {
      if (!want(n)) continue;
      try { await fn(browser, vp); } catch (e) { failures.push(`[${vp.width}] item ${n}: ${String(e.message).split('\n')[0]}`); console.log('  FAIL', `[${vp.width}] item ${n}`, String(e.message).split('\n')[0]); }
    }
  }
  await browser.close();
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length) { for (const f of failures) console.log(' -', f); process.exit(1); }
})().catch(e => { console.error(e); process.exit(2); });
