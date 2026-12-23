/**
 * Public marketing pages: polish pass checks.
 *
 * Needs a production build running (no database needed for these pages):
 *   npx next build && npx next start -p 3000
 *   NODE_PATH=$(npm root -g) node tests/e2e-public/public-polish.cjs
 *
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots),
 * ONLY (comma list of paths, to run a few pages).
 *
 * public-polish.baseline.json holds what main served before the pass
 * (capture-baseline.cjs). Against it, with JavaScript off (what a crawler
 * reads), every page must keep its title, meta description, canonical, H1,
 * structured data, body links and footer links (count, text and href).
 *
 * Then at 1440x900, 1024x900 and 390x844 every page must have:
 *  - no reference to the old dashboard picture, and a product picture that
 *    loads, has alt text and reserves its box (no layout shift);
 *  - no real first name, old greeting or em dash in a mock, its alt text or
 *    its caption;
 *  - stat values on one line, never broken inside a word, never overlapping;
 *  - feature grids with full rows (no empty cell) and line icons, not glyphs;
 *  - a footer whose links are all visible and whose columns are close in
 *    height at 1440, with the newsletter box, status line and legal links;
 *  - no horizontal overflow.
 * /contact keeps the same form fields as main (the form is never submitted
 * and the Turnstile and honeypot fields are only counted), and its left
 * column stays in view on desktop. Exits 1 on any failure.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { PAGES, snapshot } = require('./public-pages.cjs');
const { decode } = require('./html-entities.cjs');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find((p) => fs.existsSync(p));
const BASELINE = JSON.parse(fs.readFileSync(path.join(__dirname, 'public-polish.baseline.json'), 'utf8'));
const ROOT = path.join(__dirname, '..', '..');

const OLD_SHOT = 'dashboard-shot';
const NEW_SHOT = 'product-overview-shot.webp';
// The one structured data value that had to change: the home page named the
// old picture as the product image.
const LD_SWAPS = [['https://livesov.com/dashboard-shot.png', 'https://livesov.com/product-overview-shot.webp']];
// Words the old mock showed, and names of real people behind the product.
const BANNED_IN_MOCK = /\b(Nikhil|Nik|Rathod|Welcome back|Acme PM|Run all engines)\b|\u2014/;
// Tallest footer link column over the shortest, at 1440.
const FOOTER_RATIO = 1.5;
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 900 },
  { width: 390, height: 844 },
];
// Pages that show the Overview picture (ProductScreenshot or a plain image).
const WITH_OVERVIEW_SHOT = new Set([
  '/solutions/agencies', '/generative-engine-optimization-tool',
  '/uses/ai-overview-tracker', '/uses/ai-visibility-for-local-businesses', '/uses/ai-visibility-report-for-agencies',
  '/chatgpt-rank-tracker', '/claude-rank-tracker', '/gemini-rank-tracker', '/perplexity-rank-tracker',
  '/grok-rank-tracker', '/llm-rank-tracker',
  ...PAGES.filter((p) => p.endsWith('-alternative') && !['/accuranker-alternative', '/serpfox-alternative', '/se-ranking-alternative'].includes(p)),
]);

const failures = [];
let passes = 0;
const check = (ok, msg) => { if (ok) passes++; else { failures.push(msg); console.log('  FAIL', msg); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const linkKey = (l) => `${l.href} | ${l.text}`;
// Link text that changed letter case only (sentence case pass, see
// copy-polish.cjs). Main's text on the left, same words.
const LINK_TEXT_SWAPS = {
  '/partners': [['Apply to Partner Program', 'Apply to partner program'], ['Apply Now', 'Apply now']],
};
const swapText = (p) => (l) => {
  const hit = (LINK_TEXT_SWAPS[p] || []).find(([a]) => a === l.text);
  return hit ? { ...l, text: hit[1] } : l;
};

/* Source check: no public page, shared public component or public file
   names the old picture. */
function sourceCheck() {
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|css|mdx?|json)$/.test(e.name) && fs.readFileSync(p, 'utf8').includes(OLD_SHOT)) hits.push(path.relative(ROOT, p));
    }
  };
  for (const d of ['src/app', 'src/components', 'src/data', 'src/styles']) walk(path.join(ROOT, d));
  check(hits.length === 0, `old picture still named in source: ${hits.join(', ')}`);
  check(!fs.existsSync(path.join(ROOT, 'public', 'dashboard-shot.png')), 'public/dashboard-shot.png still exists');
  check(fs.existsSync(path.join(ROOT, 'public', NEW_SHOT)), `public/${NEW_SHOT} is missing`);
}

