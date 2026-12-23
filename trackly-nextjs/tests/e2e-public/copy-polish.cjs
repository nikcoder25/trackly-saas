/**
 * Public pages: em dashes, list markers and letter case.
 *
 * Three small fixes from a sweep of the live site, proven on a production
 * build at 1440x900 and 390x844:
 *
 *  1. No em dash (U+2014) on any sitemap page: visible text, text a closed
 *     FAQ holds, title, meta tags, alt and title attributes, structured data.
 *     Left out: /privacy, /terms, /cookies.
 *     The four integration pages that held them are compared with
 *     copy-polish.baseline.json (what main served): same title, meta
 *     description, canonical and H1, the same words in the same order, and
 *     structured data equal to main's string for string, except the strings
 *     that held an em dash, which keep their words.
 *  2. Lists in long-form copy show their marker. Every list in a prose
 *     container, on every page: a bullet or a number, in the accent colour,
 *     indented, items spaced, nothing hanging outside the page. On a few
 *     pages the marker is measured: the strip beside the first item is
 *     photographed with the marker and with the marker made transparent, and
 *     the two pictures must differ. The count of paragraphs and list items is
 *     the same as on main, so no paragraph became a list.
 *  3. /partners and the 404 page use sentence case in headings and buttons.
 *     Against main the text of /partners is the same letters, case aside.
 *
 * Nothing is submitted, no form is filled, no scan is run.
 *
 *   npx next build && npx next start -p 3000
 *   NODE_PATH=$(npm root -g) node tests/e2e-public/copy-polish.cjs
 *
 * CAPTURE=1 writes the baseline instead (run it against a build of main).
 * Env: BASE (default http://localhost:3000), ONLY (comma list of paths).
 * Exits 1 on any failure.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { snapshot } = require('./public-pages.cjs');

const BASE = process.env.BASE || 'http://localhost:3000';
const CAPTURE = process.env.CAPTURE === '1';
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find((p) => fs.existsSync(p));
const BASELINE_FILE = path.join(__dirname, 'copy-polish.baseline.json');

const LEGAL = ['/privacy', '/terms', '/cookies'];
const DASH_PAGES = ['/integrations/wordpress', '/integrations/slack', '/integrations/zapier', '/integrations/api'];
const CASE_PAGE = '/partners';
const MISSING_PAGE = '/this-page-does-not-exist';
// One page per prose container, where the painted marker is measured.
const MEASURED = [
  '/serpfox-alternative',          // LongForm, numbered steps
  '/integrations/wordpress',       // LongForm, bullets and numbers
  '/geo-optimization',             // LongForm on a band
  '/profound-alternative',         // methodology list inside a disclosure
  '/tools/llms-txt-generator',     // tool article and its takeaways box
  '/blog/how-livesov-measures-llm-visibility', // blog post body
];
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const ACCENT = 'rgb(79, 70, 229)';
const EM_DASH = /\u2014/g;

// /partners: headings and buttons, in page order. Main's text on the left.
const PARTNERS_CASE = [
  ['Apply to Partner Program', 'Apply to partner program'],
  ['Partner Benefits', 'Partner benefits'],
  ['Recurring Revenue', 'Recurring revenue'],
  ['Client-Ready Reports', 'Client-ready reports'],
  ['Priority Support', 'Priority support'],
  ['How It Works', 'How it works'],
  ['Get Approved', 'Get approved'],
  ['Start Earning', 'Start earning'],
  ["Who It's For", "Who it's for"],
  ['Partner Tiers', 'Partner tiers'],
  ['Ready to Partner?', 'Ready to partner?'],
  ['Apply Now', 'Apply now'],
  ['Frequently Asked Questions', 'Frequently asked questions'],
];
const MISSING_CASE = [['Go Home', 'Go home'], ['Start Tracking', 'Start tracking']];
// Words that keep their capital in a sentence case heading.
const PROPER = /^(Livesov|AI|SEO|PDF|PDFs|API|FAQ|ChatGPT|Claude|Gemini|Perplexity|Grok|Google|I)$/;

let passed = 0;
const failures = [];
function check(ok, msg) { if (ok) passed += 1; else { failures.push(msg); console.log('  FAIL', msg); } }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const count = (s) => ((s || '').match(EM_DASH) || []).length;
// The words of a text, with punctuation and case put aside.
const words = (s) => (s || '').toLowerCase().replace(/[\u2014\u2013\-:,.;()]+/g, ' ').replace(/\s+/g, ' ').trim();

function strings(v, at = '$', out = []) {
  if (typeof v === 'string') out.push([at, v]);
  else if (Array.isArray(v)) v.forEach((x, i) => strings(x, `${at}[${i}]`, out));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) strings(v[k], `${at}.${k}`, out);
  return out;
}

async function sitemapPaths(request) {
  const res = await request.get(`${BASE}/sitemap.xml`);
  if (res.status() !== 200) throw new Error(`sitemap.xml returned ${res.status()}`);
  const xml = await res.text();
  const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname.replace(/\/$/, '') || '/');
  return [...new Set(paths)].filter((p) => !LEGAL.includes(p)).filter((p) => !ONLY.length || ONLY.includes(p));
}

/* Runs in the page: everything a reader or a crawler can be handed. */
function copyOf() {
  const main = document.querySelector('main') || document.body;
  const attrs = [...document.querySelectorAll('[alt], [title], [aria-label], [placeholder]')]
    .map((el) => ['alt', 'title', 'aria-label', 'placeholder'].map((a) => el.getAttribute(a) || '').join(' ')).join(' ');
  return {
    all: document.body.textContent || '',
    main: (main.textContent || '').replace(/\s+/g, ' ').trim(),
    meta: [...document.querySelectorAll('meta[content]')].map((m) => m.getAttribute('content')).join(' \n '),
    attrs,
    counts: { p: main.querySelectorAll('p').length, ul: main.querySelectorAll('ul').length, ol: main.querySelectorAll('ol').length, li: main.querySelectorAll('li').length },
  };
}

