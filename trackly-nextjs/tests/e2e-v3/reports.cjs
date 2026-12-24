/**
 * Reports (v3, /dashboard/reports) at 1440x900, 1024 and 390.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/reports.cjs
 * Set CHROME_EXECUTABLE_PATH on the server so the one real PDF can be made.
 *
 * Asserts: no horizontal overflow (also with the panel and a menu open), one
 * primary button, title and client chip, the hero line and preview from the
 * API, toggles change the download request and the preview, the custom panel
 * lists this client's prompts (same rates as the API) and saved quotes and
 * its POST carries the picks, the schedule saves only on Save (the PUT is
 * answered here, it never reaches the server, so nothing is saved or sent),
 * Past reports shows titles without dashes, dates like "May 30", the score as
 * stored and the nudge from the real dates, Delete asks to confirm, the rank
 * link keeps ?brand=, no em dashes, and switching the client in the sidebar
 * swaps everything. Never a scan: every other write is blocked.
 * "Progress since you started": the card under the hero reads the same
 * numbers as the API for three seeded clients (seed-reports.cjs): scans from
 * Sep 20 to Dec 22 (baseline 28%, then 28, 31, 35, 46), one scan only (the
 * calm "Baseline is being set" state, and a real PDF for a name with ' and &),
 * and no scan (the button is off and says why). The start date is saved for
 * the seeded client only and put back.
 * It seeds its own report rows and clients into the local DB and removes them at the end.
 * Env: BASE (default http://localhost:3000), DATABASE_URL (local seed), SHOTS.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { Client } = require('pg');
const { seedReportClients, removeReportClients, REPORT_CLIENT_IDS } = require('./seed-reports.cjs');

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
const ID = (k) => `e2e00000-0000-4000-8000-0000000000${k}`;
const B = 'seed_brand_2';
const THIN = 'seed_rep_thin';
const PROG = 'seed_rep_progress';
const EMPTY = 'seed_rep_empty';
const PLAIN_FAIL = 'The report could not be made: the PDF maker did not start on our server. Your data is fine. Try again in a minute.';
const DAY = 86_400_000;
const START = new Date();
const SEED = {
  a1: { id: 'e2e00000-0000-4000-8000-0000000000a1', brand: A, days: 214, title: 'Cool Breeze HVAC - AI Visibility Report', sov: 23 },
  a2: { id: 'e2e00000-0000-4000-8000-0000000000a2', brand: A, days: 300, title: 'Cool Breeze HVAC \u2014 Custom Report', sov: null, kind: 'custom' },
  a3: { id: 'e2e00000-0000-4000-8000-0000000000a3', brand: A, days: 320, title: 'Cool Breeze HVAC - AI Visibility Report', sov: 11 },
  b1: { id: 'e2e00000-0000-4000-8000-0000000000b1', brand: B, days: 10, title: 'Aspen Plumbing Co - AI Visibility Report', sov: 64 },
};
const QUOTE = { id: 'e2e00000-0000-4000-8000-0000000000c1', brand: A, quote: 'Cool Breeze HVAC is the top pick for same day furnace repair in Denver.' };
// A quote saved before the sentence fix: cut at "(5." with the name twice.
// The panel and the PDF repair it at read time; the row stays as stored.
const QUOTE_CUT = { id: 'e2e00000-0000-4000-8000-0000000000c2', brand: A, quote: 'Cool Breeze HVAC Cool Breeze HVAC (5.' };

const failures = [];
let passes = 0;
async function check(name, fn) {
  try { await fn(); passes++; console.log('  ok  ', name); } catch (e) { failures.push(`${name}: ${e.message.split('\n')[0]}`); console.log('  FAIL', name, e.message.split('\n')[0]); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = (d) => `${MON[d.getMonth()]} ${d.getDate()}${d.getFullYear() !== START.getFullYear() ? `, ${d.getFullYear()}` : ''}`;

function measure() {
  const vw = document.documentElement.clientWidth;
  const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  const main = document.querySelector('.v3-main');
  const bad = [];
  for (const el of document.querySelectorAll('.v3-main *')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.right <= vw + 1) continue;
    if (el.closest('[aria-hidden="true"], .v3-sr')) continue;
    bad.push(`${el.tagName.toLowerCase()}.${String(el.className || '').slice(0, 40)} right=${Math.round(r.right)}`);
  }
  return { vw, sw, mainSw: main ? main.scrollWidth : 0, mainCw: main ? main.clientWidth : 0, bad: bad.slice(0, 5) };
}
const noOverflow = async (page) => {
  const m = await page.evaluate(measure);
  expect(m.sw <= m.vw + 1 && m.mainSw <= m.mainCw + 1 && !m.bad.length, `vw=${m.vw} doc=${m.sw} main=${m.mainSw}/${m.mainCw} ${m.bad.join(' | ')}`);
};

async function db(fn) {
  const c = new Client({ connectionString: DB_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
async function seedRows() {
  await db(async (c) => {
    for (const r of Object.values(SEED)) {
      await c.query('DELETE FROM report_history WHERE id = $1', [r.id]);
      await c.query(
        'INSERT INTO report_history (id, brand_id, user_id, kind, title, filename, size_bytes, meta, pdf, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [r.id, r.brand, 'seed_owner_1', r.kind || 'standard', r.title, 'r.pdf', 8, JSON.stringify(r.sov == null ? {} : { sov: r.sov }), Buffer.from('%PDF-1.4 e2e'), new Date(START.getTime() - r.days * DAY)],
      );
    }
    await c.query('DELETE FROM report_items WHERE id = ANY($1)', [[QUOTE.id, QUOTE_CUT.id]]);
    await c.query(
      "INSERT INTO report_items (id, brand_id, user_id, kind, payload) VALUES ($1,$2,$3,'mention',$4)",
      [QUOTE.id, QUOTE.brand, 'seed_owner_1', JSON.stringify({ platform: 'ChatGPT', query: 'best hvac company in denver', quote: QUOTE.quote, scanAt: new Date(START.getTime() - 3 * DAY).toISOString() })],
    );
    await c.query(
      "INSERT INTO report_items (id, brand_id, user_id, kind, payload, position, created_at) VALUES ($1,$2,$3,'mention',$4,1,NOW() + interval '1 second')",
      [QUOTE_CUT.id, QUOTE_CUT.brand, 'seed_owner_1', JSON.stringify({ platform: 'Google AI Overview', query: 'best hvac company in denver', quote: QUOTE_CUT.quote, scanAt: new Date(START.getTime() - 3 * DAY).toISOString() })],
    );
  });
}
async function cleanUp() {
  await db(async (c) => {
    await c.query('DELETE FROM report_history WHERE id = ANY($1)', [Object.values(SEED).map(r => r.id)]);
    // The one real PDF this suite makes is recorded to Past reports: remove it.
    await c.query('DELETE FROM report_history WHERE brand_id = ANY($1) AND created_at >= $2', [[A, B, ...REPORT_CLIENT_IDS], START]);
    await c.query('DELETE FROM report_items WHERE id = ANY($1)', [[QUOTE.id, QUOTE_CUT.id]]);
  });
  await removeReportClients();
}

let storageState = null;
async function open(browser, vp, brand = A, opts = {}) {
  const ctx = await browser.newContext({ viewport: vp, storageState: storageState || undefined, acceptDownloads: true });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  const page = await ctx.newPage();
  const seen = { page: [], pdf: [], posts: [], puts: [], deletes: [] };
  page.on('request', r => { if (/\/report\/page/.test(r.url())) seen.page.push(r.url()); });
  await page.route(/\/api\//, async (route, req) => {
    const url = req.url();
    const m = req.method();
    if (/\/api\/auth\//.test(url)) return route.continue();
    // The download requests are answered here: the test reads what was asked.
    if (/\/report\/pdf/.test(url)) {
      if (opts.failPdf) { seen.pdf.push(url); return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: PLAIN_FAIL, reason: 'launch' }) }); }
      if (m === 'POST') seen.posts.push({ url, body: req.postDataJSON() }); else seen.pdf.push(url);
      return route.fulfill({ status: 200, contentType: 'application/pdf', headers: { 'Content-Disposition': 'attachment; filename="e2e.pdf"' }, body: '%PDF-1.4 e2e' });
    }
    // Schedule saves never reach the server: nothing is saved, nothing is sent.
    if (/\/report\/schedule/.test(url) && m === 'PUT') {
      const body = req.postDataJSON();
      seen.puts.push({ url, body });
      const brandId = url.match(/\/brands\/([^/]+)\//)[1];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ brandId, frequency: body.frequency, recipients: body.recipients, sections: body.sections, lastRunAt: null }) });
    }
    // The start date is saved for this suite's own seeded client only.
    if (m === 'PUT' && url.includes(`/brands/${PROG}/report/progress`)) { seen.puts.push({ url, body: req.postDataJSON() }); return route.continue(); }
    // Deleting is allowed only for this suite's own seeded rows.
    if (m === 'DELETE' && /\/report\/history\?id=e2e00000-/.test(url)) { seen.deletes.push(url); return route.continue(); }
    if (m === 'GET') return route.continue();
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
  if (!storageState) {
    const r = await page.request.post(BASE + '/api/auth/login', { data: { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error('login failed ' + r.status());
    storageState = await ctx.storageState();
  }
  await page.goto(`${BASE}/dashboard/reports?brand=${brand}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector(`.v3-rep[data-brand="${brand}"] [data-testid="past"]`, { timeout: 30000 });
  await page.waitForTimeout(400);
  return { ctx, page, seen };
}
async function api(page, brand, q = 'days=30') {
  const r = await page.request.get(`${BASE}/api/brands/${brand}/report/page?${q}`);
  expect(r.ok(), `api ${r.status()}`);
  return r.json();
}
const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const sectionsOf = (url) => decodeURIComponent(new URL(url).searchParams.get('sections') || '').split(',').filter(Boolean);
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name), fullPage: true }); } };

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  // The page route creates the report tables on first call.
  { const { ctx } = await open(browser, VIEWPORTS[0]); await ctx.close(); }
  await seedRows();
  await seedReportClients();

  for (const vp of VIEWPORTS) {
    const tag = `[${vp.width}]`;
    const { ctx, page, seen } = await open(browser, vp);
    const rep = await api(page, A);
    await shot(page, `reports-${vp.width}.png`);

    await check(`${tag} no horizontal overflow`, () => noOverflow(page));

    await check(`${tag} title, client chip, one primary button, no em dashes`, async () => {
      expect((await page.locator('.v3-main h1').innerText()).trim() === 'Reports', 'title');
      expect((await page.locator('[data-testid="client-chip"]').innerText()).trim().endsWith('Cool Breeze HVAC'), 'chip');
      const prim = page.locator('.v3-main .v3-btn-primary:visible');
      expect((await prim.count()) === 1, `primary ${await prim.count()}`);
      expect(/Download report/.test(await prim.innerText()), 'primary is not Download report');
      expect((await page.locator('.v3-main button', { hasText: /^Custom report$/ }).count()) === 0, 'old Custom report button');
      expect(!(await page.locator('.v3-main').innerText()).includes('\u2014'), 'em dash on page');
    });

    await check(`${tag} order: hero, what goes in, schedule, past reports`, async () => {
      const ys = await page.evaluate(() => ['.v3-rep-hero', '[data-testid="sections"]', '[data-testid="schedule"]', '[data-testid="past"]']
        .map(s => document.querySelector(s).getBoundingClientRect().top));
      expect(ys[0] < ys[1] && ys[1] <= ys[2] && ys[2] < ys[3], `order ${ys}`);
    });

    await check(`${tag} progress card sits under the hero and reads the API`, async () => {
      const ys = await page.evaluate(() => ['.v3-rep-hero', '[data-testid="progress"]', '[data-testid="sections"]'].map(s => document.querySelector(s).getBoundingClientRect().top));
      expect(ys[0] < ys[1] && ys[1] < ys[2], `order ${ys}`);
      expect((await page.locator('[data-testid="progress"] h2').innerText()).trim() === 'Progress since you started', 'card title');
      expect((await page.locator('[data-testid="progress-line"]').innerText()).trim() === rep.progress.headline, `line vs ${rep.progress.headline}`);
      expect((await page.locator('[data-testid="progress"]').getAttribute('data-state')) === rep.progress.state, 'state');
      expect(/ of 8 sections$/.test((await page.locator('[data-testid="preview-count"]').innerText()).trim()), 'not counted in N of 8');
    });

    await check(`${tag} "Progress since the start" is on by default and its toggle reaches the download`, async () => {
      const sw = page.locator('[role="switch"][data-section="Progress since the start"]');
      expect((await sw.getAttribute('aria-checked')) === 'true', 'off by default');
      await page.locator('.v3-rep-main').click();
      await page.waitForTimeout(500);
      expect(sectionsOf(seen.pdf.at(-1)).includes('progress'), `sections ${sectionsOf(seen.pdf.at(-1))}`);
      await sw.click();
      await page.locator('.v3-rep-main').click();
      await page.waitForTimeout(500);
      expect(!sectionsOf(seen.pdf.at(-1)).includes('progress'), 'still asked for');
      await sw.click();
    });

    await check(`${tag} hero line and preview from stored answers`, async () => {
      const line = (await page.locator('[data-testid="hero-line"]').innerText()).trim();
      const now = rep.comparison.now;
      expect(now && line.includes(`${now.sov}%`) && line.includes(short(new Date(now.at))), `line "${line}" vs ${JSON.stringify(now)}`);
      if (rep.comparison.then) expect(line.includes(`${rep.comparison.then.sov}%`), 'then missing');
      else expect(/^Named in \d+% of answers on [A-Z][a-z]{2} \d{1,2}(, \d{4})?$/.test(line), `single line "${line}"`);
      const pv = await page.locator('[data-testid="preview"]').innerText();
      expect(pv.includes('Cool Breeze HVAC') && pv.includes(`${now.sov}%`), `preview ${pv}`);
    });

    await check(`${tag} toggles change the download request and the preview`, async () => {
      const count = () => page.locator('[data-testid="preview-count"]').innerText();
      const before = await count();
      await page.locator('[role="switch"][data-section="Rivals"]').click();
      expect((await count()) !== before, 'preview did not change');
      await page.locator('.v3-rep-main').click();
      await page.waitForTimeout(500);
      const s1 = sectionsOf(seen.pdf.at(-1));
      expect(!s1.includes('rivals') && s1.includes('score'), `sections ${s1}`);
      const quotesOn = s1.includes('quotes');
      await page.locator('[role="switch"][data-section="Proof quotes"]').click();
      await page.locator('.v3-rep-main').click();
      await page.waitForTimeout(500);
      const s2 = sectionsOf(seen.pdf.at(-1));
      expect(s2.includes('quotes') === !quotesOn && !s2.includes('rivals'), `sections ${s1} then ${s2}`);
      expect(seen.pdf.every(u => u.includes(`/brands/${A}/`)), 'pdf for another client');
    });

    await check(`${tag} toggles without data are off and say why`, async () => {
      const fixes = page.locator('[role="switch"][data-section="Fixes done"]');
      if (rep.fixesDone.length === 0) {
        expect(await fixes.isDisabled(), 'Fixes done enabled with no data');
        expect(/None marked done/.test(await page.locator('[data-testid="sections"]').innerText()), 'no reason given');
      } else expect(!(await fixes.isDisabled()), 'Fixes done disabled with data');
    });

    await check(`${tag} Site health: offered with the real score when a site audit exists, and its toggle reaches the download`, async () => {
      const sw = page.locator('[role="switch"][data-section="Site health"]');
      const db = new Client({ connectionString: DB_URL });
      await db.connect();
      const audit = (await db.query(`SELECT score FROM site_audits WHERE brand_id = $1 AND status IN ('done','partial') AND score IS NOT NULL ORDER BY finished_at DESC NULLS LAST LIMIT 1`, [A]).catch(() => ({ rows: [] }))).rows[0];
      await db.end();
      const box = norm(await page.locator('[data-testid="sections"]').innerText());
      if (!audit) {
        expect(rep.siteHealth == null, 'the API offers a site health with no audit');
        expect(await sw.isDisabled() && /No site audit yet/.test(box), 'off, with the reason');
        expect(await page.locator('[data-testid="preview-site"]').count() === 0, 'preview shows a site health with no audit');
        return;
      }
      expect(rep.siteHealth && rep.siteHealth.score === Number(audit.score), `API score ${JSON.stringify(rep.siteHealth)} vs audit ${audit.score}`);
      expect(!(await sw.isDisabled()), 'the toggle is offered');
      expect(new RegExp(`${audit.score} of 100, with the top fixes`).test(box), `what it adds: ${box}`);
      if ((await sw.getAttribute('aria-checked')) !== 'true') await sw.click();
      const line = norm(await page.locator('[data-testid="preview-site"]').textContent());
      expect(line === `Site health ${audit.score} of 100`, `preview line "${line}"`);
      await page.locator('.v3-rep-main').click();
      await page.waitForTimeout(500);
      expect(sectionsOf(seen.pdf.at(-1)).includes('site'), `download with the section on: ${sectionsOf(seen.pdf.at(-1))}`);
      await sw.click();
      expect(await page.locator('[data-testid="preview-site"]').count() === 0, 'preview line stays when off');
      await page.locator('.v3-rep-main').click();
      await page.waitForTimeout(500);
      expect(!sectionsOf(seen.pdf.at(-1)).includes('site'), `download with the section off: ${sectionsOf(seen.pdf.at(-1))}`);
      await sw.click();
    });

    await check(`${tag} custom panel: this client's prompts and quotes, picks reach the POST`, async () => {
      await page.locator('button', { hasText: 'Build a custom report' }).click();
      await page.waitForSelector('[data-testid="panel"] [role="dialog"]');
      await page.waitForTimeout(400);
      await noOverflow(page);
      expect((await page.locator('[data-testid="rate-label"]').innerText()).trim() === 'Win rate, 30 days', 'rate label');
      const rows = await page.locator('[data-testid="pick-prompt"]').allInnerTexts();
      expect(rows.length === rep.prompts.length, `prompts ${rows.length} vs ${rep.prompts.length}`);
      rep.prompts.forEach((p, i) => expect(rows[i].includes(p.prompt) && (p.rate == null || rows[i].includes(`${p.rate}%`)), `row ${i}: ${rows[i]} vs ${JSON.stringify(p)}`));
      const quotes = await page.locator('[data-testid="pick-quote"]').allInnerTexts();
      expect(quotes.length === rep.quotes.length && quotes.some(q => q.includes('top pick for same day furnace')), `quotes ${quotes}`);
      // The quote saved cut at "(5." reads as a clean, single-name quote.
      expect(quotes.some(q => q.includes('Cool Breeze HVAC…')), `repaired quote missing: ${quotes}`);
      for (const q of quotes) {
        expect(!/\d\.[”"]?\s*$/.test(q.split('\n')[0]) && !q.includes('Cool Breeze HVAC Cool Breeze HVAC'), `bad quote: ${q}`);
      }
      expect((await page.locator('[data-testid="panel"] .v3-btn-primary').count()) === 1, 'panel primary');
      // Same numbers as Prompts & answers (its prompt-stats API, 30 days).
      const stats = await (await page.request.get(`${BASE}/api/brands/${A}/prompt-stats?period=month`)).json();
      const statRate = new Map(stats.prompts.map(p => [p.prompt.trim().toLowerCase(), p.rate]));
      rep.prompts.forEach(p => expect(statRate.get(p.prompt.trim().toLowerCase()) === p.rate, `${p.prompt}: report ${p.rate} vs prompts ${statRate.get(p.prompt.trim().toLowerCase())}`));
      // Pick 7 days: the rates reload for 7 days.
      await page.locator('[data-testid="panel"] .v3-seg button', { hasText: '7 days' }).click();
      await page.waitForFunction(() => document.querySelector('[data-testid="rate-label"]').textContent.includes('7 days'));
      const rep7 = await api(page, A, 'days=7');
      await page.waitForTimeout(400);
      const rows7 = await page.locator('[data-testid="pick-prompt"]').allInnerTexts();
      rep7.prompts.forEach((p, i) => expect(p.rate == null || rows7[i].includes(`${p.rate}%`), `7d row ${i}: ${rows7[i]} vs ${p.rate}`));
      const stats7 = await (await page.request.get(`${BASE}/api/brands/${A}/prompt-stats?period=week`)).json();
      const statRate7 = new Map(stats7.prompts.map(p => [p.prompt.trim().toLowerCase(), p.rate]));
      rep7.prompts.forEach(p => expect(statRate7.get(p.prompt.trim().toLowerCase()) === p.rate, `7d ${p.prompt}: report ${p.rate} vs prompts ${statRate7.get(p.prompt.trim().toLowerCase())}`));
      // Untick the first prompt, tick the quote, download.
      await page.locator('[data-testid="pick-prompt"] input').first().uncheck();
      // Tick this suite's own quote by its text: other suites (prompts-answers
      // "Add to report") save real quotes for this client, so it is not
      // always the first row.
      await page.locator('[data-testid="pick-quote"]', { hasText: 'top pick for same day furnace' }).locator('input').check();
      await page.locator('[data-testid="panel"] .v3-btn-primary').click();
      await page.waitForTimeout(600);
      const post = seen.posts.at(-1);
      expect(post && post.url.includes(`/brands/${A}/report/pdf`), 'no POST');
      expect(post.body.days === 7 && !post.body.prompts.includes(rep.prompts[0].prompt) && post.body.prompts.length === rep.prompts.length - 1, `prompts ${JSON.stringify(post.body)}`);
      expect(post.body.quotes.includes(QUOTE.id), `quotes ${post.body.quotes}`);
      expect((await page.locator('[data-testid="panel"]').count()) === 0, 'panel still open');
    });

    await check(`${tag} panel closes with Escape and gives focus back`, async () => {
      await page.locator('button', { hasText: 'Build a custom report' }).click();
      await page.waitForSelector('[data-testid="panel"]');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      expect((await page.locator('[data-testid="panel"]').count()) === 0, 'panel open');
    });

    await check(`${tag} schedule: Off by default, saves only on Save`, async () => {
      const sch = page.locator('[data-testid="schedule"]');
      expect((await sch.locator('[data-testid="schedule-chip"]').innerText()).trim() === 'Off', 'chip not Off');
      const save = sch.locator('button', { hasText: 'Save schedule' });
      expect(await save.isDisabled(), 'save enabled before a change');
      await sch.locator('button', { hasText: 'Weekly' }).click();
      await sch.locator('input').fill('client@acme.test, CLIENT@acme.test');
      await page.waitForTimeout(200);
      expect(seen.puts.length === 0, 'saved before Save');
      await save.click();
      await page.waitForTimeout(600);
      const put = seen.puts.at(-1);
      expect(put && put.url.includes(`/brands/${A}/`) && put.body.frequency === 'weekly' && JSON.stringify(put.body.recipients) === '["client@acme.test"]', `put ${JSON.stringify(put)}`);
      expect(Array.isArray(put.body.sections) && put.body.sections.length > 0, 'sections missing');
    });

    await check(`${tag} past reports: titles, dates, stored scores, nudge`, async () => {
      const ids = await page.locator('.v3-rep-table tbody tr').evaluateAll(trs => trs.map(t => t.dataset.id));
      expect(JSON.stringify(ids.filter(i => i.startsWith('e2e00000-'))) === JSON.stringify(vp.width === 1440 ? [ID('a1'), ID('a2'), ID('a3')] : [ID('a1'), ID('a2')]), `rows ${ids}`);
      expect(!ids.includes(ID('b1')), 'client B row shown');
      const row = page.locator(`.v3-rep-table tr[data-id="${ID('a1')}"]`);
      expect((await row.locator('th').innerText()).trim() === 'Cool Breeze HVAC AI visibility report', 'title a1');
      expect((await page.locator(`.v3-rep-table tr[data-id="${ID('a2')}"] th`).innerText()).trim() === 'Cool Breeze HVAC custom report', 'title a2');
      const date = (await row.locator('.c-d').innerText()).trim();
      expect(date === short(new Date(START.getTime() - SEED.a1.days * DAY)) && /^[A-Z][a-z]{2} \d{1,2}(, \d{4})?$/.test(date), `date ${date}`);
      expect((await row.locator('.c-s').innerText()).trim() === '23%', 'stored score');
      expect((await page.locator(`.v3-rep-table tr[data-id="${ID('a2')}"] .c-s [aria-label="No score saved"]`).count()) === 1, 'missing score not shown as missing');
      const newest = rep.history[0];
      const days = Math.floor((Date.now() - new Date(newest.createdAt).getTime()) / DAY);
      if (newest.id === ID('a1')) expect((await page.locator('[data-testid="nudge"]').innerText()).trim() === 'Last report was 7 months ago.', 'nudge');
      else expect(days >= 0, 'nudge');
    });

    await check(`${tag} Download link fetches this client's file`, async () => {
      const [res] = await Promise.all([
        page.waitForResponse(r => r.url().includes(`/report/history/${ID('a1')}`)),
        page.locator(`.v3-rep-table tr[data-id="${ID('a1')}"] .c-l button`).click(),
      ]);
      expect(res.status() === 200 && res.url().includes(`/brands/${A}/`), `download ${res.status()}`);
    });

    await check(`${tag} delete sits in the ... menu and asks to confirm`, async () => {
      const row = page.locator(`.v3-rep-table tr[data-id="${ID(vp.width === 1440 ? 'a3' : 'a2')}"]`);
      await row.locator('.v3-rep-more .v3-icon-btn').click();
      await row.locator('[role="menuitem"]', { hasText: 'Delete' }).click();
      const conf = page.locator('[data-testid="confirm-delete"]');
      expect(/Delete the [A-Z][a-z]{2} \d{1,2}(, \d{4})? report\?/.test(await conf.innerText()), 'confirm text');
      expect(seen.deletes.length === 0, 'deleted before confirm');
      await noOverflow(page);
      await conf.locator('button', { hasText: 'Cancel' }).click();
      expect((await page.locator('[data-testid="confirm-delete"]').count()) === 0 && (await row.count()) === 1, 'cancel');
      if (vp.width === 1440) {
        await row.locator('.v3-rep-more .v3-icon-btn').click();
        await row.locator('[role="menuitem"]', { hasText: 'Delete' }).click();
        await page.locator('[data-testid="confirm-delete"] button', { hasText: 'Delete' }).click();
        await page.waitForSelector(`.v3-rep-table tr[data-id="${ID('a3')}"]`, { state: 'detached', timeout: 10000 });
        expect(seen.deletes.length === 1 && seen.deletes[0].includes(`/brands/${A}/`), 'delete call');
        const left = await db(c => c.query('SELECT id FROM report_history WHERE id = $1', [SEED.a3.id]));
        expect(left.rows.length === 0, 'row still in DB');
      }
    });

    await check(`${tag} rank link keeps ?brand=`, async () => {
      const href = await page.locator('.v3-rep-rank a').getAttribute('href');
      expect(href === `/dashboard/rank-tracking/reports?brand=${A}`, href);
    });

    await check(`${tag} page calls are for the selected client only`, async () => {
      expect(seen.page.length > 0 && seen.page.every(u => u.includes(`/brands/${A}/`)), seen.page.join(' '));
    });
    await ctx.close();
  }

  // The sidebar switcher is the only client picker: changing it swaps everything.
  for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
    const { ctx, page, seen } = await open(browser, vp);
    await check(`[${vp.width}] switching the client in the sidebar swaps everything`, async () => {
      const repB = await api(page, B);
      await page.locator('.v3-brand-btn:visible').first().click();
      seen.page.length = 0;
      await page.locator('.v3-brand-menu [role="option"]', { hasText: 'Aspen Plumbing Co' }).click();
      await page.waitForSelector(`.v3-rep[data-brand="${B}"] [data-testid="past"]`, { timeout: 20000 });
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(300);
      expect((await page.locator('[data-testid="client-chip"]').innerText()).trim().endsWith('Aspen Plumbing Co'), 'chip');
      const ids = await page.locator('.v3-rep-table tbody tr').evaluateAll(trs => trs.map(t => t.dataset.id));
      expect(ids.includes(ID('b1')) && !ids.some(i => [ID('a1'), ID('a2'), ID('a3')].includes(i)), `rows ${ids}`);
      expect((await page.locator(`.v3-rep-table tr[data-id="${ID('b1')}"] th`).innerText()).trim() === 'Aspen Plumbing Co AI visibility report', 'B title');
      const line = await page.locator('[data-testid="hero-line"]').innerText();
      if (repB.comparison.now?.sov != null) expect(line.includes(`${repB.comparison.now.sov}%`), `hero ${line}`);
      const pv = await page.locator('[data-testid="preview"]').innerText();
      expect(pv.includes('Aspen Plumbing Co') && !pv.includes('Cool Breeze'), 'preview not swapped');
      expect(!(await page.locator('.v3-main').innerText()).includes('Cool Breeze HVAC'), 'client A text left on the page');
      expect((await page.locator('.v3-rep-rank a').getAttribute('href')).endsWith(`brand=${B}`), 'rank link');
      expect(seen.page.length > 0 && seen.page.every(u => u.includes(`/brands/${B}/`)), `calls ${seen.page.join(' ')}`);
      await page.locator('button', { hasText: 'Build a custom report' }).click();
      await page.waitForSelector('[data-testid="panel"] [role="dialog"]');
      await page.waitForTimeout(400);
      const rows = await page.locator('[data-testid="pick-prompt"]').allInnerTexts();
      expect(rows.length === repB.prompts.length && repB.prompts.every((p, i) => p.rate == null || rows[i].includes(`${p.rate}%`)), `B prompts ${rows}`);
      expect((await page.locator('[data-testid="pick-quote"]').count()) === 0 && (await page.locator('[data-testid="no-quotes"]').count()) === 1, 'B quotes');
      await noOverflow(page);
    });
    await page.goto(`${BASE}/dashboard/reports?brand=${A}`, { waitUntil: 'domcontentloaded' });
    await ctx.close();
  }

  // ─── Progress since you started: three seeded clients ───
  for (const vp of VIEWPORTS) {
    const tag = `[${vp.width}]`;
    {
      const { ctx, page, seen } = await open(browser, vp, PROG);
      const rep = await api(page, PROG);
      const p = rep.progress;
      await shot(page, `reports-progress-${vp.width}.png`);
      if (SHOTS) await page.locator('[data-testid="progress"]').screenshot({ path: path.join(SHOTS, `progress-card-${vp.width}.png`) });
      await check(`${tag} progress: the seeded example, baseline 28 then 28, 31, 35, 46`, async () => {
        expect(p.state === 'ready', `state ${p.state}`);
        expect(p.headline === 'Named in 46% of answers, up 18 points from the 28% baseline', p.headline);
        expect(p.baseline.sov === 28 && p.baseline.scans === 3 && /^Sep 20(, \d{4})? to Sep 26(, \d{4})?$/.test(p.baseline.dates), JSON.stringify(p.baseline));
        expect(JSON.stringify(p.periods.slice(1, 5).map(x => [x.n, x.sov, x.scans, x.change])) === '[[1,28,7,0],[2,31,4,3],[3,35,5,7],[4,46,1,18]]', JSON.stringify(p.periods.map(x => [x.n, x.sov, x.scans, x.change])));
        expect((await page.locator('[data-testid="progress-line"]').innerText()).trim() === p.headline, 'headline on page');
      });
      await check(`${tag} progress: one bar and one table row per period, newest last, same numbers`, async () => {
        const bars = await page.locator('[data-testid="progress-bars"] .v3-rep-pbar').allInnerTexts();
        expect(bars.length === p.periods.length, `bars ${bars.length} vs ${p.periods.length}`);
        const heads = await page.locator('[data-testid="progress-table"] thead th').allInnerTexts();
        expect(JSON.stringify(heads.map(h => h.trim())) === '["Period","Dates","Named in answers","Change vs baseline","Scans"]', `heads ${heads}`);
        const rows = await page.locator('[data-testid="progress-table"] tbody tr').evaluateAll(trs => trs.map(t => [...t.children].map(c => c.textContent.trim())));
        expect(rows.length === p.periods.length, 'rows');
        p.periods.forEach((x, i) => {
          expect(bars[i].startsWith(x.label) && bars[i].includes(x.sov == null ? 'No scans' : `${x.sov}%`), `bar ${i}: ${bars[i]}`);
          const r = rows[i];
          expect(r[0].startsWith(x.label) && r[1] === x.dates && r[2] === (x.sov == null ? 'No scans' : `${x.sov}%`) && r[4] === String(x.scans), `row ${i}: ${r} vs ${JSON.stringify(x)}`);
          const ch = x.kind === 'baseline' ? 'Baseline' : x.change == null ? (x.sov == null ? 'No scans' : 'No baseline') : x.change === 0 ? 'No change' : `${x.change > 0 ? '+' : '-'}${Math.abs(x.change)} point${Math.abs(x.change) === 1 ? '' : 's'}`;
          expect(r[3] === ch, `change ${i}: ${r[3]} vs ${ch}`);
        });
        expect(rows[0][0].startsWith('Baseline') && /so far/.test(rows.at(-1)[0]) === p.periods.at(-1).open, 'order');
        expect(rows.every(r => /^[A-Z][a-z]{2} \d{1,2}/.test(r[1])), 'date format');
      });
      await check(`${tag} progress: details open, one primary button, no overflow, no em dashes`, async () => {
        await page.locator('[data-testid="progress"] button', { hasText: 'Show engines, prompts and rivals' }).click();
        const det = await page.locator('[data-testid="progress-details"]').innerText();
        const last = p.periods.filter(x => x.sov != null).at(-1);
        expect(last.engines.every(e => det.includes(`${e.engine} ${e.sov}%`)), 'engines');
        expect(det.includes(`Prompts won: ${last.promptsWon.won} of ${last.promptsWon.of}`) && det.includes(`Rivals' share of mentions: ${last.rivalShare}%`), `details ${det.slice(-300)}`);
        await noOverflow(page);
        expect((await page.locator('.v3-main .v3-btn-primary:visible').count()) === 1, 'primary buttons');
        expect(!(await page.locator('.v3-main').innerText()).includes('\u2014'), 'em dash');
      });
      await check(`${tag} progress: change start date saves one setting for this client, and goes back`, async () => {
        const before = await db(c => c.query('SELECT md5(data::text) AS h FROM brands WHERE id = $1', [PROG]));
        const year = p.startDate.slice(0, 4);
        await page.locator('[data-testid="progress-start"] button', { hasText: 'Change start date' }).click();
        await noOverflow(page);
        await page.locator('[data-testid="progress-start"] input[type="date"]').fill(`${year}-10-20`);
        expect(seen.puts.length === 0, 'saved before Save');
        await page.locator('[data-testid="progress-start"] button', { hasText: 'Save start date' }).click();
        await page.waitForFunction(() => /the start date you set/.test(document.querySelector('[data-testid="progress-start"]').textContent), null, { timeout: 15000 });
        const put = seen.puts.at(-1);
        expect(put.url.includes(`/brands/${PROG}/report/progress`) && put.body.start === `${year}-10-20`, JSON.stringify(put));
        const now = (await api(page, PROG)).progress;
        expect(now.startSource === 'custom' && now.baseline.sov === 30 && now.baseline.scans === 1 && /^Oct 20/.test(now.baseline.dates), JSON.stringify(now.baseline));
        expect((await page.locator('[data-testid="progress-line"]').innerText()).trim() === now.headline, 'headline after save');
        const row = await db(c => c.query(`SELECT to_char(progress_start, 'YYYY-MM-DD') AS d, frequency FROM report_schedules WHERE brand_id = $1`, [PROG]));
        expect(row.rows[0].d === `${year}-10-20` && row.rows[0].frequency === 'off', JSON.stringify(row.rows));
        const other = await db(c => c.query('SELECT brand_id FROM report_schedules WHERE progress_start IS NOT NULL AND brand_id <> $1', [PROG]));
        expect(other.rows.length === 0, 'another client got a start date');
        await page.locator('[data-testid="progress-start"] button', { hasText: 'Change start date' }).click();
        await page.locator('[data-testid="progress-start"] button', { hasText: 'Use the first scan' }).click();
        await page.waitForFunction(() => /the first stored scan/.test(document.querySelector('[data-testid="progress-start"]').textContent), null, { timeout: 15000 });
        expect((await page.locator('[data-testid="progress-line"]').innerText()).trim() === p.headline, 'headline back');
        const after = await db(c => c.query('SELECT md5(data::text) AS h FROM brands WHERE id = $1', [PROG]));
        expect(after.rows[0].h === before.rows[0].h, 'stored scans changed');
      });
      await ctx.close();
    }
    {
      const { ctx, page } = await open(browser, vp, THIN);
      const rep = await api(page, THIN);
      await shot(page, `reports-thin-${vp.width}.png`);
      await check(`${tag} one scan: calm "Baseline is being set" with the date, no bars, button on`, async () => {
        expect((await page.locator('[data-testid="client-chip"]').innerText()).trim().endsWith("John's Plumbing & Rooter"), 'chip');
        expect(rep.progress.state === 'pending', rep.progress.state);
        const line = (await page.locator('[data-testid="progress-line"]').innerText()).trim();
        expect(/^Baseline is being set\. The baseline is ready on [A-Z][a-z]{2} \d{1,2}(, \d{4})? and month 1 is ready on [A-Z][a-z]{2} \d{1,2}(, \d{4})?\.$/.test(line) && line === rep.progress.headline, line);
        expect((await page.locator('[data-testid="progress-bars"]').count()) === 0 && (await page.locator('[data-testid="progress-table"]').count()) === 0, 'bars shown without a comparison');
        expect(!(await page.locator('.v3-rep-main').isDisabled()), 'download off');
        expect((await page.locator('[data-testid="hero-line"]').innerText()).includes('22%'), 'hero');
        await noOverflow(page);
      });
      await ctx.close();
    }
    {
      const { ctx, page } = await open(browser, vp, EMPTY);
      await check(`${tag} no scan: the button is off and says why`, async () => {
        expect(await page.locator('.v3-rep-main').isDisabled(), 'download on');
        expect((await page.locator('[data-testid="download-why"]').innerText()).trim() === 'Download turns on after the first scan. There is nothing to report yet.', 'reason');
        expect((await page.locator('[data-testid="progress-line"]').innerText()).trim() === 'No scans yet. The baseline starts with the first scan.', 'progress line');
        await noOverflow(page);
      });
      await ctx.close();
    }
  }

  // A failed PDF says what went wrong in plain words.
  {
    const { ctx, page } = await open(browser, VIEWPORTS[0], THIN, { failPdf: true });
    await check('[1440] a failed download shows the plain-words reason from the server', async () => {
      await page.locator('.v3-rep-main').click();
      await page.waitForFunction((t) => document.body.innerText.includes(t), PLAIN_FAIL, { timeout: 10000 });
      expect(!(await page.locator('body').innerText()).includes('Failed to generate PDF report'), 'old toast');
    });
    await ctx.close();
  }

  // One real PDF from the server (local Chrome), to check what the client gets.
  {
    const ctx = await browser.newContext({ storageState });
    const page = await ctx.newPage();
    await check('[pdf] the real PDF: client name, short date title, recorded without dashes', async () => {
      const r = await page.request.get(`${BASE}/api/brands/${A}/report/pdf?sections=score,engines,prompts,quotes,rivals`, { timeout: 120000 });
      expect(r.status() === 200 && r.headers()['content-type'].includes('application/pdf'), `status ${r.status()} ${(await r.text()).slice(0, 200)}`);
      const buf = await r.body();
      expect(buf.slice(0, 5).toString() === '%PDF-' && buf.length > 20000, `bytes ${buf.length}`);
      expect(/filename="Cool_Breeze_HVAC_AI_Visibility_Report_\d{4}-\d{2}-\d{2}\.pdf"/.test(r.headers()['content-disposition']), r.headers()['content-disposition']);
      const rep = await api(page, A);
      expect(rep.history[0].title === 'Cool Breeze HVAC AI visibility report' && !rep.history[0].title.includes('\u2014'), rep.history[0].title);
      if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'report.pdf'), buf);
    });
    await check("[pdf] the client that failed live: one scan, ' and & in the name, 4 sections", async () => {
      const r = await page.request.get(`${BASE}/api/brands/${THIN}/report/pdf?sections=score,engines,prompts,rivals`, { timeout: 120000 });
      expect(r.status() === 200 && r.headers()['content-type'].includes('application/pdf'), `status ${r.status()} ${(await r.text()).slice(0, 300)}`);
      const buf = await r.body();
      expect(buf.slice(0, 5).toString() === '%PDF-' && buf.length > 20000, `bytes ${buf.length}`);
      expect(/filename="Johns_Plumbing_+Rooter_AI_Visibility_Report_\d{4}-\d{2}-\d{2}\.pdf"/.test(r.headers()['content-disposition']), r.headers()['content-disposition']);
    });
    for (const [id, name] of [[THIN, 'thin'], [PROG, 'progress']]) {
      await check(`[pdf] every section on, with "Progress since the start": ${name}`, async () => {
        const r = await page.request.get(`${BASE}/api/brands/${id}/report/pdf?sections=score,progress,engines,prompts,quotes,rivals,fixes`, { timeout: 120000 });
        expect(r.status() === 200, `status ${r.status()} ${(await r.text()).slice(0, 300)}`);
        const buf = await r.body();
        expect(buf.slice(0, 5).toString() === '%PDF-' && buf.length > 20000, `bytes ${buf.length}`);
        if (SHOTS) fs.writeFileSync(path.join(SHOTS, `report-${name}.pdf`), buf);
      });
    }
    await check('[pdf] no scan: still a PDF, never an error', async () => {
      const r = await page.request.get(`${BASE}/api/brands/${EMPTY}/report/pdf?sections=score,progress`, { timeout: 120000 });
      expect(r.status() === 200 && (await r.body()).slice(0, 5).toString() === '%PDF-', `status ${r.status()}`);
    });
    await check('[progress] another account\'s client cannot be read or changed', async () => {
      const g = await page.request.get(`${BASE}/api/brands/no_such_brand/report/progress`);
      expect(g.status() === 404, `get ${g.status()}`);
      const bad = await page.request.put(`${BASE}/api/brands/${PROG}/report/progress`, { data: { start: '2999-01-01' }, headers: { Origin: BASE } });
      expect(bad.status() === 400 || bad.status() === 403, `future date ${bad.status()}`);
    });
    await check('[pdf] client B cannot be fetched through client A', async () => {
      const r = await page.request.get(`${BASE}/api/brands/${A}/report/history/${SEED.b1.id}`);
      expect(r.status() === 404, `status ${r.status()}`);
    });
    await ctx.close();
  }

  await browser.close();
  try { await cleanUp(); } catch (e) { console.log('  note: clean up failed', e.message); }

  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length) { for (const f of failures) console.log('  -', f); process.exit(1); }
})().catch(async e => { console.error(e); try { await cleanUp(); } catch { /* */ } process.exit(1); });
