/**
 * Before/after load time of the Prompts & answers tabs on a busy client.
 *
 * Adds one large client to the seeded owner (60 scans x 7 engines x 20
 * prompts, about 2 KB per answer: the size of a real client after two months
 * of daily scans), then times, in a cold browser context:
 *   before: the classic page (the code the v3 tabs used to mount), which
 *           loads /api/brands, then the whole brand, then its stats.
 *   after:  the v3 tab, which loads only what it shows.
 * Removes the large client at the end. Nothing is scanned.
 *
 *   NODE_PATH=$(npm root -g) node tests/e2e-v3/perf-prompts-answers.cjs
 *   THROTTLE=1 ... adds a 20 Mbit/s, 40 ms network, closer to production.
 */
const fs = require('fs');
const { Client } = require('pg');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const DB = process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/livesov';
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find(p => fs.existsSync(p));
const ID = 'seed_perf_1';
const ENGINES = ['ChatGPT', 'Claude', 'Gemini', 'Perplexity', 'Grok', 'Google AI Overview', 'Google AI Mode'];
const PROMPTS = Array.from({ length: 20 }, (_, i) => `perf prompt ${i + 1} best hvac company in billings`);
const RUNS = 60;
const THROTTLE = process.env.THROTTLE === '1';
const FILLER = 'Heating and cooling firms in Billings differ on price, response time and warranty terms. '.repeat(22);

async function seed(db) {
  const runs = [];
  let n = 0;
  await db.query('DELETE FROM prompt_runs WHERE brand_id = $1', [ID]);
  for (let i = 0; i < RUNS; i++) {
    const time = new Date(Date.now() - (RUNS - 1 - i) * 86400_000).toISOString();
    const allResults = [];
    const rows = [];
    for (const e of ENGINES) for (const q of PROMPTS) {
      const mentioned = (n++ % 3) === 0;
      allResults.push({ query: q, platform: e, mentioned, sentiment: mentioned ? 'positive' : undefined,
        response: (mentioned ? 'Perf Client LLC is a strong pick. ' : 'Several firms serve Billings. ') + FILLER });
      rows.push([`prp_${i}_${rows.length}`, ID, `run_perf_${i}`, q, e, mentioned, time]);
    }
    runs.push({ id: `run_perf_${i}`, time, date: time, allResults });
    const vals = rows.map((_, k) => `($${k * 7 + 1},$${k * 7 + 2},$${k * 7 + 3},$${k * 7 + 4},$${k * 7 + 5},$${k * 7 + 6},true,'done',$${k * 7 + 7})`).join(',');
    await db.query(`INSERT INTO prompt_runs (id, brand_id, batch_id, prompt, platform, mentioned, success, status, created_at) VALUES ${vals}`, rows.flat());
  }
  const data = { name: 'Perf Client LLC', city: 'Billings', queries: PROMPTS, platforms: ENGINES, competitors: [], runs, mentions: [] };
  await db.query('DELETE FROM brands WHERE id = $1', [ID]);
  await db.query(`INSERT INTO brands (id, user_id, data, created_at) VALUES ($1, 'seed_owner_1', $2, NOW() - interval '90 days')`, [ID, JSON.stringify(data)]);
  return Buffer.byteLength(JSON.stringify(data));
}

async function time(browser, storageState, ui, url, readySel) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState });
  await ctx.addCookies([{ name: 'lvx_ui', value: ui, url: BASE }]);
  const page = await ctx.newPage();
  if (THROTTLE) {
    // A typical office line: 20 Mbit/s down, 40 ms round trip.
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 2.5e6, uploadThroughput: 1e6 });
  }
  await page.route(/\/api\/brands\/[^/]+\/run/, (r, req) => req.method() === 'GET' ? r.continue() : r.fulfill({ status: 503, body: '{}' }));
  let bytes = 0;
  page.on('requestfinished', async req => {
    if (!req.url().includes('/api/')) return;
    try { const sz = await req.sizes(); bytes += sz.responseBodySize; } catch { /* */ }
  });
  const t0 = Date.now();
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(readySel, { timeout: 120000 });
  const ms = Date.now() - t0;
  await ctx.close();
  return { ms, kb: Math.round(bytes / 1024) };
}

(async () => {
  const db = new Client({ connectionString: DB });
  await db.connect();
  const size = await seed(db);
  console.log(`large client: ${RUNS} scans, ${(size / 1048576).toFixed(1)} MB stored`);
  const browser = await chromium.launch({ executablePath: CHROME });
  const ctx = await browser.newContext();
  const r = await ctx.request.post(BASE + '/api/auth/login', { data: { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE } });
  if (!r.ok()) throw new Error('login ' + r.status());
  const state = await ctx.storageState();
  await ctx.close();
  const cases = [
    ['Answers', 'classic', `/dashboard/mentions?brand=${ID}`, '.lvx-shell-main table tbody tr', 'v3', `/dashboard/mentions?brand=${ID}`, '.pa-t-answers tbody tr'],
    ['Proof', 'classic', `/dashboard/proof?brand=${ID}`, '.lvx-shell-main mark, .lvx-shell-main blockquote', 'v3', `/dashboard/proof?brand=${ID}`, '.pa-featured'],
    ['Prompts', 'classic', `/dashboard/query-tracker?brand=${ID}`, '.lvx-shell-main table tbody tr', 'v3', `/dashboard/prompts?brand=${ID}`, '.pa-t-prompts tbody tr'],
  ];
  for (const [name, u1, p1, s1, u2, p2, s2] of cases) {
    const before = [], after = [];
    // Warm the server once, then take the median of 3 cold browser loads.
    await time(browser, state, u1, p1, s1); await time(browser, state, u2, p2, s2);
    for (let i = 0; i < 3; i++) { before.push(await time(browser, state, u1, p1, s1)); after.push(await time(browser, state, u2, p2, s2)); }
    const med = a => a.map(x => x.ms).sort((x, y) => x - y)[1];
    console.log(`${name}: before ${med(before)} ms (${before[0].kb} KB of API data), after ${med(after)} ms (${after[0].kb} KB)`);
  }
  await browser.close();
  await db.query('DELETE FROM prompt_runs WHERE brand_id = $1', [ID]);
  await db.query('DELETE FROM brands WHERE id = $1', [ID]);
  await db.end();
})().catch(e => { console.error(e); process.exit(1); });
