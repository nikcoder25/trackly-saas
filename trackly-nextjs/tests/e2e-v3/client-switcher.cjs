/**
 * Client switcher (v3, top-left of the sidebar) at 1440x900, 1440x720,
 * 1366x640 and 390x844 (phone, touch).
 *
 * Same setup as run.cjs (seeded local database, production build on :3000).
 * Seeds its own two accounts first (seed-clients.cjs: 19 clients and 4).
 *   NODE_PATH=$(npm root -g) DATABASE_URL=... node tests/e2e-v3/client-switcher.cjs
 *
 * Per window: the panel never passes the window bottom, the list scrolls
 * while header and footer stay, nothing is cut with dots, search filters by
 * name and location, the current client is pinned first with a tick, scores
 * are the latest scan's (failed answers not counted, "No scan" when there is
 * none), the keyboard picks a client and the page stays, Escape gives focus
 * back, the page behind does not scroll. A 4-client account has no search
 * box. Classic has no switcher panel.
 * Read-only: no scan, no credit, no email, nothing saved.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots), DATABASE_URL.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { seed, PASSWORD, MANY, FEW, CLIENTS, FEW_CLIENTS, expectedScore } = require('./seed-clients.cjs');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1440, height: 720 },
  { width: 1366, height: 640 },
  { width: 390, height: 844, phone: true },
];
const PAGE = '/dashboard/competitors';
const CURRENT = CLIENTS.find(c => c.name === 'Motor City Roofing');
const LONG = CLIENTS.find(c => c.name.length === 43);
const az = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true });
/** Current first, the rest A to Z. */
const ordered = (list, currentId) => [list.find(c => c.id === currentId), ...list.filter(c => c.id !== currentId).sort(az)];

