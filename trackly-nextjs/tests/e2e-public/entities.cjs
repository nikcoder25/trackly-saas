/**
 * No literal HTML entity in public copy.
 *
 * Some page data held text like "brand&rsquo;s" inside JS strings. React
 * prints a string as it is, so readers saw the entity, and the FAQ
 * structured data carried it too. The source strings now hold the real
 * character. This suite proves it, on a production build:
 *
 *  1. Every public page (sitemap.xml plus the case studies): the visible
 *     text and every string in the JSON-LD hold no literal entity.
 *     Left out: /blog posts, /privacy, /terms, /cookies (not ours to edit).
 *  2. The pages that were corrected, against entities.baseline.json (what
 *     main served before): title, meta description, canonical, H1 and the
 *     structured data are the same once main's entities are decoded. So
 *     they differ from main by those characters only. The count of replaced
 *     entities is printed per page.
 *
 *   npx next build && npx next start -p 3000
 *   NODE_PATH=$(npm root -g) node tests/e2e-public/entities.cjs
 *
 * CAPTURE=1 writes the baseline instead (run it against a build of main).
 * Env: BASE (default http://localhost:3000). Exits 1 on any failure.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { snapshot } = require('./public-pages.cjs');
const { found, strings, decode, decodeDeep } = require('./html-entities.cjs');

const BASE = process.env.BASE || 'http://localhost:3000';
const CAPTURE = !!process.env.CAPTURE;
const BASELINE_FILE = path.join(__dirname, 'entities.baseline.json');
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find((p) => fs.existsSync(p));

// Pages whose source strings were corrected.
const CASE_STUDIES = ['northwind-saas', 'meridian-commerce', 'oakline-agency', 'lumen-fintech', 'voyageur-marketplace']
  .map((s) => `/case-studies/${s}`);
const CORRECTED = [
  '/about',
  '/generative-engine-optimization-tool',
  '/geo-optimization',
  '/how-it-works',
  '/learn/ai-overviews-optimization',
  '/learn/ai-search-optimization',
  '/research/state-of-ai-search',
  '/case-studies',
  ...CASE_STUDIES,
];
// Not in the sitemap, still public.
const EXTRA = ['/case-studies', ...CASE_STUDIES];
const SKIP = (p) => p.startsWith('/blog/') || ['/privacy', '/terms', '/cookies'].includes(p);

let passed = 0;
const failures = [];
function check(ok, msg) { if (ok) passed += 1; else { failures.push(msg); console.log('  FAIL', msg); } }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function sitemapPaths(request) {
  const res = await request.get(`${BASE}/sitemap.xml`);
  if (res.status() !== 200) throw new Error(`sitemap.xml returned ${res.status()}`);
  const xml = await res.text();
  const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname.replace(/\/$/, '') || '/');
  return [...new Set([...paths, ...EXTRA])].filter((p) => !SKIP(p));
}

function parseLd(raw, p) {
  return raw.map((s, i) => {
    try { return JSON.parse(s); } catch { check(false, `${p} JSON-LD block ${i} does not parse`); return null; }
  });
}

async function main() {
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  // JavaScript off: what a crawler reads, and the text before hydration.
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false });
  const page = await ctx.newPage();
  const open = async (p) => {
    const res = await page.goto(BASE + p, { waitUntil: 'domcontentloaded' });
    if (!res || res.status() !== 200) throw new Error(`${p} returned ${res && res.status()}`);
    const snap = await page.evaluate(snapshot);
    return { title: snap.title, description: snap.description, canonical: snap.canonical, h1: snap.h1, jsonLd: snap.jsonLd };
  };

  if (CAPTURE) {
    const out = {};
    for (const p of CORRECTED) { out[p] = await open(p); console.log('captured', p); }
    fs.writeFileSync(BASELINE_FILE, JSON.stringify(out, null, 1) + '\n');
    console.log('wrote', BASELINE_FILE);
    await browser.close();
    return;
  }

  const pages = await sitemapPaths(ctx.request);
  console.log(`1. no literal entity on ${pages.length} public pages`);
  const snaps = {};
  for (const p of pages) {
    const snap = await open(p);
    snaps[p] = snap;
    const text = await page.evaluate(() => document.body.innerText);
    const inText = found(text);
    check(inText.length === 0, `${p} visible text holds ${inText.length} literal entities: ${[...new Set(inText)].join(' ')}`);
    for (const field of ['title', 'description']) {
      check(found(snap[field] || '').length === 0, `${p} ${field} holds a literal entity`);
    }
    check(found(snap.h1.join(' ')).length === 0, `${p} H1 holds a literal entity`);
    parseLd(snap.jsonLd, p).forEach((ld, i) => {
      const bad = strings(ld).filter(([, s]) => found(s).length);
      check(bad.length === 0, `${p} JSON-LD block ${i} holds a literal entity at ${bad.map(([at]) => at).join(', ')}`);
    });
  }

  console.log(`2. ${CORRECTED.length} corrected pages against main`);
  const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  let replacedInLd = 0;
  for (const p of CORRECTED) {
    const now = snaps[p] || await open(p);
    const was = baseline[p];
    if (!was) { check(false, `${p} has no baseline`); continue; }
    // Same as main. Where main's own value held an entity, the same value
    // with the entity decoded (reported below, it is a wanted correction).
    check(now.title === decode(was.title), `${p} title changed: "${now.title}"`);
    check(now.description === decode(was.description || ''), `${p} meta description changed`);
    check(now.canonical === was.canonical, `${p} canonical changed: ${now.canonical}`);
    check(same(now.h1, was.h1.map(decode)), `${p} H1 changed: ${JSON.stringify(now.h1)}`);
    for (const [name, value] of [['title', was.title], ['meta description', was.description || ''], ['H1', was.h1.join(' ')]]) {
      if (found(value).length) console.log(`  ${p}: ${name} on main held ${found(value).length} entities, now the real characters`);
    }
    const wasLd = parseLd(was.jsonLd, p);
    const nowLd = parseLd(now.jsonLd, p);
    check(same(nowLd, decodeDeep(wasLd)), `${p} structured data differs from main by more than the entities`);
    const n = strings(wasLd).reduce((sum, [, s]) => sum + found(s).length, 0);
    const changed = strings(wasLd).filter(([, s], i) => s !== (strings(nowLd)[i] || [])[1]).length;
    replacedInLd += n;
    console.log(`  ${p}: ${n} entities replaced in structured data, ${changed} strings differ from main`);
    check(n === 0 ? changed === 0 : changed > 0, `${p} structured data: ${n} entities on main but ${changed} strings changed`);
  }
  console.log(`  total: ${replacedInLd} entities replaced in structured data`);

  await browser.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) { failures.forEach((f) => console.log(' -', f)); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
