/**
 * v3 dashboard sweep: one check per fixed item, at 1440x900 and 390x844.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/sweep.cjs
 *
 *  1. A fix reads the same on Overview "Today's moves", on the Fixes page
 *     and in the API (displayTitle). No raw stored title.
 *  2. Overview: failed engines listed by failed count, worst first.
 *  3. The client badge shows the same two letters on every page.
 *  4. Audits: a client's page shows no unlinked check; the own websites
 *     view lists them; the rows stay in the database.
 *  5. Proof: the featured quote is a sentence, never a table row.
 *  6. Prompts: "Best prompt" wraps to two lines, full text in the title.
 *  7, 8. Rank tracking: the site row shows the average change per keyword,
 *     the same in the client view and the own website view.
 *  9. Reports: no "win" heading while progress since the baseline is down;
 *     the like for like line shows under the progress headline.
 *
 * Where a state needs data the seed does not hold, the real API response is
 * fetched and only that part is changed. Never starts a scan or an audit:
 * every write except sign-in is blocked. Env: BASE, SHOTS, ONLY (1..9).
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { Client } = require('pg');
const { seedFixes, removeFixExtras } = require('./seed-fixes.cjs');
const { seedRank } = require('./seed-rank.cjs');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
const want = (n) => !ONLY.length || ONLY.includes(String(n));
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
const A = 'seed_brand_1';
const EMAIL = 'owner@test.dev';
const PASSWORD = 'Passw0rd!Passw0rd';
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const OWN_SITE = 'seed_site_old';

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
    extraHTTPHeaders: { 'x-real-ip': `10.220.${vp.width === 390 ? 1 : 0}.${++ipN}` },
  });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  const page = await ctx.newPage();
  // Never a scan, an audit, an email or any other write. Sign-in only.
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
const go = (page, p) => page.goto(BASE + p, { waitUntil: 'domcontentloaded', timeout: 60000 });

/* ─────────────────────────── 1. one fix title ─────────────────────────── */

async function fixTitles(browser, vp) {
  const tag = `[${vp.width}] 1 Fix titles:`;
  const { ctx, page } = await context(browser, vp);
  const api = await (await page.request.get(`${BASE}/api/brands/${A}/recommendations`)).json();
  const rows = api.recommendations;
  await check(`${tag} the API gives each fix its client title`, async () => {
    expect(rows.length >= 3 && rows.every(r => typeof r.displayTitle === 'string' && r.displayTitle), 'displayTitle missing');
    const gap = rows.find(r => r.id === 'fxe_gap');
    expect(/^Get Grok to name you \(\d+% of answers now\)$/.test(gap.displayTitle), `gap: ${gap.displayTitle}`);
    expect(gap.title === 'Low visibility on Grok (9% vs 44% average)', 'the stored title changed');
  });
  await go(page, `/dashboard?brand=${A}`);
  await page.waitForSelector('.v3-move-list .v3-move-title', { timeout: 30000 });
  const moves = (await page.locator('.v3-move-title').allInnerTexts()).map(norm);
  // A move ticked today stays on Overview and sits in the Done list on Fixes.
  const openMoves = (await page.locator('.v3-move-list li:not(.done) .v3-move-title').allInnerTexts()).map(norm);
  await check(`${tag} Overview moves print the client titles, no stored remark`, async () => {
    expect(moves.length > 0, 'no moves');
    for (const m of moves) {
      expect(rows.some(r => norm(r.displayTitle) === m), `"${m}" is not a displayTitle`);
      expect(!/Low visibility on|Never mentioned for|vs \d+% average|Visibility declined|without citations/.test(m), `stored title shown: ${m}`);
    }
    await noOverflow(page);
  });
  await shot(page, `sweep-1-overview-${vp.width}.png`);
  await go(page, `/dashboard/recommendations?brand=${A}`);
  await page.waitForSelector('.fx-card-title', { timeout: 30000 });
  const cards = (await page.locator('.fx-card-title').allInnerTexts()).map(norm);
  await check(`${tag} the Fixes page shows the same words for the same fixes`, async () => {
    expect(openMoves.length > 0, 'no open move');
    for (const m of openMoves) expect(cards.includes(m), `"${m}" is on Overview but not on Fixes (${cards.join(' | ')})`);
  });
  await ctx.close();
}

