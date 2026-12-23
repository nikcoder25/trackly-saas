/**
 * Records what the public pages look like to a crawler, so a later change can
 * be proven to keep it: title, meta description, canonical, H1, structured
 * data, every link in the page body, every footer link, and the contact form
 * fields.
 *
 * Run it against a production build of main, then commit the JSON:
 *   npx next build && npx next start -p 3000
 *   NODE_PATH=$(npm root -g) node tests/e2e-public/capture-baseline.cjs
 *
 * Env: BASE (default http://localhost:3000), OUT (default the JSON beside
 * this file). public-polish.cjs compares a build against that JSON.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { PAGES, snapshot } = require('./public-pages.cjs');

const BASE = process.env.BASE || 'http://localhost:3000';
const OUT = process.env.OUT || path.join(__dirname, 'public-polish.baseline.json');
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find((p) => fs.existsSync(p));

async function main() {
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false });
  const page = await ctx.newPage();
  const out = {};
  for (const p of PAGES) {
    const res = await page.goto(BASE + p, { waitUntil: 'domcontentloaded' });
    if (!res || res.status() !== 200) throw new Error(`${p} returned ${res && res.status()}`);
    out[p] = await page.evaluate(snapshot);
    console.log('captured', p, out[p].footer.length, 'footer links');
  }
  await browser.close();
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
  console.log('wrote', OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
