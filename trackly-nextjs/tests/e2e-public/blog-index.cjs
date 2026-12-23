/**
 * Public /blog index end-to-end check.
 *
 * Needs a production build running (no database needed for /blog):
 *   npx next build && npx next start -p 3000
 *   NODE_PATH=$(npm root -g) node tests/e2e-public/blog-index.cjs
 *
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots).
 *
 * Expected posts are read straight from src/data/blog-posts.ts (slug, tag,
 * date), so the checks follow the real data. Without JavaScript the raw HTML
 * must hold every post link. At 1440x900, 1024x900 and 390x844 it asserts:
 * cards sorted newest first; the featured post is the flagged or newest one;
 * 9 cards visible, then "Show more posts" reveals the rest; each filter chip
 * shows the real category count; search finds a post below the fold and
 * shows "No posts match" for nonsense; no horizontal overflow; no row with a
 * lone card or a gap; exactly one newsletter form; title, H1, canonical and
 * description equal to main; one BreadcrumbList and one ItemList. It never
 * submits a form. Exits 1 on any failure.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find((p) => fs.existsSync(p));

// Values on main before the index redesign: these must not change.
const MAIN = {
  title: 'Livesov Blog | LLM SEO & AI Search Optimization',
  h1: 'Notes on AI search visibility.',
  canonical: 'https://livesov.com/blog',
  description: 'Guides on LLM SEO, AI search optimization, GEO strategy, and AI share of voice across ChatGPT, Perplexity, Claude, Gemini, and Grok.',
};
const CHIPS = ['All', 'Metrics', 'Strategy', 'Analytics', 'Guide', 'Agency', 'GEO'];
const VISIBLE = 9;
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 900 },
  { width: 390, height: 844 },
];

/* Read the posts from the data file: each top-level entry opens with
   slug, then has tag and date at the same 4-space indent. */