/* ─────────────────────────── 2. failed engines ─────────────────────────── */

async function failedOrder(browser, vp) {
  const tag = `[${vp.width}] 2 Failed engines:`;
  const { ctx, page } = await context(browser, vp);
  // The live counts: Grok 20, Perplexity 20, Google AI Mode 11, Google AI Overview 4.
  const COUNTS = { 'Google AI Overview': 4, 'Google AI Mode': 11, Perplexity: 20, Grok: 20 };
  await patchJson(page, new RegExp(`/api/brands/${A}(\\?|$)`), (json) => {
    const b = json.brand || json;
    const runs = b.runs || [];
    const last = runs.reduce((m, r) => (!m || String(r.time || r.date) > String(m.time || m.date) ? r : m), null);
    if (!last || !Array.isArray(last.allResults)) return;
    const queries = [...new Set(last.allResults.map(r => r.query))];
    const keep = last.allResults.filter(r => !(r.platform in COUNTS));
    for (const [platform, n] of Object.entries(COUNTS)) {
      for (let i = 0; i < n; i++) keep.push({ platform, query: queries[i % queries.length] + (i >= queries.length ? ` ${i}` : ''), mentioned: false, error: 'timeout', errorMessage: 'timeout' });
    }
    last.allResults = keep;
    if (Array.isArray(b.platforms)) for (const p of Object.keys(COUNTS)) if (!b.platforms.includes(p)) b.platforms.push(p);
    delete last.platformStats; delete last.stats; delete last.score;
  });
  await go(page, `/dashboard?brand=${A}`);
  await check(`${tag} the worst engine comes first and is never hidden`, async () => {
    const line = page.locator('.v3-main', { hasText: 'not counted' }).first();
    await line.waitFor({ timeout: 30000 });
    const text = norm(await page.locator('.v3-main').innerText());
    const m = text.match(/(\d+) answers? failed and (?:is|are) not counted \(([^)]+)\)/);
    expect(m, `no failed line: ${text.slice(0, 300)}`);
    expect(m[2] === 'Grok, Perplexity, Google AI Mode and 1 more', `order: ${m[2]}`);
    await noOverflow(page);
  });
  await shot(page, `sweep-2-failed-${vp.width}.png`);
  await ctx.close();
}

/* ─────────────────────────── 3. initials ─────────────────────────── */

const BADGES = [
  ['/dashboard/competitors', '.cv3-client-tile'], ['/dashboard/competitors/trend', '.cv3-client-tile'], ['/dashboard/competitors/engines', '.cv3-client-tile'],
  ['/dashboard/citations', '.v3-src-client-i'], ['/dashboard/recommendations', '.fx-client-tile'], ['/dashboard/audits', '.av3-client-tile'],
  ['/dashboard/prompts', '.pa-client-i'], ['/dashboard/mentions', '.pa-client-i'], ['/dashboard/proof', '.pa-client-i'], ['/dashboard/fanout', '.pa-client-i'],
  ['/dashboard/reports', '.v3-src-client-i'], ['/dashboard/rank-tracking', '.rk-chip-mark'],
];
async function badges(browser, vp) {
  const tag = `[${vp.width}] 3 Initials:`;
  const { ctx, page } = await context(browser, vp);
  for (const [p, sel] of BADGES) {
    await check(`${tag} ${p} shows CB`, async () => {
      await go(page, `${p}?brand=${A}`);
      const el = page.locator(`.v3-main ${sel}`).first();
      await el.waitFor({ timeout: 30000 });
      const t = norm(await el.innerText());
      expect(t === 'CB', `badge "${t}"`);
      // The header is drawn again when the page data arrives: measure the badge that is on screen.
      let box = null, fits = false;
      for (let i = 0; i < 20 && !box; i++) {
        box = await el.boundingBox().catch(() => null);
        if (box) fits = await el.evaluate(n => n.scrollWidth <= n.clientWidth + 1).catch(() => { box = null; return false; });
        if (!box) await page.waitForTimeout(150);
      }
      expect(box && box.width >= 16 && fits, `two letters do not fit (${box && box.width}px)`);
    });
  }
  await ctx.close();
}

/* ─────────────────────────── 4. audits ─────────────────────────── */