/* Runs in the page: every list that sits in long-form copy. A list with its
   own class (other than the blog's) or an inline list-style is a designed
   list, not prose. The blog's contents box is one: many posts number their
   own headings, so it carries no second number. */
function proseLists() {
  const PROSE = '.ls-s-prose, .ls-seo-prose, .tool-article-prose, .ls-takeaways, .ls-tpl-method, .blog-post-body';
  const BLOG = ['blog-ul', 'blog-ol'];
  document.querySelectorAll('details').forEach((d) => { d.open = true; });
  const out = [];
  [...document.querySelectorAll(PROSE)].forEach((box) => {
    box.querySelectorAll('ul, ol').forEach((list) => {
      if (list.closest(PROSE) !== box) return;
      if (list.className && !BLOG.includes(list.className)) return;
      if (list.style.listStyle || list.style.listStyleType) return;
      const items = [...list.children].filter((c) => c.tagName === 'LI');
      if (!items.length) return;
      const first = items[0];
      const range = document.createRange();
      range.selectNodeContents(first);
      const textLeft = Math.min(...[...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.left));
      const rects = items.map((li) => li.getBoundingClientRect());
      const gaps = rects.slice(1).map((r, i) => r.top - rects[i].bottom);
      const lr = list.getBoundingClientRect();
      const heading = (() => { let e = list.previousElementSibling; while (e && !/^H[2-4]$/.test(e.tagName)) e = e.previousElementSibling; return e ? e.textContent.trim() : ''; })();
      out.push({
        tag: list.tagName.toLowerCase(),
        box: box.className.split(' ').find((c) => PROSE.includes(`.${c}`)) || box.className,
        heading,
        items: items.length,
        type: getComputedStyle(first).listStyleType,
        position: getComputedStyle(first).listStylePosition,
        display: getComputedStyle(first).display,
        markerColor: getComputedStyle(first, '::marker').color,
        indent: Math.round(textLeft - lr.left),
        listLeft: Math.round(lr.left),
        minGap: gaps.length ? Math.round(Math.min(...gaps)) : null,
        ordered: rects.every((r, i) => i === 0 || r.top > rects[i - 1].top),
        rightOver: Math.round(Math.max(...rects.map((r) => r.right)) - document.documentElement.clientWidth),
        visible: lr.width > 0 && lr.height > 0,
      });
    });
  });
  return out;
}

/* The strip beside the first item of the nth prose list, where the marker is
   painted. Returns null when the list is not on screen. */