function readPosts() {
  const src = fs.readFileSync(path.join(__dirname, '../../src/data/blog-posts.ts'), 'utf8');
  const posts = [];
  const re = /^ {4}slug: '([^']+)',[\s\S]*?^ {4}tag: '([^']+)',[\s\S]*?^ {4}date: '([^']+)',[\s\S]*?^ {4}readTime: '([^']+)',/gm;
  let m;
  while ((m = re.exec(src))) {
    const block = src.slice(m.index, src.indexOf('\n    content:', m.index));
    posts.push({ slug: m[1], tag: m[2], date: m[3], readTime: m[4], flagged: /^ {4}(featured|pinned): true/m.test(block) });
  }
  return posts;
}

const failures = [];
let passes = 0;
const check = (ok, msg) => { if (ok) passes++; else { failures.push(msg); console.log('  FAIL', msg); } };

function rowsOf(page) {
  return page.evaluate(() => {
    const grid = document.querySelector('.ls-bi-grid');
    const gw = grid.clientWidth;
    const cards = [...grid.querySelectorAll('a[data-post-card]')].filter((c) => !c.hidden && c.offsetParent !== null);
    const byTop = new Map();
    // offsetTop/offsetWidth ignore the hover lift (transform) on a card.
    for (const c of cards) byTop.set(c.offsetTop, (byTop.get(c.offsetTop) || []).concat(c.offsetWidth));
    const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    return { cols, gw, rows: [...byTop.values()].map((ws) => ({ n: ws.length, used: ws.reduce((a, b) => a + b, 0) + (ws.length - 1) * parseFloat(getComputedStyle(grid).columnGap) })) };
  });
}

function checkRows(r, label) {
  const perRow = r.cols === 6 ? 3 : r.cols;
  for (const row of r.rows) {
    check(Math.abs(row.used - r.gw) < 3, `${label}: a row is not full (${Math.round(row.used)} of ${Math.round(r.gw)}px)`);
    if (perRow > 1) check(row.n > 1 || Math.abs(row.used - r.gw) < 3, `${label}: lone card in a row`);
  }
  check(r.rows.length > 0, `${label}: no rows`);
}

async function main() {
  const POSTS = readPosts();
  check(POSTS.length === 29, `expected 29 posts in the data, read ${POSTS.length}`);
  const sorted = POSTS.map((p, i) => ({ ...p, i })).sort((a, b) => (Date.parse(b.date) - Date.parse(a.date)) || (a.i - b.i));
  const FEATURED = (sorted.find((p) => p.flagged) || sorted[0]).slug;
  const byTag = {};
  for (const p of POSTS) byTag[p.tag] = (byTag[p.tag] || 0) + 1;

  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  try {
    // Raw server HTML: every post link, the structured data, one form.
    const ctx0 = await browser.newContext();
    const raw = await ctx0.request.get(`${BASE}/blog`);
    const html = await raw.text();
    check(raw.status() === 200, `/blog returned ${raw.status()}`);
    const linked = new Set([...html.matchAll(/href="\/blog\/([^"#?]+)"/g)].map((m) => m[1]));
    for (const p of POSTS) check(linked.has(p.slug), `server HTML is missing /blog/${p.slug}`);
    check(linked.size === POSTS.length, `server HTML links ${linked.size} posts, expected ${POSTS.length}`);
    for (const p of POSTS) {
      const res = await ctx0.request.get(`${BASE}/blog/${p.slug}`, { maxRedirects: 0 });
      check(res.status() === 200, `/blog/${p.slug} returned ${res.status()}`);
    }
    await ctx0.close();

    for (const vp of VIEWPORTS) {
      const at = `@${vp.width}`;
      const ctx = await browser.newContext({ viewport: vp });
      const page = await ctx.newPage();
      // Never let a newsletter submit leave the page.
      await page.route('**/api/newsletter', (r) => { failures.push(`newsletter POST fired ${at}`); r.abort(); });
      await page.goto(`${BASE}/blog`, { waitUntil: 'load' });
      await page.waitForSelector('a[data-post-card]:not([hidden])');

      const head = await page.evaluate(() => {
        const lds = [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => { try { return JSON.parse(s.textContent || ''); } catch { return null; } });
        return {
          title: document.title,
          h1: (document.querySelector('h1')?.textContent || '').replace(/\s+/g, ' ').trim(),
          h1Count: document.querySelectorAll('h1').length,
          canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '',
          description: document.querySelector('meta[name="description"]')?.getAttribute('content') || '',
          lds,
          forms: document.querySelectorAll('form').length,
          emailInputs: document.querySelectorAll('input[type="email"]').length,
          blogBox: /Get one GEO tip/.test(document.body.innerText),
          chips: [...document.querySelectorAll('.ls-chips button')].map((b) => b.textContent.trim()),
          featured: document.querySelector('[data-featured-post]')?.getAttribute('data-featured-post') || '',
          copy: [...document.querySelectorAll('.ls-bi-hero, .ls-bi-list, .ls-bi-feat-wrap')].map((e) => e.innerText).join('\n'),
        };
      });
      check(head.title === MAIN.title, `title changed ${at}: ${head.title}`);
      check(head.h1 === MAIN.h1 && head.h1Count === 1, `H1 changed ${at}: ${head.h1} (${head.h1Count})`);
      check(head.canonical === MAIN.canonical, `canonical changed ${at}: ${head.canonical}`);
      check(head.description === MAIN.description, `meta description changed ${at}`);
      check(head.lds.filter((l) => l && l['@type'] === 'BreadcrumbList').length === 1, `BreadcrumbList missing ${at}`);
      const lists = head.lds.filter((l) => l && l['@type'] === 'ItemList');
      check(lists.length === 1 && lists[0].itemListElement.length === POSTS.length, `ItemList of ${POSTS.length} posts missing ${at}`);
      if (lists[0]) check(lists[0].itemListElement.map((e) => e.url.split('/').pop()).join() === sorted.map((p) => p.slug).join(), `ItemList not in date order ${at}`);
      check(head.forms === 1 && head.emailInputs === 1, `expected one newsletter form ${at}, got ${head.forms} forms / ${head.emailInputs} email inputs`);
      check(!head.blogBox, `blog-only newsletter box still on the page ${at}`);
      check(JSON.stringify(head.chips) === JSON.stringify(CHIPS), `chips ${at}: ${head.chips.join(',')}`);
      check(head.featured === FEATURED, `featured is ${head.featured}, expected ${FEATURED} ${at}`);
      check(!/\u2014/.test(head.copy), `em dash in blog index copy ${at}`);

      // Initial state: 9 visible cards, newest first, featured not repeated.
      const state = () => page.evaluate(() => {
        const all = [...document.querySelectorAll('.ls-bi-grid a[data-post-card]')];
        const vis = all.filter((c) => !c.hidden && c.offsetParent !== null);
        return {
          total: all.length,
          visible: vis.map((c) => ({ slug: c.dataset.postCard, tag: c.dataset.tag, date: c.dataset.date })),
          count: document.querySelector('[data-post-count]')?.textContent.trim() || '',
          more: !!document.querySelector('[data-show-more]'),
          empty: document.querySelector('[data-empty-state]')?.innerText || '',
          featuredShown: !!document.querySelector('[data-featured-post]')?.offsetParent,
          titleLines: vis.slice(0, 12).map((c) => { const t = c.querySelector('.ls-bi-t'); return Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight)); }),
          excerptLines: vis.slice(0, 12).map((c) => { const t = c.querySelector('.ls-bi-x'); return Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight)); }),
          metaOk: vis.every((c) => /\b20\d\d · \d+ min read$/.test(c.querySelector('.ls-bi-meta').textContent.trim())),
          vw: document.documentElement.clientWidth,
          sw: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        };
      });
      let s = await state();
      check(s.total === POSTS.length, `grid holds ${s.total} cards, expected ${POSTS.length} ${at}`);
      check(s.visible.length === VISIBLE, `expected ${VISIBLE} visible cards ${at}, got ${s.visible.length}`);
      check(s.visible.map((v) => v.slug).join() === sorted.filter((p) => p.slug !== FEATURED).slice(0, VISIBLE).map((p) => p.slug).join(), `first ${VISIBLE} cards are not the newest ${at}`);
      check(!s.visible.some((v) => v.slug === FEATURED), `featured post repeated in grid ${at}`);
      check(s.more, `Show more posts button missing ${at}`);
      check(s.count === `${POSTS.length} posts`, `count text ${at}: ${s.count}`);
      check(s.titleLines.every((n) => n <= 3), `title over 3 lines ${at}: ${s.titleLines}`);
      check(s.excerptLines.every((n) => n <= 3), `excerpt over 3 lines ${at}: ${s.excerptLines}`);
      check(s.metaOk, `date or read time missing on a card ${at}`);
      check(s.sw <= s.vw, `horizontal overflow ${at}: ${s.sw} > ${s.vw}`);
      checkRows(await rowsOf(page), `first ${VISIBLE} ${at}`);
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `blog-${vp.width}.png`), fullPage: true }); }

      // Show more reveals the rest, still newest first.
      await page.click('[data-show-more]');
      s = await state();
      const rest = sorted.filter((p) => p.slug !== FEATURED);
      check(s.visible.length === rest.length, `after Show more ${s.visible.length} visible, expected ${rest.length} ${at}`);
      check(s.visible.map((v) => v.slug).join() === rest.map((p) => p.slug).join(), `cards not in date order after Show more ${at}`);
      for (let i = 1; i < s.visible.length; i++) {
        check(Date.parse(s.visible[i - 1].date) >= Date.parse(s.visible[i].date), `card ${i} newer than card ${i - 1} ${at}`);
      }
      check(!s.more, `Show more still shown after expanding ${at}`);
      check(s.sw <= s.vw, `horizontal overflow after Show more ${at}`);
      checkRows(await rowsOf(page), `all posts ${at}`);
      const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-post-card') || '');
      check(focused === rest[VISIBLE].slug, `focus did not move to the first new card ${at}: ${focused}`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `blog-${vp.width}-all.png`), fullPage: true });

      // Each chip shows exactly its category.
      for (const tag of CHIPS.slice(1)) {
        await page.click(`.ls-chips button:text-is("${tag}")`);
        s = await state();
        const want = byTag[tag] || 0;
        check(s.visible.length === want, `${tag}: ${s.visible.length} cards, data has ${want} ${at}`);
        check(s.visible.every((v) => v.tag === tag), `${tag}: a card from another category ${at}`);
        const label = tag === 'Guide' ? `${want} guide${want === 1 ? '' : 's'}` : `${want} ${tag} post${want === 1 ? '' : 's'}`;
        check(s.count === label, `${tag}: count reads "${s.count}", expected "${label}" ${at}`);
        check(!s.featuredShown, `${tag}: featured block shown while filtering ${at}`);
        check(s.sw <= s.vw, `${tag}: horizontal overflow ${at}`);
        if (want) checkRows(await rowsOf(page), `${tag} ${at}`);
      }
      await page.click('.ls-chips button:text-is("All")');

      // Search finds the oldest post (below the fold) across all posts.
      const oldest = sorted[sorted.length - 1];
      const oldestTitle = await page.evaluate((slug) => document.querySelector(`a[data-post-card="${slug}"] .ls-bi-t`).textContent, oldest.slug);
      const fresh = await ctx.newPage();
      await fresh.route('**/api/newsletter', (r) => { failures.push(`newsletter POST fired ${at}`); r.abort(); });
      await fresh.goto(`${BASE}/blog`, { waitUntil: 'load' });
      const belowFold = await fresh.evaluate((slug) => document.querySelector(`a[data-post-card="${slug}"]`).hidden, oldest.slug);
      check(belowFold, `oldest post should start hidden ${at}`);
      await fresh.fill('#blog-search', oldestTitle.split(/\s+/).slice(0, 4).join(' '));
      const found = await fresh.evaluate((slug) => {
        const c = document.querySelector(`a[data-post-card="${slug}"]`);
        return !!c && !c.hidden && c.offsetParent !== null;
      }, oldest.slug);
      check(found, `search did not reveal "${oldestTitle}" ${at}`);
      await fresh.fill('#blog-search', 'zzqx nothing here');
      const empty = await fresh.evaluate(() => ({
        text: document.querySelector('[data-empty-state]')?.innerText || '',
        vis: [...document.querySelectorAll('.ls-bi-grid a[data-post-card]')].filter((c) => !c.hidden).length,
      }));
      check(/No posts match/.test(empty.text) && empty.vis === 0, `empty state missing ${at}`);
      await fresh.click('[data-empty-state] button');
      const back = await fresh.evaluate(() => [...document.querySelectorAll('.ls-bi-grid a[data-post-card]')].filter((c) => !c.hidden).length);
      check(back === VISIBLE, `Clear filters did not restore ${VISIBLE} cards ${at}: ${back}`);
      await fresh.close();

      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`\n/blog index: ${passes} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
