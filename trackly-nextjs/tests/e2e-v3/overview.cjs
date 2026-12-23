/**
 * Overview (v3) checks at 1440x900, 1024 and 390.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/overview.cjs
 *
 * Asserts: no horizontal overflow, one card per engine in the score (7), the
 * engine that failed every answer shows the neutral no-answer state (not 0%,
 * not "Weak spot") and "See why" opens the real reason, one "Best engine",
 * y-axis 0/25/50/75, moves progress, buyer question summary, no em dashes,
 * brand name not cut, and reduced motion shows final values at once.
 * Never starts a scan: the seed is local and nothing here posts to /run.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots).
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const ENGINE_COUNT = 7;
const FAILED_ENGINE = 'Perplexity';
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 390, height: 844 },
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

// Log in once and reuse the session: the login route is rate limited.
let storageState = null;

async function openOverview(browser, vp, opts = {}) {
  const ctx = await browser.newContext({ viewport: vp, reducedMotion: opts.reducedMotion || 'no-preference', storageState: storageState || undefined });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  const page = await ctx.newPage();
  // Guard: this suite must never start a scan or anything that spends credits.
  await page.route(/\/api\/brands\/[^/]+\/(run|scan|audit|fixes\/scan)/, (route, req) => req.method() === 'GET'
    ? route.continue()
    : route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' }));
  if (!storageState) {
    const r = await page.request.post(BASE + '/api/auth/login', {
      data: { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE },
    });
    if (!r.ok()) throw new Error('login failed ' + r.status());
    storageState = await ctx.storageState();
  }
  await page.goto(BASE + '/dashboard', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('[data-testid="engine-cards"]', { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"], .skel, .v3-skel'), null, { timeout: 8000 }).catch(() => {});
  return { ctx, page };
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  for (const vp of VIEWPORTS) {
    const tag = `[${vp.width}]`;
    const { ctx, page } = await openOverview(browser, vp);
    // Let the one-time fills and the count-up finish.
    await page.waitForTimeout(1200);

    await check(`${tag} no horizontal overflow`, async () => {
      const m = await page.evaluate(measure);
      expect(m.sw <= m.vw + 1 && m.mainSw <= m.mainCw + 1 && !m.bad.length,
        `vw=${m.vw} doc=${m.sw} main=${m.mainSw}/${m.mainCw} ${m.bad.join(' | ')}`);
    });

    await check(`${tag} ${ENGINE_COUNT} engine cards, every engine in the score`, async () => {
      const names = await page.locator('[data-testid="engine-cards"] .v3-ecard').evaluateAll(els => els.map(e => e.getAttribute('data-engine')));
      expect(names.length === ENGINE_COUNT, `got ${names.length}: ${names.join(', ')}`);
      for (const n of ['Google AI Overview', 'Google AI Mode']) expect(names.includes(n), `${n} missing`);
    });

    await check(`${tag} engine with no answers shows the neutral state`, async () => {
      const card = page.locator(`[data-testid="engine-cards"] .v3-ecard[data-engine="${FAILED_ENGINE}"]`);
      expect((await card.getAttribute('data-state')) === 'no-answers', `state ${await card.getAttribute('data-state')}`);
      const t = await card.innerText();
      expect(/No answers in last scan/.test(t), `text: ${t}`);
      expect(!/\b0%|Weak spot/i.test(t), `shows a score: ${t}`);
      // It sits after every engine that answered.
      const states = await page.locator('[data-testid="engine-cards"] .v3-ecard').evaluateAll(els => els.map(e => e.getAttribute('data-state')));
      expect(states.lastIndexOf('ok') < states.indexOf('no-answers'), `order ${states.join(',')}`);
      const body = await page.locator('.v3-main').innerText();
      expect(!new RegExp(`${FAILED_ENGINE}[^.\\n]{0,40}weakest|weakest[^.\\n]{0,40}${FAILED_ENGINE}`, 'i').test(body), 'failed engine named weakest');
    });

    await check(`${tag} See why opens the real reason`, async () => {
      const card = page.locator(`[data-testid="engine-cards"] .v3-ecard[data-engine="${FAILED_ENGINE}"]`);
      await card.getByRole('button', { name: /See why/ }).click();
      const dlg = page.locator('[role="dialog"].v3-why-pop');
      await dlg.waitFor({ state: 'visible', timeout: 5000 });
      const t = await dlg.innerText();
      expect(/credit|quota/i.test(t), `reason: ${t}`);
      const box = await dlg.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= vp.width + 1, 'popover off screen');
      await page.keyboard.press('Escape');
      await dlg.waitFor({ state: 'detached', timeout: 5000 });
    });

    await check(`${tag} one Best engine chip, on the first card`, async () => {
      const chips = page.locator('[data-testid="engine-cards"] .v3-ecard-best');
      expect((await chips.count()) === 1, `chips ${await chips.count()}`);
      const first = page.locator('[data-testid="engine-cards"] .v3-ecard').first();
      expect((await first.locator('.v3-ecard-best').count()) === 1, 'best chip not on first card');
    });

    await check(`${tag} headline names the failed answers`, async () => {
      const t = await page.locator('.v3-hero2').innerText();
      expect(/AI names you in \d+ of \d+ answers that came back/.test(t), `headline: ${t.slice(0, 200)}`);
      expect(new RegExp(`\\d+ answers? failed and (are|is) not counted \\(${FAILED_ENGINE}\\)`).test(t), `failed line: ${t.slice(0, 300)}`);
    });

    await check(`${tag} chart y-axis 0/25/50/75`, async () => {
      const ticks = await page.locator('.v3-chart-tick').evaluateAll(els => els.map(e => e.getAttribute('data-tick')));
      for (const n of ['0', '25', '50', '75']) expect(ticks.includes(n), `ticks ${ticks.join(',')}`);
    });

    await check(`${tag} moves progress 1 of 3`, async () => {
      const t = await page.locator('.v3-moves-count').innerText();
      expect(/^1 of 3 done$/.test(t.trim()), `count: ${t}`);
    });

    await check(`${tag} buyer questions summary`, async () => {
      const t = await page.locator('[data-testid="questions-summary"]').innerText();
      expect(/You win \d+ of \d+ buyer questions?/.test(t), `summary: ${t}`);
    });

    await check(`${tag} no em dashes`, async () => {
      const t = await page.locator('.v3-main').innerText();
      expect(!t.includes('\u2014'), 'em dash on page');
    });

    if (vp.width >= 1024) {
      await check(`${tag} brand name not cut in the switcher`, async () => {
        const cut = await page.locator('.v3-side-col .v3-brand-name').first().evaluate(el => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
        expect(!cut, 'brand name truncated');
      });
    }

    if (vp.width === 1440) {
      await check(`${tag} ticking a move saves it and can be undone`, async () => {
        const btn = page.locator('.v3-moves button[aria-label^="Mark move"][aria-label$=" done"]:not([aria-label*="not done"])').first();
        const label = await btn.getAttribute('aria-label');
        const put = page.waitForResponse(r => r.request().method() === 'PUT' && /\/recommendations/.test(r.url()), { timeout: 10000 });
        await btn.click();
        expect((await put).ok(), 'PUT failed');
        await page.locator('.v3-moves-count', { hasText: '2 of 3 done' }).waitFor({ timeout: 5000 });
        const undo = page.locator(`.v3-moves button[aria-label="${label.replace(' done', ' not done')}"]`);
        const put2 = page.waitForResponse(r => r.request().method() === 'PUT' && /\/recommendations/.test(r.url()), { timeout: 10000 });
        await undo.click();
        expect((await put2).ok(), 'undo PUT failed');
        await page.locator('.v3-moves-count', { hasText: '1 of 3 done' }).waitFor({ timeout: 5000 });
      });
    }

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `overview-${vp.width}.png`), fullPage: true });
    }
    await ctx.close();
  }

  // Goal comes from the brand's own "SOV goal (%)" (seed: 70), never a fixed
  // number; a brand with no goal shows no goal bar, flag, tick or chart line.
  {
    const { ctx, page } = await openOverview(browser, VIEWPORTS[0]);
    await check('[1440] goal bar and chart line use the brand goal (70)', async () => {
      const b = await page.request.get(BASE + '/api/brands/seed_brand_1');
      const want = Number(((await b.json()).brand || {}).goal);
      expect(want === 70, `brand goal from API ${want}`);
      expect((await page.locator('.v3-goal2').innerText()).includes(`Goal ${want}%`), 'goal bar label');
      expect((await page.locator('.v3-chart-goal').innerText()).trim() === `Goal ${want}%`, 'chart goal pill');
      expect((await page.locator('.v3-score-ring-k').innerText()).includes(`Goal ${want}%`), 'ring key');
      expect(!/Goal 60%/.test(await page.locator('.v3-main').innerText()), 'fixed 60 shown');
    });
    await page.goto(BASE + '/dashboard?brand=seed_brand_2', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="engine-cards"]', { timeout: 30000 });
    await page.waitForFunction(() => /Aspen Plumbing/.test(document.querySelector('.v3-side-col')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(800);
    await check('[1440] brand with no goal hides the goal bar and line', async () => {
      const side = await page.locator('.v3-side-col .v3-brand-name').first().innerText();
      expect(/Aspen/.test(side), `brand not switched: ${side}`);
      for (const sel of ['.v3-goal2', '.v3-chart-goal', '.v3-chart-goal-line', '.v3-ring-goal', '.v3-score-ring-k']) {
        expect((await page.locator(sel).count()) === 0, `${sel} shown`);
      }
      expect(/No goal set/.test(await page.locator('.v3-hero2').innerText()), 'no "Set a goal" prompt');
    });
    await ctx.close();
  }

  // Headline score: answers that named the brand / answers that came back.
  // Failed answers are not in the total, and the hero says how many failed.
  {
    const { ctx, page } = await openOverview(browser, VIEWPORTS[0], { reducedMotion: 'reduce' });
    await check('[1440] headline score = named / answers that came back, failed shown', async () => {
      const b = await page.request.get(BASE + '/api/brands/seed_brand_1');
      const runs = (((await b.json()).brand || {}).runs || []).filter(r => !r.watchdogReap && !r.emergencySave);
      const t = r => new Date(r.time || r.date || 0).getTime();
      const last = runs.sort((x, y) => t(x) - t(y))[runs.length - 1];
      const rows = last.allResults || [];
      const failed = rows.filter(r => r.error || (typeof r.errorMessage === 'string' && r.errorMessage)).length;
      const answered = rows.length - failed;
      const found = rows.filter(r => !(r.error || r.errorMessage) && r.mentioned).length;
      const want = Math.round((found / answered) * 100);
      expect(failed > 0, 'seed has no failed answers');
      expect(want !== Math.round((found / rows.length) * 100), 'seed does not tell the two rules apart');
      const score = page.locator('[data-testid="v3-hero-score"]');
      expect((await score.getAttribute('aria-label')) === `${want}%`, `hero ${await score.getAttribute('aria-label')}, want ${want}% (${found}/${answered})`);
      const hero = await page.locator('.v3-hero2').innerText();
      expect(hero.includes(`AI names you in ${found} of ${answered} answers`), `headline: ${hero.slice(0, 200)}`);
      const fail = await page.locator('[data-testid="v3-hero-failed"]').innerText();
      expect(fail.startsWith(`${failed} answers failed and are not counted`), `failed line: ${fail}`);
    });
    await ctx.close();
  }

  // Every answer of the scan failed: "No answers in this scan", never 0%.
  // The brand JSON is changed in the browser only; stored data is untouched.
  {
    const ctx = await browser.newContext({ viewport: VIEWPORTS[0], storageState: storageState || undefined });
    await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
    await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
    const page = await ctx.newPage();
    await page.route(/\/api\/brands\/[^/]+\/(run|scan|audit|fixes\/scan)/, (route, req) => req.method() === 'GET'
      ? route.continue()
      : route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' }));
    const failAll = (brand) => {
      const runs = (brand && brand.runs) || [];
      const t = r => new Date(r.time || r.date || 0).getTime();
      const last = [...runs].sort((x, y) => t(x) - t(y))[runs.length - 1];
      if (last && Array.isArray(last.allResults)) {
        last.allResults = last.allResults.map(r => ({ ...r, mentioned: false, error: true, errorMessage: 'HTTP 401 quota' }));
        last.totalM = 0;
        last.sov = 0;
        for (const p of Object.values(last.platforms || {})) if (p && typeof p === 'object') { p.mentions = 0; p.errors = p.total || p.queries || 0; p.sov = 0; }
      }
    };
    await page.route(/\/api\/brands(\/seed_brand_1)?(\?.*)?$/, async (route, req) => {
      if (req.method() !== 'GET') return route.continue();
      const res = await route.fetch();
      const json = await res.json();
      if (json.brand && json.brand.id === 'seed_brand_1') failAll(json.brand);
      if (Array.isArray(json.brands)) json.brands.filter(x => x.id === 'seed_brand_1').forEach(failAll);
      await route.fulfill({ response: res, json });
    });
    await page.goto(BASE + '/dashboard', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-testid="v3-hero-score"]', { timeout: 30000 });
    await page.waitForTimeout(800);
    await check('[1440] all answers failed shows "No answers in this scan", not 0%', async () => {
      const score = await page.locator('[data-testid="v3-hero-score"]').innerText();
      expect(/No answers in this scan/.test(score), `hero: ${score}`);
      const hero = await page.locator('.v3-hero2').innerText();
      expect(!/(^|\s)0\s*%/.test(hero), `0% shown: ${hero.slice(0, 300)}`);
      expect(/\d+ answers failed and are not counted/.test(hero), `failed line: ${hero.slice(0, 300)}`);
    });
    await ctx.close();
  }

  // Reduced motion: final values at once, no count-up.
  {
    const { ctx, page } = await openOverview(browser, VIEWPORTS[0], { reducedMotion: 'reduce' });
    await check('[1440] reduced motion shows the final score at once', async () => {
      const b = page.locator('.v3-hero2 b[aria-label$="%"]').first();
      const want = (await b.getAttribute('aria-label')).replace('%', '');
      const got = (await b.innerText()).replace(/\s|%/g, '');
      expect(got === want, `shows ${got}, want ${want}`);
    });
    await ctx.close();
  }

  await browser.close();
  console.log(`\n${passes} passed, ${failures.length} failed (overview)`);
  if (failures.length) { failures.forEach(f => console.log(' -', f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