/* Crawler view against main. */
async function seoCheck(browser, pages) {
  const ctx = await browser.newContext({ viewport: VIEWPORTS[0], javaScriptEnabled: false });
  const page = await ctx.newPage();
  for (const p of pages) {
    const res = await page.goto(BASE + p, { waitUntil: 'domcontentloaded' });
    check(res && res.status() === 200, `${p} status ${res && res.status()}`);
    const now = await page.evaluate(snapshot);
    const was = BASELINE[p];
    if (!was) { check(false, `${p} has no baseline`); continue; }
    check(now.title === was.title, `${p} title changed: "${now.title}"`);
    check(now.description === was.description, `${p} meta description changed`);
    check(now.canonical === was.canonical, `${p} canonical changed: ${now.canonical}`);
    check(same(now.h1, was.h1), `${p} H1 changed: ${JSON.stringify(now.h1)}`);
    // Main's copy held literal HTML entities (corrected since, see
    // entities.cjs), so both sides are compared with them decoded.
    const ld = (list) => list.map((s) => JSON.parse(s, (k, v) => (typeof v === 'string' ? decode(v) : v)));
    const wasLd = was.jsonLd.map((s) => LD_SWAPS.reduce((t, [a, b]) => t.split(a).join(b), s));
    check(same(ld(now.jsonLd), ld(wasLd)), `${p} structured data changed`);
    check(same(now.body.map(linkKey), was.body.map(swapText(p)).map(linkKey).map(decode)), `${p} body links changed (${was.body.length} on main, ${now.body.length} now)`);
    // Footer: same links as main, by count and by href + text. Order may differ.
    check(now.footer.length === was.footer.length, `${p} footer has ${now.footer.length} links, main has ${was.footer.length}`);
    const a = now.footer.map(linkKey).sort();
    const b = was.footer.map(linkKey).sort();
    const lost = b.filter((k) => !a.includes(k));
    const added = a.filter((k) => !b.includes(k));
    check(lost.length === 0 && added.length === 0, `${p} footer links differ: lost [${lost.join('; ')}] added [${added.join('; ')}]`);
    if (p === '/contact') check(same(now.form, was.form), '/contact form fields changed');
  }
  const gone = await ctx.request.get(`${BASE}/dashboard-shot.png`, { maxRedirects: 0 });
  check(gone.status() === 404, `/dashboard-shot.png returned ${gone.status()}, expected 404`);
  await ctx.close();
}

