/**
 * Rank tracking (v3) checks for all 5 tabs at 1440x900, 1024 and 390.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/rank.cjs
 * It makes one rank request so the app creates the rt_* tables, then seeds
 * rank rows itself (seed-rank.cjs).
 *
 * Asserts per tab and viewport: no horizontal overflow, exactly one primary
 * button, the client chip under the title, no cut labels, no em dashes.
 * Plus: no Website picker anywhere, brand scoping (Cool Breeze never shows
 * Aspen rows and the other way round), the "no site yet" state, the stale
 * keyword state, clean city names, and that switching the client in the
 * sidebar swaps every tab's data.
 *
 * SAFETY: every POST/PUT/PATCH/DELETE that could check ranks, scan, spend
 * credits or send email is answered with 503 by the browser before it
 * reaches the app (see guard()). The suite changes no rows itself, except
 * the seed.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots), DATABASE_URL.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { Client } = require('pg');
const { seedRank, removeExtras } = require('./seed-rank.cjs');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 390, height: 844 },
];
const TABS = [
  { path: '/dashboard/rank-tracking', title: 'Rank tracking', id: 'rk-websites' },
  { path: '/dashboard/rank-tracking/overview', title: 'Overview', id: 'rk-overview' },
  { path: '/dashboard/rank-tracking/alerts', title: 'Alerts', id: 'rk-alerts' },
  { path: '/dashboard/rank-tracking/reports', title: 'Reports', id: 'rk-reports' },
  { path: '/dashboard/rank-tracking/clients', title: 'Client access', id: 'rk-clients' },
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

/** Buttons, tabs, chips and headings whose text is cut (ellipsis or clipped). */
function cutLabels() {
  const out = [];
  for (const el of document.querySelectorAll('.v3-main button, .v3-main a.v3-btn, .v3-main h1, .v3-main h2, .v3-main .rk-fchip, .v3-main .v3-tile-k, .v3-main .rk-chip, .v3-main th, .v3-tabs a')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || !el.offsetWidth) continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    if (el.scrollWidth > el.clientWidth + 1 && (cs.overflow === 'hidden' || cs.overflowX === 'hidden' || cs.textOverflow === 'ellipsis')) {
      out.push((el.textContent || '').trim().slice(0, 40));
    }
  }
  return out;
}