const failures = [];
let passes = 0;
async function check(name, fn) {
  try { await fn(); passes++; console.log('  ok  ', name); } catch (e) { failures.push(`${name}: ${e.message.split('\n')[0]}`); console.log('  FAIL', name, e.message.split('\n')[0]); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const sessions = {};
async function open(browser, vp, email, url, ui = 'v3') {
  const ctx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height }, reducedMotion: 'reduce', storageState: sessions[email] || undefined,
    ...(vp.phone ? { hasTouch: true, isMobile: true } : {}),
  });
  await ctx.addInitScript(() => { try { localStorage.setItem('cookie-consent', 'accepted'); } catch { /* */ } });
  await ctx.addCookies([{ name: 'lvx_ui', value: ui, url: BASE }]);
  const page = await ctx.newPage();
  page.writes = [];
  // Nothing here may change stored data: every write to the API is refused
  // and recorded (sign-in and token refresh aside).
  await page.route(/\/api\//, (route, req) => {
    if (req.method() === 'GET' || /\/api\/auth\/(login|refresh)$/.test(new URL(req.url()).pathname)) return route.continue();
    page.writes.push(`${req.method()} ${new URL(req.url()).pathname}`);
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"e2e: blocked"}' });
  });
  if (!sessions[email]) {
    const r = await page.request.post(BASE + '/api/auth/login', { data: { email, password: PASSWORD }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error(`login failed ${r.status()} for ${email}`);
    sessions[email] = await ctx.storageState();
  }
  if (url) {
    await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('.v3-main, .lvx-shell-main', { timeout: 30000 });
    await page.waitForFunction(() => !document.querySelector('.v3-brand-name.v3-skel'), null, { timeout: 15000 }).catch(() => {});
  }
  return { ctx, page };
}

const PANEL = '[data-testid="v3-client-panel"]';
/** The trigger that owns the panel: the sidebar's, or the drawer's on phones. */
const triggerSel = (vp) => (vp.phone ? '#v3-drawer' : '.v3-side-col') + ' [data-testid="v3-client-trigger"]';

async function openPanel(page, vp) {
  if (vp.phone) await page.locator('.v3-top-brand [data-testid="v3-client-trigger"]').click();
  else await page.locator(triggerSel(vp)).click();
  await page.locator(PANEL).waitFor({ state: 'visible', timeout: 5000 });
  // The drawer slides in on phones; measure once it has stopped.
  if (vp.phone) await page.waitForFunction(() => Math.abs(document.querySelector('#v3-drawer').getBoundingClientRect().left) < 1, null, { timeout: 5000 });
}

/** Geometry and style facts about the open panel, read in the page. */
function facts() {
  const panel = document.querySelector('[data-testid="v3-client-panel"]');
  const list = panel.querySelector('.v3-cs-list');
  const trigger = [...document.querySelectorAll('[data-testid="v3-client-trigger"]')].find(t => t.getAttribute('aria-controls')) || null;
  const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height }; };
  const scope = [panel, ...(trigger ? [trigger] : [])];
  const dotted = [], cut = [];
  for (const root of scope) {
    for (const el of [root, ...root.querySelectorAll('*')]) {
      const cs = getComputedStyle(el);
      const label = `${el.tagName.toLowerCase()}.${String(el.className.baseVal ?? el.className).slice(0, 40)}`;
      if (cs.textOverflow === 'ellipsis' || cs.webkitLineClamp !== 'none') dotted.push(label);
      // Text that does not fit its box (the list is the one scroller).
      if (el !== list && el.tagName !== 'INPUT' && el.children.length === 0 && el.textContent.trim() && el.scrollWidth > el.clientWidth + 1 && cs.display !== 'inline') cut.push(`${label} "${el.textContent.trim().slice(0, 30)}"`);
    }
  }
  const lum = (rgb) => {
    const [R, G, B] = rgb.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * R + 0.7152 * G + 0.0722 * B;
  };
  const bgOf = (el) => {
    for (let p = el; p; p = p.parentElement) {
      const c = getComputedStyle(p).backgroundColor;
      const a = c.match(/[\d.]+/g);
      if (a && (a.length < 4 || Number(a[3]) === 1)) return c;
    }
    return 'rgb(255, 255, 255)';
  };
  const lowContrast = [];
  for (const el of panel.querySelectorAll('.v3-cs-name, .v3-cs-loc, .v3-cs-score, .v3-cs-caps span, .v3-cs-add, .v3-cs-hint, .v3-cs-empty b, .v3-cs-empty span, .v3-cs-search input, .v3-cs-tick')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || !el.getClientRects().length) continue;
    const a = lum(cs.color), b = lum(bgOf(el));
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < 4.5) lowContrast.push(`${el.className} ${ratio.toFixed(2)}`);
  }
  const input = panel.querySelector('.v3-cs-search input');
  const rows = [...panel.querySelectorAll('[role="option"]')].map(o => ({
    id: o.dataset.clientId, name: o.querySelector('.v3-cs-name').textContent, loc: o.querySelector('.v3-cs-loc')?.textContent ?? null,
    score: o.querySelector('[data-testid="v3-client-score"]').textContent, selected: o.getAttribute('aria-selected'),
    tick: !!o.querySelector('.v3-cs-tick svg'), active: o.classList.contains('active'), domId: o.id,
    height: o.getBoundingClientRect().height, bg: getComputedStyle(o).backgroundColor,
    weight: getComputedStyle(o.querySelector('.v3-cs-name')).fontWeight, nameSize: getComputedStyle(o.querySelector('.v3-cs-name')).fontSize,
    avatar: o.querySelector('.v3-brand-tile').getBoundingClientRect().width,
  }));
  const cs = getComputedStyle(panel);
  return {
    vw: innerWidth, vh: innerHeight, panel: r(panel), list: r(list), head: r(panel.querySelector('.v3-cs-head')), foot: r(panel.querySelector('.v3-cs-foot')),
    add: r(panel.querySelector('.v3-cs-add')), search: panel.querySelector('.v3-cs-search') ? r(panel.querySelector('.v3-cs-search')) : null,
    trigger: trigger ? r(trigger) : null, triggerExpanded: trigger?.getAttribute('aria-expanded'), triggerPopup: trigger?.getAttribute('aria-haspopup'),
    caretOpen: !!trigger?.querySelector('.v3-brand-caret.open'),
    triggerName: trigger?.querySelector('[data-testid="v3-brand-name"]')?.textContent, triggerMeta: trigger?.querySelector('[data-testid="v3-client-meta"]')?.textContent,
    listScroll: { sh: list.scrollHeight, ch: list.clientHeight, top: list.scrollTop, overflowY: getComputedStyle(list).overflowY },
    listRole: list.getAttribute('role'), listHidden: list.hidden,
    placeholder: input?.placeholder ?? null, value: input?.value ?? null, inputFocused: !!input && document.activeElement === input,
    listFocused: document.activeElement === list, activeDesc: (input || list).getAttribute('aria-activedescendant'),
    caption: panel.querySelector('[data-testid="v3-client-caption"]').textContent, capRight: panel.querySelector('.v3-cs-caps span:last-child').textContent,
    empty: panel.querySelector('[data-testid="v3-client-empty"]')?.innerText ?? null,
    addText: panel.querySelector('.v3-cs-add').textContent, hintShown: getComputedStyle(panel.querySelector('.v3-cs-hint')).display !== 'none',
    hint: panel.querySelector('.v3-cs-hint').textContent, text: panel.innerText,
    inDrawer: !!panel.closest('#v3-drawer'), drawer: document.querySelector('#v3-drawer.open') ? r(document.querySelector('#v3-drawer')) : null,
    style: { border: `${cs.borderTopWidth} ${cs.borderTopColor}`, radius: cs.borderTopLeftRadius, shadow: cs.boxShadow, z: cs.zIndex, position: cs.position },
    topEl: (() => { const b = panel.getBoundingClientRect(); const e = document.elementFromPoint(b.left + b.width / 2, b.top + 20); return !!e && panel.contains(e); })(),
    rows, dotted, cut, lowContrast,
  };
}