/* Runs in the page: everything the layout checks need. */
function measure({ OLD_SHOT, NEW_SHOT }) {
  const doc = document.documentElement;
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0; };
  const text = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
  // Lines a text node group takes: distinct tops of its client rects.
  const lines = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
  };
  const rowsOf = (items) => {
    const byTop = new Map();
    for (const el of items) {
      const r = el.getBoundingClientRect();
      const top = Math.round(r.top + window.scrollY);
      byTop.set(top, (byTop.get(top) || []).concat(r));
    }
    return [...byTop.values()];
  };

  const imgs = [...document.querySelectorAll('img')];
  const shots = imgs.filter((i) => (i.currentSrc + ' ' + i.getAttribute('src') + ' ' + (i.getAttribute('srcset') || '')).includes(encodeURIComponent('/' + NEW_SHOT)) || (i.getAttribute('src') || '').includes(NEW_SHOT));
  const mocks = [...document.querySelectorAll('figure, .ls-figure, .lh-preview, [data-testid="home-preview"]')];

  const footer = document.querySelector('footer');
  const cols = footer ? [...footer.querySelectorAll('.ls-ft-cols > .ls-ft-col')] : [];
  return {
    overflow: Math.max(doc.scrollWidth, document.body.scrollWidth) - doc.clientWidth,
    oldShot: doc.outerHTML.includes(OLD_SHOT),
    shots: shots.map((i) => {
      const r = i.getBoundingClientRect();
      return {
        alt: i.getAttribute('alt') || '', w: +i.getAttribute('width'), h: +i.getAttribute('height'),
        loaded: i.complete && i.naturalWidth > 0, ratio: r.height ? r.width / r.height : 0,
        natural: i.naturalHeight ? i.naturalWidth / i.naturalHeight : 0,
        caption: i.closest('figure') ? text(i.closest('figure').querySelector('figcaption') || document.createElement('i')) : null,
      };
    }),
    mockText: mocks.map((m) => [text(m), m.getAttribute('aria-label') || '', ...[...m.querySelectorAll('img')].map((i) => i.getAttribute('alt') || '')].join(' ')),
    stats: [...document.querySelectorAll('.ls-s-stats')].map((strip) => {
      const box = strip.getBoundingClientRect();
      return [...strip.querySelectorAll('.ls-s-stat')].map((s) => {
        const v = s.querySelector('.v');
        const r = s.getBoundingClientRect();
        const vr = v.getBoundingClientRect();
        // The value's own ink width, measured as text.
        const range = document.createRange();
        range.selectNodeContents(v);
        const ink = range.getBoundingClientRect();
        return {
          value: text(v), lines: lines(v), left: r.left, right: r.right, top: Math.round(r.top),
          fits: ink.right <= r.right + 1 && vr.right <= box.right + 1,
        };
      });
    }),
    grids: [...document.querySelectorAll('.ls-s-feats')].map((g) => {
      const cells = [...g.querySelectorAll(':scope > .ls-s-feat')];
      return {
        count: cells.length,
        width: g.clientWidth,
        rows: rowsOf(cells).map((row) => ({ n: row.length, filled: row.reduce((a, r) => a + r.width, 0) })),
        // Icon boxes that hold a glyph, an emoji or a word instead of a
        // line icon. A step number (1, 12, a circled digit) is text on purpose.
        glyphs: cells.map((c) => c.querySelector('.ls-s-feat-ic')).filter((ic) => ic && !ic.querySelector('svg') && !/^[\d\u2460-\u2473]{1,2}$/.test(text(ic))).map(text),
        // An icon wider than its box spills over the card title.
        spill: cells.map((c) => c.querySelector('.ls-s-feat-ic')).filter((ic) => ic && ic.scrollWidth > ic.clientWidth + 1).length,
        icons: cells.filter((c) => c.querySelector('.ls-s-feat-ic svg.lucide')).length,
      };
    }),
    footer: footer ? {
      hidden: [...footer.querySelectorAll('a[href]')].filter((a) => !visible(a)).map((a) => a.getAttribute('href')),
      // Height of each column's own content (top of the column to the bottom
      // of its last link). The grid stretches the boxes to one height, so the
      // box height would always look balanced.
      colHeights: cols.map((c) => {
        const links = [...c.querySelectorAll('a[href]')];
        return Math.round(Math.max(...links.map((a) => a.getBoundingClientRect().bottom)) - c.getBoundingClientRect().top);
      }),
      colTops: cols.map((c) => Math.round(c.getBoundingClientRect().top + window.scrollY)),
      newsletter: !!footer.querySelector('.ls-ft-news form input[type="email"]'),
      status: text(footer.querySelector('.ls-ft-status') || document.createElement('i')),
      legal: [...footer.querySelectorAll('.ls-ft-legal a')].map((a) => a.getAttribute('href')),
      // Empty space left of the link columns (the old layout had a tall
      // brand column that ended far above the columns' bottom).
      colsLeftGap: cols.length ? Math.round(cols[0].getBoundingClientRect().left - footer.querySelector('.ls-wrap').getBoundingClientRect().left - parseFloat(getComputedStyle(footer.querySelector('.ls-wrap')).paddingLeft)) : 0,
    } : null,
  };
}