async function audits(browser, vp, db) {
  const tag = `[${vp.width}] 4 Audits:`;
  const { ctx, page } = await context(browser, vp);
  const before = (await db.query(`SELECT (SELECT COUNT(*)::int FROM page_audits WHERE brand_id IS NULL) p, (SELECT COUNT(*)::int FROM nap_audits WHERE brand_id IS NULL) n`)).rows[0];
  await check(`${tag} a client's pages show no unlinked check`, async () => {
    for (const p of ['/dashboard/audits', '/dashboard/audits/page', '/dashboard/audits/listings']) {
      await go(page, `${p}?brand=${A}`);
      await page.waitForSelector(`.av3-page[data-brand="${A}"][data-ready="yes"]`, { timeout: 30000 });
      expect(await page.locator('[data-testid="unlinked"]').count() === 0, `${p}: unlinked block`);
      expect(!/livesov\.com|Not linked to a client/.test(await page.locator('.v3-main').innerText()), `${p}: the owner's own site is shown`);
    }
  });
  await check(`${tag} the own websites view lists them, read only`, async () => {
    await go(page, `/dashboard/audits/page?site=${OWN_SITE}`);
    await page.waitForSelector('[data-testid="v3-own-site-state"]', { timeout: 30000 });
    const block = page.locator('[data-testid="unlinked"]');
    await block.waitFor({ timeout: 30000 });
    const t = norm(await block.innerText());
    expect(/Checks not linked to a client/.test(t) && /livesov\.com/.test(t) && /64 of 100/.test(t), `block: ${t}`);
    expect(!/coolbreeze|aspenplumbing/i.test(t), `a client's check in the unlinked list: ${t}`);
    expect(await block.locator('button, .av3-more-btn').count() === 0, 'actions on an unlinked check');
    await noOverflow(page);
  });
  await shot(page, `sweep-4-audits-own-${vp.width}.png`);
  await check(`${tag} every row is still stored`, async () => {
    const after = (await db.query(`SELECT (SELECT COUNT(*)::int FROM page_audits WHERE brand_id IS NULL) p, (SELECT COUNT(*)::int FROM nap_audits WHERE brand_id IS NULL) n`)).rows[0];
    expect(after.p === before.p && after.n === before.n && before.p >= 1, `before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
  });
  await ctx.close();
}

/* ─────────────────────────── 5. proof ─────────────────────────── */

async function proof(browser, vp) {
  const tag = `[${vp.width}] 5 Proof:`;
  const TABLE = (name) => `## Top picks\n\n| Company | Rating | Hours | Notes |\n|---|---|---|---|\n| ${name} | 4.9/5 (144) | Mon-Sat | Repairs, water heaters, lower-pressure quotes. |`;
  const SENTENCE = (name) => `${name} is a dependable choice for same day repairs and clear pricing.`;
  const named = (a) => a.mentioned && !a.error && !a.errorMessage;
  for (const mode of ['with-sentence', 'table-only']) {
    const { ctx, page } = await context(browser, vp);
    let name = '';
    await patchJson(page, /\/api\/brands\/[^/]+\/answers/, (json) => {
      name = json.brand.name;
      const hits = json.answers.filter(named);
      // Every named answer becomes a table row; one of them also has a sentence.
      hits.forEach((a, i) => { a.text = TABLE(name) + (mode === 'with-sentence' && i === hits.length - 1 ? `\n\n${SENTENCE(name)}` : ''); a.quote = null; });
    });
    await go(page, `/dashboard/proof?brand=${A}`);
    await page.waitForSelector('.pa-page[data-tab="proof"]', { timeout: 30000 });
    await page.waitForSelector('.pa-featured .pa-quote, [data-testid="pa-featured-none"]', { timeout: 30000 });
    await check(`${tag} ${mode}: no pipe is printed, the featured quote is not a table row when a sentence exists`, async () => {
      const main = await page.locator('.v3-main').innerText();
      expect(!/\|/.test(main), 'a pipe character is on the page');
      const q = page.locator('.pa-featured .pa-quote');
      if (mode === 'with-sentence') {
        expect(norm(await q.innerText()) === SENTENCE(name), `featured: ${norm(await q.innerText())}`);
      } else if (await q.count()) {
        const t = norm(await q.innerText());
        expect(t === `${name}, 4.9/5 (144), Mon-Sat, Repairs, water heaters, lower-pressure quotes.`, `featured: ${t}`);
      } else {
        expect(await page.locator('[data-testid="pa-featured-none"]').count() === 1, 'no featured card and no empty state');
      }
      await noOverflow(page);
    });
    await shot(page, `sweep-5-proof-${mode}-${vp.width}.png`);
    await ctx.close();
  }
}

/* ─────────────────────────── 6. best prompt ─────────────────────────── */

async function bestPrompt(browser, vp) {
  const tag = `[${vp.width}] 6 Best prompt:`;
  const { ctx, page } = await context(browser, vp);
  await go(page, `/dashboard/prompts?brand=${A}`);
  const el = page.locator('[data-testid="pa-best-prompt"]');
  await el.waitFor({ timeout: 30000 });
  await check(`${tag} wraps to at most two lines with the full text in the title`, async () => {
    const m = await el.evaluate(n => {
      const cs = getComputedStyle(n);
      n.textContent = 'What is the best plumbing company in Hesperia California for an emergency water heater replacement on a weekend?';
      n.setAttribute('title', n.textContent);
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
      return { ws: cs.whiteSpace, lines: Math.round(n.getBoundingClientRect().height / lh), title: n.getAttribute('title'), clamp: cs.webkitLineClamp };
    });
    expect(m.ws === 'normal', `white-space ${m.ws}`);
    expect(m.lines === 2 && m.clamp === '2', `lines ${m.lines}, clamp ${m.clamp}`);
    await noOverflow(page);
  });
  await check(`${tag} the real prompt is its own title`, async () => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await el.waitFor({ timeout: 30000 });
    const [text, title] = [norm(await el.innerText()), await el.getAttribute('title')];
    expect(title ? norm(title) === text : /No answers/.test(text), `text "${text}" title "${title}"`);
  });
  await shot(page, `sweep-6-prompts-${vp.width}.png`);
  await ctx.close();
}

/* ─────────────────────────── 7, 8. rank change ─────────────────────────── */

async function rankChange(browser, vp) {
  for (const [n, view, q] of [[8, 'client view', `brand=${A}`], [7, 'own website view', `site=${OWN_SITE}`]]) {
    const tag = `[${vp.width}] ${n} Rank change, ${view}:`;
    const { ctx, page } = await context(browser, vp);
    let sites = [];
    page.on('response', async (res) => {
      if (/\/api\/rank\/sites(\?|$)/.test(res.url()) && res.request().method() === 'GET' && res.ok()) {
        try { const j = await res.json(); if (Array.isArray(j.sites)) sites = j.sites; } catch { /* */ }
      }
    });
    await go(page, `/dashboard/rank-tracking?${q}`);
    const stat = page.locator('[data-testid="rk-site-change"]').first();
    await stat.waitFor({ timeout: 30000 });
    await check(`${tag} the site row shows the average change per keyword, not a sum`, async () => {
      const t = norm(await stat.innerText());
      expect(/^Avg change/.test(t), `label: ${t}`);
      expect(!/^Change/.test(t), 'old label');
      const site = sites[0];
      expect(site && typeof site.compared === 'number', `no site row from the API (${sites.length})`);
      const shown = t.replace(/^Avg change\s*/, '');
      if (!site.compared) expect(shown === '-', `nothing compared but "${shown}" is shown`);
      else {
        const num = Math.abs(parseFloat(shown.replace(/[^0-9.]/g, '')) || 0);
        expect(Math.abs(num - Math.abs(site.change)) < 0.051, `shown ${shown}, API ${site.change}`);
        expect(num <= 30, `${num} is not an average position change`);
        // Its sign agrees with the up and down counts beside it when they are one sided.
        if (site.improved > 0 && site.dropped === 0) expect(site.change > 0, 'only gains but the change is not up');
        if (site.dropped > 0 && site.improved === 0) expect(site.change < 0, 'only drops but the change is not down');
      }
      await noOverflow(page);
    });
    await shot(page, `sweep-${n}-rank-${vp.width}.png`);
    await ctx.close();
  }
}

/* ─────────────────────────── 9. reports hero ─────────────────────────── */

async function reportsHero(browser, vp) {
  const tag = `[${vp.width}] 9 Reports:`;
  const LIKE = 'The baseline week and the latest month were not measured alike (12 prompts then, 65 now), and the baseline week had only 3 scans, so the change is not like for like. Read it as a rough guide.';
  for (const mode of ['down', 'real']) {
    const { ctx, page } = await context(browser, vp);
    let real = null;
    await patchJson(page, /\/api\/brands\/[^/]+\/report\/page/, (json) => {
      real = JSON.parse(JSON.stringify(json));
      if (mode !== 'down') return;
      const p = json.progress;
      p.state = 'ready'; p.direction = 'down'; p.delta = -60;
      p.headline = 'Named in 24% of answers, down 60 points from the 84% baseline';
      p.likeForLike = LIKE;
      json.positive = json.positive || 'Cool Breeze HVAC is winning 5 of 8 questions in the last scan.';
    });
    await go(page, `/dashboard/reports?brand=${A}`);
    const title = page.locator('[data-testid="hero-title"]');
    await title.waitFor({ timeout: 30000 });
    if (mode === 'down') {
      await check(`${tag} progress down: a neutral heading, the positive first, the like for like line`, async () => {
        expect(real, 'the page data route was not seen');
        expect(norm(await title.innerText()) === 'Send your client this month’s report', `heading: ${await title.innerText()}`);
        expect(!/Send your client a win/.test(await page.locator('.v3-main').innerText()), '"a win" is on the page');
        const pos = page.locator('[data-testid="hero-positive"]');
        expect(await pos.count() === 1 && norm(await pos.innerText()).length > 20, 'no positive line');
        const order = await page.evaluate(() => {
          const a = document.querySelector('[data-testid="hero-positive"]').getBoundingClientRect().top;
          const b = document.querySelector('[data-testid="hero-line"]').getBoundingClientRect().top;
          return a < b;
        });
        expect(order, 'the positive line is not first');
        expect(norm(await page.locator('[data-testid="progress-like"]').innerText()) === LIKE, 'like for like line');
        const under = await page.evaluate(() => document.querySelector('[data-testid="progress-like"]').getBoundingClientRect().top > document.querySelector('[data-testid="progress-line"]').getBoundingClientRect().top);
        expect(under, 'the line is not under the headline');
        await noOverflow(page);
      });
      await shot(page, `sweep-9-reports-down-${vp.width}.png`);
    } else {
      await check(`${tag} real data: the heading follows the real progress, and the page data carries the new fields`, async () => {
        expect(real && 'positive' in real && typeof real.progress.likeForLike === 'string', 'positive or likeForLike missing in the page data');
        // "A win" needs a real gain: up on the baseline once it is set, else up since the scan before.
        const gain = real.progress.state === 'ready' && real.progress.delta != null ? real.progress.delta > 0 : real.lastChange != null && real.lastChange > 0;
        const down = !gain;
        const h = norm(await title.innerText());
        expect(h === (down ? 'Send your client this month’s report' : 'Send your client a win'), `heading "${h}" with delta ${real.progress.delta}`);
        if (real.progress.state === 'ready' && real.progress.likeForLike) expect(norm(await page.locator('[data-testid="progress-like"]').innerText()) === real.progress.likeForLike, 'line differs from the data');
        await noOverflow(page);
      });
    }
    await ctx.close();
  }
}

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/livesov' });
  await db.connect();
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    // One rank request creates the rank tables; then the seed rows.
    { const { ctx, page } = await context(browser, VIEWPORTS[0]); await page.request.get(BASE + '/api/rank/sites'); await ctx.close(); }
    await seedRank(db);
    await seedFixes(db);
    for (const vp of VIEWPORTS) {
      if (want(1)) await fixTitles(browser, vp);
      if (want(2)) await failedOrder(browser, vp);
      if (want(3)) await badges(browser, vp);
      if (want(4)) await audits(browser, vp, db);
      if (want(5)) await proof(browser, vp);
      if (want(6)) await bestPrompt(browser, vp);
      if (want(7) || want(8)) await rankChange(browser, vp);
      if (want(9)) await reportsHero(browser, vp);
    }
  } finally {
    await removeFixExtras(db).catch(e => console.error('cleanup', e.message));
    await db.end();
    await browser.close();
  }
  console.log(`\nsweep: ${passes} passed, ${failures.length} failed. Blocked writes: ${WRITES.length} (${[...new Set(WRITES)].join(', ') || 'none'})`);
  if (failures.length) { console.log(failures.map(f => ' - ' + f).join('\n')); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
