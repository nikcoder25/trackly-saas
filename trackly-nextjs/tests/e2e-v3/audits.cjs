/**
 * Audits (v3): Page check, By city and Listings at 1440x900, 1024 and 390.
 * (The first tab, Site audit, has its own suite: site-audit.cjs.)
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/audits.cjs
 *
 * Asserts on every tab and size: no horizontal overflow, at most one primary
 * button (none on Listings), the h1 is not under the sticky tab bar at
 * scroll 0, the Audit health strip with three rings, dates like "Oct 4", no
 * em dashes. Then: Page check prefilled with the client's own site, quick
 * picks only from known pages, cost under the button, past checks and the
 * "Not linked to a client" note; By city empty and filled states; Listings
 * stats, Fix these first, nudge and the ... menu; old URLs redirect in v3
 * (keeping ?brand=) and not in classic; the detail views do not overflow;
 * the API refuses another client's audit; and switching the client in the
 * sidebar swaps every number.
 *
 * SAFETY: never runs an audit, re-run or delete. Every write to the audit
 * APIs is answered here with a 503 and never reaches the server, and the
 * suite fails if one is sent without the confirm dialog being accepted
 * first. All other API writes are blocked too.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots).
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 390, height: 844 },
];
const A = 'seed_brand_1'; // Cool Breeze HVAC, coolbreezehvac.com
const B = 'seed_brand_2'; // Aspen Plumbing Co, aspenplumbing.com
const PAGE_A = '00000000-0000-4000-8000-0000000a0001';
const NAP_A = '00000000-0000-4000-8000-00000000c001';
const CITY_B = '00000000-0000-4000-8000-0000000b0001';

const failures = [];
let passes = 0;
async function check(name, fn) {
  try { await fn(); passes++; console.log('  ok  ', name); } catch (e) { failures.push(`${name}: ${e.message.split('\n')[0]}`); console.log('  FAIL', name, e.message.split('\n')[0]); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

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
    bad.push(`${el.tagName.toLowerCase()}.${String(el.className || '').slice(0, 40)} right=${Math.round(r.right)}`);
  }
  return { vw, sw, bad: bad.slice(0, 5) };
}

/* ── write guard: every audit write is caught here and never sent ── */
const AUDIT_WRITE = /\/api\/(geo-audit(\?|$)|geo-audits(\/[^?]*)?(\?|$)|nap-audits(\/[^?]*)?(\?|$))/;
const guard = { armed: false, sent: [], violations: [] };
function arm() { guard.armed = true; }

