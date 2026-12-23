/**
 * Settings (v3): all 6 sections at 1440x900, 1024 and 390.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000):
 *   NODE_PATH=$(npm root -g) DATABASE_URL=... node tests/e2e-v3/settings.cjs
 *
 * Per section and viewport: no horizontal overflow, at most one primary
 * button, h1 not covered by the top bar, left nav sticky while the page
 * scrolls, no em dashes. Then: save bar only when something changed, URL
 * rivals show "Name needs fixing", every delete and disconnect asks first
 * and names what it removes, the top-left switcher swaps the client sections,
 * the owner link shows for owners only, old URLs redirect with ?brand= and
 * classic is not redirected.
 * Never scans, never spends credits, never sends email, never calls billing:
 * POSTs to scan, suggest, checkout, cancel, email and portal routes are
 * blocked, and every change made here is put back at the end.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots), DATABASE_URL.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { Client } = require('pg');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const DB = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/livesov';
const OWNER_ID = 'seed_owner_1';
const SECTIONS = ['client', 'prompts', 'alerts', 'profile', 'plan', 'apps'];
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 390, height: 844 },
];
const BLOCK = /\/api\/(brands\/[^/]+\/(run|scan|audit|discover-prompts|fixes\/scan)|ai-generate-queries|payments\/(checkout|cancel)|auth\/(resend-verification|account|2fa\/setup)|nearby-areas)/;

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

const sessions = {};
async function open(browser, vp, url, opts = {}) {
  const email = opts.email || 'owner@test.dev';
  const ctx = await browser.newContext({ viewport: vp, reducedMotion: 'reduce', storageState: sessions[email] || undefined });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: opts.ui || 'v3', url: BASE }]);
  const page = await ctx.newPage();
  page.blocked = [];
  await page.route(BLOCK, (route, req) => {
    if (req.method() === 'GET') return route.continue();
    page.blocked.push(`${req.method()} ${new URL(req.url()).pathname}`);
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
  await page.route(/customer-portal|dodopayments|stripe\.com/, route => { page.blocked.push(route.request().url()); return route.abort(); });
  if (!sessions[email]) {
    const r = await page.request.post(BASE + '/api/auth/login', { data: { email, password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error('login failed ' + r.status());
    sessions[email] = await ctx.storageState();
  }
  if (url) await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  return { ctx, page };
}

async function ready(page, section) {
  await page.waitForSelector(`[data-testid="st-section-${section}"]`, { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('.st-skel, .pa-sk'), null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(300);
}

async function api(page, method, url, data) {
  const csrf = (await page.context().cookies(BASE)).find(c => /livesov_csrf$/.test(c.name));
  const headers = { Origin: BASE, ...(method !== 'GET' && csrf ? { 'x-csrf-token': csrf.value } : {}) };
  const r = await page.request.fetch(BASE + url, { method, data, headers });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
}

async function common(page, tag, section, vp) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `settings-${section}-${vp.width}.png`), fullPage: false });
  await check(`${tag} no horizontal overflow`, async () => {
    const m = await page.evaluate(measure);
    expect(m.sw <= m.vw + 1 && m.mainSw <= m.mainCw + 1 && m.bad.length === 0, `overflow vw=${m.vw} sw=${m.sw} main=${m.mainSw}/${m.mainCw} ${m.bad.join(', ')}`);
  });
  await check(`${tag} at most one primary button`, async () => {
    const n = await page.locator('.v3-main .v3-btn-primary:visible').count();
    expect(n <= 1, `${n} primary buttons`);
  });
  await check(`${tag} h1 visible, not under the top bar; no em dashes`, async () => {
    const h1 = page.locator('h1.st-h1');
    expect((await h1.innerText()).trim() === 'Settings', 'h1 text');
    const hit = await h1.evaluate(el => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + Math.min(20, r.width / 2), r.top + r.height / 2);
      return { ok: !!top && (top === el || el.contains(top)), top: r.top, by: top ? top.className : null };
    });
    expect(hit.ok, `h1 covered by ${hit.by} (top ${hit.top})`);
    expect(!/\u2014/.test(await page.locator('.v3-main').innerText()), 'em dash in page');
  });
  await check(`${tag} left nav: two groups, sticky while the page scrolls`, async () => {
    const nav = page.locator('[data-testid="st-nav"]');
    const text = await nav.innerText();
    expect(/This client/i.test(text) && /Your account/i.test(text), `groups: ${text.replace(/\n/g, ' | ')}`);
    expect((await page.locator(`[data-testid="st-nav-${section}"][aria-current="page"]`).count()) === 1, 'current link');
    const canScroll = await page.locator('.v3-main').evaluate(el => el.scrollHeight > el.clientHeight + 40);
    const before = await nav.evaluate(el => el.getBoundingClientRect().top);
    await page.locator('.v3-main').evaluate(el => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
    await page.waitForTimeout(250);
    const after = await nav.evaluate(el => ({ top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom, pos: getComputedStyle(el).position }));
    await page.locator('.v3-main').evaluate(el => el.scrollTo({ top: 0, behavior: 'instant' }));
    expect(after.pos === 'sticky', `nav position ${after.pos}`);
    if (canScroll) expect(after.top >= 50 && after.bottom > after.top && after.top <= Math.max(before, 140), `nav scrolled away: top ${after.top} (was ${before})`);
  });
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const db = new Client({ connectionString: DB });
  await db.connect();
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  const restore = [];
  try {
    // Two connected apps both named "Claude" (local seed rows, removed at the end).
    // The OAuth tables are made on first use, so ask the app once first.
    { const o = await open(browser, VIEWPORTS[0], null); await api(o.page, 'GET', '/api/oauth/connections'); await o.ctx.close(); }
    await db.query(`INSERT INTO oauth_clients (client_id, client_name, redirect_uris) VALUES
      ('e2e_st_c1', 'Claude', '["https://claude.ai/api/mcp/auth_callback"]'),
      ('e2e_st_c2', 'Claude', '["http://localhost:6274/oauth/callback"]'),
      ('e2e_st_c3', 'Claude', '["https://claude.ai/api/mcp/auth_callback"]') ON CONFLICT (client_id) DO NOTHING`);
    await db.query(`INSERT INTO oauth_tokens (id, token_hash, kind, client_id, user_id, scope, expires_at, created_at, last_used_at) VALUES
      (gen_random_uuid(), 'e2e_st_h1', 'refresh', 'e2e_st_c1', $1, 'mcp', NOW() + interval '30 days', NOW() - interval '7 days', NOW() - interval '1 day'),
      (gen_random_uuid(), 'e2e_st_h2', 'refresh', 'e2e_st_c2', $1, 'mcp', NOW() + interval '30 days', NOW() - interval '3 days', NULL),
      (gen_random_uuid(), 'e2e_st_h3', 'refresh', 'e2e_st_c3', $1, 'mcp', NOW() + interval '30 days', NOW() - interval '10 days', NULL)
      ON CONFLICT (token_hash) DO NOTHING`, [OWNER_ID]);
    restore.push(async () => {
      await db.query(`DELETE FROM oauth_tokens WHERE token_hash IN ('e2e_st_h1', 'e2e_st_h2', 'e2e_st_h3')`);
      await db.query(`DELETE FROM oauth_clients WHERE client_id IN ('e2e_st_c1', 'e2e_st_c2', 'e2e_st_c3')`);
    });

    for (const vp of VIEWPORTS) {
      for (const s of SECTIONS) {
        const { ctx, page } = await open(browser, vp, `/dashboard/settings/${s}?brand=seed_brand_1`);
        await ready(page, s);
        await common(page, `[${vp.width}] ${s}`, s, vp);
        await ctx.close();
      }
    }

    const vp = VIEWPORTS[0];

    // ── Client details ──
    {
      const { ctx, page } = await open(browser, vp, '/dashboard/settings/client?brand=seed_brand_1');
      await ready(page, 'client');
      await check('[client] real values from the client, save bar only when something changed', async () => {
        const st = (await api(page, 'GET', '/api/brands/seed_brand_1/settings')).body;
        expect(await page.getByLabel('Client name', { exact: true }).inputValue() === st.name, 'name');
        expect(await page.getByLabel('Website', { exact: true }).inputValue() === st.website && st.website, 'website');
        expect(await page.getByLabel('Goal percent').inputValue() === String(st.goal), `goal ${st.goal}`);
        expect(await page.locator('[data-testid="st-save-bar"]').count() === 0, 'save bar before any change');
        await page.getByLabel('Goal percent').fill(String((st.goal || 0) === 55 ? 56 : 55));
        await page.waitForSelector('[data-testid="st-save-bar"]');
        await page.getByLabel('Goal percent').fill(String(st.goal));
        await page.waitForTimeout(150);
        expect(await page.locator('[data-testid="st-save-bar"]').count() === 0, 'save bar after changing back');
        await page.getByLabel('Client name', { exact: true }).fill(st.name + ' x');
        await page.locator('[data-testid="st-save-bar"]').getByRole('button', { name: 'Discard' }).click();
        expect(await page.getByLabel('Client name', { exact: true }).inputValue() === st.name, 'discard');
        expect(await page.locator('[data-testid="st-save-bar"]').count() === 0, 'save bar after discard');
      });
      await check('[client] engines: page count matches the API', async () => {
        const st = (await api(page, 'GET', '/api/brands/seed_brand_1/settings')).body;
        const badge = await page.locator('[data-testid="st-engines-count"]').innerText();
        expect(badge.trim() === `${st.engines.on.length} of ${st.engines.total} on`, `badge ${badge} vs ${st.engines.on.length}/${st.engines.total}`);
        const note = await page.locator('[data-testid="st-engines-note"]').innerText();
        expect(note.includes(`up to ${st.engines.chatLimit} chat engines`), `note ${note}`);
        expect(!/∞|account-wide/i.test(await page.locator('.v3-main').innerText()), 'infinity text');
      });
      await check('[client] Delete client asks first and names the client', async () => {
        const name = await page.getByLabel('Client name', { exact: true }).inputValue();
        await page.getByRole('button', { name: 'Delete client' }).click();
        const dlg = page.getByRole('dialog');
        expect((await dlg.innerText()).includes(`Delete ${name}?`), 'confirm names client');
        await dlg.getByRole('button', { name: 'Cancel' }).click();
        expect(await page.getByRole('dialog').count() === 0, 'dialog closed');
        expect((await api(page, 'GET', '/api/brands/seed_brand_1/settings')).status === 200, 'client still there');
      });
      await check('[client] top-left switcher swaps the client sections', async () => {
        await page.locator('.v3-side-col .v3-brand-btn').click();
        await page.locator('.v3-brand-menu [role="menuitemradio"]', { hasText: 'Aspen Plumbing Co' }).click();
        await page.waitForFunction(() => document.querySelector('input[aria-label="Client name"], .st-field input')?.value === 'Aspen Plumbing Co', null, { timeout: 15000 });
        expect(/Aspen Plumbing Co/.test(await page.locator('[data-testid="st-section-client"] [data-testid="pa-client-chip"]').first().innerText()), 'chip');
        await page.getByRole('link', { name: 'Prompts', exact: true }).first().click();
        await ready(page, 'prompts');
        const n = Number((await page.locator('[data-testid="st-prompt-count"]').innerText()).match(/\d+/)[0]);
        const want = (await api(page, 'GET', '/api/brands/seed_brand_2/tracked-prompts')).body.prompts.length;
        expect(n === want, `prompt count ${n} vs Aspen ${want}`);
        await page.locator('.v3-side-col .v3-brand-btn').click();
        await page.locator('.v3-brand-menu [role="menuitemradio"]', { hasText: 'Cool Breeze HVAC' }).click();
        const want1 = (await api(page, 'GET', '/api/brands/seed_brand_1/tracked-prompts')).body.prompts.length;
        await page.waitForFunction(w => (document.querySelector('[data-testid="st-prompt-count"]')?.textContent || '').startsWith(`${w} `), want1, { timeout: 15000 });
      });
      await ctx.close();
    }
    {
      const { ctx, page } = await open(browser, vp, '/dashboard/settings/client?brand=seed_brand_3');
      await ready(page, 'client');
      await check('[client] rivals saved as web addresses: Name needs fixing, Fix names form', async () => {
        const rivals = page.locator('section[aria-label="Rivals"]');
        const n = await rivals.getByText('Name needs fixing').count();
        expect(n >= 3, `${n} flagged`);
        await rivals.getByRole('button', { name: /Fix names/ }).first().click();
        const dlg = page.getByRole('dialog');
        await dlg.waitFor();
        expect(/bryant\.com/.test(await dlg.innerText()), 'fix names form lists the URL rival');
        await dlg.getByRole('button', { name: 'Cancel' }).click();
      });
      await ctx.close();
    }

    // ── Prompts ──
    {
      const { ctx, page } = await open(browser, vp, '/dashboard/settings/prompts?brand=seed_brand_1');
      await ready(page, 'prompts');
      const before = (await api(page, 'GET', '/api/brands/seed_brand_1/tracked-prompts')).body.prompts;
      restore.push(async (rp) => {
        const now = (await api(rp, 'GET', '/api/brands/seed_brand_1/tracked-prompts')).body.prompts || [];
        const extra = now.filter(p => !before.includes(p));
        if (extra.length) await api(rp, 'DELETE', '/api/brands/seed_brand_1/tracked-prompts', { prompts: extra });
      });
      await check('[prompts] one Add prompts with Type or paste and Suggest for me; suggest states the credit cost and asks', async () => {
        expect(!/\b(queries|keywords|questions)\b/i.test(await page.locator('[data-testid="st-section-prompts"]').innerText()), 'old words on page');
        await page.getByRole('button', { name: 'Add prompts' }).click();
        const items = (await page.locator('.st-menu [role="menuitem"]').allInnerTexts()).map(s => s.split('\n')[0].trim());
        expect(JSON.stringify(items) === JSON.stringify(['Type or paste', 'Suggest for me']), `menu ${items}`);
        await page.getByRole('menuitem', { name: /Suggest for me/ }).click();
        const dlg = page.getByRole('dialog');
        expect(/Uses up to \d+ AI scan credits/.test(await dlg.innerText()), 'credit cost');
        await dlg.getByRole('button', { name: 'Cancel' }).click();
        const ran = page.blocked.filter(b => /discover-prompts|ai-generate/.test(b));
        expect(ran.length === 0, `suggest ran: ${ran}`);
      });
      await check('[prompts] type, add, search, remove with a confirm', async () => {
        const p = `e2e settings prompt for denver furnaces ${Date.now() % 100000}`;
        await page.getByRole('button', { name: 'Add prompts' }).click();
        await page.getByRole('menuitem', { name: /Type or paste/ }).click();
        await page.getByRole('dialog').locator('textarea').fill(p);
        await page.getByRole('dialog').getByRole('button', { name: 'Add 1 prompt' }).click();
        await page.getByRole('searchbox', { name: 'Search prompts' }).fill('e2e settings');
        await page.waitForSelector(`[data-testid="st-prompt-list"] li:has-text("${p}")`);
        await page.getByRole('button', { name: `More for ${p}` }).click();
        await page.getByRole('menuitem', { name: 'Remove' }).click();
        const dlg = page.getByRole('dialog');
        expect((await dlg.innerText()).includes(p), 'confirm names the prompt');
        await dlg.getByRole('button', { name: 'Remove' }).click();
        await page.waitForSelector(`[data-testid="st-prompt-list"] li:has-text("${p}")`, { state: 'detached' });
        const now = (await api(page, 'GET', '/api/brands/seed_brand_1/tracked-prompts')).body.prompts;
        expect(now.length === before.length, 'back to the start');
      });
      await check('[prompts] Clear all sits in the ... menu and asks first', async () => {
        await page.getByRole('searchbox', { name: 'Search prompts' }).fill('');
        await page.getByRole('button', { name: 'More prompt actions' }).click();
        await page.getByRole('menuitem', { name: 'Clear all' }).click();
        const dlg = page.getByRole('dialog');
        expect(/Clear all \d+ prompts for Cool Breeze HVAC\?/.test(await dlg.innerText()), 'confirm names the client');
        await dlg.getByRole('button', { name: 'Cancel' }).click();
        const now = (await api(page, 'GET', '/api/brands/seed_brand_1/tracked-prompts')).body.prompts;
        expect(now.length === before.length, 'nothing cleared');
      });
      await ctx.close();
    }

    // ── Alerts ──
    {
      const { ctx, page } = await open(browser, vp, '/dashboard/settings/alerts?brand=seed_brand_2');
      await ready(page, 'alerts');
      const start = (await api(page, 'GET', '/api/brands/seed_brand_2/alerts')).body.rules.map(r => r.id);
      restore.push(async (rp) => {
        const now = (await api(rp, 'GET', '/api/brands/seed_brand_2/alerts')).body.rules || [];
        for (const r of now) if (!start.includes(r.id)) await api(rp, 'DELETE', `/api/brands/seed_brand_2/alerts/${r.id}`);
      });
      await check('[alerts] one Add alert, starts off, turns on, delete asks first; rank alerts link', async () => {
        expect(/Google rank alerts live in/.test(await page.locator('.v3-main').innerText()), 'rank link');
        expect(await page.locator('a[href="/dashboard/rank-tracking/alerts"]').count() === 1, 'rank href');
        await page.getByRole('button', { name: 'Add alert' }).first().click();
        await page.getByRole('dialog').getByRole('button', { name: 'Add alert' }).click();
        await page.waitForSelector('[data-testid="st-alert-list"] li');
        const rules = (await api(page, 'GET', '/api/brands/seed_brand_2/alerts')).body.rules;
        const mine = rules.find(r => !start.includes(r.id));
        expect(mine && mine.enabled === false, 'new rule is off');
        expect((await api(page, 'GET', '/api/brands/seed_brand_1/alerts')).body.rules.every(r => r.id !== mine.id), 'rule leaked to another client');
        const sw = page.locator('[data-testid="st-alert-list"] li').first().getByRole('switch');
        await sw.click();
        await page.waitForFunction(() => document.querySelector('[data-testid="st-alert-list"] li [role="switch"]')?.getAttribute('aria-checked') === 'true');
        expect((await api(page, 'GET', '/api/brands/seed_brand_2/alerts')).body.rules.find(r => r.id === mine.id).enabled === true, 'on saved');
        await page.locator('[data-testid="st-alert-list"] li').first().getByRole('button', { name: /More for alert/ }).click();
        await page.getByRole('menuitem', { name: 'Delete' }).click();
        const dlg = page.getByRole('dialog');
        expect(/Aspen Plumbing Co/.test(await dlg.innerText()), 'confirm names the client');
        await dlg.getByRole('button', { name: 'Delete alert' }).click();
        await page.waitForTimeout(500);
        expect(!(await api(page, 'GET', '/api/brands/seed_brand_2/alerts')).body.rules.some(r => r.id === mine.id), 'deleted');
      });
      await ctx.close();
    }

    // ── Profile and security ──
    {
      const { ctx, page } = await open(browser, vp, '/dashboard/settings/profile');
      await ready(page, 'profile');
      await check('[profile] two-step nudge only when off; delete account asks for the password', async () => {
        const on = (await api(page, 'GET', '/api/auth/2fa/status')).body.enabled;
        await page.waitForFunction(() => !/Checking/.test(document.querySelector('section[aria-label="Two-step sign-in"]')?.textContent || 'Checking'));
        expect((await page.locator('[data-testid="st-2fa-nudge"]').count()) === (on ? 0 : 1), `nudge with 2FA ${on}`);
        expect(/For your whole account, all clients/.test(await page.locator('.v3-main').innerText()), 'account-wide note');
        await page.getByRole('button', { name: 'Delete my account' }).click();
        const dlg = page.getByRole('dialog');
        expect(/cannot be undone/.test(await dlg.innerText()) && await dlg.locator('input[type="password"]').count() === 1, 'confirm with password');
        await dlg.getByRole('button', { name: 'Cancel' }).click();
      });
      await ctx.close();
    }

    // ── Plan and usage ──
    {
      const { ctx, page } = await open(browser, vp, '/dashboard/settings/plan');
      await ready(page, 'plan');
      await check('[plan] owner: one Current plan card, no price or dash, real meters, usage by client, days left', async () => {
        expect(await page.locator('[data-testid="st-plan-card"]').count() === 1, 'one card');
        expect(await page.locator('[data-testid="st-plan-price"]').count() === 0, 'owner shows a price');
        expect(!/(^|\s)-(\s|$)/.test(await page.locator('[data-testid="st-plan-card"]').innerText()), 'dash in plan card');
        const u = (await api(page, 'GET', '/api/settings/usage')).body;
        await page.waitForSelector('[data-testid="st-meter-ai"]');
        expect((await page.locator('[data-testid="st-meter-ai"]').innerText()).includes(u.ai.used.toLocaleString('en-US')), 'AI meter');
        expect((await page.locator('[data-testid="st-days-left"]').innerText()).startsWith(`${u.period.daysLeft} day`), 'days left');
        // Every usage meter is a thin bar (a shared class once made one 200px tall).
        await page.waitForSelector('[data-testid="st-meter-rank"]');
        const bars = page.locator('[data-testid^="st-meter-"] [role="img"]');
        const wantBars = (u.ai.cap != null ? 1 : 0) + (u.rank.allowance > 0 ? 1 : 0);
        expect(await bars.count() === wantBars && wantBars >= 1, `meter bars ${await bars.count()} of ${wantBars}`);
        for (let i = 0; i < await bars.count(); i++) {
          const h = (await bars.nth(i).boundingBox()).height;
          expect(h > 0 && h < 16, `meter ${i} is ${h}px tall`);
          const fill = await bars.nth(i).locator('i').boundingBox();
          const used = i === 0 && u.ai.cap != null ? u.ai.used : u.rank.used;
          if (used > 0) expect(fill && fill.width >= 2, `used meter ${i} shows no sliver`);
        }
        const rows = await page.locator('[data-testid="st-usage-table"] tbody tr').count();
        expect(rows >= u.byClient.length && u.byClient.length >= 2, `usage rows ${rows}`);
      });
      await ctx.close();
      const free = await open(browser, vp, '/dashboard/settings/plan', { email: 'free@test.dev' });
      await ready(free.page, 'plan');
      await check('[plan] free: Manage plan opens plans and portal in one place, no billing call', async () => {
        expect(/Current plan/.test(await free.page.locator('[data-testid="st-plan-card"]').innerText()), 'current plan badge');
        await free.page.getByRole('button', { name: 'Manage plan' }).click();
        const dlg = free.page.getByRole('dialog', { name: 'Manage plan' });
        await dlg.waitFor();
        expect(/Starter/.test(await dlg.innerText()) && /Pro/.test(await dlg.innerText()), 'plans listed');
        await dlg.getByRole('button', { name: 'Close' }).click();
        const billing = free.page.blocked.filter(b => /payments|portal|dodo|stripe/.test(b));
        expect(billing.length === 0, `billing call: ${billing}`);
      });
      await free.ctx.close();
    }

    // ── Connected apps ──
    {
      const { ctx, page } = await open(browser, vp, '/dashboard/settings/apps');
      await ready(page, 'apps');
      await check('[apps] two apps named Claude told apart, dates like "Dec 15", disconnect asks first', async () => {
        const t = await page.locator('[data-testid="st-apps-table"]').innerText();
        expect(/Signs in through claude\.ai/.test(t) && /Signs in through localhost:6274/.test(t), 'distinguishing line');
        // Same name and same sign-in host: each row still reads differently.
        const subs = await page.locator('[data-testid="st-app-sub"]').allInnerTexts();
        expect(subs.length === 3 && new Set(subs).size === 3, `rows told apart: ${subs.join(' | ')}`);
        expect(subs.filter(x => /ID ending \w{4}/.test(x) && /registered [A-Z][a-z]{2} \d{1,2}/.test(x)).length === 2, 'tie-breaker on the two claude.ai rows');
        expect(!/\d{4}-\d{2}-\d{2}T/.test(t), 'ISO date');
        expect(/[A-Z][a-z]{2} \d{1,2}/.test(t), 'short date');
        await page.getByRole('button', { name: /^More for Claude/ }).first().click();
        await page.getByRole('menuitem', { name: 'Disconnect' }).click();
        const dlg = page.getByRole('dialog');
        expect(/Disconnect Claude\?/.test(await dlg.innerText()), 'confirm');
        await dlg.getByRole('button', { name: 'Cancel' }).click();
        expect((await api(page, 'GET', '/api/oauth/connections')).body.apps.filter(a => a.name === 'Claude').length === 3, 'still connected');
      });
      await check('[apps] Create key shows it once; Delete asks first; both connect methods present', async () => {
        expect(await page.getByText('Connect an app by signing in', { exact: false }).count() === 1, 'method 1');
        expect(await page.getByText('Set up an app with a key', { exact: false }).count() === 1, 'method 2');
        await page.getByLabel('Key name').fill('e2e settings key');
        await page.getByRole('button', { name: 'Create key' }).click();
        await page.waitForSelector('.st-fresh code');
        await page.getByRole('button', { name: 'More for key e2e settings key' }).click();
        await page.getByRole('menuitem', { name: 'Delete' }).click();
        const dlg = page.getByRole('dialog');
        expect(/e2e settings key/.test(await dlg.innerText()), 'confirm names the key');
        await dlg.getByRole('button', { name: 'Delete key' }).click();
        await page.waitForTimeout(500);
        expect(!(await api(page, 'GET', '/api/api-keys')).body.keys.some(k => k.name === 'e2e settings key'), 'deleted');
      });
      await ctx.close();
    }

    // ── Owner area, redirects, classic ──
    await check('owner sees Owner area; a free account does not', async () => {
      const o = await open(browser, vp, '/dashboard/settings/profile');
      await ready(o.page, 'profile');
      expect(await o.page.locator('[data-testid="st-owner-area"]').count() === 1, 'owner link missing');
      await o.ctx.close();
      const f = await open(browser, vp, '/dashboard/settings/profile', { email: 'free@test.dev' });
      await ready(f.page, 'profile');
      expect(await f.page.locator('[data-testid="st-owner-area"]').count() === 0, 'owner link shown to free');
      await f.ctx.close();
    });
    await check('old URLs redirect in v3 with ?brand=; classic is not redirected', async () => {
      const pairs = [['/dashboard/setup', 'client'], ['/dashboard/account', 'profile'], ['/dashboard/billing', 'plan'], ['/dashboard/alerts', 'alerts'], ['/dashboard/settings', 'client']];
      const o = await open(browser, vp, null);
      for (const [from, to] of pairs) {
        await o.page.goto(`${BASE}${from}?brand=seed_brand_2`, { waitUntil: 'domcontentloaded' });
        const u = new URL(o.page.url());
        expect(u.pathname === `/dashboard/settings/${to}` && u.searchParams.get('brand') === 'seed_brand_2', `${from} -> ${o.page.url()}`);
      }
      await o.ctx.close();
      const c = await open(browser, vp, null, { ui: 'classic' });
      for (const [from] of pairs.slice(0, 4)) {
        await c.page.goto(`${BASE}${from}?brand=seed_brand_2`, { waitUntil: 'domcontentloaded' });
        expect(new URL(c.page.url()).pathname === from, `classic ${from} -> ${c.page.url()}`);
      }
      await c.page.goto(`${BASE}/dashboard/settings/alerts?brand=seed_brand_2`, { waitUntil: 'domcontentloaded' });
      expect(new URL(c.page.url()).pathname === '/dashboard/alerts', `classic settings -> ${c.page.url()}`);
      await c.ctx.close();
    });
  } finally {
    const r = await open(browser, VIEWPORTS[0], null).catch(() => null);
    for (const fn of restore.reverse()) { try { await fn(r && r.page); } catch (e) { console.log('  restore failed', e.message); } }
    if (r) await r.ctx.close();
    await browser.close();
    await db.end();
  }
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length) { for (const f of failures) console.log(' -', f); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
