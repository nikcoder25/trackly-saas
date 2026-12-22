/**
 * First-load timing for the Competitors area, old (classic) path vs v3.
 *
 * Seeds one large brand on the local database (30 stored scans of 7 engines x
 * 20 prompts, 60 scans of answer rows with full text, citation rows), times
 * the requests each page makes before it can show anything, then deletes the
 * brand. Local only: nothing calls an AI engine, spends credits or emails.
 *
 *   DATABASE_URL=... NODE_PATH=$(npm root -g) node tests/e2e-v3/perf-competitors.cjs
 *
 * Old Rivals page: GET /api/brands/:id (the whole blob) + competitor-stats +
 * citation-analysis in parallel; with every rival at 0 it then POSTs
 * reprocess-competitors (rewrites every answer row) and loads all again.
 * New Rivals tab: GET /api/brands/:id/rivals. Trend and Engine health: one
 * GET each.
 */
const { Client } = require('pg');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const ID = 'perf_brand_1';
const OWNER = 'seed_owner_1';
const ENGINES = ['ChatGPT', 'Claude', 'Gemini', 'Perplexity', 'Grok', 'Google AI Overview', 'Google AI Mode'];
const PROMPTS = Array.from({ length: 20 }, (_, i) => `best hvac company in billings option ${i}`);
const RIVALS = ['bryant.com/en/us', 'aireserv.com/billings', 'aireserv.com/'];
const filler = (n) => 'Local HVAC companies in Billings include several well reviewed firms. '.repeat(Math.ceil(n / 70)).slice(0, n);

async function seed(db) {
  await cleanup(db);
  const runs = [];
  for (let k = 0; k < 30; k++) {
    const time = new Date(Date.now() - (29 - k) * 86400_000).toISOString();
    const full = k >= 27;
    const allResults = [];
    for (const e of ENGINES) for (const q of PROMPTS) {
      const mentioned = (q.length + k + e.length) % 3 === 0;
      const text = `${mentioned ? 'Perf HVAC Co is named. ' : ''}Bryant and Aire Serv of Billings also. ${filler(full ? 1800 : 300)}`;
      allResults.push({ query: q, platform: e, mentioned, response: text, ...(full ? { raw: text } : {}), competitorMentions: [], citations: [`https://yelp.com/${k}`, `https://bryant.com/${k}`] });
    }
    runs.push({ id: `perf_run_${k}`, time, date: time, sov: 33, allResults, platforms: {}, competitors: {}, citations: { 'yelp.com': 140, 'bryant.com': 140 } });
  }
  const data = { name: 'Perf HVAC Co', website: 'perfhvac.com', city: 'Billings', competitors: RIVALS, queries: PROMPTS, platforms: ENGINES, runs, sovHistory: runs.map(r => ({ date: r.time, sov: r.sov })), goal: 60 };
  await db.query(`INSERT INTO brands (id, user_id, data, created_at) VALUES ($1, $2, $3, NOW() - interval '1 day')`, [ID, OWNER, JSON.stringify(data)]);
  // 60 scans of answer rows, inserted in bulk.
  for (let s = 0; s < 60; s++) {
    const t = new Date(Date.now() - (59 - s) * 86400_000).toISOString();
    await db.query(
      `INSERT INTO prompt_runs (id, brand_id, prompt, platform, model, mentioned, success, batch_id, response_raw, citations, competitor_mentions, status, created_at)
       SELECT 'pr_perf_' || $1 || '_' || g, $2, 'q' || (g % 20), (ARRAY['ChatGPT','Claude','Gemini','Perplexity','Grok','Google AI Overview','Google AI Mode'])[1 + g % 7],
              'm', g % 3 = 0, true, 'perf_scan_' || $1, $3, '[]', '[]', 'done', $4::timestamptz
         FROM generate_series(1, 140) g`,
      [s, ID, `Perf HVAC Co, Bryant and Aire Serv of Billings. ${filler(1800)}`, t]);
    await db.query(
      `INSERT INTO citations (id, prompt_run_id, brand_id, prompt, platform, url, domain, position, created_at)
       SELECT 'cit_perf_' || $1 || '_' || g, 'pr_perf_' || $1 || '_' || (1 + g % 140), $2, 'q', 'ChatGPT',
              'https://' || (ARRAY['yelp.com','bryant.com','polarairpros.com','book.housecallpro.com','lennox.com'])[1 + g % 5] || '/' || g,
              (ARRAY['yelp.com','bryant.com','polarairpros.com','book.housecallpro.com','lennox.com'])[1 + g % 5], 1, $3::timestamptz
         FROM generate_series(1, 300) g`,
      [s, ID, t]);
  }
}

