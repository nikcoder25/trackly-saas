/**
 * A client shared through Settings > Team access shows in the other account's
 * client switcher, opens, and is view only; an unshared one never shows.
 * Same setup as run.cjs. The free@test.dev account owns two clients of its own.
 */
const fs = require('fs');
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = process.env.CHROME || ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
const PW = 'Passw0rd!Passw0rd';
const expect = (c, m) => { if (!c) throw new Error(m); console.log('  ok  ', m); };
async function login(browser, email, ip) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'x-real-ip': ip } });
  await ctx.addInitScript(() => localStorage.setItem('cookie-consent', 'accepted'));
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  const page = await ctx.newPage();
  const r = await page.request.post(`${BASE}/api/auth/login`, { data: { email, password: PW }, headers: { Origin: BASE } });
  if (r.status() !== 200) throw new Error(`login ${email} ${r.status()}`);
  return page;
}
(async () => {
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  try {
    const owner = await login(browser, 'owner@test.dev', '10.9.0.1');
    await owner.goto(`${BASE}/dashboard/settings/team`);
    await owner.getByTestId('tm-add').click();
    await owner.getByTestId('tm-email').fill('free@test.dev');
    await owner.getByLabel('Cool Breeze HVAC').check();
    await owner.getByTestId('tm-save').click();
    await owner.getByTestId('tm-list').getByText('1 of 3 clients').waitFor();
    expect(true, 'owner shares one of three clients');

    const m = await login(browser, 'free@test.dev', '10.9.0.2');
    await m.goto(`${BASE}/dashboard`);
    await m.getByTestId('v3-client-trigger').first().click();
    const group = m.getByTestId('v3-shared-clients');
    await group.waitFor();
    if (SHOTS) await m.screenshot({ path: `${SHOTS}/shared-list.png` });
    expect((await group.locator('[role=option]').count()) === 1, 'the switcher lists the one shared client');
    expect(!(await m.getByTestId('v3-client-panel').innerText()).includes('Aspen Plumbing'), 'the unshared client is not listed');
    const top = await m.evaluate(async () => {
      const list = document.querySelector('.v3-cs-list');
      list.style.maxHeight = '100px'; list.style.flex = 'none';
      list.scrollTop = list.scrollHeight;
      await new Promise(r => setTimeout(r, 100));
      const r = list.getBoundingClientRect();
      return document.elementFromPoint(r.left + 30, r.top + 16).closest('.v3-cs-caps')?.textContent || '';
    });
    expect(/^Shared with you/.test(top), 'the heading matches the rows on screen after scrolling');
    if (SHOTS) await m.screenshot({ path: `${SHOTS}/shared-scrolled.png` });
    await group.locator('[role=option]').click();
    await m.getByTestId('v3-scan-card-shared').waitFor();
    expect((await m.getByRole('button', { name: 'Scan now' }).count()) === 0, 'a shared client has no Scan now button');
    await m.reload();
    await m.getByTestId('v3-scan-card-shared').waitFor();
    await m.waitForLoadState('networkidle');
    expect((await m.getByTestId('v3-brand-name').first().innerText()) === 'Cool Breeze HVAC', 'the pick survives a reload');
    if (SHOTS) await m.screenshot({ path: `${SHOTS}/shared-overview.png` });
    for (const p of ['prompts', 'mentions', 'competitors', 'citations', 'recommendations', 'reports', 'rank-tracking']) {
      const bad = [];
      const on = r => { if (r.url().includes('/api/') && r.status() >= 400) bad.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); };
      m.on('response', on);
      await m.goto(`${BASE}/dashboard/${p}`); await m.waitForLoadState('networkidle'); m.off('response', on);
      if (SHOTS) await m.screenshot({ path: `${SHOTS}/shared-${p}.png` });
      console.log('  page', p, bad.length ? bad.join(', ') : 'no failed calls');
    }
    const id = 'seed_brand_2';
    expect((await m.request.get(`${BASE}/api/brands/${id}`)).status() === 404, 'the unshared client answers 404');
  } finally { await browser.close(); }
})().catch(e => { console.error('FAIL', e.message.split('\n')[0]); process.exit(1); });