let storageState = null;
// One saved session for every context; each context gets its own client IP
// so the 300 calls a minute API limiter (per IP and session) sees separate
// browsers; otherwise a 429 on /api/brands can leave a tab with no client.
let ctxCount = 0;
async function open(browser, vp, url, opts = {}) {
  ctxCount++;
  const ctx = await browser.newContext({
    viewport: vp, reducedMotion: 'reduce', storageState: storageState || undefined,
    extraHTTPHeaders: { 'x-real-ip': `10.202.0.${ctxCount}` },
  });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: opts.ui || 'v3', url: BASE }]);
  const page = await ctx.newPage();
  const calls = [];
  page.on('request', r => { if (/\/api\/(page-audits|geo-audits|nap-audits)/.test(r.url()) && r.method() === 'GET') calls.push(r.url()); });
  await page.route(/\/api\//, async (route, req) => {
    const u = req.url();
    if (req.method() === 'GET' || /\/api\/auth\//.test(u)) return route.continue();
    if (AUDIT_WRITE.test(u)) {
      const entry = { method: req.method(), url: u.replace(BASE, ''), body: req.postData() || '' };
      guard.sent.push(entry);
      if (!guard.armed) guard.violations.push(`${entry.method} ${entry.url} sent without the confirm`);
      guard.armed = false;
    }
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
  if (!storageState) {
    const r = await page.request.post(BASE + '/api/auth/login', { data: { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error('login failed ' + r.status());
    storageState = await ctx.storageState();
  }
  if (url) await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  return { ctx, page, calls };
}

async function ready(page, tab, brand) {
  await page.waitForSelector(`.av3-page[data-tab="${tab}"][data-brand="${brand}"][data-ready="yes"]`, { timeout: 30000 });
  await page.waitForSelector('[data-testid="health-listings"]', { timeout: 30000 });
  await page.waitForTimeout(300);
}

async function common(page, tag, tab) {
  await check(`${tag} title, four sticky tabs, h1 clear of the tab bar`, async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    expect((await page.locator('.v3-main h1').first().innerText()).trim() === 'Audits', 'h1');
    const labels = (await page.locator('.v3-tabs-wrap a').allInnerTexts()).map(s => s.trim());
    expect(JSON.stringify(labels) === JSON.stringify(['Site audit', 'Page check', 'By city', 'Listings']), `tabs ${labels}`);
    const sticky = await page.locator('.v3-tabs-wrap').evaluate(el => getComputedStyle(el).position);
    expect(sticky === 'sticky', `tab bar ${sticky}`);
    const cover = await page.evaluate(() => {
      const h = document.querySelector('.v3-main h1');
      const r = h.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + Math.min(20, r.width / 2), r.top + r.height / 2);
      const t = document.querySelector('.v3-tabs-wrap').getBoundingClientRect();
      return { onTop: !!hit && (hit === h || h.contains(hit)), overlap: !(r.bottom <= t.top || r.top >= t.bottom) };
    });
    expect(cover.onTop && !cover.overlap, `h1 covered ${JSON.stringify(cover)}`);
  });
  await check(`${tag} no horizontal overflow`, async () => {
    const m = await page.evaluate(measure);
    expect(m.sw <= m.vw + 1 && !m.bad.length, `sw=${m.sw} vw=${m.vw} ${m.bad.join(' | ')}`);
  });
  await check(`${tag} at most one primary (none on Listings), no em dashes, no dd/mm/yyyy`, async () => {
    const n = await page.locator('.v3-main .v3-btn-primary:visible').count();
    expect(tab === 'listings' ? n === 0 : n <= 1, `primary ${n}`);
    const text = await page.locator('.v3-main').innerText();
    expect(!text.includes('\u2014'), 'em dash in UI copy');
    expect(!/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/.test(text), 'numeric date in UI');
    expect(!/Fetch \+ score/i.test(text), 'dev wording');
  });
  await check(`${tag} Audit health strip: Site audit first, then the three checks, one wording`, async () => {
    for (const id of ['health-site', 'health-page', 'health-city', 'health-listings']) {
      expect(await page.locator(`[data-testid="${id}"] .av3-ring`).count() === 1, `${id} ring`);
    }
    const order = await page.locator('.av3-health-grid > .av3-hl').evaluateAll(els => els.map(e => e.getAttribute('data-testid')));
    expect(order.join(',') === 'health-site,health-page,health-city,health-listings', `order ${order}`);
    const site = page.locator('[data-testid="health-site"]');
    expect((await site.locator('a').getAttribute('href')) === '/dashboard/audits', 'Site audit link');
    const brand = await page.locator('.av3-page').getAttribute('data-brand');
    const st = await site.getAttribute('data-state');
    const t = await site.innerText();
    if (brand === A) expect(st === 'score' && /\d+ of 100/.test(t) && /\d+ pages?/.test(t) && /What to fix/.test(t), `A site line: ${st} ${t}`);
    if (brand === B) expect(st === 'none' && /Not run yet/.test(t), `B site line: ${st} ${t}`);
    expect(!/Not run for this client/.test(await page.locator('.av3-health').innerText()), 'second wording for not run');
  });
}

const DATE = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}(, \d{4})?$/;

async function confirmFlow(page, tag, trigger, expectWrite) {
  // 1) The trigger alone only opens the confirm; nothing is sent.
  const before = guard.sent.length;
  await trigger();
  await page.waitForSelector('[data-testid="audit-confirm"]', { timeout: 5000 });
  await page.waitForTimeout(200);
  expect(guard.sent.length === before, `${tag}: sent before confirm`);
  const body = await page.locator('[data-testid="audit-confirm"]').innerText();
  // 2) Cancel closes it and sends nothing.
  await page.locator('[data-testid="audit-confirm"] button', { hasText: 'Cancel' }).click();
  await page.waitForSelector('[data-testid="audit-confirm"]', { state: 'detached', timeout: 5000 });
  expect(guard.sent.length === before, `${tag}: sent after cancel`);
  if (!expectWrite) return body;
  // 3) Confirm sends exactly one write, which this suite blocks.
  await trigger();
  await page.waitForSelector('[data-testid="audit-confirm"]', { timeout: 5000 });
  arm();
  await page.locator('[data-testid="audit-confirm-go"]').click();
  await page.waitForTimeout(800);
  expect(guard.sent.length === before + 1, `${tag}: writes ${guard.sent.length - before}`);
  await page.keyboard.press('Escape').catch(() => {});
  return body;
}

async function main() {
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

  for (const vp of VIEWPORTS) {
    const w = vp.width;
    console.log(`\n== ${w}x${vp.height}`);

    /* ── Page check ── */
    let { ctx, page, calls } = await open(browser, vp, `/dashboard/audits/page?brand=${A}`);
    await ready(page, 'page', A);
    await common(page, `[${w}] Page check`, 'page');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `audits-page-${w}.png`), fullPage: true });
    await check(`[${w}] Page check prefilled with the client's own site, known quick picks only`, async () => {
      const v = await page.locator('[data-testid="page-url"]').inputValue();
      expect(/coolbreezehvac\.com/.test(v), `prefill ${v}`);
      const picks = (await page.locator('.av3-picks .av3-pill').allInnerTexts()).map(s => s.trim());
      expect(picks[0] === 'Home page' && picks.every(p => ['Home page', 'Service page', 'Contact page'].includes(p)), `picks ${picks}`);
      const prim = page.locator('.v3-main .v3-btn-primary:visible');
      expect((await prim.innerText()).trim() === 'Check this page', 'primary label');
      expect(/Uses 1 page check · (Unlimited on your plan|\d+ of \d+ left this month)/.test(await page.locator('[data-testid="cost"]').innerText()), 'cost line');
    });
    await check(`[${w}] Page check past checks for this client only, no unlinked block`, async () => {
      const rows = page.locator('[data-testid="page-past"] .av3-row');
      expect(await rows.count() === 2, `rows ${await rows.count()}`);
      const dates = (await page.locator('[data-testid="page-past"] .av3-row-date').allInnerTexts()).map(s => s.trim());
      expect(dates.every(d => DATE.test(d)), `dates ${dates}`);
      const past = await page.locator('[data-testid="page-past"]').innerText();
      expect(!/aspenplumbing|livesov/.test(past), 'other client or unlinked row in own list');
      // One client rule: a check that matches no client is not on a client's page.
      expect(await page.locator('[data-testid="unlinked"]').count() === 0, 'unlinked block on a client page');
      expect(!/livesov\.com/.test(await page.locator('.v3-main').innerText()), 'livesov.com on a client page');
      const hp = await page.locator('[data-testid="health-page"]').innerText();
      expect(/72/.test(hp) && /What to fix/.test(hp), `health ${hp}`);
    });
    await check(`[${w}] Check this page asks to confirm the cost first; the run is blocked`, async () => {
      const body = await confirmFlow(page, 'page', () => page.locator('.v3-main .v3-btn-primary:visible').click(), true);
      expect(/page check/i.test(body), `confirm body ${body}`);
      const last = guard.sent[guard.sent.length - 1];
      expect(last.method === 'POST' && /\/api\/geo-audit$/.test(last.url) && JSON.parse(last.body).brandId === A, `write ${JSON.stringify(last)}`);
      await page.waitForSelector('.av3-check-form [role="alert"]', { timeout: 5000 });
    });
    await check(`[${w}] the API refuses another client's page check`, async () => {
      const r = await page.request.get(`${BASE}/api/page-audits/${PAGE_A}?brandId=${B}`);
      expect(r.status() === 404, `status ${r.status()}`);
      const ok = await page.request.get(`${BASE}/api/page-audits/${PAGE_A}?brandId=${A}`);
      expect(ok.status() === 200, `own ${ok.status()}`);
    });
    await check(`[${w}] page check detail: what to fix, no overflow`, async () => {
      await page.locator('[data-testid="page-past"] .av3-row a', { hasText: 'View' }).first().click();
      await page.waitForURL(/\/dashboard\/audits\/page\//, { timeout: 20000 });
      await page.waitForSelector('#what-to-fix', { timeout: 20000 });
      await page.waitForTimeout(300);
      const m = await page.evaluate(measure);
      expect(m.sw <= m.vw + 1 && !m.bad.length, `overflow ${m.bad.join(' | ')}`);
      expect(!(await page.locator('.v3-main').innerText()).includes('\u2014'), 'em dash');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `audits-page-detail-${w}.png`), fullPage: true });
    });

    /* ── switcher swaps every number ── */
    await check(`[${w}] switching the client in the sidebar swaps every number`, async () => {
      await page.goto(`${BASE}/dashboard/audits/page?brand=${A}`, { waitUntil: 'domcontentloaded' });
      await ready(page, 'page', A);
      calls.length = 0;
      await page.locator('.v3-brand-btn:visible').first().click();
      await page.locator('.v3-brand-menu [role="option"]', { hasText: 'Aspen Plumbing Co' }).click();
      await ready(page, 'page', B);
      await page.keyboard.press('Escape').catch(() => {});
      expect((await page.locator('[data-testid="client-chip"]').innerText()).trim().endsWith('Aspen Plumbing Co'), 'chip');
      const v = await page.locator('[data-testid="page-url"]').inputValue();
      expect(/aspenplumbing\.com/.test(v), `prefill after switch ${v}`);
      const past = await page.locator('[data-testid="page-past"]').innerText();
      expect(/aspenplumbing\.com/.test(past) && !/coolbreeze/.test(past), `B past ${past}`);
      expect(/47/.test(await page.locator('[data-testid="health-page"]').innerText()), 'B page score');
      expect(/40/.test(await page.locator('[data-testid="health-city"]').innerText()), 'B city score');
      expect(/Not run yet/.test(await page.locator('[data-testid="health-listings"]').innerText()), 'B listings');
      const scoped = calls.filter(u => /brandId=/.test(u));
      expect(scoped.length > 0 && scoped.every(u => u.includes(`brandId=${B}`)), `calls ${calls.join(' ')}`);
      const m = await page.evaluate(measure);
      expect(m.sw <= m.vw + 1 && !m.bad.length, `overflow ${m.bad.join(' | ')}`);
    });

    /* ── By city ── */
    await page.goto(`${BASE}/dashboard/audits/city?brand=${B}`, { waitUntil: 'domcontentloaded' });
    await ready(page, 'city', B);
    await common(page, `[${w}] By city`, 'city');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `audits-city-${w}.png`), fullPage: true });
    await check(`[${w}] By city lists the client's own run with its date`, async () => {
      const rows = page.locator('[data-testid="city-past"] .av3-row');
      expect(await rows.count() === 1, `rows ${await rows.count()}`);
      expect(/40%/.test(await rows.first().innerText()), 'rate');
      const d = (await page.locator('[data-testid="city-past"] .av3-row-date').first().innerText()).trim();
      expect(DATE.test(d), `date ${d}`);
    });
    await check(`[${w}] By city run asks to confirm the real credit cost; the run is blocked`, async () => {
      const prim = page.locator('.v3-main .v3-btn-primary:visible');
      if (!(await prim.count())) return; // no cities or prompts: calm empty state, nothing to run
      expect(/credit/.test(await page.locator('[data-testid="cost"]').innerText()), 'cost shown before running');
      if (await prim.isDisabled()) return;
      const body = await confirmFlow(page, 'city', () => prim.click(), true);
      expect(/credit/.test(body), `confirm body ${body}`);
      const last = guard.sent[guard.sent.length - 1];
      expect(last.method === 'POST' && /\/api\/geo-audits$/.test(last.url) && JSON.parse(last.body).brandId === B, `write ${JSON.stringify(last)}`);
    });
    await check(`[${w}] city audit detail opens for its client without overflow`, async () => {
      await page.goto(`${BASE}/dashboard/geo-audits/${CITY_B}?brand=${B}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.v3-main :text("Mention rate")', { timeout: 20000 });
      await page.waitForTimeout(1500);
      const m = await page.evaluate(measure);
      expect(m.sw <= m.vw + 1 && !m.bad.length, `overflow ${m.bad.join(' | ')}`);
      const r = await page.request.get(`${BASE}/api/geo-audits/${CITY_B}?brandId=${A}`);
      expect(r.status() === 404, `cross-client ${r.status()}`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `audits-city-detail-${w}.png`), fullPage: true });
    });
    await page.goto(`${BASE}/dashboard/audits/city?brand=${A}`, { waitUntil: 'domcontentloaded' });
    await check(`[${w}] By city calm empty state for a client with no run`, async () => {
      await ready(page, 'city', A);
      expect(/Not run yet/.test(await page.locator('[data-testid="health-city"]').innerText()), 'not run');
      expect(await page.locator('[data-testid="city-past"]').count() === 0, 'rows for A');
      const n = await page.locator('.v3-main .v3-btn-primary:visible').count();
      expect(n <= 1, `primary ${n}`);
    });

    /* ── Listings ── */
    await page.goto(`${BASE}/dashboard/audits/listings?brand=${A}`, { waitUntil: 'domcontentloaded' });
    await ready(page, 'listings', A);
    await common(page, `[${w}] Listings`, 'listings');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `audits-listings-${w}.png`), fullPage: true });
    await check(`[${w}] Listings ring and four plain stats from the stored check`, async () => {
      const s = await page.locator('[data-testid="listing-stats"]').innerText();
      for (const k of ['Correct', 'Wrong details', 'Blocked', 'Dead links']) expect(s.includes(k), `missing ${k}`);
      const nums = await page.locator('[data-testid="listing-stats"] .av3-stat-top').allInnerTexts();
      expect(nums.length === 4, `stats ${nums.length}`);
      expect(/85/.test(await page.locator('[data-testid="health-listings"]').innerText()), 'score');
      expect(!/\d+\/100/.test(await page.locator('.v3-main').innerText()), '"/100" overflow text');
    });
    await check(`[${w}] Fix these first comes from the stored per-site rows`, async () => {
      const f = await page.locator('[data-testid="fix-first"]').innerText();
      expect(/thumbtack\.com/.test(f) && /Wrong phone/.test(f) && !/bbb\.org/.test(f), `fix first ${f}`);
      expect(await page.locator('[data-testid="fix-first"] a', { hasText: 'Open listing' }).count() === 1, 'Open listing link');
    });
    await check(`[${w}] nudge says when it was last checked; Check again states no credits`, async () => {
      const n = await page.locator('[data-testid="nudge"]').innerText();
      expect(/Last checked 4 days ago/.test(n), `nudge ${n}`);
      expect(/No credits used/.test(await page.locator('.av3-again').innerText()), 'cost of Check again');
      const body = await confirmFlow(page, 'nap-again', () => page.locator('.av3-again button', { hasText: 'Check again' }).click(), false);
      expect(/Check these listings again/.test(body), `confirm ${body}`);
    });
    await check(`[${w}] past checks: View, and Re-run and Delete inside the ... menu with a confirm`, async () => {
      const rows = page.locator('[data-testid="listings-past"] .av3-row');
      expect(await rows.count() >= 1, 'rows');
      expect(await rows.first().locator('a', { hasText: 'View' }).count() === 1, 'View');
      const more = rows.first().locator('.av3-more-btn');
      await confirmFlow(page, 'nap-rerun', async () => { await more.click(); await page.locator('[role="menuitem"]', { hasText: 'Re-run' }).click(); }, false);
      await confirmFlow(page, 'nap-delete', async () => { await more.click(); await page.locator('[role="menuitem"]', { hasText: 'Delete' }).click(); }, true);
      const last = guard.sent[guard.sent.length - 1];
      expect(last.method === 'DELETE' && last.url.startsWith(`/api/nap-audits/${NAP_A}?brandId=${A}`), `write ${JSON.stringify(last)}`);
      expect(await page.locator('[data-testid="unlinked"]').count() === 0, 'unlinked block on a client page');
      expect(!/Old listings check/.test(await page.locator('.v3-main').innerText()), 'an unlinked listings check on a client page');
    });
    await check(`[${w}] listings detail opens for its client without overflow`, async () => {
      await page.goto(`${BASE}/dashboard/nap-audits/${NAP_A}?brand=${A}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.v3-main h1, .v3-main h2', { timeout: 20000 });
      await page.waitForTimeout(1500);
      const m = await page.evaluate(measure);
      expect(m.sw <= m.vw + 1 && !m.bad.length, `overflow ${m.bad.join(' | ')}`);
      const r = await page.request.get(`${BASE}/api/nap-audits/${NAP_A}?brandId=${B}`);
      expect(r.status() === 404, `cross-client ${r.status()}`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `audits-listings-detail-${w}.png`), fullPage: true });
    });
    await page.goto(`${BASE}/dashboard/audits/listings?brand=${B}`, { waitUntil: 'domcontentloaded' });
    await check(`[${w}] Listings empty state for a client with no check`, async () => {
      await ready(page, 'listings', B);
      expect(await page.locator('[data-testid="listings-empty"]').count() === 1, 'empty');
      expect(await page.locator('.v3-main .v3-btn-primary:visible').count() === 0, 'primary on Listings');
      const m = await page.evaluate(measure);
      expect(m.sw <= m.vw + 1 && !m.bad.length, `overflow ${m.bad.join(' | ')}`);
    });
    await ctx.close();
  }

  /* ── old URLs ── */
  console.log('\n== redirects');
  /* ── Audit health: the Site audit line while running and after a failed try (stored states, fed to the card) ── */
  for (const vp of [VIEWPORTS[0], VIEWPORTS[VIEWPORTS.length - 1]]) {
    const w = vp.width;
    const { ctx, page } = await open(browser, vp, null);
    let state = 'running';
    const rowOf = o => ({ id: 'sa_x', domain: 'coolbreezehvac.com', status: 'done', startedBy: 'auto', phase: 'done', reason: null, score: 80, pagesDone: 110, pagesTotal: 110, createdAt: '2026-12-24T05:00:00Z', startedAt: '2026-12-24T05:00:00Z', finishedAt: '2026-12-24T05:09:00Z', ...o });
    await page.route(u => u.pathname === '/api/site-audits' && u.searchParams.get('lite') === '1', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(
      state === 'running'
        ? { brandId: B, siteId: null, active: rowOf({ status: 'running', score: null, finishedAt: null }), latest: null, lastFailed: null }
        : { brandId: B, siteId: null, active: null, latest: rowOf({}), lastFailed: rowOf({ id: 'sa_y', status: 'failed', score: null, reason: 'The site did not answer in time.', finishedAt: '2026-12-25T05:00:00Z' }) }) }));
    for (const tab of ['page', 'city', 'listings']) {
      await check(`[${w}] ${tab}: Site audit line says running, then failed with the short reason`, async () => {
        state = 'running';
        await page.goto(`${BASE}/dashboard/audits/${tab}?brand=${B}`, { waitUntil: 'domcontentloaded' });
        await ready(page, tab, B);
        const site = page.locator('[data-testid="health-site"]');
        expect((await site.getAttribute('data-state')) === 'running' && /Running now/.test(await site.innerText()), `running: ${await site.innerText()}`);
        state = 'failed';
        await page.reload({ waitUntil: 'domcontentloaded' });
        await ready(page, tab, B);
        const t = await site.innerText();
        expect((await site.getAttribute('data-state')) === 'failed', 'failed state');
        expect(/Failed on Dec 2[45]: The site did not answer in time\. The score is from Dec 2[34]\./.test(t) && /80 of 100/.test(t), `failed: ${t}`);
        expect(!t.includes('\u2014'), 'em dash');
        const m = await page.evaluate(measure);
        expect(m.sw <= m.vw + 1 && !m.bad.length, `overflow ${m.bad.join(' | ')}`);
        if (SHOTS && tab === 'page') await page.screenshot({ path: path.join(SHOTS, `audit-health-i-${w}.png`), fullPage: false });
      });
    }
    await ctx.close();
  }

  for (const [from, to] of [
    ['/dashboard/geo-audit', '/dashboard/audits/page'],
    ['/dashboard/geo-audits', '/dashboard/audits/city'],
    ['/dashboard/nap-audits', '/dashboard/audits/listings'],
  ]) {
    await check(`v3 ${from} redirects to ${to} keeping ?brand=`, async () => {
      const { ctx, page } = await open(browser, VIEWPORTS[0], `${from}?brand=${B}`);
      await page.waitForURL(u => u.pathname === to, { timeout: 20000 });
      expect(new URL(page.url()).searchParams.get('brand') === B, `query lost: ${page.url()}`);
      await ctx.close();
    });
    await check(`classic ${from} is not redirected`, async () => {
      const { ctx, page } = await open(browser, VIEWPORTS[0], `${from}?brand=${A}`, { ui: 'classic' });
      await page.waitForTimeout(1500);
      expect(new URL(page.url()).pathname === from, `moved to ${page.url()}`);
      await ctx.close();
    });
  }

  await browser.close();
  await check('no audit write was sent without the confirm', async () => {
    expect(!guard.violations.length, guard.violations.join(' | '));
  });
  console.log(`\n${passes} passed, ${failures.length} failed; ${guard.sent.length} audit writes caught and blocked (none reached the server)`);
  if (failures.length) { console.log(failures.map(f => '  - ' + f).join('\n')); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