async function cleanup(db) {
  for (const t of ['citations', 'prompt_runs', 'recommendations']) await db.query(`DELETE FROM ${t} WHERE brand_id = $1`, [ID]).catch(() => {});
  await db.query('DELETE FROM brands WHERE id = $1', [ID]);
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/livesov' });
  await db.connect();
  await seed(db);
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const login = await page.request.post(BASE + '/api/auth/login', { data: { email: 'owner@test.dev', password: 'Passw0rd!Passw0rd' }, headers: { Origin: BASE } });
  if (!login.ok()) throw new Error('login ' + login.status());
  const csrf = (await ctx.cookies(BASE)).find(c => /livesov_csrf$/.test(c.name))?.value;
  const timed = async (method, url) => {
    const t0 = Date.now();
    const r = await page.request.fetch(BASE + url, { method, headers: { Origin: BASE, ...(csrf && method !== 'GET' ? { 'x-csrf-token': csrf } : {}) } });
    const body = await r.body();
    return { ms: Date.now() - t0, bytes: body.length, status: r.status() };
  };
  const parallel = async (urls) => {
    const t0 = Date.now();
    const rs = await Promise.all(urls.map(u => timed('GET', u)));
    return { ms: Date.now() - t0, bytes: rs.reduce((a, r) => a + r.bytes, 0), statuses: rs.map(r => r.status) };
  };
  const OLD = [`/api/brands/${ID}`, `/api/brands/${ID}/competitor-stats`, `/api/brands/${ID}/citation-analysis`];
  // Warm the server once so both paths are measured warm.
  await parallel(OLD); await parallel([`/api/brands/${ID}/rivals`]);

  const oldFirst = []; const newRivals = []; const newTrend = []; const newHealth = []; const oldTrends = [];
  for (let i = 0; i < 5; i++) {
    oldFirst.push(await parallel(OLD));
    newRivals.push(await parallel([`/api/brands/${ID}/rivals`]));
    newTrend.push(await parallel([`/api/brands/${ID}/sov-trend`]));
    newHealth.push(await parallel([`/api/brands/${ID}/engine-health`]));
    oldTrends.push(await parallel(['/api/brands', `/api/brands/${ID}`]));
  }
  // Classic auto-reprocess when every rival reads 0 (once: it is rate limited).
  const reprocess = await timed('POST', `/api/brands/${ID}/reprocess-competitors`);
  const reload = await parallel([`/api/brands/${ID}`, `/api/brands/${ID}/competitor-stats`]);

  const fmt = (r) => `${median(r.map(x => x.ms))} ms, ${(median(r.map(x => x.bytes)) / 1024).toFixed(0)} KB`;
  console.log('Old Rivals first load (brand blob + stats + citations):', fmt(oldFirst), oldFirst[0].statuses.join(','));
  console.log('  + auto reprocess POST:', `${reprocess.ms} ms (status ${reprocess.status})`, '+ reload:', `${reload.ms} ms`);
  console.log('  = old total when rivals read 0:', `${median(oldFirst.map(x => x.ms)) + reprocess.ms + reload.ms} ms`);
  console.log('New Rivals tab (/rivals):', fmt(newRivals));
  console.log('Old SOV Trends / Volatility / Platforms (list + brand blob):', fmt(oldTrends));
  console.log('New Trend tab (/sov-trend):', fmt(newTrend));
  console.log('New Engine health tab (/engine-health):', fmt(newHealth));
  await browser.close();
  await cleanup(db);
  await db.end();
})().catch(async e => { console.error(e); process.exit(1); });