async function layoutCheck(browser, pages) {
  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport: vp });
    const page = await ctx.newPage();
    const at = `@${vp.width}`;
    for (const p of pages) {
      await page.goto(BASE + p, { waitUntil: 'load' });
      // Lazy images load when scrolled to; walk the page once.
      await page.evaluate(async () => {
        for (let y = 0; y < document.documentElement.scrollHeight; y += 700) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 25)); }
        window.scrollTo(0, 0);
        await Promise.all([...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => { i.onload = i.onerror = r; setTimeout(r, 4000); })));
      });
      const d = await page.evaluate(measure, { OLD_SHOT, NEW_SHOT });
      const id = `${p} ${at}`;

      check(d.overflow <= 0, `${id} overflows sideways by ${d.overflow}px`);
      check(!d.oldShot, `${id} still references the old dashboard picture`);

      if (WITH_OVERVIEW_SHOT.has(p)) check(d.shots.length === 1, `${id} has ${d.shots.length} Overview pictures, expected 1`);
      for (const s of d.shots) {
        check(s.loaded, `${id} product picture did not load`);
        check(s.alt.trim().length >= 10, `${id} product picture alt is too short: "${s.alt}"`);
        check(s.w > 0 && s.h > 0, `${id} product picture has no width/height (layout shift)`);
        check(Math.abs(s.ratio - s.w / s.h) < 0.02 && Math.abs(s.natural - s.w / s.h) < 0.02, `${id} product picture box ${s.ratio.toFixed(3)} does not match its reserved ${(s.w / s.h).toFixed(3)}`);
        if (s.caption !== null) check(/Example data\.$/.test(s.caption), `${id} caption does not say the numbers are examples: "${s.caption}"`);
      }
      for (const t of d.mockText) check(!BANNED_IN_MOCK.test(t), `${id} mock holds a real name, old mock text or an em dash: "${t.slice(0, 90)}"`);

      d.stats.forEach((strip, si) => {
        for (const s of strip) {
          check(s.lines === 1, `${id} stat "${s.value}" breaks over ${s.lines} lines`);
          check(s.fits, `${id} stat "${s.value}" overflows its column`);
        }
        const sorted = [...strip].sort((a, b) => a.top - b.top || a.left - b.left);
        for (let i = 1; i < sorted.length; i++) {
          if (sorted[i].top === sorted[i - 1].top) check(sorted[i].left >= sorted[i - 1].right - 1, `${id} stats ${si}: "${sorted[i - 1].value}" overlaps "${sorted[i].value}"`);
        }
      });

      d.grids.forEach((g, gi) => {
        for (const row of g.rows) check(row.filled >= g.width - 3, `${id} feature grid ${gi} (${g.count} cards) has an empty cell: a row of ${row.n} fills ${Math.round(row.filled)} of ${g.width}px`);
        check(g.glyphs.length === 0, `${id} feature grid ${gi} still draws glyph icons: ${g.glyphs.join(' ')}`);
        check(g.spill === 0, `${id} feature grid ${gi} has ${g.spill} icons wider than their box`);
      });

      if (p === '/solutions/agencies') {
        const g = d.grids[0];
        const want = vp.width >= 1024 ? [3, 3] : [1, 1, 1, 1, 1, 1];
        check(!!g && g.count === 6 && same(g.rows.map((r) => r.n), want), `${id} benefits grid rows are ${g && JSON.stringify(g.rows.map((r) => r.n))}, expected ${JSON.stringify(want)}`);
        check(!!g && g.icons === 6, `${id} benefits grid has ${g && g.icons} line icons, expected 6`);
        check(d.stats[0] && d.stats[0].some((s) => s.value === 'Unlimited'), `${id} stat strip lost "Unlimited"`);
      }

      const f = d.footer;
      check(!!f, `${id} has no footer`);
      if (f) {
        check(f.hidden.length === 0, `${id} footer hides links: ${f.hidden.join(', ')}`);
        check(f.newsletter, `${id} footer lost the newsletter box`);
        check(f.status === 'All engines operational', `${id} footer status line is "${f.status}"`);
        check(same(f.legal, ['/privacy', '/terms', '/cookies']), `${id} footer legal links are ${JSON.stringify(f.legal)}`);
        if (vp.width === 1440) {
          const ratio = Math.max(...f.colHeights) / Math.min(...f.colHeights);
          check(f.colHeights.length === 4 && ratio <= FOOTER_RATIO, `${id} footer column heights ${JSON.stringify(f.colHeights)} (ratio ${ratio.toFixed(2)}, limit ${FOOTER_RATIO})`);
          check(new Set(f.colTops).size === 1, `${id} footer columns are not on one row: ${JSON.stringify(f.colTops)}`);
          check(f.colsLeftGap <= 1, `${id} footer leaves ${f.colsLeftGap}px empty left of the link columns`);
        }
      }

      if (SHOTS && ['/solutions/agencies', '/contact', '/uses/ai-visibility-for-local-businesses'].includes(p)) {
        await page.screenshot({ path: path.join(SHOTS, `${p.replace(/\W+/g, '_')}-${vp.width}.png`), fullPage: true });
      }
    }
    await ctx.close();
  }
}

