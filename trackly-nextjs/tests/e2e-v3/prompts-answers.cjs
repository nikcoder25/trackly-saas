/**
 * Prompts & answers (v3): the 4 tabs and the Loading state at 1440x900,
 * 1024 and 390.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   node tests/e2e-v3/seed.cjs
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/prompts-answers.cjs
 *
 * Asserts per tab and width: no horizontal overflow, no cut chips, at most
 * one primary button, the client chip under the title, no em dashes, no ISO
 * dates. Answers: failed answers are amber "Failed" (never "Not named"),
 * "Retry failed" asks first and says the cost, the expanded answer is full
 * width, one pagination footer. Prompts: add and remove for the selected
 * client only. Switching the client swaps every tab's data. Old URLs
 * redirect and keep ?brand=. Loading shows the saved client at once.
 *
 * SAFETY: every scan, rerun or audit POST is blocked and counted; the suite
 * fails if one is attempted. Nothing here spends credits or sends email.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots).
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 1024, height: 800 }, { width: 390, height: 844 }];
const B1 = { id: 'seed_brand_1', name: 'Cool Breeze HVAC', prompt: 'best hvac company in denver' };
const B2 = { id: 'seed_brand_2', name: 'Aspen Plumbing Co', prompt: 'best plumber in boulder' };
const FAILED_ENGINE = 'Perplexity';
const TABS = [
  { path: '/dashboard/prompts', id: 'prompts', title: 'Prompts' },
  { path: '/dashboard/mentions', id: 'answers', title: 'Answers' },
  { path: '/dashboard/proof', id: 'proof', title: 'Proof' },
  { path: '/dashboard/fanout', id: 'hidden', title: 'Hidden searches' },
];

const failures = [];
let passes = 0;
async function check(name, fn) {
  try { await fn(); passes++; console.log('  ok  ', name); } catch (e) { failures.push(`${name}: ${e.message.split('\n')[0]}`); console.log('  FAIL', name, e.message.split('\n')[0]); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

// Every blocked spend attempt lands here; the suite fails if any does.
const blocked = [];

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
  // Chips: text never cut (ellipsis or clipped) and fully on screen.
  const cut = [];
  for (const el of document.querySelectorAll('.v3-main .pa-chip, .v3-main .pa-client, .v3-main .pa-pill')) {
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    if (el.scrollWidth > el.clientWidth + 1 || (r.right > vw + 1 && !inScroller(el))) cut.push(el.textContent.trim().slice(0, 30));
  }
  return { vw, sw, mainSw: main ? main.scrollWidth : 0, mainCw: main ? main.clientWidth : 0, bad: bad.slice(0, 5), cut: cut.slice(0, 5) };
}

let storageState = null;
async function newPage(browser, vp, opts = {}) {
  const ctx = await browser.newContext({ viewport: vp, reducedMotion: 'reduce', storageState: storageState || undefined, ...(vp.width < 640 ? { hasTouch: true } : {}) });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: opts.ui || 'v3', url: BASE }]);
  const page = await ctx.newPage();
  // Guard: never a scan, rerun, audit or fix scan. Count any attempt.
  await page.route(/\/api\/(brands\/[^/]+\/(run|rerun|scan|audit|fixes\/scan)|run|rerun|scan)(\/|\?|$)/, (route, req) => {
    if (req.method() === 'GET') return route.continue();
    blocked.push(`${req.method()} ${req.url()}`);
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
  if (!storageState) {
    const r = await page.request.post(BASE + '/api/auth/login', {
      data: { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE },
    });
    if (!r.ok()) throw new Error('login failed ' + r.status());
    storageState = await ctx.storageState();
  }
  return { ctx, page };
}

async function open(page, url, tabId) {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector(`.pa-page[data-tab="${tabId}"]`, { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('.pa-page [role="status"]'), null, { timeout: 30000 });
  await page.waitForTimeout(300);
}

/** Headers for a direct API write: same origin plus the double-submit token. */
async function csrf(page) {
  const c = (await page.context().cookies(BASE)).find(x => /livesov_csrf$/.test(x.name));
  return { Origin: BASE, ...(c ? { 'x-csrf-token': c.value } : {}) };
}

async function pickClient(page, phone, name) {
  await page.locator(phone ? '.v3-top-brand .v3-brand-btn' : '.v3-side-col .v3-brand-btn').click();
  await page.locator('.v3-brand-menu').getByRole('menuitemradio', { name }).click();
}