const BLOCKED = [];
/** Answer every write that could check ranks, scan, spend or send with 503. */
async function guard(ctx) {
  await ctx.route(/\/api\/(rank\/keywords\/recheck|rank-tracking\/keywords|rank-tracking\/reports|rank-tracking\/clients|rank-tracking\/branding|rank-tracking\/alerts|rank-tracking\/websites(\/[^/?]+)?(\/share)?|brands\/[^/]+\/(run|scan|audit|fixes\/scan))(\?|$)/, (route, req) => {
    if (req.method() === 'GET') return route.continue();
    BLOCKED.push(`${req.method()} ${new URL(req.url()).pathname}`);
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
}

let storageState = null;
async function newPage(browser, vp) {
  const ctx = await browser.newContext({ viewport: vp, storageState: storageState || undefined });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  await guard(ctx);
  const page = await ctx.newPage();
  // One session gets 300 API calls a minute and the sticky-tab checks open
  // 24 pages in a row on top of the rest, so the session can spend that. A
  // 429 on /api/brands then reads as "no clients" and the tab never renders.
  // open() waits out Retry-After and loads the page again (as run.cjs does).
  page.on('response', r => {
    if (r.status() !== 429 || !/\/api\//.test(r.url())) return;
    page.__retryAfter = Math.max(page.__retryAfter || 0, Number(r.headers()['retry-after']) || 10);
  });
  if (!storageState) {
    const r = await page.request.post(BASE + '/api/auth/login', { data: { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error('login failed ' + r.status());
  } else {
    // A fresh access token per context. The app limits each access token to
    // 300 API calls a minute, and this suite loads pages faster than a
    // person can: sharing one token made /api/brands answer 429 by the phone
    // pass, the shell showed no brands and the Overview tab never rendered.
    // Refresh (not login, which allows 10 a minute) gives a new token.
    const r = await page.request.post(BASE + '/api/auth/refresh', { headers: { Origin: BASE } });
    if (!r.ok()) throw new Error('refresh failed ' + r.status());
  }
  storageState = await ctx.storageState();
  return { ctx, page };
}

async function settle(page, id) {
  await page.waitForSelector(`[data-testid="${id}"]`, { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"], .v3-skel'), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
}

async function open(page, tab, brand) {
  for (let attempt = 0; ; attempt++) {
    page.__retryAfter = 0;
    await page.goto(`${BASE}${tab.path}?brand=${brand}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    try {
      await settle(page, tab.id);
      if (!page.__retryAfter) return;
    } catch (e) {
      if (!page.__retryAfter || attempt >= 2) throw e;
    }
    if (attempt >= 2) return;
    await page.waitForTimeout(Math.min(page.__retryAfter, 65) * 1000);
  }
}

const mainText = (page) => page.locator('.v3-main').innerText();

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/livesov' });
  await db.connect();
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    // One rank request creates the tables (and runs the one-off data fixes).
    {
      const { ctx, page } = await newPage(browser, VIEWPORTS[0]);
      const r = await page.request.get(BASE + '/api/rank/sites');
      if (!r.ok()) throw new Error('rank sites ' + r.status());
      await ctx.close();
    }
    await seedRank(db);

    // API scoping, straight through the routes.
    {
      const { ctx, page } = await newPage(browser, VIEWPORTS[0]);
      const get = async (p) => { const r = await page.request.get(BASE + p); return { status: r.status(), json: r.ok() ? await r.json() : null }; };
      await check('API: Cool Breeze sees only its site', async () => {
        const r = await get('/api/rank/sites?brand=seed_brand_1');
        expect(r.json && r.json.sites.map(s => s.domain).join() === 'coolbreezehvac.com', JSON.stringify(r.json && r.json.sites.map(s => s.domain)));
      });
      await check('API: unlinked site was linked by domain on first use', async () => {
        const r = await db.query(`SELECT brand_id FROM rt_websites WHERE id = 'seed_site_cool'`);
        expect(r.rows[0].brand_id === 'seed_brand_1', `brand_id=${r.rows[0].brand_id}`);
      });
      await check('API: Aspen cannot open Cool Breeze site or keywords', async () => {
        expect((await get('/api/rank-tracking/websites/seed_site_cool?brand=seed_brand_2')).status === 404, 'site');
        expect((await get('/api/rank/sites/seed_site_cool/keywords?brand=seed_brand_2')).status === 404, 'keywords');
        expect((await get('/api/rank/keywords/seed_kw_cool_0/history?brand=seed_brand_2')).status === 404, 'history');
      });
      await check('API: alerts, reports and logins are per client', async () => {
        const a = (await get('/api/rank-tracking/alerts?activity=1&brand=seed_brand_2')).json;
        expect(a.rules.every(x => x.websiteId === 'seed_site_aspen') && !a.log.some(l => /coolbreeze|oldagency/.test(l.message)), 'alerts leak');
        const rep = (await get('/api/rank-tracking/reports?brand=seed_brand_1')).json;
        expect([...rep.saved, ...rep.scheduled].every(x => /Cool Breeze/.test(x.title)), 'reports leak');
        const cl = (await get('/api/rank-tracking/clients?brand=seed_brand_2')).json;
        expect(cl.clients.map(c => c.name).join() === 'Aspen office', 'clients: ' + cl.clients.map(c => c.name));
      });
      await check('API: summary and list agree', async () => {
        const sites = (await get('/api/rank/sites?brand=seed_brand_1')).json.sites[0];
        const d = (await get('/api/rank-tracking/websites/seed_site_cool?brand=seed_brand_1&period=last')).json;
        const ov = (await get('/api/rank-tracking/overview?brand=seed_brand_1&period=last')).json;
        const up = d.keywords.filter(k => k.change > 0).length, down = d.keywords.filter(k => k.change < 0).length;
        const top10 = d.keywords.filter(k => k.rank != null && k.rank <= 10).length, ranking = d.keywords.filter(k => k.rank != null).length;
        expect(d.stats.up === up && d.stats.down === down && d.stats.top10 === top10 && d.stats.ranking === ranking, `detail ${JSON.stringify(d.stats)} vs ${up}/${down}/${top10}/${ranking}`);
        expect(ov.stats.up === up && ov.stats.down === down && ov.stats.top10 === top10 && ov.stats.ranking === ranking, `overview ${JSON.stringify(ov.stats)}`);
        expect(sites.improved === up && sites.dropped === down, `sites ${sites.improved}/${sites.dropped}`);
      });
      await check('API: not rechecked keywords keep their rank and show no drop', async () => {
        const d = (await get('/api/rank-tracking/websites/seed_site_cool?brand=seed_brand_1&period=last')).json;
        const s = d.keywords.filter(k => k.stale);
        expect(s.length === 2 && s.every(k => k.rank != null && k.change === 0), JSON.stringify(s.map(k => [k.keyword, k.rank, k.change])));
      });
      await check('API: locations are clean', async () => {
        const d = (await get('/api/rank-tracking/websites/seed_site_cool?brand=seed_brand_1&period=last')).json;
        expect(!d.keywords.some(k => /Denver,\s*Denver/i.test(`${k.locationName} ${k.city}`)), 'doubled location shown');
      });
      await ctx.close();
    }

    for (const vp of VIEWPORTS) {
      const tag = `[${vp.width}]`;
      const { ctx, page } = await newPage(browser, vp);
      for (const tab of TABS) {
        await open(page, tab, 'seed_brand_1');
        const t = `${tag} ${tab.title}`;
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `rank-${tab.id}-${vp.width}.png`), fullPage: true });
        await check(`${t}: no horizontal overflow`, async () => {
          const m = await page.evaluate(measure);
          expect(m.sw <= m.vw + 1 && m.mainSw <= m.mainCw + 1 && !m.bad.length, `vw=${m.vw} doc=${m.sw} main=${m.mainSw}/${m.mainCw} ${m.bad.join(' | ')}`);
        });
        await check(`${t}: one primary button`, async () => {
          const n = await page.locator('.v3-main .v3-btn-primary:visible').count();
          expect(n === 1, `primary buttons: ${n}`);
        });
        await check(`${t}: title and client chip`, async () => {
          expect((await page.locator('.v3-main h1').first().innerText()).trim() === tab.title, 'title');
          expect(/Cool Breeze HVAC/.test(await page.locator('[data-testid="rk-client-chip"]').innerText()), 'chip');
        });
        await check(`${t}: no cut labels, no em dashes, no Website picker`, async () => {
          const cut = await page.evaluate(cutLabels);
          expect(!cut.length, `cut: ${cut.join(' | ')}`);
          const text = await mainText(page);
          expect(!text.includes('\u2014'), 'em dash in copy');
          const pickers = await page.locator('.v3-main select, .v3-main [role="combobox"]').evaluateAll(els => els.map(e => (e.closest('label')?.textContent || e.getAttribute('aria-label') || '').trim()));
          expect(!pickers.some(l => /^(website|brand|client)/i.test(l)), `picker: ${pickers.join(', ')}`);
          expect(!/aspenplumbing|oldagency/i.test(text), 'other client data shown');
        });
      }
      await ctx.close();
    }

    // Websites tab details at desktop.
    {
      const { ctx, page } = await newPage(browser, VIEWPORTS[0]);
      const tab = TABS[0];
      await open(page, tab, 'seed_brand_1');
      await check('Websites: wins strip, site card, keyword table', async () => {
        expect(await page.locator('[data-testid="rk-wins"]').count() === 1, 'wins');
        const text = await mainText(page);
        expect(/coolbreezehvac\.com/.test(text) && /Denver/.test(text), 'site card');
        expect(!/Volume/.test(await page.locator('table.rk-table thead').innerText()), 'Volume column');
        expect(/Showing 10 of 16 keywords/.test(text), 'footer');
      });
      await check('Websites: stale keywords say Not checked since, never a drop', async () => {
        await page.getByRole('button', { name: /^Not checked/ }).click();
        const rows = await page.locator('table.rk-table tbody tr').allInnerTexts();
        expect(rows.length === 2 && rows.every(r => /Not checked since/.test(r)), rows.join(' / '));
        expect(rows.every(r => !/-\d/.test(r.split('\n').slice(1, 3).join(' '))), 'drop shown on stale row');
      });
      await check('Websites: tags come from data', async () => {
        await page.getByRole('button', { name: /^All/ }).click();
        await page.getByRole('button', { name: /Show all 16/ }).click();
        const t = await page.locator('table.rk-table tbody').innerText();
        expect(/Held #1/.test(t) && /Big jump/.test(t), 'expected Held #1 and Big jump');
      });
      await check('Websites: Delete sits in the more menu with a confirm', async () => {
        await page.getByRole('button', { name: 'More actions' }).click();
        await page.getByRole('menuitem', { name: 'Delete website' }).click();
        const dlg = page.locator('.rk-modal');
        await dlg.waitFor({ state: 'visible' });
        expect(/cannot be undone/.test(await dlg.innerText()), 'confirm text');
        await page.keyboard.press('Escape');
      });
      await check('Websites: recheck is blocked in the browser', async () => {
        await page.getByRole('button', { name: /Bulk actions/ }).click();
        await page.getByRole('menuitem', { name: 'Check again now' }).click();
        await page.locator('.rk-modal').getByRole('button', { name: 'Check again' }).click();
        await page.waitForTimeout(600);
        expect(BLOCKED.some(b => /recheck/.test(b)), 'recheck POST was not intercepted');
      });
      await ctx.close();
    }

    // Empty state for a client with no website.
    for (const vp of VIEWPORTS) {
      const { ctx, page } = await newPage(browser, vp);
      await open(page, TABS[0], 'seed_brand_3');
      await check(`[${vp.width}] no site yet: empty state with Add website`, async () => {
        const e = page.locator('[data-testid="rk-empty"]');
        expect(await e.count() === 1, 'empty state missing');
        const t = await e.innerText();
        expect(/No website tracked for this client yet/.test(t), t);
        // A website with no client is the owner's own website: never offered on an unrelated client (own-sites.cjs).
        expect(!/Link to |oldagency-site\.com/.test(t), 'unrelated unlinked website shown: ' + t);
        expect(await page.locator('.v3-main .v3-btn-primary:visible').count() === 1, 'one primary');
        const m = await page.evaluate(measure);
        expect(m.sw <= m.vw + 1 && !m.bad.length, m.bad.join(' | '));
      });
      await ctx.close();
    }

    // Title vs sticky tabs: at scroll 0 the h1 is fully visible (no overlap
    // with the tab bar) and the tabs sit right under the top bar (no empty
    // band); after scrolling, the tabs stay stuck under the top bar.
    for (const vp of [{ width: 1440, height: 900 }, { width: 1456, height: 829 }, { width: 1024, height: 800 }, { width: 390, height: 844 }]) {
      const { ctx, page } = await newPage(browser, vp);
      const pages = [...TABS.map(t => [t, 'seed_brand_1']), [TABS[0], 'seed_brand_3']];
      for (const [tab, brand] of pages) {
        await open(page, tab, brand);
        await check(`[${vp.width}x${vp.height}] ${tab.title}${brand === 'seed_brand_3' ? ' (no site)' : ''}: title clear of sticky tabs`, async () => {
          const m = await page.evaluate(() => {
            const main = document.querySelector('.v3-main');
            main.scrollTop = 0;
            const box = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: r.left, right: r.right }; };
            const tabs = box(document.querySelector('.v3-tabs-sticky'));
            const h1 = box(document.querySelector('.v3-main h1'));
            return { tabs, h1, barBottom: parseFloat(getComputedStyle(main).paddingTop) };
          });
          const overlap = m.tabs.top < m.h1.bottom && m.h1.top < m.tabs.bottom && m.tabs.left < m.h1.right && m.h1.left < m.tabs.right;
          expect(!overlap, `tabs ${m.tabs.top}-${m.tabs.bottom} overlap h1 ${m.h1.top}-${m.h1.bottom}`);
          expect(m.tabs.top - m.barBottom <= 24, `empty band: tabs start at ${m.tabs.top}, top bar ends at ${m.barBottom}`);
        });
        await check(`[${vp.width}x${vp.height}] ${tab.title}${brand === 'seed_brand_3' ? ' (no site)' : ''}: tabs stick on scroll`, async () => {
          const m = await page.evaluate(async () => {
            const main = document.querySelector('.v3-main');
            main.scrollTop = 400;
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const top = Math.round(document.querySelector('.v3-tabs-sticky').getBoundingClientRect().top);
            const scrolled = main.scrollTop;
            main.scrollTop = 0;
            return { top, scrolled, pad: parseFloat(getComputedStyle(main).paddingTop) };
          });
          if (m.scrolled < 60) return; // page too short to scroll
          expect(Math.abs(m.top - m.pad) <= 2, `tabs at ${m.top} after scroll, top bar ends at ${m.pad}`);
        });
      }
      await ctx.close();
    }

    // Switching the client in the sidebar swaps every tab's data.
    {
      const { ctx, page } = await newPage(browser, VIEWPORTS[0]);
      for (const tab of TABS) {
        await open(page, tab, 'seed_brand_1');
        await check(`switcher swaps data on ${tab.title}`, async () => {
          await page.locator('.v3-brand-btn:visible').first().click();
          await page.locator('.v3-brand-menu [role="option"]', { hasText: 'Aspen Plumbing' }).first().click();
          await page.waitForFunction(() => /Aspen Plumbing/.test(document.querySelector('[data-testid="rk-client-chip"]')?.textContent || ''), null, { timeout: 15000 });
          await settle(page, tab.id);
          await page.waitForTimeout(800);
          const text = await mainText(page);
          expect(!/coolbreezehvac|Cool Breeze/.test(text), 'Cool Breeze data still shown');
          if (tab.id === 'rk-websites') expect(/aspenplumbing\.com/.test(text), 'Aspen site missing');
          if (tab.id === 'rk-clients') expect(/Aspen office/.test(text), 'Aspen login missing');
          if (tab.id === 'rk-reports') expect(/Aspen monthly/.test(text), 'Aspen report missing');
        });
      }
      await ctx.close();
    }
  } finally {
    await removeExtras(db).catch(() => {});
    await db.end();
    await browser.close();
  }
  console.log(`\nrank: ${passes} passed, ${failures.length} failed. Blocked writes: ${BLOCKED.length}`);
  if (failures.length) { console.log(failures.map(f => ' - ' + f).join('\n')); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
