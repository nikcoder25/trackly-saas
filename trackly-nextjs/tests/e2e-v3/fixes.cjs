/**
 * "Fixes to make" (v3): To do, Facts AI gets wrong, and the all-done state,
 * at 1440x900, 1024 and 390.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/fixes.cjs
 * Adds its own rows (seed-fixes.cjs) and removes them at the end.
 *
 * Asserts: no horizontal overflow, title + client chip, both tabs, one status
 * control per fix and nothing else that changes status, real steps built
 * from the seeded scans, one primary button on To do and none on Facts,
 * Start next fix opens the next fix, the done list is collapsed, the all-done
 * state, Find new fixes / Check facts now ask first and say they are free,
 * the engine that failed every answer is "Not answering" (no %, no Worst),
 * 7 engines counted, fact labels and duplicates shown once, the calm empty
 * state with "Show N fixed", dates like "Dec 22, 3:44 PM", no em dashes, and
 * that switching the client in the sidebar swaps all data.
 *
 * SAFETY: every write that could scan, check facts, generate fixes, spend
 * credits or send email is answered with 503 by the browser before it
 * reaches the app (see guard()). The only writes that reach the local app
 * are a status change and a fact edit, both put back at the end.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots), DATABASE_URL.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { Client } = require('pg');
const { seedFixes, removeFixExtras } = require('./seed-fixes.cjs');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 390, height: 844 },
];
const TODO = '/dashboard/recommendations';
const FACTS = '/dashboard/accuracy';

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

const BLOCKED = [];
/** Answer every write that could scan, check facts, generate, spend or send with 503. */
async function guard(ctx) {
  await ctx.route(/\/api\/brands\/[^/]+\/(run|scan|audit|fixes\/scan|recommendations|accuracy|accuracy\/reverify)(\?|$)/, (route, req) => {
    const m = req.method();
    const url = new URL(req.url());
    // Status changes (PUT /recommendations) are plain row updates in the local DB.
    if (m === 'GET' || (m === 'PUT' && /\/recommendations$/.test(url.pathname))) return route.continue();
    BLOCKED.push(`${m} ${url.pathname}`);
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
  await ctx.route(/\/api\/(email|notifications\/send|reports\/send|cron)/, (route, req) => {
    if (req.method() === 'GET') return route.continue();
    BLOCKED.push(`${req.method()} ${new URL(req.url()).pathname}`);
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
}

// Access tokens last 15 minutes and refresh tokens rotate on use, so a saved
// session goes stale once an earlier context has refreshed it. Log in again
// every 8 minutes (same rule as run.cjs) instead of failing on a login page.
let storageState = null;
let loginAt = 0;
async function newPage(browser, vp) {
  if (storageState && Date.now() - loginAt > 8 * 60_000) storageState = null;
  const ctx = await browser.newContext({ viewport: vp, storageState: storageState || undefined });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  await guard(ctx);
  const page = await ctx.newPage();
  if (!storageState) {
    const r = await page.request.post(BASE + '/api/auth/login', { data: { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error('login failed ' + r.status());
    storageState = await ctx.storageState();
    loginAt = Date.now();
  }
  return { ctx, page };
}

async function settle(page) {
  await page.waitForSelector('.fx-page', { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('.v3-main [aria-busy="true"], .v3-main .v3-skel'), null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(500);
}

// One session is shared across many fast page loads; past the app's 300 API
// calls a minute a 429 on /api/brands reads as "no brands". Wait it out once.
async function open(page, p, brand) {
  let wait = 0;
  const on429 = (r) => { if (r.status() === 429 && /\/api\//.test(r.url())) wait = Math.max(wait, Number(r.headers()['retry-after']) || 60); };
  page.on('response', on429);
  try {
    await page.goto(`${BASE}${p}?brand=${brand}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await settle(page);
    if (wait) {
      await page.waitForTimeout(wait * 1000 + 500);
      await page.goto(`${BASE}${p}?brand=${brand}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await settle(page);
    }
  } finally { page.off('response', on429); }
}

const mainText = (page) => page.locator('.v3-main').innerText();
const primaries = (page) => page.locator('.v3-main .v3-btn-primary:visible').count();
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true }); } };
const DATE_RE = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{1,2}:\d\d (AM|PM)\b/;

async function common(page, tag) {
  await check(`${tag} no horizontal overflow`, async () => {
    const m = await page.evaluate(measure);
    expect(m.sw <= m.vw + 1 && m.mainSw <= m.mainCw + 1 && !m.bad.length, `vw=${m.vw} doc=${m.sw} main=${m.mainSw}/${m.mainCw} ${m.bad.join(' | ')}`);
  });
  await check(`${tag} title, client chip, two tabs, no em dash`, async () => {
    expect((await page.locator('.v3-main h1').innerText()).trim() === 'Fixes to make', 'title');
    expect((await page.locator('[data-testid="fx-client"]').count()) === 1, 'client chip');
    const tabs = await page.locator('.v3-tabs a, .v3-tabs [role="tab"]').evaluateAll(els => els.filter(e => e.offsetWidth).map(e => e.textContent.trim()));
    expect(tabs.includes('To do') && tabs.includes('Facts AI gets wrong'), `tabs ${tabs.join(', ')}`);
    expect(!/\u2014/.test(await mainText(page)), 'em dash in page');
  });
}

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/livesov' });
  await db.connect();
  await seedFixes(db);
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    for (const vp of VIEWPORTS) {
      const tag = `[${vp.width}]`;
      const { ctx, page } = await newPage(browser, vp);

      /* ── Tab 1: To do ── */
      await open(page, TODO, 'seed_brand_1');
      await page.waitForSelector('[data-testid="fx-card"]', { timeout: 20000 });
      await shot(page, `todo-${vp.width}`);
      await common(page, `${tag} To do`);

      await check(`${tag} progress from real counts`, async () => {
        const rows = (await db.query(`SELECT status FROM recommendations WHERE brand_id = 'seed_brand_1' AND status <> 'ignored'`)).rows;
        const done = rows.filter(r => r.status === 'done').length;
        const t = await page.locator('[data-testid="fx-progress"]').innerText();
        expect(t.includes(`${done} of ${rows.length} done`), `hero "${t}" vs ${done}/${rows.length}`);
        expect(!/streak/i.test(t), 'streak without data');
      });

      await check(`${tag} one status control per fix, nothing else changes status`, async () => {
        const cards = page.locator('[data-testid="fx-card"]');
        const n = await cards.count();
        expect(n >= 3, `cards ${n}`);
        for (let i = 0; i < n; i++) {
          const c = cards.nth(i);
          expect((await c.locator('[data-testid="fx-status"]').count()) === 1, `card ${i} status controls`);
          expect((await c.locator('input[type="checkbox"], select').count()) === 0, `card ${i} has a checkbox or select`);
          const btns = await c.locator('button').evaluateAll(els => els.map(e => e.textContent.trim()));
          expect(!btns.some(b => /^Start$|Mark done|Complete/i.test(b)), `extra status buttons: ${btns.join(', ')}`);
        }
      });

      await check(`${tag} fixes read as fixes with real steps`, async () => {
        const gap = page.locator('#rec-fxe_gap');
        const t = await gap.innerText();
        expect(/^Get Grok to name you \(\d+% of answers now\)/m.test(t), `title: ${t.split('\n').slice(0, 3).join(' | ')}`);
        expect(/WHY/i.test(t) && /STEPS/i.test(t) && /WHERE/i.test(t), 'sections');
        expect(/Read the \d+ answers? where Grok left you out/.test(t), 'step from answers');
        expect(DATE_RE.test(t), 'scan date in why');
        expect(!/9% vs 44% average/.test(t), 'stored remark still shown');
        const href = await gap.locator('a.fx-lk').getAttribute('href');
        expect(/^\/dashboard\/mentions\?run=[^&]+&engine=Grok&filter=not_named&brand=seed_brand_1$/.test(href || ''), `proof ${href}`);
        if (vp.width === 1440) {
          // The link lands on Answers with those filters applied, for this client only.
          await gap.locator('a.fx-lk').click();
          await page.waitForURL(/\/dashboard\/mentions\?/, { timeout: 15000 });
          await page.waitForFunction(() => !document.querySelector('.v3-main [aria-busy="true"], .v3-main .v3-skel'), null, { timeout: 20000 }).catch(() => {});
          await page.waitForTimeout(800);
          const t = await mainText(page);
          expect(!/Aspen Plumbing/.test(t), 'other client on Answers');
          const engines = await page.locator('.v3-main tbody tr .pa-eng').evaluateAll(els => [...new Set(els.map(e => e.textContent.trim()))]);
          expect(engines.length > 0 && engines.every(e => e === 'Grok'), `engines on Answers: ${engines.join(', ')}`);
          await page.goBack();
          await settle(page);
        }
        const decl = await page.locator('#rec-fxe_decl').innerText();
        expect(/^(Win back answers you lost \(down \d+ points?\)|Check the trend again)/m.test(decl), `decline: ${decl.slice(0, 80)}`);
        expect(/\(\d+ scans\)/.test(decl), 'decline names its window');
        // A type with no template says so and still shows proof.
        const content = await page.locator('#rec-rec_seed_brand_1_0').innerText();
        expect(/no step by step instructions/i.test(content) && /Proof/.test(content), 'no-steps type');
      });

      await check(`${tag} one primary button`, async () => {
        expect((await primaries(page)) === 1, `primaries ${await primaries(page)}`);
      });

      await check(`${tag} Start next fix opens the next fix`, async () => {
        await page.locator('[data-testid="fx-start"]').click();
        await page.waitForTimeout(900);
        const id = await page.evaluate(() => document.activeElement && document.activeElement.id);
        const first = await page.locator('[data-testid="fx-card"]').first().getAttribute('id');
        expect(id === first, `focused ${id}, first ${first}`);
        const box = await page.locator(`#${first}`).boundingBox();
        expect(box && box.y >= 0 && box.y < vp.height, `not in view y=${box && box.y}`);
      });

      await check(`${tag} done list collapsed with Show`, async () => {
        const done = page.locator('.fx-done');
        expect(/\d+ done/.test(await done.innerText()), 'done count');
        expect((await page.locator('#fx-done-list').count()) === 0, 'list open by default');
        await done.getByRole('button', { name: 'Show' }).click();
        const list = await page.locator('#fx-done-list').innerText();
        expect(/Closed after a scan showed it was no longer true/.test(list), 'auto-closed note');
        await done.getByRole('button', { name: 'Hide' }).click();
      });

      await check(`${tag} Find new fixes asks first and says it is free`, async () => {
        const before = BLOCKED.length;
        const btn = page.locator('[data-testid="fx-find"]');
        expect((await btn.getAttribute('class')).includes('v3-btn-secondary'), 'not secondary');
        await btn.click();
        const dlg = page.locator('.fx-modal[role="dialog"]');
        await dlg.waitFor({ state: 'visible', timeout: 5000 });
        expect(/no credits/i.test(await dlg.innerText()), 'cost missing');
        expect(BLOCKED.length === before, 'posted before confirm');
        await dlg.getByRole('button', { name: 'Cancel' }).click();
        await dlg.waitFor({ state: 'detached', timeout: 5000 });
        if (vp.width === 1440) {
          await btn.click();
          await page.locator('.fx-modal [data-confirm]').click();
          await page.waitForTimeout(800);
          expect(BLOCKED.some(b => /^POST .*\/recommendations$/.test(b)), 'generate not attempted after confirm');
          if (await page.locator('.fx-modal').count()) await page.keyboard.press('Escape');
        }
      });

      if (vp.width === 1440) {
        await check(`${tag} status menu saves to the real endpoint`, async () => {
          const card = page.locator('#rec-fxe_cite');
          const put = page.waitForRequest(r => r.method() === 'PUT' && /\/api\/brands\/seed_brand_1\/recommendations$/.test(r.url()), { timeout: 8000 });
          await card.locator('[data-testid="fx-status"]').click();
          await card.getByRole('menuitemradio', { name: 'Doing' }).click();
          const req = await put;
          expect(JSON.parse(req.postData() || '{}').status === 'in_progress', 'payload');
          await page.waitForTimeout(600);
          const row = (await db.query(`SELECT status FROM recommendations WHERE id = 'fxe_cite'`)).rows[0];
          expect(row.status === 'in_progress', `db ${row.status}`);
          // Doing moves first.
          expect((await page.locator('[data-testid="fx-card"]').first().getAttribute('id')) === 'rec-fxe_cite', 'Doing not first');
          await page.locator('#rec-fxe_cite [data-testid="fx-status"]').click();
          await page.locator('#rec-fxe_cite').getByRole('menuitemradio', { name: 'To do' }).click();
          await page.waitForTimeout(600);
        });
      }

      /* ── All done ── */
      await open(page, TODO, 'seed_brand_2');
      await check(`${tag} all-done state`, async () => {
        await page.waitForSelector('[data-testid="fx-all-done"]', { timeout: 15000 });
        const t = await page.locator('[data-testid="fx-all-done"]').innerText();
        const n = (await db.query(`SELECT COUNT(*)::int n FROM recommendations WHERE brand_id = 'seed_brand_2' AND status <> 'ignored'`)).rows[0].n;
        expect(t.includes(`${n} of ${n} done`), t);
        expect(DATE_RE.test(t), `date: ${t}`);
        expect((await page.locator('[data-testid="fx-card"]').count()) === 0, 'cards in all-done');
        expect((await primaries(page)) === 0, 'primary in all-done');
        const m = await page.evaluate(measure);
        expect(m.sw <= m.vw + 1 && !m.bad.length, m.bad.join(' | '));
        expect(!/\u2014/.test(await mainText(page)), 'em dash');
      });
      await shot(page, `alldone-${vp.width}`);

      /* ── Tab 2: Facts AI gets wrong ── */
      await open(page, FACTS, 'seed_brand_1');
      await page.waitForSelector('[data-testid="fx-wins"]', { timeout: 20000 });
      await shot(page, `facts-${vp.width}`);
      await common(page, `${tag} Facts`);

      await check(`${tag} no primary button on Facts`, async () => {
        expect((await primaries(page)) === 0, `primaries ${await primaries(page)}`);
        expect((await page.locator('[data-testid="fx-check"]').getAttribute('class')).includes('v3-btn-secondary'), 'check not secondary');
      });

      await check(`${tag} engines: all 7 counted, failed one Not answering, no Worst, no 100%`, async () => {
        const tiles = await page.locator('[data-testid="fx-engine"]').evaluateAll(els => els.map(e => ({ n: e.getAttribute('data-engine'), s: e.getAttribute('data-state'), t: e.textContent })));
        expect(tiles.length === 7, `tiles ${tiles.length}`);
        const p = tiles.find(x => x.n === 'Perplexity');
        expect(p && p.s === 'not-answering' && /Not answering/.test(p.t), `Perplexity ${JSON.stringify(p)}`);
        for (const x of tiles) expect(!/%|worst/i.test(x.t), `${x.n}: ${x.t}`);
        expect((await page.locator('[data-testid="fx-engine"] .pa-eicon svg').count()) >= 7, 'engine icons');
        const line = await page.locator('[data-testid="fx-checked-line"]').innerText();
        expect(/Facts checked on \d of 7 engines/.test(line), line);
        expect(!/\b\d\/5 platforms/.test(await mainText(page)), 'old 0/5 count');
      });

      await check(`${tag} trend plots the card number`, async () => {
        const rate = (await page.locator('[data-testid="fx-rate"]').innerText()).trim();
        const pts = await page.locator('.fx-trend circle[data-rate]').evaluateAll(els => els.map(e => e.getAttribute('data-rate')));
        expect(pts.length >= 2, `points ${pts.length}`);
        expect(`${pts[pts.length - 1]}%` === rate, `last point ${pts[pts.length - 1]} vs card ${rate}`);
      });

      await check(`${tag} fact labels, groups and duplicates once`, async () => {
        const t = await page.locator('.fx-facts').innerText();
        expect(/BBB accredited since/.test(t) && !/bbb_accreditation_date/.test(t), 'bbb label');
        for (const g of ['CONTACT', 'HOURS', 'SERVICE AREA', 'COMPANY']) expect(t.toUpperCase().includes(g), `group ${g}`);
        expect(!/Headquarters address/i.test(t), 'headquarters shown twice');
        expect((t.match(/24\/7 emergency service/gi) || []).length === 1, 'hours twice');
        expect(!/Ownership type/i.test(t), 'ownership type shown twice');
        // Storage untouched.
        const keys = (await db.query(`SELECT fact_key FROM brand_facts WHERE brand_id = 'seed_brand_1'`)).rows.map(r => r.fact_key);
        for (const k of ['address', 'headquarters_address', 'company_type', 'ownership_type', 'operating_hours', 'availability']) expect(keys.includes(k), `${k} deleted`);
      });

      await check(`${tag} edit per row, delete inside a menu with confirm`, async () => {
        const row = page.locator('[data-testid="fx-fact"]', { hasText: 'Phone' });
        expect((await row.getByRole('button', { name: /^Edit Phone/ }).count()) === 1, 'edit button');
        expect((await row.getByRole('button', { name: /^Delete/ }).count()) === 0, 'delete outside menu');
        await row.getByRole('button', { name: /^More for Phone/ }).click();
        await row.getByRole('menuitem', { name: 'Delete' }).click();
        const pop = row.locator('.fx-pop-confirm');
        expect(/Delete the fact/.test(await pop.innerText()), 'confirm text');
        await pop.getByRole('button', { name: 'Cancel' }).click();
        expect((await db.query(`SELECT 1 FROM brand_facts WHERE brand_id = 'seed_brand_1' AND fact_key = 'phone'`)).rows.length === 1, 'deleted without confirm');
        if (vp.width === 1440) {
          await row.getByRole('button', { name: /^Edit Phone/ }).click();
          await page.locator('.fx-edit input').fill('(303) 555-0199');
          await page.locator('.fx-edit').getByRole('button', { name: 'Save' }).click();
          await page.waitForTimeout(800);
          const v = (await db.query(`SELECT fact_value FROM brand_facts WHERE brand_id = 'seed_brand_1' AND fact_key = 'phone'`)).rows[0].fact_value;
          expect(v === '(303) 555-0199', `saved ${v}`);
          const other = (await db.query(`SELECT fact_value FROM brand_facts WHERE brand_id = 'seed_brand_2' AND fact_key = 'phone'`)).rows[0].fact_value;
          expect(other === '(303) 555-0142', 'edit touched the other client');
        }
      });

      await check(`${tag} Check facts now asks first and says it is free`, async () => {
        const before = BLOCKED.length;
        await page.locator('[data-testid="fx-check"]').click();
        const dlg = page.locator('.fx-modal[role="dialog"]');
        await dlg.waitFor({ state: 'visible', timeout: 5000 });
        expect(/no credits/i.test(await dlg.innerText()), 'cost');
        expect(BLOCKED.length === before, 'posted before confirm');
        await dlg.getByRole('button', { name: 'Cancel' }).click();
        expect(DATE_RE.test(await page.locator('.fx-find .fx-cost').innerText()), 'last checked date format');
        if (vp.width === 1440) {
          await page.locator('[data-testid="fx-check"]').click();
          await page.locator('.fx-modal [data-confirm]').click();
          await page.waitForTimeout(800);
          expect(BLOCKED.some(b => /^PUT .*\/accuracy$/.test(b)), 'check not attempted after confirm');
        }
      });

      await check(`${tag} open issue shown, fixed ones behind Show`, async () => {
        const t = await page.locator('.fx-issues').innerText();
        expect(/Gemini/.test(t) && /Open 24\/7/.test(t), 'open issue');
        expect(!/555-0100/.test(t), 'fixed issue shown by default');
        await page.locator('[data-testid="fx-show-fixed"]').click();
        expect(/555-0100/.test(await page.locator('.fx-issues').innerText()), 'fixed issue after Show');
      });

      /* Calm empty state: Aspen has no open wrong facts once Gemini is fixed. */
      await db.query(`UPDATE accuracy_issues SET fixed = true WHERE brand_id = 'seed_brand_2'`);
      await open(page, FACTS, 'seed_brand_2');
      await check(`${tag} calm empty state`, async () => {
        const t = await page.locator('[data-testid="fx-calm"]').innerText();
        expect(/No wrong facts right now\./.test(t), t);
        expect(/Show 2 fixed/.test(t), t);
        expect(!/0 of \d/.test(await page.locator('.fx-issues').innerText()), 'broken looking 0 of N');
        expect((await page.locator('[data-testid="fx-open-n"]').innerText()).trim() === '0', 'open count');
      });
      await db.query(`UPDATE accuracy_issues SET fixed = false WHERE brand_id = 'seed_brand_2' AND platform = 'Gemini'`);
      await ctx.close();
    }

    // Switching the client in the sidebar swaps every number and row.
    {
      const { ctx, page } = await newPage(browser, VIEWPORTS[0]);
      for (const p of [TODO, FACTS]) {
        await open(page, p, 'seed_brand_1');
        await check(`switcher swaps data on ${p}`, async () => {
          await page.locator('.v3-brand-btn:visible').first().click();
          await page.locator('.v3-brand-menu [role^="menuitem"]', { hasText: 'Aspen Plumbing' }).first().click();
          await page.waitForFunction(() => /Aspen Plumbing/.test(document.querySelector('[data-testid="fx-client"]')?.textContent || ''), null, { timeout: 15000 });
          await settle(page);
          await page.waitForTimeout(800);
          const text = await mainText(page);
          expect(!/Cool Breeze|Grok to name you|BBB accredited|1200 Larimer/i.test(text), 'Cool Breeze data still shown');
          expect(new URL(page.url()).searchParams.get('brand') === 'seed_brand_2', `url ${page.url()}`);
          if (p === TODO) expect(await page.locator('[data-testid="fx-all-done"]').count() === 1, 'Aspen all-done missing');
        });
      }
      // Old URL with ?brand= still lands on the right client.
      await check('old URL keeps ?brand=', async () => {
        await open(page, TODO, 'seed_brand_2');
        expect(/Aspen Plumbing/.test(await page.locator('[data-testid="fx-client"]').innerText()), 'chip');
      });
      await ctx.close();
    }

    // The API never mixes clients.
    {
      const { ctx, page } = await newPage(browser, VIEWPORTS[0]);
      await check('API: a client never returns another client rows', async () => {
        const a = await (await page.request.get(`${BASE}/api/brands/seed_brand_1/recommendations`)).json();
        const b = await (await page.request.get(`${BASE}/api/brands/seed_brand_2/recommendations`)).json();
        const list = (x) => x.recommendations || x;
        expect(list(a).every(r => r.brand_id === 'seed_brand_1'), 'A rows');
        expect(list(b).every(r => r.brand_id === 'seed_brand_2'), 'B rows');
        const put = await page.request.put(`${BASE}/api/brands/seed_brand_2/recommendations`, { data: { id: 'fxe_gap', status: 'done' }, headers: { Origin: BASE } });
        expect([403, 404].includes(put.status()), `cross-client status change ${put.status()}`);
        const row = (await db.query(`SELECT status FROM recommendations WHERE id = 'fxe_gap'`)).rows[0];
        expect(row.status === 'open', `fxe_gap changed to ${row.status}`);
      });
      await ctx.close();
    }
  } finally {
    await removeFixExtras(db).catch(e => console.error('cleanup', e.message));
    await db.end();
    await browser.close();
  }
  const unexpected = BLOCKED.filter(b => !/\/recommendations$|\/accuracy$/.test(b));
  console.log(`\nfixes: ${passes} passed, ${failures.length} failed. Blocked writes: ${BLOCKED.length} (${[...new Set(BLOCKED)].join(', ') || 'none'})`);
  if (unexpected.length) failures.push(`unexpected writes: ${unexpected.join(', ')}`);
  if (failures.length) { console.log(failures.map(f => ' - ' + f).join('\n')); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