function markerStrip(n) {
  const PROSE = '.ls-s-prose, .ls-seo-prose, .tool-article-prose, .ls-takeaways, .ls-tpl-method, .blog-post-body';
  const BLOG = ['blog-ul', 'blog-ol'];
  const lists = [];
  [...document.querySelectorAll(PROSE)].forEach((box) => {
    box.querySelectorAll('ul, ol').forEach((list) => {
      if (list.closest(PROSE) !== box) return;
      if (list.className && !BLOG.includes(list.className)) return;
      if (list.style.listStyle || list.style.listStyleType) return;
      if ([...list.children].some((c) => c.tagName === 'LI')) lists.push(list);
    });
  });
  const list = lists[n];
  if (!list) return null;
  const li = [...list.children].find((c) => c.tagName === 'LI');
  li.scrollIntoView({ block: 'center' });
  const lr = list.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(li);
  const first = [...range.getClientRects()].filter((r) => r.width > 0)[0];
  if (!first) return null;
  const x = Math.max(0, Math.floor(lr.left));
  const width = Math.floor(first.left - 1 - x);
  if (width < 4) return null;
  return { x, y: Math.floor(first.top) - 2, width, height: Math.ceil(first.height) + 4 };
}

async function open(page, p, expect = 200) {
  const res = await page.goto(BASE + p, { waitUntil: 'domcontentloaded' });
  const status = res ? res.status() : 0;
  if (status !== expect) throw new Error(`${p} returned ${status}`);
}

async function crawlerView(page, p, expect = 200) {
  await open(page, p, expect);
  const snap = await page.evaluate(snapshot);
  const copy = await page.evaluate(copyOf);
  return { title: snap.title, description: snap.description, canonical: snap.canonical, h1: snap.h1, jsonLd: snap.jsonLd, ...copy };
}