const type = async (page, text) => {
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  if (text) await page.keyboard.type(text);
  await page.waitForTimeout(60);
};

async function viewport(browser, vp) {
  const tag = `[${vp.width}x${vp.height}]`;
  const { ctx, page } = await open(browser, vp, MANY.email, `${PAGE}?brand=${CURRENT.id}`);
  const want = ordered(CLIENTS, CURRENT.id);

  await check(`${tag} trigger: full name, "Location · 19 clients", listbox popup, closed`, async () => {
    const t = page.locator(vp.phone ? '.v3-top-brand [data-testid="v3-client-trigger"]' : triggerSel(vp));
    await t.waitFor({ timeout: 15000 });
    await page.waitForFunction((n) => [...document.querySelectorAll('[data-testid="v3-brand-name"]')].some(e => e.textContent === n), CURRENT.name, { timeout: 15000 });
    expect(await t.getAttribute('aria-haspopup') === 'listbox', 'aria-haspopup is not listbox');
    expect(await t.getAttribute('aria-expanded') === 'false', 'aria-expanded is not false while closed');
    if (!vp.phone) {
      const meta = await t.locator('[data-testid="v3-client-meta"]').innerText();
      expect(meta === `${CURRENT.city} · 19 clients`, `meta reads "${meta}"`);
    }
    expect(!(await page.locator(PANEL).count()), 'panel is open before the trigger is used');
  });

  await check(`${tag} opens under the trigger and never passes the window bottom`, async () => {
    await openPanel(page, vp);
    const f = await page.evaluate(facts);
    expect(f.panel.bottom <= f.vh + 0.5, `panel bottom ${f.panel.bottom} is below the window (${f.vh})`);
    expect(f.panel.top >= f.trigger.bottom, `panel top ${f.panel.top} overlaps the trigger (bottom ${f.trigger.bottom})`);
    expect(f.panel.top - f.trigger.bottom <= 12, `panel is ${f.panel.top - f.trigger.bottom}px from the trigger`);
    expect(f.foot.bottom <= f.vh + 0.5 && f.add.bottom <= f.vh + 0.5, '"Add client" is off screen');
    expect(f.topEl, 'another element covers the panel');
    expect(f.triggerExpanded === 'true' && f.triggerPopup === 'listbox' && f.caretOpen, 'trigger not marked open (aria-expanded / chevron)');
    if (vp.phone) {
      expect(f.inDrawer && f.drawer, 'the sheet is not inside the open nav drawer');
      expect(Math.abs(f.panel.left - f.drawer.left) < 1 && Math.abs(f.panel.right - f.drawer.right) < 1, `sheet is not the drawer's full width (${f.panel.left}-${f.panel.right} in ${f.drawer.left}-${f.drawer.right})`);
      expect(Math.abs(f.panel.bottom - f.vh) < 1, `sheet does not reach the window bottom (${f.panel.bottom})`);
    } else {
      expect(Math.round(f.panel.width) === 360, `panel is ${f.panel.width}px wide, not 360`);
      expect(Math.abs(f.panel.left - f.trigger.left) < 1, 'panel is not aligned with the trigger');
      expect(f.vh - f.panel.top - 16 >= f.panel.height - 0.5, `panel is taller than window minus top minus 16 (${f.panel.height})`);
      expect(f.style.position === 'fixed' && f.style.border === '1px rgb(229, 231, 235)' && f.style.radius === '14px' && f.style.shadow !== 'none',
        `panel style ${JSON.stringify(f.style)}`);
      expect(!f.inDrawer && Number(f.style.z) >= 100, 'panel is not in a portal above the page');
    }
  });

  await check(`${tag} header: search 44px, focused, "Search 19 clients"; caps row`, async () => {
    const f = await page.evaluate(facts);
    expect(f.placeholder === 'Search 19 clients', `placeholder "${f.placeholder}"`);
    expect(f.inputFocused, 'search is not focused on open');
    expect(Math.round(f.search.height) === 44, `search is ${f.search.height}px high`);
    expect(f.caption === 'Your clients · 19', `caption "${f.caption}"`);
    expect(f.capRight === 'AI visibility', `right label "${f.capRight}"`);
  });

  await check(`${tag} rows: current pinned first with tick, rest A to Z, real scores`, async () => {
    const f = await page.evaluate(facts);
    expect(f.listRole === 'listbox', 'list is not role=listbox');
    expect(f.rows.length === 19, `${f.rows.length} rows, expected 19`);
    expect(f.rows.map(r => r.id).join() === want.map(c => c.id).join(), `order is ${f.rows.map(r => r.name).join(' | ')}`);
    const first = f.rows[0];
    expect(first.id === CURRENT.id && first.selected === 'true' && first.tick, 'current client is not first with a tick and aria-selected');
    expect(first.bg === 'rgb(238, 240, 255)' && Number(first.weight) === 600, `current row style bg=${first.bg} weight=${first.weight}`);
    expect(f.rows.slice(1).every(r => r.selected === 'false' && !r.tick && Number(r.weight) === 500), 'another row is marked selected or has the wrong weight');
    for (const [i, c] of want.entries()) {
      const r = f.rows[i];
      expect(r.name === c.name, `row ${i} name "${r.name}" is not "${c.name}"`);
      expect(r.score === expectedScore(c), `${c.name}: score "${r.score}", expected "${expectedScore(c)}"`);
      expect(c.city ? r.loc === c.city : r.loc === null, `${c.name}: location "${r.loc}"`);
      expect(r.height >= 52 - 0.5 && Math.round(r.avatar) === 32 && r.nameSize === '14px', `${c.name}: row ${r.height}px, avatar ${r.avatar}px, name ${r.nameSize}`);
    }
    expect(f.rows.find(r => r.name === 'Red Rock Landscaping').score === 'No scan', 'never-scanned client does not read "No scan"');
    expect(f.rows.find(r => r.id === LONG.id).score === '50%', 'failed answers were counted in the score');
  });

  await check(`${tag} nothing is cut: no ellipsis, the 43-character name is whole`, async () => {
    const f = await page.evaluate(facts);
    expect(f.dotted.length === 0, `text-overflow ellipsis on: ${f.dotted.join(', ')}`);
    expect(f.cut.length === 0, `text does not fit: ${f.cut.join(', ')}`);
    expect(f.rows.some(r => r.name === LONG.name && r.name.length === 43), 'the 43-character name is not shown whole');
    expect(!/brand/i.test(f.text) && !/brand/i.test(`${f.triggerName} ${f.triggerMeta}`), 'the switcher still says "brand"');
    expect(f.addText === 'Add client', `footer action reads "${f.addText}"`);
    expect(f.lowContrast.length === 0, `contrast under 4.5:1: ${f.lowContrast.join(', ')}`);
  });

  await check(`${tag} the list scrolls; header and footer stay; the page behind does not move`, async () => {
    const before = await page.evaluate(facts);
    expect(before.listScroll.overflowY === 'auto' && before.listScroll.sh > before.listScroll.ch + 1, `list does not need to scroll (${before.listScroll.sh}/${before.listScroll.ch})`);
    const mainTop = () => page.evaluate(() => document.querySelector('.v3-main').scrollTop);
    const main0 = await mainTop();
    if (vp.phone) {
      await page.evaluate(() => { document.querySelector('.v3-cs-list').scrollTop = 99999; });
    } else {
      await page.mouse.move(before.list.left + 80, before.list.top + 40);
      for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 400);
    }
    await page.waitForTimeout(150);
    const end = await page.evaluate(facts);
    expect(end.listScroll.top > 0 && end.listScroll.top + end.listScroll.ch >= end.listScroll.sh - 1, `list did not scroll to its end (${end.listScroll.top})`);
    expect(Math.abs(end.head.top - before.head.top) < 0.5 && Math.abs(end.foot.bottom - before.foot.bottom) < 0.5, 'header or footer moved with the list');
    expect(end.panel.bottom <= end.vh + 0.5, 'panel passed the window bottom after scrolling');
    if (!vp.phone) {
      // Keep wheeling at the list's end, then over the page itself. A short
      // page cannot scroll anyway, so also check each wheel was swallowed.
      await page.evaluate(() => { window.__wheels = []; window.addEventListener('wheel', e => window.__wheels.push(e.defaultPrevented)); });
      for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 400);
      await page.mouse.move(before.panel.right + 300, Math.min(before.vh - 40, before.panel.top + 200));
      for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 400);
      await page.waitForTimeout(150);
      const wheels = await page.evaluate(() => window.__wheels);
      expect(wheels.length === 8 && wheels.every(Boolean), `a wheel reached the page behind (${wheels.join()})`);
      expect(await mainTop() === main0, `the page behind scrolled (${main0} to ${await mainTop()})`);
      expect(await page.locator(PANEL).count() === 1, 'the panel closed while scrolling');
    } else {
      expect(await mainTop() === main0, 'the page behind scrolled');
    }
    await page.evaluate(() => { document.querySelector('.v3-cs-list').scrollTop = 0; });
  });

  if (SHOTS && (vp.height === 720 || vp.phone)) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOTS, `client-switcher-${vp.phone ? '390' : '1440x720'}.png`) });
  }

  await check(`${tag} search filters by name and by location, any case`, async () => {
    await page.locator(`${PANEL} .v3-cs-search input`).focus();
    await type(page, 'GRIFFIN');
    let f = await page.evaluate(facts);
    expect(f.rows.length === 1 && f.rows[0].id === LONG.id, `"GRIFFIN" gave ${f.rows.map(r => r.name).join(' | ')}`);
    expect(f.caption === '1 of 19 clients', `caption "${f.caption}"`);
    await type(page, 'tulsa');
    f = await page.evaluate(facts);
    const tulsa = ordered(CLIENTS, CURRENT.id).filter(c => c.city === 'Tulsa');
    expect(f.rows.map(r => r.id).join() === tulsa.map(c => c.id).join(), `"tulsa" gave ${f.rows.map(r => r.name).join(' | ')}`);
    expect(f.caption === '3 of 19 clients', `caption "${f.caption}"`);
    expect(f.panel.bottom <= f.vh + 0.5 && f.foot.bottom <= f.vh + 0.5, 'panel or footer off screen while searching');
    if (SHOTS && (vp.height === 720 || vp.phone)) await page.screenshot({ path: path.join(SHOTS, `client-switcher-search-${vp.phone ? '390' : '1440x720'}.png`) });
  });

  await check(`${tag} no match: says so, footer still there`, async () => {
    await type(page, 'zzzz');
    const f = await page.evaluate(facts);
    expect(f.rows.length === 0 && f.listHidden, 'rows still listed');
    expect(/No client matches .zzzz./.test(f.empty) && f.empty.includes('Check the spelling, or add it as a new client below.'), `empty state reads "${f.empty}"`);
    expect(f.caption === '0 of 19 clients', `caption "${f.caption}"`);
    expect(f.addText === 'Add client' && f.add.bottom <= f.vh + 0.5 && f.add.height >= 44 - 0.5, '"Add client" missing, off screen or under 44px');
    expect(f.lowContrast.length === 0, `contrast under 4.5:1: ${f.lowContrast.join(', ')}`);
    if (SHOTS && vp.height === 720) await page.screenshot({ path: path.join(SHOTS, 'client-switcher-no-match-1440x720.png') });
    await type(page, '');
    expect((await page.evaluate(facts)).rows.length === 19, 'clearing the search did not bring the list back');
  });

  await check(`${tag} hint ${vp.phone ? 'hidden on touch' : 'shown'}; targets are 44px`, async () => {
    const f = await page.evaluate(facts);
    expect(f.hintShown === !vp.phone, `key hint ${f.hintShown ? 'shown' : 'hidden'}`);
    expect(/move · Enter pick · Esc close/.test(f.hint), `hint reads "${f.hint}"`);
    expect(f.add.height >= 44 - 0.5 && f.search.height >= 44 - 0.5 && f.rows.every(r => r.height >= 44), 'a target is under 44px');
  });

  await check(`${tag} Escape closes and gives focus back to the trigger`, async () => {
    await page.keyboard.press('Escape');
    await page.locator(PANEL).waitFor({ state: 'detached', timeout: 5000 });
    const where = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), triggerSel(vp));
    expect(where, 'focus did not return to the trigger');
    expect(await page.locator(triggerSel(vp)).getAttribute('aria-expanded') === 'false', 'trigger still says expanded');
    if (vp.phone) expect(await page.locator('#v3-drawer.open').count() === 1, 'Escape closed the drawer too');
  });

  if (!vp.phone) {
    await check(`${tag} a click outside closes it`, async () => {
      await page.locator(triggerSel(vp)).click();
      const f = await page.evaluate(facts);
      await page.mouse.click(f.panel.right + 300, f.panel.top + 100);
      await page.locator(PANEL).waitFor({ state: 'detached', timeout: 5000 });
    });
  }

  await check(`${tag} typing always lands in the search box`, async () => {
    await page.locator(triggerSel(vp)).click();
    await page.locator(PANEL).waitFor({ state: 'visible', timeout: 5000 });
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement.classList.contains('v3-cs-add')), 'Tab did not reach "Add client"');
    await page.keyboard.type('oak');
    const f = await page.evaluate(facts);
    expect(f.inputFocused && f.value === 'oak', `typed text went elsewhere (search holds "${f.value}")`);
    expect(f.rows.length === 1 && f.rows[0].name === 'Oak Hollow Veterinary Clinic', 'the typed text did not filter');
    await type(page, '');
  });

  const target = want[11];
  await check(`${tag} keyboard: arrows move and scroll, Enter picks, the page stays`, async () => {
    for (let i = 0; i < 18; i++) await page.keyboard.press('ArrowDown');
    let f = await page.evaluate(facts);
    expect(f.rows[18].active && f.activeDesc === f.rows[18].domId, 'ArrowDown did not reach the last row');
    let inView = await page.evaluate(() => { const l = document.querySelector('.v3-cs-list').getBoundingClientRect(); const a = document.querySelector('.v3-cs-row.active').getBoundingClientRect(); return a.top >= l.top - 1 && a.bottom <= l.bottom + 1; });
    expect(inView, 'the active row was not scrolled into view');
    const ring = await page.evaluate(() => getComputedStyle(document.querySelector('.v3-cs-row.active')).outlineStyle);
    expect(ring === 'solid', 'no visible focus ring on the active row');
    await page.keyboard.press('ArrowDown');
    expect((await page.evaluate(facts)).rows[18].active, 'ArrowDown went past the last row');
    for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowUp');
    f = await page.evaluate(facts);
    expect(f.rows[11].active && f.rows[11].id === target.id && f.activeDesc === f.rows[11].domId, `ArrowUp landed on ${f.rows.findIndex(r => r.active)}`);
    inView = await page.evaluate(() => { const l = document.querySelector('.v3-cs-list').getBoundingClientRect(); const a = document.querySelector('.v3-cs-row.active').getBoundingClientRect(); return a.top >= l.top - 1 && a.bottom <= l.bottom + 1; });
    expect(inView, 'the active row was not scrolled into view going up');
    expect(f.inputFocused, 'focus left the search box');
    await page.keyboard.press('Enter');
    await page.locator(PANEL).waitFor({ state: 'detached', timeout: 5000 });
    await page.waitForFunction((id) => new URL(location.href).searchParams.get('brand') === id, target.id, { timeout: 10000 });
    expect(new URL(page.url()).pathname === PAGE, `the page changed to ${new URL(page.url()).pathname}`);
    const shown = vp.phone ? '.v3-top-brand [data-testid="v3-brand-name"]' : '.v3-side-col [data-testid="v3-brand-name"]';
    await page.waitForFunction(([sel, n]) => document.querySelector(sel)?.textContent === n, [shown, target.name], { timeout: 10000 });
    if (vp.phone) await page.waitForFunction(() => !document.querySelector('#v3-drawer.open'), null, { timeout: 5000 });
  });

  await check(`${tag} after the switch the new client is pinned first`, async () => {
    await openPanel(page, vp);
    const f = await page.evaluate(facts);
    const now = ordered(CLIENTS, target.id);
    expect(f.rows.map(r => r.id).join() === now.map(c => c.id).join(), `order is ${f.rows.map(r => r.name).join(' | ')}`);
    expect(f.rows[0].selected === 'true' && f.rows[0].tick && f.rows.filter(r => r.selected === 'true').length === 1, 'the new client is not the one ticked row');
    if (!vp.phone) expect(f.triggerName === target.name && f.triggerMeta === [target.city, '19 clients'].filter(Boolean).join(' · '), `trigger reads "${f.triggerName}" / "${f.triggerMeta}"`);
  });

  await check(`${tag} a click picks a client, the page stays; "Add client" opens the add flow`, async () => {
    await page.locator(`${PANEL} [role="option"][data-client-id="${LONG.id}"]`).click();
    await page.locator(PANEL).waitFor({ state: 'detached', timeout: 5000 });
    await page.waitForFunction((id) => new URL(location.href).searchParams.get('brand') === id, LONG.id, { timeout: 10000 });
    expect(new URL(page.url()).pathname === PAGE, 'the page changed');
    if (!vp.phone) {
      // The trigger shows the long name whole: it wraps, it is never cut.
      const t = await page.locator(`${triggerSel(vp)} [data-testid="v3-brand-name"]`).evaluate(el => ({ text: el.textContent, fits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1, lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)), dots: getComputedStyle(el).textOverflow }));
      expect(t.text === LONG.name && t.fits && t.lines <= 3 && t.dots !== 'ellipsis', `trigger name ${JSON.stringify(t)}`);
    }
    await openPanel(page, vp);
    await page.locator(`${PANEL} .v3-cs-add`).click();
    await page.getByText('Add New Brand').waitFor({ state: 'visible', timeout: 5000 });
    expect(await page.locator(PANEL).count() === 0, 'the panel stayed open over the add flow');
    await page.locator('.add-brand-box button', { hasText: '×' }).first().click();
  });

  await check(`${tag} nothing was written`, async () => {
    expect(page.writes.length === 0, `writes attempted: ${page.writes.join(', ')}`);
  });
  await ctx.close();
}

