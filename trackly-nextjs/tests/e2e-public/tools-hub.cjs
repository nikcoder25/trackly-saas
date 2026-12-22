/**
 * Public /tools hub end-to-end check.
 *
 * Needs a production build running (no database needed for /tools):
 *   npx next build && npx next start -p 3000
 *   NODE_PATH=$(npm root -g) node tests/e2e-public/tools-hub.cjs
 *
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots).
 *
 * At 1440x900, 1024x900 and 390x844 it asserts: 10 tool card links, each
 * resolving 200; the 3 group headings; exactly one access tag per card, from
 * the allowed set; jump links to the 3 groups; no horizontal overflow; no
 * row holding a lone card; title, H1 and canonical unchanged from main; one
 * BreadcrumbList and one ItemList of the 10 tools. Exits 1 on any failure.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find((p) => fs.existsSync(p));

// Values on main before the hub redesign: these must not change.
const MAIN = {
  title: 'Free GEO & AI Visibility Tools | Livesov',
  h1: 'Free GEO & AI visibility tools.',
  canonical: 'https://livesov.com/tools',
  description: 'Free GEO tools: llms.txt generator, GEO audit tool, AI crawler checker, share of voice calculator, and more. Most need no signup.',
};
const TOOLS = [
  'chatgpt-mention-checker', 'competitor-finder', 'citation-finder', 'share-of-voice-calculator',
  'ai-readiness-audit', 'geo-score-checker', 'ai-crawler-checker', 'llms-txt-generator',
  'prompt-generator', 'nap-verification',
];
const GROUPS = ['Check your brand', 'Check your site', 'Plan and fix'];
const TAGS = new Set(['No signup', 'Free, 1 check a day', 'Free with email', 'Needs account']);
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 900 },
  { width: 390, height: 844 },
];

const failures = [];
let passes = 0;
const check = (ok, msg) => { if (ok) passes++; else { failures.push(msg); console.log('  FAIL', msg); } };

async function main() {
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  try {
    // Every card target answers 200 locally.
    const ctx0 = await browser.newContext();
    for (const slug of TOOLS) {
      const res = await ctx0.request.get(`${BASE}/tools/${slug}`, { maxRedirects: 0 });
      check(res.status() === 200, `/tools/${slug} returned ${res.status()}`);
    }
    await ctx0.close();

    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: vp });
      const page = await ctx.newPage();
      const res = await page.goto(`${BASE}/tools`, { waitUntil: 'load' });
      await page.waitForSelector('a[data-tool-card]', { timeout: 15000 }).catch(() => {});
      const at = `@${vp.width}`;
      check(res && res.status() === 200, `/tools status ${res && res.status()} ${at}`);

      const data = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('main a[data-tool-card], a[data-tool-card]')];
        const lds = [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => {
          try { return JSON.parse(s.textContent || ''); } catch { return null; }
        });
        // Rows: group the cards of each grid (and the featured card) by top.
        const rows = [];
        document.querySelectorAll('.ls-th-group').forEach((g) => {
          const byTop = new Map();
          g.querySelectorAll('a[data-tool-card]').forEach((c) => {
            const top = Math.round(c.getBoundingClientRect().top + window.scrollY);
            byTop.set(top, (byTop.get(top) || []).concat(c));
          });
          for (const [, list] of byTop) {
            rows.push({
              group: g.id,
              count: list.length,
              featured: list.some((c) => c.classList.contains('ls-th-feat')),
              gridCols: getComputedStyle(list[0].parentElement).gridTemplateColumns.split(' ').length,
            });
          }
        });
        return {
          title: document.title,
          h1: (document.querySelector('h1')?.textContent || '').replace(/\s+/g, ' ').trim(),
          canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '',
          description: document.querySelector('meta[name="description"]')?.getAttribute('content') || '',
          h1Count: document.querySelectorAll('h1').length,
          groups: [...document.querySelectorAll('.ls-th-group h2')].map((h) => h.textContent.trim()),
          jump: [...document.querySelectorAll('.ls-th-jump a')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent.trim() })),
          cards: cards.map((c) => ({
            href: c.getAttribute('href'),
            tags: [...c.querySelectorAll('[data-access-tag]')].map((t) => t.textContent.trim()),
            nestedLinks: c.querySelectorAll('a, button').length,
            text: c.textContent,
          })),
          featured: document.querySelectorAll('.ls-th-feat').length,
          featuredText: document.querySelector('.ls-th-feat')?.textContent || '',
          lds,
          rows,
          vw: document.documentElement.clientWidth,
          sw: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
          pageText: document.body.innerText,
        };
      });

      check(data.title === MAIN.title, `title changed ${at}: ${data.title}`);
      check(data.h1 === MAIN.h1 && data.h1Count === 1, `H1 changed ${at}: ${data.h1} (${data.h1Count})`);
      check(data.canonical === MAIN.canonical, `canonical changed ${at}: ${data.canonical}`);
      check(data.description === MAIN.description, `meta description changed ${at}`);
      check(JSON.stringify(data.groups) === JSON.stringify(GROUPS), `group headings ${at}: ${data.groups.join(' | ')}`);
      check(data.jump.length === 3 && data.jump.every((j, i) => j.text === GROUPS[i] && /^#/.test(j.href)), `jump links ${at}`);

      const hrefs = data.cards.map((c) => c.href);
      check(data.cards.length === 10, `expected 10 tool cards ${at}, got ${data.cards.length}`);
      check(new Set(hrefs).size === 10 && TOOLS.every((t) => hrefs.includes(`/tools/${t}`)), `tool links ${at}: ${hrefs.join(',')}`);
      for (const c of data.cards) {
        check(c.tags.length === 1 && TAGS.has(c.tags[0]), `${c.href} needs exactly one allowed access tag ${at}: ${c.tags.join('|')}`);
        check(c.nestedLinks === 0, `${c.href} has a link or button inside the card link ${at}`);
        // The tag words must not repeat as a bullet.
        const bullets = c.text.replace(c.tags[0] || '', '');
        check(!/no signup/i.test(bullets), `${c.href} repeats "No signup" ${at}`);
      }
      check(data.featured === 1, `expected one Start here card ${at}`);
      check(/Start here/.test(data.featuredText) && /1 query per day per IP/.test(data.featuredText), `featured card must state its limit ${at}`);
      check(data.cards[0] && data.cards[0].href === '/tools/chatgpt-mention-checker', `featured card is not the ChatGPT Mention Checker ${at}`);

      for (const n of ['13 AI crawlers', '50+ AI-readiness checkpoints', '1 query per day per IP', '50+ brand monitoring prompts', 'top 10 brands']) {
        check(data.pageText.includes(n), `copy lost "${n}" ${at}`);
      }
      check(!/\u2014/.test(data.pageText.split('See what AI says')[0]), `em dash in hub copy ${at}`);

      const crumbs = data.lds.filter((l) => l && l['@type'] === 'BreadcrumbList');
      const lists = data.lds.filter((l) => l && l['@type'] === 'ItemList');
      check(crumbs.length === 1, `BreadcrumbList missing ${at}`);
      check(lists.length === 1 && lists[0].itemListElement.length === 10, `ItemList of 10 tools missing ${at}`);

      check(data.sw <= data.vw, `horizontal overflow ${at}: ${data.sw} > ${data.vw}`);

      for (const r of data.rows) {
        if (r.featured) continue;
        check(!(r.count === 1 && r.gridCols > 1), `lone card in a ${r.gridCols}-column row in #${r.group} ${at}`);
        check(r.count === r.gridCols, `row in #${r.group} has ${r.count} of ${r.gridCols} cards ${at}`);
      }

      // Visible focus ring on a card.
      await page.keyboard.press('Tab');
      const ring = await page.evaluate(async () => {
        const card = document.querySelector('a[data-tool-card]');
        card.focus({ focusVisible: true });
        const cs = getComputedStyle(card);
        return { focused: document.activeElement === card, style: cs.outlineStyle, width: parseFloat(cs.outlineWidth) };
      });
      check(ring.focused && ring.style !== 'none' && ring.width >= 2, `card focus ring not visible ${at}: ${JSON.stringify(ring)}`);

      // Jump link lands on its group.
      await page.click('.ls-th-jump a[href="#check-your-site"]');
      await page.waitForTimeout(400);
      const inView = await page.evaluate(() => {
        const r = document.getElementById('check-your-site').getBoundingClientRect();
        return r.top >= -2 && r.top < window.innerHeight;
      });
      check(inView, `jump link did not reach #check-your-site ${at}`);

      if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(SHOTS, `tools-${vp.width}.png`), fullPage: true });
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`\n/tools hub: ${passes} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
