/**
 * Client access, end to end, at 1440x900 and 390x844.
 *
 * Same setup as run.cjs (seeded local database, production build on :3000),
 * with the email guard in capture mode so NO email leaves the machine:
 *   LIVESOV_EMAIL_GUARD=capture LIVESOV_EMAIL_CAPTURE_FILE=/tmp/livesov-e2e-mail.jsonl  (server env)
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/client-access.cjs
 *
 *  1. Owner: Settings > Client access for the picked client. The old
 *     Rank tracking URL lands there.
 *  2. Invite: one press of Invite writes exactly one captured email with a
 *     set-password link. Resend sends a new link and kills the old one.
 *  3. First sign-in: the client sets a password from the link (single use),
 *     then signs in on the normal login page with their email.
 *  4. Read-only view: only that one client, every page it may open, no
 *     write control, no refused background call, no sideways scroll.
 *  5. Server: another client's id, a write and an account route all answer
 *     403 from inside the client's own browser session.
 *  6. Remove access ends the client's session at once.
 *
 * Never starts a scan, an audit or a rank check. Env: BASE, SHOTS, MAIL.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { Client } = require('pg');
const { seedRank } = require('./seed-rank.cjs');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const MAIL = process.env.MAIL || process.env.LIVESOV_EMAIL_CAPTURE_FILE || '/tmp/livesov-e2e-mail.jsonl';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
const A = 'seed_brand_1', B = 'seed_brand_2';
const A_NAME = 'Cool Breeze HVAC', B_NAME = 'Aspen Plumbing';
const OWNER = { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd' };
const CLIENT_PW = 'Client!Pass123';
const AGENCY = { agencyName: 'Northside SEO', primaryColor: '#0f766e' };
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

/** Every page a client login may open. */
const PAGES = [
  ['/dashboard', 'overview'], ['/dashboard/rank-tracking', 'rank'], ['/dashboard/prompts', 'prompts'], ['/dashboard/mentions', 'answers'],
  ['/dashboard/proof', 'proof'], ['/dashboard/fanout', 'hidden'], ['/dashboard/competitors', 'rivals'], ['/dashboard/competitors/trend', 'rivals-trend'],
  ['/dashboard/competitors/engines', 'rivals-engines'], ['/dashboard/citations', 'sources'], ['/dashboard/recommendations', 'fixes'],
  ['/dashboard/accuracy', 'facts'], ['/dashboard/reports', 'reports'], ['/dashboard/audits', 'audits'], ['/dashboard/audits/page', 'audits-page'], ['/dashboard/audits/city', 'audits-city'],
  ['/dashboard/audits/listings', 'audits-listings'],
];
/** Words on a control that changes something or spends credits. None may show for a client login. */
const WRITE_WORDS = /^(scan now|run scan|edit goal|add keywords?|copy share link|more actions|bulk actions|retry failed|add to report|in the report|add to fixes|start next fix|find new fixes|check facts now|save schedule|check this page|run a city check|check again|set up a listings check|add a client|add client|invite|track|fix names?|add prompts?|add rival|remove|delete|re-run|upgrade|settings)\b/i;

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
const mails = () => (fs.existsSync(MAIL) ? fs.readFileSync(MAIL, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const tokenIn = (mail) => new URL(String(mail.html).match(/href="([^"]+client-access\/accept[^"]+)"/)[1].replace(/&amp;/g, '&')).searchParams.get('token');

let ipN = 0;
async function context(browser, vp) {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: 'UTC', extraHTTPHeaders: { 'x-real-ip': `10.230.${vp.width === 390 ? 1 : 0}.${++ipN}` } });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  return ctx;
}
async function signInApi(page, who) {
  const r = await page.request.post(`${BASE}/api/auth/login`, { data: who, headers: { Origin: BASE } });
  expect(r.status() === 200, `sign-in ${who.email}: ${r.status()}`);
  return r.json();
}
/** fetch from inside the page: same cookies and CSRF token the app itself uses. */
const inPage = (page, method, url, body) => page.evaluate(async ({ method, url, body }) => {
  const csrf = (document.cookie.match(/(?:^|; )(?:__Host-)?livesov_csrf=([^;]+)/) || [])[1] || '';
  const r = await fetch(url, { method, credentials: 'include', headers: { 'content-type': 'application/json', 'x-csrf-token': decodeURIComponent(csrf) }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await r.clone().json(); } catch { /* */ }
  return { status: r.status, type: r.headers.get('content-type') || '', json };
}, { method, url, body });

async function run(browser, vp, db) {
  const tag = `${vp.width}`;
  const who = { email: `pat.${tag}@coolbreeze.test`, name: `Pat ${tag}` };
  console.log(`\n== ${vp.width}x${vp.height} ==`);

  await db.query(`DELETE FROM user_sessions WHERE to_jsonb(user_sessions)->>'client_access_id' IS NOT NULL AND user_id = (SELECT id FROM users WHERE email = $1)`, [OWNER.email]);
  await db.query(`DELETE FROM client_access_users WHERE owner_id = (SELECT id FROM users WHERE email = $1)`, [OWNER.email]);
  const ownerCtx = await context(browser, vp);
  const owner = await ownerCtx.newPage();
  await signInApi(owner, OWNER);
  let firstToken = '', token = '';

  await check(`${tag} owner: the old Rank tracking URL opens Settings > Client access for the picked client`, async () => {
    await owner.goto(`${BASE}/dashboard/rank-tracking/clients?brand=${A}`, { waitUntil: 'domcontentloaded' });
    await owner.waitForURL(/\/dashboard\/settings\/access/);
    await owner.getByTestId('ca-people').waitFor();
    expect(new URL(owner.url()).searchParams.get('brand') === A, 'client kept in the URL');
    expect(norm(await owner.locator('.v3-main').innerText()).includes(A_NAME), 'page names the picked client');
    await owner.getByTestId('ca-empty').waitFor();
    expect(/no limit for now/i.test(await owner.getByTestId('ca-seats').innerText()), 'seats: no limit for now');
    expect(await owner.getByRole('heading', { name: 'Keyword-only links' }).count() === 1, 'old rank-only links still listed');
    expect(await owner.locator('a[href="/dashboard/rank-tracking/clients"]').count() === 0, 'no Client access tab left under Rank tracking');
    await noOverflow(owner);
    await shot(owner, `ca-owner-empty-${tag}.png`);
  });

  await check(`${tag} owner: the page follows the switcher; each client lists only its own keyword-only links`, async () => {
    await owner.goto(`${BASE}/dashboard/settings/access?brand=${B}`, { waitUntil: 'domcontentloaded' });
    await owner.getByTestId('ca-people').waitFor();
    await owner.getByTestId('rk-clients').getByText('Aspen office').first().waitFor();
    const text = norm(await owner.locator('.v3-main').innerText());
    expect(text.includes(B_NAME) && !text.includes(A_NAME) && !/coolbreezehvac/i.test(text), 'only the picked client');
    expect(await owner.locator('.v3-main .v3-btn-primary:visible').count() === 1, 'one primary button');
    await noOverflow(owner);
    for (const w of vp.width === 1440 ? [1024] : []) {
      await owner.setViewportSize({ width: w, height: 800 });
      await owner.waitForTimeout(400);
      try { await noOverflow(owner); } finally { await owner.setViewportSize(vp); }
    }
    await owner.goto(`${BASE}/dashboard/settings/access?brand=${A}`, { waitUntil: 'domcontentloaded' });
    await owner.getByTestId('ca-people').waitFor();
    await owner.waitForFunction((n) => document.querySelector('.v3-main')?.innerText.includes(n), A_NAME);
  });

  await check(`${tag} invite: one press sends exactly one (captured) email with a set-password link`, async () => {
    const before = mails().length;
    await owner.getByTestId('ca-invite').first().click();
    await owner.getByTestId('ca-email').fill(who.email);
    await owner.getByTestId('ca-name').fill(who.name);
    await noOverflow(owner);
    await shot(owner, `ca-owner-invite-${tag}.png`);
    await owner.getByTestId('ca-send').click();
    await owner.getByTestId('ca-list').waitFor();
    const row = owner.getByTestId('ca-list').locator('li', { hasText: who.email });
    expect(norm(await row.getByTestId('ca-status').innerText()) === 'Invited', 'status Invited');
    const got = mails().slice(before);
    expect(got.length === 1, `one email captured, got ${got.length}`);
    expect(got[0].to === who.email && got[0].templateKey === 'client_access_invite', 'email is the invite, to the invited address');
    expect(got[0].subject.includes(A_NAME) && got[0].html.includes(AGENCY.agencyName), 'email names the client and the agency');
    expect(!/\u2014/.test(got[0].subject + got[0].html), 'no em dash in the email');
    firstToken = tokenIn(got[0]);
    expect(firstToken && firstToken.length >= 32, 'link carries a token');
    // The other client's page does not list this person.
    const other = await inPage(owner, 'GET', `/api/brands/${B}/client-access`);
    expect(other.status === 200 && other.json.people.every(p => p.email !== who.email), 'not listed under another client');
    await noOverflow(owner);
    await shot(owner, `ca-owner-invited-${tag}.png`);
  });

  await check(`${tag} resend: a new link is emailed and the first link stops working`, async () => {
    const before = mails().length;
    await owner.getByTestId('ca-list').locator('li', { hasText: who.email }).getByRole('button', { name: /Resend/ }).click();
    await owner.waitForFunction((n) => true, before);
    for (let i = 0; i < 40 && mails().length === before; i++) await owner.waitForTimeout(250);
    const got = mails().slice(before);
    expect(got.length === 1 && got[0].to === who.email, `one new email, got ${got.length}`);
    token = tokenIn(got[0]);
    expect(token !== firstToken, 'a new token');
    const dead = await (await context(browser, vp)).newPage();
    await dead.goto(`${BASE}/client-access/accept?token=${firstToken}`, { waitUntil: 'domcontentloaded' });
    await dead.getByTestId('ca-accept-dead').waitFor();
    await shot(dead, `ca-accept-dead-${tag}.png`);
    await dead.context().close();
  });

  const clientCtx = await context(browser, vp);
  const client = await clientCtx.newPage();
  const refused = [], writes = [];
  client.on('response', (r) => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/api/')) return;
    if (r.status() >= 400) refused.push(`${r.status()} ${r.request().method()} ${u.pathname}${u.search}`);
    if (!['GET', 'HEAD'].includes(r.request().method()) && !u.pathname.startsWith('/api/auth/') && !u.pathname.startsWith('/api/client-access/')) writes.push(`${r.request().method()} ${u.pathname}`);
  });

  await check(`${tag} first sign-in: set a password from the link, then sign in on the normal login page`, async () => {
    await client.goto(`${BASE}/client-access/accept?token=${token}`, { waitUntil: 'domcontentloaded' });
    await client.getByTestId('ca-accept').waitFor();
    const text = norm(await client.getByTestId('ca-accept').innerText());
    expect(text.includes(A_NAME) && text.includes(who.email), 'page names the client and the email');
    const body = await client.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    expect(body, 'set-password page fits the screen');
    await shot(client, `ca-accept-${tag}.png`);
    const pw = client.locator('input[type="password"]');
    await pw.nth(0).fill(CLIENT_PW);
    if (await pw.count() > 1) await pw.nth(1).fill(CLIENT_PW);
    await client.getByRole('button', { name: 'Save password' }).click();
    await client.getByTestId('ca-accept-done').waitFor();
    await shot(client, `ca-accept-done-${tag}.png`);
    await client.getByRole('button', { name: 'Sign in' }).click();
    await client.waitForURL(/\/login\?email=/);
    await client.locator('#email').waitFor();
    expect(await client.locator('#email').inputValue() === who.email, 'email filled in on the login page');
    await client.locator('#password').fill(CLIENT_PW);
    await client.locator('#password').press('Enter');
    await client.waitForURL(/\/dashboard(\?|$)/, { timeout: 30000 });
    await client.locator('.v3[data-client-login]').waitFor();
    // The link is single use.
    const used = await (await context(browser, vp)).newPage();
    await used.goto(`${BASE}/client-access/accept?token=${token}`, { waitUntil: 'domcontentloaded' });
    await used.getByTestId('ca-accept-dead').waitFor();
    const again = await used.request.post(`${BASE}/api/client-access/accept`, { data: { token, password: 'Another!Pass123' }, headers: { Origin: BASE } });
    expect(again.status() >= 400 && again.status() < 500, `used link refused, got ${again.status()}`);
    await used.context().close();
    const me = await inPage(client, 'GET', '/api/auth/me');
    expect(me.json.user.role === 'client' && me.json.user.email === who.email && me.json.user.clientAccess.brandId === A, 'signed in as a client login for this client only');
  });

  await check(`${tag} client view: agency branding, the one client, no switcher, no account controls`, async () => {
    await client.goto(`${BASE}/dashboard`, { waitUntil: 'domcontentloaded' });
    await client.locator('.v3[data-client-login]').waitFor();
    const fixed = client.getByTestId('v3-client-fixed').filter({ visible: true }).first();
    await fixed.waitFor();
    expect(norm(await fixed.innerText()).includes(A_NAME), 'shows the client name');
    if (vp.width < 900) await client.getByRole('button', { name: /menu/i }).first().click();
    const mark = client.getByTestId('v3-agency').filter({ visible: true }).first();
    await mark.waitFor();
    expect(norm(await mark.innerText()).includes(AGENCY.agencyName), 'agency name shows');
    const color = await mark.locator('.v3-logo-mark').evaluate(el => getComputedStyle(el).backgroundColor);
    expect(color === 'rgb(15, 118, 110)', `agency color shows, got ${color}`);
    const all = norm(await client.locator('body').innerText());
    expect(!all.includes(B_NAME), 'no other client named anywhere');
    expect(!/My own websites/i.test(all), 'no My own websites');
    expect(await client.locator('[data-testid="v3-client-switcher"], .v3-switcher-btn, [data-testid="v3-scan-card"], [data-testid="v3-scan-card-own"]').filter({ visible: true }).count() === 0, 'no switcher, no scan card');
    expect(await client.locator('a[href^="/dashboard/settings"]').filter({ visible: true }).count() === 0, 'no Settings link');
    await shot(client, `ca-client-menu-${tag}.png`);
    if (vp.width < 900) await client.keyboard.press('Escape');
  });

  for (const [href, name] of PAGES) {
    await check(`${tag} client view: ${href} is read-only`, async () => {
      refused.length = 0;
      await client.goto(`${BASE}${href}`, { waitUntil: 'domcontentloaded' });
      await client.locator('.v3[data-client-login] .v3-main').waitFor();
      await client.waitForLoadState('load');
      await client.waitForTimeout(1800);
      expect(new URL(client.url()).pathname === href, `stays on ${href}, at ${client.url()}`);
      const main = client.locator('.v3-main');
      expect(norm(await main.innerText()).length > 40, 'page has content');
      expect(!norm(await client.locator('body').innerText()).includes(B_NAME), 'no other client');
      const controls = await client.locator('.v3 button, .v3 a, .v3 [role="button"], .v3 input:not([type="search"]), .v3 textarea, .v3 select').filter({ visible: true }).evaluateAll(els => els
        .filter(el => !el.disabled && !el.closest('[aria-hidden="true"]'))
        .map(el => ({ tag: el.tagName, text: (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim(), href: el.getAttribute('href') || '' })));
      const bad = controls.filter(c => WRITE_WORDS.test(c.text) || /^\/dashboard\/(settings|setup|billing|account)/.test(c.href) || c.tag === 'TEXTAREA');
      expect(bad.length === 0, `write controls shown: ${bad.map(b => b.text || b.href).slice(0, 6).join(' | ')}`);
      const inputs = controls.filter(c => c.tag === 'INPUT' || c.tag === 'SELECT');
      expect(inputs.every(c => /search|filter|find|sort|show|range|days|engine|view|scan|prompt|result|period|compare|city|group|tag/i.test(c.text) || c.text === ''), `only filters as inputs: ${inputs.map(i => i.text).join(' | ')}`);
      const copy = norm(await main.innerText());
      expect(!/your client\b|add your logo|ready to send|\u2014/i.test(copy), `agency wording or an em dash shown: ${(copy.match(/.{0,30}(your client\b|add your logo|ready to send|\u2014).{0,30}/i) || [''])[0]}`);
      const dead = controls.filter(c => c.tag === 'A' && c.href.startsWith('/dashboard') && !/^\/dashboard(\/(rank-tracking(\/overview)?|prompts|mentions|proof|fanout|competitors(\/(trend|engines))?|citations|recommendations|accuracy|reports|audits(\/(page|city|listings)(\/[^/?]+)?|\/site\/[^/?]+(\/[^/?]+)?)?|(geo|nap)-audits\/[^/?]+))?([?#].*)?$/.test(c.href));
      expect(dead.length === 0, `links to pages a client cannot open: ${dead.map(d => d.href).slice(0, 5).join(' | ')}`);
      expect(refused.length === 0, `refused calls: ${refused.slice(0, 5).join(' | ')}`);
      await noOverflow(client);
      await shot(client, `ca-client-${name}-${tag}.png`);
    });
  }

  await check(`${tag} client view: audit result pages open`, async () => {
    const ids = {
      page: (await db.query(`SELECT id FROM page_audits WHERE brand_id = $1 ORDER BY created_at DESC LIMIT 1`, [A])).rows[0]?.id,
      geo: (await db.query(`SELECT id FROM geo_audits WHERE brand_id = $1 ORDER BY created_at DESC LIMIT 1`, [A])).rows[0]?.id,
      nap: (await db.query(`SELECT id FROM nap_audits WHERE brand_id = $1 ORDER BY created_at DESC LIMIT 1`, [A])).rows[0]?.id,
    };
    for (const [kind, href] of [['page', ids.page && `/dashboard/audits/page/${ids.page}`], ['geo', ids.geo && `/dashboard/geo-audits/${ids.geo}`], ['nap', ids.nap && `/dashboard/nap-audits/${ids.nap}`]]) {
      if (!href) continue;
      refused.length = 0;
      await client.goto(`${BASE}${href}?brand=${A}`, { waitUntil: 'domcontentloaded' });
      await client.locator('.v3[data-client-login] .v3-main').waitFor();
      await client.waitForTimeout(2000);
      expect(new URL(client.url()).pathname === href, `${kind} result stays open, at ${client.url()}`);
      expect(refused.length === 0, `${kind} result: refused calls ${refused.slice(0, 4).join(' | ')}`);
      const bad = await client.locator('.v3-main button').filter({ visible: true }).evaluateAll(els => els.filter(el => !el.disabled).map(el => (el.getAttribute('aria-label') || el.innerText || '').trim()).filter(t => /^(re-run|check again|delete|run|remove|edit|find)/i.test(t)));
      expect(bad.length === 0, `${kind} result: write controls ${bad.join(' | ')}`);
      await noOverflow(client);
      await shot(client, `ca-client-audit-${kind}-${tag}.png`);
    }
    // Another client's result does not open, by id.
    const otherPage = (await db.query(`SELECT id FROM page_audits WHERE brand_id = $1 LIMIT 1`, [B])).rows[0]?.id;
    const otherNap = (await db.query(`SELECT id FROM nap_audits WHERE brand_id = $1 LIMIT 1`, [B])).rows[0]?.id;
    if (otherPage) { const r = await inPage(client, 'GET', `/api/page-audits/${otherPage}?brandId=${A}`); expect(r.status === 404 || r.status === 403, `other client's page check by id: ${r.status}`); }
    if (otherNap) { const r = await inPage(client, 'GET', `/api/nap-audits/${otherNap}?brandId=${A}`); expect(r.status === 404 || r.status === 403, `other client's listings check by id: ${r.status}`); }
  });

  await check(`${tag} client view: the site audit is there to read, with no way to run one`, async () => {
    const audit = (await db.query(`SELECT id FROM site_audits WHERE brand_id = $1 AND status = 'done' ORDER BY finished_at DESC LIMIT 1`, [A]).catch(() => ({ rows: [] }))).rows[0];
    const count = async () => Number((await db.query(`SELECT COUNT(*)::int AS n FROM site_audits`).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n);
    const before = await count();
    refused.length = 0;
    await client.goto(`${BASE}/dashboard/audits?brand=${A}`, { waitUntil: 'domcontentloaded' });
    await client.locator(`[data-testid="site-audit"][data-brand="${A}"][data-ready="yes"]`).waitFor({ timeout: 30000 });
    await client.waitForTimeout(800);
    expect(await client.locator('[data-testid="run-site-audit"]').count() === 0, 'a Run site audit button for a client login');
    expect(await client.locator('[data-testid^="add-fix-"]').count() === 0, 'an Add to fixes button for a client login');
    expect(!/Run site audit|Add to fixes|Ties to Fixes to make/.test(await client.locator('.v3-main').innerText()), 'owner wording on the client view');
    if (audit) {
      await client.locator('[data-testid="audit-results"]').waitFor({ timeout: 30000 });
      expect(await client.locator('[data-testid="site-health"] svg.av3-ring').count() === 1, 'the site health ring');
      await client.locator('[data-testid="page-rows"] li a').first().click();
      await client.locator('[data-testid="page-issues"]').waitFor({ timeout: 30000 });
      expect(/\/dashboard\/audits\/site\//.test(client.url()), `page report stays open, at ${client.url()}`);
      await noOverflow(client);
      await client.goto(`${BASE}/dashboard/audits/site/${audit.id}?brand=${A}`, { waitUntil: 'domcontentloaded' });
      await client.locator(`[data-testid="audit-results"][data-audit="${audit.id}"]`).waitFor({ timeout: 30000 });
    }
    expect(refused.length === 0, `refused calls: ${refused.slice(0, 4).join(' | ')}`);
    await noOverflow(client);
    await shot(client, `ca-client-site-audit-${tag}.png`);
    expect(await count() === before, 'opening the tab started an audit');
  });

  await check(`${tag} client view: the report PDF downloads and nothing was written`, async () => {
    const hist = async () => Number((await db.query(`SELECT COUNT(*)::int AS n FROM report_history WHERE brand_id = $1`, [A]).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n);
    const before = await hist();
    const r = await client.request.get(`${BASE}/api/brands/${A}/report/pdf`, { timeout: 120000 });
    expect(r.status() === 200 && /application\/pdf/.test(r.headers()['content-type'] || ''), `PDF: ${r.status()} ${r.headers()['content-type']}`);
    expect((await r.body()).slice(0, 5).toString() === '%PDF-', 'a real PDF');
    expect(await hist() === before, 'the download is not saved to the report history');
    expect(writes.length === 0, `the client view made no write: ${writes.join(' | ')}`);
  });

  await check(`${tag} server: other client, writes and account routes answer 403`, async () => {
    await client.goto(`${BASE}/dashboard`, { waitUntil: 'domcontentloaded' });
    await client.locator('.v3[data-client-login]').waitFor();
    const no = async (method, url, body) => {
      const r = await inPage(client, method, url, body);
      expect(r.status === 403 && /client access/i.test(JSON.stringify(r.json)), `${method} ${url} -> ${r.status} ${JSON.stringify(r.json).slice(0, 80)}`);
    };
    for (const sub of ['', '/answers', '/rivals', '/sources', '/recommendations', '/report/page', '/tracked-prompts', '/report/pdf']) await no('GET', `/api/brands/${B}${sub}`);
    await no('GET', `/api/page-audits?brandId=${B}`);
    await no('GET', `/api/nap-audits?brandId=${B}`);
    await no('GET', `/api/geo-audits?brandId=${B}`);
    await no('GET', `/api/rank/sites?brand=${B}`);
    await no('GET', `/api/rank-tracking/websites?brand=${B}`);
    await no('GET', '/api/rank-tracking/websites');
    await no('GET', '/api/page-audits?unlinked=1');
    // Site audit: a client login reads its own results and nothing else. It cannot start an audit or add a fix.
    await no('GET', `/api/site-audits?brandId=${B}`);
    await no('GET', '/api/site-audits?siteId=seed_site_old');
    await no('POST', '/api/site-audits', { brandId: A });
    await no('POST', '/api/site-audits/00000000-0000-4000-8000-000000000001/fixes', { brandId: A, checkId: 'sitemap' });
    await no('GET', '/api/cron/site-audits');
    for (const u of ['/api/settings', '/api/credits/status', '/api/team', '/api/api-keys', '/api/auth/sessions', '/api/rank-tracking/own-sites', '/api/rank-tracking/clients',
      `/api/brands/${A}/settings`, `/api/brands/${A}/client-access`, '/api/notifications']) await no('GET', u);
    await no('PUT', `/api/brands/${A}`, {});
    await no('POST', `/api/brands/${A}/tracked-prompts`, {});
    await no('PUT', `/api/brands/${A}/report/schedule`, {});
    await no('POST', `/api/brands/${A}/client-access`, { email: 'x@y.test' });
    await no('POST', '/api/brands', {});
    await no('POST', '/api/mcp', {});
    await no('POST', '/api/auth/change-password', {});
    const list = await inPage(client, 'GET', '/api/brands');
    expect(list.status === 200 && list.json.brands.length === 1 && list.json.brands[0].id === A && (list.json.sharedBrands || []).length === 0, 'the client list holds its one client');
    // Account pages send a client login back to its dashboard.
    for (const p of ['/dashboard/settings/plan', '/dashboard/settings/access', '/dashboard/rank-tracking/alerts', '/dashboard/setup']) {
      await client.goto(`${BASE}${p}`, { waitUntil: 'domcontentloaded' });
      await client.waitForURL(u => new URL(u).pathname === '/dashboard', { timeout: 15000 });
    }
    // A second visit with ?brand= of another client still shows only its own.
    await client.goto(`${BASE}/dashboard?brand=${B}`, { waitUntil: 'domcontentloaded' });
    await client.locator('.v3[data-client-login] .v3-main').waitFor();
    await client.waitForTimeout(1500);
    expect(!norm(await client.locator('body').innerText()).includes(B_NAME), 'another client id in the URL shows nothing of it');
  });

  await check(`${tag} owner: the person shows as Active with a last sign-in; Remove access ends their session at once`, async () => {
    await owner.goto(`${BASE}/dashboard/settings/access?brand=${A}`, { waitUntil: 'domcontentloaded' });
    const row = owner.getByTestId('ca-list').locator('li', { hasText: who.email });
    await row.waitFor();
    expect(norm(await row.getByTestId('ca-status').innerText()) === 'Active', 'status Active');
    expect(/last sign-in|signed in/i.test(norm(await row.innerText())) && !/never/i.test(norm(await row.innerText())), `last sign-in shown: ${norm(await row.innerText())}`);
    await noOverflow(owner);
    await shot(owner, `ca-owner-active-${tag}.png`);
    // The client's session works right now.
    expect((await inPage(client, 'GET', `/api/brands/${A}`)).status === 200, 'client session live before removal');
    await row.getByRole('button', { name: /Remove access/ }).click();
    const dialog = owner.getByRole('dialog').or(owner.getByRole('alertdialog')).first();
    await dialog.waitFor();
    expect(norm(await owner.getByTestId('ca-list').innerText()).includes(who.email), 'nothing removed before the confirm');
    await shot(owner, `ca-owner-remove-${tag}.png`);
    await dialog.getByRole('button', { name: /Remove access/ }).click();
    await owner.getByTestId('ca-list').locator('li', { hasText: who.email }).waitFor({ state: 'detached' });
    const after = await inPage(client, 'GET', `/api/brands/${A}`);
    expect(after.status === 401, `client session ended at once, got ${after.status}`);
    await client.goto(`${BASE}/dashboard`, { waitUntil: 'domcontentloaded' });
    await client.waitForURL(/\/login/, { timeout: 20000 });
    const back = await client.request.post(`${BASE}/api/auth/login`, { data: { email: who.email, password: CLIENT_PW }, headers: { Origin: BASE } });
    expect(back.status() === 400 && /Invalid email or password/.test((await back.json()).error), `removed person cannot sign in, got ${back.status()}`);
    // The owner's own session is untouched.
    expect((await inPage(owner, 'GET', '/api/settings')).status === 200, 'owner session untouched');
  });

  await ownerCtx.close();
  await clientCtx.close();
}

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/livesov' });
  await db.connect();
  await seedRank(db);
  const owner = (await db.query(`SELECT id, settings FROM users WHERE email = $1`, [OWNER.email])).rows[0];
  const reset = async () => {
    await db.query(`DELETE FROM user_sessions WHERE to_jsonb(user_sessions)->>'client_access_id' IN (SELECT id FROM client_access_users WHERE owner_id = $1)`, [owner.id]).catch(() => {});
    await db.query(`DELETE FROM client_access_users WHERE owner_id = $1`, [owner.id]).catch(() => {});
  };
  await reset();
  // The agency's own name and color (Rank tracking branding), set for this run only.
  await db.query(`UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object('rankBranding', $2::jsonb) WHERE id = $1`, [owner.id, JSON.stringify(AGENCY)]);
  try { fs.writeFileSync(MAIL, ''); } catch { /* */ }

  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    for (const vp of VIEWPORTS) await run(browser, vp, db);
  } finally {
    await browser.close();
    await reset();
    await db.query(`UPDATE users SET settings = $2 WHERE id = $1`, [owner.id, owner.settings == null ? null : JSON.stringify(owner.settings)]);
    await db.end();
  }
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length) { console.log(failures.map(f => ' - ' + f).join('\n')); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