async function fewClients(browser, vp) {
  const tag = `[${vp.width}x${vp.height}] 4 clients:`;
  const current = FEW_CLIENTS[2];
  const { ctx, page } = await open(browser, vp, FEW.email, `${PAGE}?brand=${current.id}`);
  await check(`${tag} no search box, the rest is there`, async () => {
    await openPanel(page, vp);
    const f = await page.evaluate(facts);
    expect(f.search === null && f.placeholder === null, 'a search box shows under 5 clients');
    expect(f.caption === 'Your clients · 4' && f.capRight === 'AI visibility', `caption "${f.caption}"`);
    const want = ordered(FEW_CLIENTS, current.id);
    expect(f.rows.map(r => r.id).join() === want.map(c => c.id).join(), `order is ${f.rows.map(r => r.name).join(' | ')}`);
    for (const [i, c] of want.entries()) expect(f.rows[i].score === expectedScore(c), `${c.name}: score "${f.rows[i].score}"`);
    expect(f.rows[0].selected === 'true' && f.rows[0].tick, 'current client not ticked');
    expect(f.addText === 'Add client' && f.panel.bottom <= f.vh + 0.5, 'footer missing or off screen');
    expect(f.listFocused, 'the list did not take focus');
    expect(f.dotted.length === 0 && f.cut.length === 0, `cut text: ${[...f.dotted, ...f.cut].join(', ')}`);
    if (SHOTS && vp.height === 720) await page.screenshot({ path: path.join(SHOTS, 'client-switcher-4-clients-1440x720.png') });
  });
  await check(`${tag} keyboard picks, the page stays, Escape gives focus back`, async () => {
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const want = ordered(FEW_CLIENTS, current.id);
    const f = await page.evaluate(facts);
    expect(f.rows[2].active && f.activeDesc === f.rows[2].domId, 'arrows did not move the active row');
    await page.keyboard.press('Enter');
    await page.waitForFunction((id) => new URL(location.href).searchParams.get('brand') === id, want[2].id, { timeout: 10000 });
    expect(new URL(page.url()).pathname === PAGE, 'the page changed');
    if (vp.phone) await page.waitForFunction(() => !document.querySelector('#v3-drawer.open'), null, { timeout: 5000 });
    await openPanel(page, vp);
    await page.keyboard.press('Escape');
    await page.locator(PANEL).waitFor({ state: 'detached', timeout: 5000 });
    expect(await page.evaluate((sel) => document.activeElement === document.querySelector(sel), triggerSel(vp)), 'focus did not return to the trigger');
    expect(page.writes.length === 0, `writes attempted: ${page.writes.join(', ')}`);
  });
  await ctx.close();
}

async function classic(browser) {
  const { ctx, page } = await open(browser, VIEWPORTS[0], MANY.email, '/dashboard', 'classic');
  await check('classic: untouched (no v3 switcher, still says "Add brand")', async () => {
    await page.waitForSelector('.lvx-shell', { timeout: 30000 });
    expect(await page.locator('[data-testid="v3-client-trigger"], [data-testid="v3-client-panel"], .v3-cs').count() === 0, 'the v3 switcher shows in classic');
    await page.getByRole('button', { name: /\+ Add brand/ }).waitFor({ timeout: 10000 });
  });
  await ctx.close();
}

(async () => {
  await seed(process.env.DATABASE_URL);
  const browser = await chromium.launch({ executablePath: CHROME });
  for (const vp of VIEWPORTS) {
    console.log(`client switcher @${vp.width}x${vp.height}`);
    await viewport(browser, vp);
  }
  console.log('4-client account');
  await fewClients(browser, VIEWPORTS[1]);
  await fewClients(browser, VIEWPORTS[3]);
  await classic(browser);
  await browser.close();
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length) { failures.forEach(f => console.log(' -', f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