async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false });
}

async function common(page, tab, tag) {
  await check(`${tag} ${tab.title}: no overflow, no cut chips`, async () => {
    const m = await page.evaluate(measure);
    expect(m.sw <= m.vw + 1 && m.mainSw <= m.mainCw + 1 && !m.bad.length, `vw=${m.vw} doc=${m.sw} main=${m.mainSw}/${m.mainCw} ${m.bad.join(' | ')}`);
    expect(!m.cut.length, `cut: ${m.cut.join(' | ')}`);
  });
  await check(`${tag} ${tab.title}: title, client chip, one primary at most`, async () => {
    expect((await page.locator('.pa-title').innerText()).trim() === tab.title, 'title');
    expect((await page.locator('[data-testid="pa-client-chip"]').innerText()).includes(B1.name), 'client chip');
    const primaries = await page.locator('.v3-main .v3-btn-primary:visible').count();
    expect(primaries <= 1, `${primaries} primary buttons`);
  });
  await check(`${tag} ${tab.title}: no em dash, no ISO date, no Loading text`, async () => {
    const t = await page.locator('.v3-main').innerText();
    expect(!t.includes('\u2014'), 'em dash');
    expect(!/\d{4}-\d{2}-\d{2}T\d/.test(t), 'ISO date');
    const side = await page.locator(page.viewportSize().width < 1024 ? '.v3-topbar' : '.v3-side-col').innerText();
    expect(!/Loading/.test(side), `sidebar: ${side.slice(0, 60)}`);
  });
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });

  for (const vp of VIEWPORTS) {
    const tag = `[${vp.width}]`;
    const phone = vp.width < 640;
    const { ctx, page } = await newPage(browser, vp);

    /* ── Prompts ── */
    await open(page, `/dashboard/prompts?brand=${B1.id}`, 'prompts');
    await common(page, TABS[0], tag);
    await shot(page, `prompts-${vp.width}`);
    await check(`${tag} Prompts: this client's prompts only, windows labelled`, async () => {
      const t = await page.locator('.v3-main').innerText();
      expect(t.includes(B1.prompt), 'own prompt missing');
      expect(!t.includes(B2.prompt), 'other client prompt shown');
      expect(/Prompts winning, 30 days/.test(t), 'window label on cards');
      if (!phone) expect(/Win rate, 30 days/.test(t), 'window label on column');
      expect(!/= ?0%|Miss rate/.test(t), 'fake delta or miss rate');
    });
    await check(`${tag} Prompts: week window shows a real change or none`, async () => {
      await page.locator('.v3-seg[aria-label="Window"]').getByRole('button', { name: 'Week' }).click();
      await page.waitForFunction(() => /7 days/.test(document.querySelector('.pa-cards')?.textContent || ''), null, { timeout: 15000 });
      const deltas = await page.locator('.pa-delta').allInnerTexts();
      for (const d of deltas) expect(/^[+\u2212]\d+$/.test(d.trim()), `delta text ${d}`);
      await page.locator('.v3-seg[aria-label="Window"]').getByRole('button', { name: 'Month' }).click();
    });
    if (!phone) {
      await check(`${tag} Prompts: tab row stays on screen when scrolling`, async () => {
        await page.locator('.v3-main').evaluate(el => el.scrollTo(0, 600));
        await page.waitForTimeout(200);
        const top = await page.locator('.v3-tabs-wrap').evaluate(el => el.getBoundingClientRect().top);
        expect(top >= 56 && top <= 66, `tabs top ${top}`);
        await page.locator('.v3-main').evaluate(el => el.scrollTo(0, 0));
      });
    }
    if (vp.width === 1440) {
      await check(`${tag} Prompts: add then remove (with confirm) for this client only`, async () => {
        const prompt = `e2e pa prompt ${Date.now() % 100000}`;
        await page.getByRole('button', { name: 'Add prompts' }).click();
        const dlg = page.locator('.pa-dialog');
        await dlg.locator('textarea').fill(prompt);
        const post = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes(`/api/brands/${B1.id}/tracked-prompts`));
        await dlg.getByRole('button', { name: /^Add 1 prompt$/ }).click();
        expect((await post).ok(), 'add failed');
        const row = page.locator('.pa-t-prompts tr', { hasText: prompt });
        await row.waitFor({ timeout: 15000 });
        await row.hover();
        await row.getByRole('button', { name: `More for ${prompt}` }).click();
        await page.getByRole('menuitem', { name: 'Remove' }).click();
        const confirm = page.locator('.pa-dialog');
        expect(/stops being tracked for Cool Breeze HVAC/.test(await confirm.innerText()), 'confirm names the client');
        const del = page.waitForResponse(r => r.request().method() === 'DELETE' && r.url().includes(`/api/brands/${B1.id}/tracked-prompts`));
        await confirm.getByRole('button', { name: 'Remove prompt' }).click();
        expect((await del).ok(), 'remove failed');
        await row.waitFor({ state: 'detached', timeout: 15000 });
        const b2 = await (await page.request.get(`${BASE}/api/brands/${B2.id}/tracked-prompts`)).json();
        expect(!b2.prompts.includes(prompt), 'leaked into the other client');
      });
    }

    /* ── Answers ── */
    await open(page, `/dashboard/mentions?brand=${B1.id}`, 'answers');
    await common(page, TABS[1], tag);
    await shot(page, `answers-${vp.width}`);
    await check(`${tag} Answers: failed answers are amber Failed, never Not named`, async () => {
      const card = page.locator('[data-testid="pa-failed-card"]');
      expect((await card.innerText()).includes(`${FAILED_ENGINE} 7`), 'per-engine count');
      await page.locator('.pa-pills').getByRole('button', { name: /^Failed/ }).click();
      const chips = await page.locator('.pa-t-answers .pa-chip').allInnerTexts();
      expect(chips.length > 0 && chips.every(c => c.trim() === 'Failed'), `chips ${chips.join(',')}`);
      const bg = await page.locator('.pa-t-answers .pa-chip').first().evaluate(el => getComputedStyle(el).backgroundColor);
      expect(bg === 'rgb(254, 243, 199)', `failed chip bg ${bg}`);
      await page.locator('.pa-pills').getByRole('button', { name: /^Not named/ }).click();
      const t = await page.locator('.pa-tcard').innerText();
      expect(!t.includes(FAILED_ENGINE), 'failed engine shown as Not named');
      await page.locator('.pa-pills').getByRole('button', { name: /^All/ }).click();
    });
    await check(`${tag} Answers: real icons for all 7 engines`, async () => {
      await page.locator('.pa-select select[aria-label="Engine"]').selectOption('Google AI Overview');
      const ic = page.locator('.pa-t-answers .pa-e-aio svg').first();
      const box = await ic.boundingBox();
      expect(box && box.width > 8, 'AI Overview icon blank');
      const paths = await ic.locator('path, circle, ellipse').count();
      expect(paths > 0, 'no drawing');
      await page.locator('.pa-select select[aria-label="Engine"]').selectOption('Google AI Mode');
      expect(await page.locator('.pa-t-answers .pa-e-aimode svg').count() > 0, 'AI Mode icon blank');
      await page.locator('.pa-select select[aria-label="Engine"]').selectOption('');
    });
    await check(`${tag} Answers: expanded answer is full width, one pager`, async () => {
      const first = page.locator('.pa-t-answers tbody tr').first();
      await first.locator('.pa-xp').click();
      const ans = page.locator('[data-testid="pa-answer"]');
      await ans.waitFor({ timeout: 5000 });
      const a = await ans.boundingBox();
      const card = await page.locator('.pa-tcard').boundingBox();
      expect(a.width >= card.width * 0.85, `answer ${Math.round(a.width)} of ${Math.round(card.width)}`);
      expect((await page.locator('[data-testid="pa-pager"]').count()) === 1, 'pager count');
      const dates = await page.locator('.pa-t-answers tbody td.pa-c-date').allInnerTexts();
      if (!phone || dates.length) for (const d of dates.slice(0, 3)) expect(/^[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} (AM|PM)$/.test(d.trim()), `date ${d}`);
    });
    await check(`${tag} Answers: Retry failed asks first and says the cost`, async () => {
      const before = blocked.length;
      await page.locator('[data-testid="pa-failed-card"]').getByRole('button', { name: 'Retry failed' }).click();
      const dlg = page.locator('[role="dialog"][aria-label="Confirm run"]');
      await dlg.waitFor({ state: 'visible', timeout: 10000 });
      expect(/\b7\b/.test(await dlg.innerText()), `cost not shown: ${(await dlg.innerText()).slice(0, 120)}`);
      await dlg.getByRole('button', { name: 'Cancel' }).click();
      await dlg.waitFor({ state: 'hidden', timeout: 5000 });
      await page.waitForTimeout(500);
      expect(blocked.length === before, 'a run was attempted after Cancel');
    });

    /* ── Proof ── */
    await open(page, `/dashboard/proof?brand=${B1.id}`, 'proof');
    await common(page, TABS[2], tag);
    await shot(page, `proof-${vp.width}`);
    await check(`${tag} Proof: featured quote names the client`, async () => {
      const q = page.locator('.pa-featured .pa-quote');
      expect((await q.locator('mark').first().innerText()).includes(B1.name), 'no highlighted name');
      expect(/Same as last scan|Up \d+ points|Down \d+ points|First scan/.test(await page.locator('.pa-cards').innerText()), 'change label');
    });
    // Quotes are whole sentences: never cut inside "(5.0 stars)" (ending in a
    // digit and a dot), end with a sentence end or an ellipsis, and name the
    // client once even when the answer repeats it.
    const quoteChecks = async (label) => {
      const qs = await page.locator('.pa-featured .pa-quote, .pa-pq-q').allInnerTexts();
      expect(qs.length > 0, 'no quotes');
      for (const q of qs.map(x => x.trim())) {
        expect(!/\d\.$/.test(q), `${label}: cut after a digit: ${q}`);
        expect(/[.!?…]["'”’)\]]*$/.test(q), `${label}: no sentence end: ${q}`);
        expect((q.split(B1.name).length - 1) <= 1, `${label}: name doubled: ${q}`);
      }
      return qs;
    };
    await check(`${tag} Proof: quotes end cleanly (all engines)`, () => quoteChecks('all'));
    await check(`${tag} Proof: AI Overview card quote keeps (5.0 stars) whole`, async () => {
      await page.getByLabel('Engine').selectOption('Google AI Overview');
      await page.waitForTimeout(300);
      const qs = await quoteChecks('AI Overview');
      expect(qs.some(q => q.includes(`${B1.name} (5.0 stars) is praised by Dr. Lee and other U.S. customers for fast, honest repairs.`)), `quote: ${qs[0]}`);
      expect(/\.$/.test((await page.locator('.pa-featured .pa-quote').innerText()).trim()), 'featured does not end with a full stop');
      await page.getByLabel('Engine').selectOption('');
      await page.waitForTimeout(200);
    });
    if (vp.width === 1440) {
      await check(`${tag} Proof: Add to report posts for this client`, async () => {
        const post = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes(`/api/brands/${B1.id}/report/items`));
        await page.locator('.pa-featured').getByRole('button', { name: 'Add to report' }).click();
        expect((await post).ok(), 'add to report failed');
      });
    }

    /* ── Hidden searches ── */
    await open(page, `/dashboard/fanout?brand=${B1.id}`, 'hidden');
    await common(page, TABS[3], tag);
    await shot(page, `hidden-${vp.width}`);
    await check(`${tag} Hidden searches: Beta, this client's searches only`, async () => {
      const t = await page.locator('.v3-main').innerText();
      expect(/Beta/.test(t), 'beta');
      expect(t.includes('hvac companies denver reviews') && !t.includes('boulder plumbers open now'), 'wrong client searches');
    });
    if (vp.width === 1440) {
      await check(`${tag} Hidden searches: Track this as a prompt adds it to this client`, async () => {
        const row = page.locator('.pa-t-hidden tr', { hasText: 'hvac company denver bbb rating' });
        await row.hover();
        const post = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes(`/api/brands/${B1.id}/tracked-prompts`));
        await row.getByRole('button', { name: 'Track this as a prompt' }).click();
        expect((await post).ok(), 'track failed');
        await row.getByText('Tracked').waitFor({ timeout: 10000 });
        // Put the seed back.
        const del = await page.request.delete(`${BASE}/api/brands/${B1.id}/tracked-prompts`, { data: { prompts: ['hvac company denver bbb rating'] }, headers: await csrf(page) });
        expect(del.ok(), 'cleanup failed');
      });
    }

    /* ── Switcher swaps every tab's data ── */
    await check(`${tag} switching the client swaps the data`, async () => {
      await open(page, `/dashboard/prompts?brand=${B1.id}`, 'prompts');
      await pickClient(page, phone, B2.name);
      await page.waitForFunction((p) => (document.querySelector('.v3-main')?.textContent || '').includes(p), B2.prompt, { timeout: 20000 });
      const t = await page.locator('.v3-main').innerText();
      expect(!t.includes(B1.prompt), 'old client prompts still shown');
      expect((await page.locator('[data-testid="pa-client-chip"]').innerText()).includes(B2.name), 'chip not swapped');
      expect(page.url().includes(`brand=${B2.id}`), 'url not swapped');
      await page.locator('.v3-tabs').getByRole('link', { name: 'Answers', exact: true }).click();
      await page.waitForSelector('.pa-page[data-tab="answers"] .pa-t-answers', { timeout: 30000 });
      const at = await page.locator('.pa-tcard').innerText();
      expect(at.includes('plumb') && !/denver/i.test(at), 'answers not swapped');
      await pickClient(page, phone, B1.name);
      await page.waitForFunction((p) => (document.querySelector('.pa-tcard')?.textContent || '').toLowerCase().includes('denver'), null, { timeout: 20000 });
    });

    await ctx.close();
  }

  /* ── Redirects ── */
  {
    const { ctx, page } = await newPage(browser, VIEWPORTS[0]);
    await check('old URLs redirect to the new tabs and keep ?brand=', async () => {
      await page.goto(`${BASE}/dashboard/results?brand=${B2.id}`, { waitUntil: 'domcontentloaded' });
      expect(new URL(page.url()).pathname === '/dashboard/mentions' && page.url().includes(`brand=${B2.id}`), page.url());
      await page.goto(`${BASE}/dashboard/query-tracker?brand=${B2.id}`, { waitUntil: 'domcontentloaded' });
      expect(new URL(page.url()).pathname === '/dashboard/prompts' && page.url().includes(`brand=${B2.id}`), page.url());
    });
    await ctx.close();
    const c = await newPage(browser, VIEWPORTS[0], { ui: 'classic' });
    await check('classic keeps its old pages (no redirect)', async () => {
      await c.page.goto(`${BASE}/dashboard/results`, { waitUntil: 'domcontentloaded' });
      expect(new URL(c.page.url()).pathname === '/dashboard/results', c.page.url());
      await c.page.goto(`${BASE}/dashboard/mentions`, { waitUntil: 'domcontentloaded' });
      await c.page.waitForSelector('.lvx-shell-main', { timeout: 30000 });
      expect(!(await c.page.locator('.pa-page').count()), 'v3 tab rendered in classic');
    });
    await c.ctx.close();
  }

  /* ── Loading: the saved client shows at once ── */
  for (const vp of VIEWPORTS) {
    const tag = `[${vp.width}]`;
    const { ctx, page } = await newPage(browser, vp);
    await open(page, `/dashboard/mentions?brand=${B1.id}`, 'answers');
    // Next load: hold the client list and the tab data back.
    let release;
    const gate = new Promise(r => { release = r; });
    await page.route(/\/api\/brands(\?|$)/, async route => { await gate; route.continue(); });
    await page.route(/\/api\/brands\/[^/]+\/answers/, async route => { await gate; route.continue(); });
    await page.goto(`${BASE}/dashboard/mentions`, { waitUntil: 'domcontentloaded' });
    await check(`${tag} Loading: saved client name at once, skeleton, no Loading text`, async () => {
      await page.waitForSelector('.pa-page [role="status"]', { timeout: 30000 });
      const where = vp.width < 1024 ? '.v3-topbar' : '.v3-side-col';
      await page.locator(`${where} [data-testid="v3-brand-name"]`).waitFor({ timeout: 10000 });
      expect((await page.locator(`${where} [data-testid="v3-brand-name"]`).innerText()).includes(B1.name), 'saved name not shown');
      expect((await page.locator('[data-testid="pa-client-chip"]').innerText()).includes(B1.name), 'chip not shown');
      const all = await page.locator('.v3').innerText();
      expect(!/Loading/.test(all.replace(/Loading answers/g, '')), 'Loading text visible');
      const m = await page.evaluate(measure);
      expect(m.sw <= m.vw + 1, 'loading overflow');
      await shot(page, `loading-${vp.width}`);
    });
    release();
    await page.waitForSelector('.pa-t-answers', { timeout: 30000 });
    await ctx.close();
  }

  await browser.close();
  await check('no scan, rerun or audit was attempted', async () => {
    expect(blocked.length === 0, blocked.join(' | '));
  });
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length) { failures.forEach(f => console.log(' -', f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