async function main() {
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  // JavaScript off: what a crawler reads.
  const crawler = await browser.newContext({ viewport: VIEWPORTS[0], javaScriptEnabled: false });
  const cpage = await crawler.newPage();

  if (CAPTURE) {
    const out = {};
    for (const p of [...DASH_PAGES, CASE_PAGE, ...MEASURED.filter((m) => !DASH_PAGES.includes(m))]) {
      const v = await crawlerView(cpage, p);
      // The measured pages only need their paragraph and list counts.
      out[p] = [...DASH_PAGES, CASE_PAGE].includes(p)
        ? { title: v.title, description: v.description, canonical: v.canonical, h1: v.h1, jsonLd: v.jsonLd, main: v.main, counts: v.counts }
        : { counts: v.counts };
      console.log('captured', p);
    }
    fs.writeFileSync(BASELINE_FILE, JSON.stringify(out, null, 1) + '\n');
    console.log('wrote', BASELINE_FILE);
    await browser.close();
    return;
  }

  const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  const pages = await sitemapPaths(crawler.request);

  /* ── 1. Em dashes ── */
  console.log(`1. no em dash on ${pages.length} sitemap pages (legal pages left out), crawler view`);
  const views = {};
  for (const p of pages) {
    const v = await crawlerView(cpage, p);
    views[p] = v;
    check(count(v.all) === 0, `${p} text holds ${count(v.all)} em dashes`);
    check(count(v.title) === 0, `${p} title holds an em dash`);
    check(count(v.meta) === 0, `${p} meta tags hold ${count(v.meta)} em dashes`);
    check(count(v.attrs) === 0, `${p} alt, title or label text holds ${count(v.attrs)} em dashes`);
    const ld = v.jsonLd.join('\n');
    check(count(ld) === 0 && !/\\u2014/i.test(ld), `${p} structured data holds an em dash`);
  }

  const only = (list) => list.filter((p) => !ONLY.length || ONLY.includes(p));
  console.log(`   ${only(DASH_PAGES).length} corrected pages against main`);
  let replacedText = 0;
  let replacedLd = 0;
  for (const p of only(DASH_PAGES)) {
    const now = views[p] || await crawlerView(cpage, p);
    const was = baseline[p];
    check(now.title === was.title, `${p} title changed: "${now.title}"`);
    check(now.description === was.description, `${p} meta description changed`);
    check(now.canonical === was.canonical, `${p} canonical changed`);
    check(same(now.h1, was.h1), `${p} H1 changed`);
    check(count(was.main) > 0, `${p} held no em dash on main, the baseline is stale`);
    check(words(now.main) === words(was.main), `${p} words changed, not only the dashes`);
    check(same(now.counts, was.counts), `${p} paragraphs and lists changed: ${JSON.stringify(now.counts)} against ${JSON.stringify(was.counts)}`);
    const wasLd = was.jsonLd.map((s) => JSON.parse(s));
    const nowLd = now.jsonLd.map((s) => JSON.parse(s));
    const a = strings(wasLd);
    const b = strings(nowLd);
    check(same(a.map(([at]) => at), b.map(([at]) => at)), `${p} structured data changed shape`);
    let inLd = 0;
    let differ = 0;
    a.forEach(([at, s], i) => {
      const t = (b[i] || [])[1];
      const n = count(s);
      inLd += n;
      if (s !== t) differ += 1;
      if (n === 0) check(s === t, `${p} structured data ${at} changed and held no em dash`);
      else check(words(s) === words(t) && count(t) === 0, `${p} structured data ${at}: words changed`);
    });
    // Block for block: a block with no em dash on main is the same bytes.
    was.jsonLd.forEach((raw, i) => { if (count(raw) === 0) check(raw === now.jsonLd[i], `${p} structured data block ${i} is not byte-equal to main`); });
    replacedText += count(was.main);
    replacedLd += inLd;
    console.log(`   ${p}: ${count(was.main)} em dashes replaced in the page text, ${inLd} in structured data (${differ} strings differ from main, ${a.length - differ} of ${a.length} byte-equal)`);
  }
  console.log(`   total: ${replacedText} in page text, ${replacedLd} in structured data`);

  /* ── 3 (crawler part). Sentence case against main ── */
  if (!ONLY.length || ONLY.includes(CASE_PAGE)) {
    console.log('3. sentence case, against main');
    const now = views[CASE_PAGE] || await crawlerView(cpage, CASE_PAGE);
    const was = baseline[CASE_PAGE];
    check(now.title === was.title, `${CASE_PAGE} title changed`);
    check(now.description === was.description, `${CASE_PAGE} meta description changed`);
    check(now.canonical === was.canonical, `${CASE_PAGE} canonical changed`);
    check(same(now.h1, was.h1), `${CASE_PAGE} H1 changed`);
    check(same(now.jsonLd, was.jsonLd), `${CASE_PAGE} structured data is not byte-equal to main`);
    check(now.main.toLowerCase() === was.main.toLowerCase(), `${CASE_PAGE} text changed by more than letter case`);
    let expected = was.main;
    for (const [a, b] of PARTNERS_CASE) {
      check(expected.split(a).length === 2, `${CASE_PAGE} main held "${a}" ${expected.split(a).length - 1} times`);
      expected = expected.replace(a, b);
    }
    check(now.main === expected, `${CASE_PAGE} text is not main's text with the ${PARTNERS_CASE.length} listed labels in sentence case`);
  }
  await crawler.close();

  /* ── 2 and 3, in a browser, at both sizes ── */
  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport: vp, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    console.log(`2. em dashes on screen and list markers at ${vp.width}x${vp.height}`);
    let lists = 0;
    let withLists = 0;
    for (const p of pages) {
      await open(page, p);
      const seen = await page.evaluate(() => document.body.innerText);
      check(count(seen) === 0, `${p} @${vp.width} shows ${count(seen)} em dashes`);
      const found = await page.evaluate(proseLists);
      if (found.length) withLists += 1;
      lists += found.length;
      found.forEach((l, i) => {
        const at = `${p} @${vp.width} ${l.tag} ${i} in .${l.box}${l.heading ? ` under "${l.heading}"` : ''}`;
        check(l.visible, `${at} is not on the page`);
        check(l.display === 'list-item', `${at} items are ${l.display}, not list items`);
        check(l.tag === 'ol' ? l.type === 'decimal' : l.type === 'disc', `${at} marker is "${l.type}"`);
        check(l.position === 'outside', `${at} marker sits ${l.position}`);
        check(l.markerColor === ACCENT, `${at} marker colour is ${l.markerColor}`);
        check(l.indent >= 20 && l.indent <= 40, `${at} text is indented ${l.indent}px`);
        check(l.listLeft >= 16, `${at} starts ${l.listLeft}px from the edge, the marker would be cut`);
        check(l.minGap === null || (l.minGap >= 4 && l.minGap <= 24), `${at} items are ${l.minGap}px apart`);
        check(l.ordered, `${at} items are not stacked`);
        check(l.rightOver <= 0, `${at} runs ${l.rightOver}px past the screen`);
      });
      if (found.length) {
        const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth);
        check(overflow <= 0, `${p} @${vp.width} scrolls sideways by ${overflow}px`);
      }
    }
    check(lists > 100, `only ${lists} prose lists found at ${vp.width}`);
    console.log(`   ${lists} prose lists checked on ${withLists} pages`);

    console.log(`   painted marker measured at ${vp.width}x${vp.height}`);
    for (const p of only(MEASURED)) {
      await open(page, p);
      const found = await page.evaluate(proseLists);
      check(found.length > 0, `${p} @${vp.width} has no prose list to measure`);
      let painted = 0;
      for (let i = 0; i < found.length; i += 1) {
        const clip = await page.evaluate(markerStrip, i);
        if (!clip) { check(false, `${p} @${vp.width} list ${i} has no room for a marker`); continue; }
        const one = await page.screenshot({ clip });
        const two = await page.screenshot({ clip });
        const style = await page.addStyleTag({ content: 'li::marker { color: transparent !important; }' });
        const hidden = await page.screenshot({ clip });
        await style.evaluate((el) => el.remove());
        check(one.equals(two), `${p} @${vp.width} list ${i}: the strip is not still, cannot measure`);
        check(!one.equals(hidden), `${p} @${vp.width} ${found[i].tag} ${i}: no marker is painted beside the first item`);
        if (!one.equals(hidden)) painted += 1;
      }
      console.log(`   ${p}: ${painted} of ${found.length} lists paint a marker`);
      const was = baseline[p];
      const now = await page.evaluate(copyOf);
      check(!!was && same(now.counts, was.counts), `${p} @${vp.width} paragraphs and lists differ from main: ${JSON.stringify(now.counts)} against ${JSON.stringify(was && was.counts)}`);
    }

    if (!ONLY.length || ONLY.includes('/serpfox-alternative')) {
      await open(page, '/serpfox-alternative');
      const steps = (await page.evaluate(proseLists)).find((l) => l.heading === 'Move over in three steps');
      check(!!steps && steps.tag === 'ol' && steps.items === 3 && steps.type === 'decimal', `/serpfox-alternative @${vp.width} "Move over in three steps" is not three numbered steps: ${JSON.stringify(steps)}`);
    }

    if (!ONLY.length || ONLY.includes(CASE_PAGE)) {
      console.log(`3. sentence case at ${vp.width}x${vp.height}`);
      const labels = () => [...document.querySelectorAll('main h2, main h3, main a.land-btn, main button, h2, h3, a.land-btn')]
        .filter((el, i, all) => all.indexOf(el) === i && !el.closest('header, footer, nav'))
        .map((el) => ({ tag: el.tagName.toLowerCase(), text: (el.innerText || '').replace(/\s+/g, ' ').trim(), shown: el.getBoundingClientRect().width > 0 }));
      const titleCase = (text) => text.split(' ').slice(1).filter((w) => /^[A-Z][a-z]/.test(w) && !PROPER.test(w.replace(/[^A-Za-z]/g, '')));
      for (const [p, expect, list] of [[CASE_PAGE, 200, PARTNERS_CASE], [MISSING_PAGE, 404, MISSING_CASE]]) {
        await open(page, p, expect);
        const got = await page.evaluate(labels);
        const texts = got.map((g) => g.text);
        for (const [old, now] of list) {
          check(texts.includes(now), `${p} @${vp.width} does not show "${now}"`);
          check(!texts.includes(old), `${p} @${vp.width} still shows "${old}"`);
          check(got.filter((g) => g.text === now).every((g) => g.shown), `${p} @${vp.width} "${now}" is not visible`);
        }
        for (const g of got) {
          // A question is a sentence already; the check is for labels.
          const caps = titleCase(g.text);
          check(caps.length === 0, `${p} @${vp.width} ${g.tag} "${g.text}" is in title case (${caps.join(', ')})`);
        }
        console.log(`   ${p}: ${got.length} headings and buttons in sentence case`);
      }
    }
    await ctx.close();
  }

  await browser.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) { failures.forEach((f) => console.log(' -', f)); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