/* 2 x 3 between the phone and desktop layouts. */
async function midGridCheck(browser) {
  const ctx = await browser.newContext({ viewport: { width: 768, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(BASE + '/solutions/agencies', { waitUntil: 'load' });
  const d = await page.evaluate(measure, { OLD_SHOT, NEW_SHOT });
  check(same(d.grids[0].rows.map((r) => r.n), [2, 2, 2]), `/solutions/agencies @768 benefits grid rows are ${JSON.stringify(d.grids[0].rows.map((r) => r.n))}, expected [2,2,2]`);
  check(d.overflow <= 0, `/solutions/agencies @768 overflows sideways by ${d.overflow}px`);
  await ctx.close();
}

/* /contact: left column stays under the header on desktop while the form
   scrolls. The form is only read, never filled in or submitted. */
async function contactCheck(browser) {
  for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
    // A short window, so the page has room to scroll past the columns.
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: 560 } });
    const page = await ctx.newPage();
    await page.goto(BASE + '/contact', { waitUntil: 'load' });
    const read = () => page.evaluate(() => {
      const aside = document.querySelector('.ls-contact-aside');
      const form = document.querySelector('#contact-form');
      const nav = document.querySelector('.ls-nav');
      return {
        position: getComputedStyle(aside).position,
        asideTop: aside.getBoundingClientRect().top, asideBottom: aside.getBoundingClientRect().bottom,
        formTop: form.getBoundingClientRect().top, formBottom: form.getBoundingClientRect().bottom,
        navBottom: nav.getBoundingClientRect().bottom,
        sideBySide: Math.abs(aside.getBoundingClientRect().top + window.scrollY - (form.getBoundingClientRect().top + window.scrollY)) < 40,
        cards: [...aside.querySelectorAll('a.ls-linkcard')].length,
      };
    });
    const before = await read();
    check(before.cards === 3, `/contact @${vp.width} left column has ${before.cards} link cards, expected 3`);
    if (vp.width >= 1024) {
      check(before.sideBySide && before.position === 'sticky', `/contact @${vp.width} left column is not sticky beside the form (${before.position})`);
      // Make the form taller the way the live page is (security check plus
      // field errors), then scroll: the left column must stay in view.
      await page.evaluate(() => { document.querySelector('#contact-form').style.minHeight = '1300px'; window.scrollTo(0, 420); });
      const after = await read();
      check(after.formTop < 0, `/contact @${vp.width} did not scroll (form top ${Math.round(after.formTop)})`);
      check(after.asideTop >= after.navBottom && after.asideTop < after.navBottom + 60, `/contact @${vp.width} left column is not held under the header (top ${Math.round(after.asideTop)}, header ends ${Math.round(after.navBottom)})`);
    } else {
      check(before.position !== 'sticky' && !before.sideBySide, `/contact @${vp.width} left column should stack and scroll`);
    }
    await ctx.close();
  }
}

/* /blog belongs to other work and is not compared with main here, but it
   uses the shared footer: same links as every other page, the rebalanced
   columns, and exactly one newsletter form on the whole page. */
async function blogFooterCheck(browser) {
  const want = BASELINE['/'].footer.map(linkKey).sort();
  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport: vp });
    const page = await ctx.newPage();
    const res = await page.goto(BASE + '/blog', { waitUntil: 'load' });
    const id = `/blog @${vp.width}`;
    check(res && res.status() === 200, `${id} status ${res && res.status()}`);
    const d = await page.evaluate(measure, { OLD_SHOT, NEW_SHOT });
    const extra = await page.evaluate(() => ({
      links: [...document.querySelectorAll('footer a[href]')].map((a) => ({ href: a.getAttribute('href'), text: (a.textContent || '').replace(/\s+/g, ' ').trim() || a.getAttribute('aria-label') || '' })),
      newsletterForms: [...document.querySelectorAll('form')].filter((f) => f.querySelector('input[type="email"]')).length,
    }));
    // The email link is written in by script, so compare everything else.
    const got = extra.links.filter((l) => !l.href.startsWith('mailto:')).map(linkKey).sort();
    check(same(got, want.filter((k) => !k.startsWith('mailto:'))), `${id} footer links differ from the shared footer`);
    check(extra.newsletterForms === 1, `${id} has ${extra.newsletterForms} newsletter forms, expected exactly 1`);
    check(d.overflow <= 0, `${id} overflows sideways by ${d.overflow}px`);
    check(d.footer.hidden.length === 0 && d.footer.newsletter, `${id} footer hides links or lost the newsletter box`);
    if (vp.width === 1440) {
      const h = d.footer.colHeights;
      check(h.length === 4 && Math.max(...h) / Math.min(...h) <= FOOTER_RATIO, `${id} footer column heights ${JSON.stringify(h)}`);
    }
    await ctx.close();
  }
}

async function main() {
  const pages = ONLY.length ? PAGES.filter((p) => ONLY.includes(p)) : PAGES;
  sourceCheck();
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  try {
    await seoCheck(browser, pages);
    await layoutCheck(browser, pages);
    if (pages.includes('/solutions/agencies')) await midGridCheck(browser);
    if (pages.includes('/contact')) await contactCheck(browser);
    if (!ONLY.length) await blogFooterCheck(browser);
  } finally {
    await browser.close();
  }
  console.log(`\n${passes} passed, ${failures.length} failed (${pages.length} pages)`);
  if (failures.length) { for (const f of failures) console.log(' -', f); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
