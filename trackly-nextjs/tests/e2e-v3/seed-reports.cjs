/**
 * Seeds the clients the Reports suite needs on top of seed.cjs:
 *
 *   seed_rep_thin      "John's Plumbing & Rooter": a new client with exactly
 *                      ONE stored scan (22%), an apostrophe and an ampersand
 *                      in the name, two engines that failed every answer, no
 *                      proof quotes, no fixes, no past reports.
 *   seed_rep_progress  "Summit Ridge Dental": scans from Sep 20 (29%) to
 *                      Dec 22 (46%). Calendar months average 28, 29, 33, 38.
 *   seed_rep_empty     "Zero Scan Roofing": no scan at all.
 *
 * Idempotent. Run after seed.cjs:
 *   DATABASE_URL=... node tests/e2e-v3/seed-reports.cjs
 * Nothing is scanned and nothing is emailed: rows are written directly.
 */
const { Client } = require('pg');

const USER_ID = 'seed_owner_1';
const ENGINES = ['ChatGPT', 'Claude', 'Gemini', 'Perplexity', 'Grok', 'Google AI Overview', 'Google AI Mode'];

const THIN_QUERIES = [
  'Who is the best plumber in Hesperia, CA?', 'What is the best plumbing company in Hesperia, CA?',
  'Who is the best emergency plumber in Hesperia, CA?', 'Who is the best drain cleaning service in Hesperia, CA?',
  'Who does hydro jetting in Hesperia, CA?', 'Who does main sewer line cleanouts in Hesperia, CA?',
  'Who does sewer line repair in Hesperia, CA?', 'Who is the best water heater repair and replacement company in Hesperia, CA?',
  'Who installs tankless water heaters in Hesperia, CA?', 'Who does leak detection and repair in Hesperia, CA?',
  'Who does gas line installation and repair in Hesperia, CA?', 'Who installs water softeners and filters in Hesperia, CA?',
  'Who is the best commercial plumber in the High Desert, CA?', 'Who is the best plumber in Victorville, CA?',
  'Who is the best plumber in Apple Valley, CA?', 'Who is the best plumber in Adelanto, CA?',
  'Who is the best plumber in Oak Hills and Phelan, CA?', 'Who is the best plumber in Barstow, CA?',
  'Which plumber in the High Desert, CA has Spanish-speaking staff?', 'Which plumbers in the Victor Valley, CA offer financing and warranties?',
];
// Per engine: [answered, named]. The rest of the 20 answers failed.
// 19 named of 85 answered = 22%, 55 failed (the live client's Dec 23 scan).
const THIN_ENGINES = { ChatGPT: [20, 0], Claude: [20, 0], Gemini: [20, 5], Perplexity: [0, 0], Grok: [0, 0], 'Google AI Overview': [16, 10], 'Google AI Mode': [9, 4] };

function thinRun(time, opts = {}) {
  const allResults = [];
  const platforms = {};
  for (const engine of ENGINES) {
    const [answered, named] = THIN_ENGINES[engine];
    THIN_QUERIES.forEach((q, i) => {
      if (i >= answered) {
        allResults.push({ query: q, platform: engine, model: engine.toLowerCase(), mentioned: false, competitorMentions: [], citations: [], response: '', error: true, errorMessage: `${engine} account can't serve requests (HTTP 401)` });
        return;
      }
      const mentioned = i < named;
      allResults.push({
        query: q, platform: engine, model: engine.toLowerCase(), mentioned, sentiment: mentioned && i < 3 ? 'positive' : 'neutral',
        competitorMentions: opts.rivals && !mentioned && i % 2 === 0 ? ['thompsonfamilyplumbing.com'] : [],
        citations: mentioned ? ['https://johnsplumbing760.com/'] : ['https://m.yelp.com/biz/x'],
        response: mentioned ? "John's Plumbing & Rooter is a licensed plumber in Hesperia." : 'Several local plumbers serve Hesperia.',
      });
    });
    platforms[engine] = { sov: answered ? Math.round((named / answered) * 100) : 0, total: 20, mentions: named, errors: 20 - answered };
  }
  return {
    id: opts.id || 'run_thin_1', time, date: time, sov: 22, totalM: 19, totalQ: 140, errorCount: 55, platforms,
    competitors: opts.rivals ? { 'thompsonfamilyplumbing.com': 21, 'clemmerservicesinc.com': 12, '855gotclog.com': 1 } : {},
    citations: { 'google.com': 29, 'johnsplumbing760.com': 11, 'm.yelp.com': 5, 'angi.com': 5 },
    allResults,
  };
}

/** A scan with `named` of `answered` answers naming the client, spread over the engines. */
function countRun(id, time, named, answered, queries, name) {
  const allResults = [];
  let n = 0;
  const per = Math.ceil(answered / ENGINES.length);
  for (let i = 0; i < answered; i++) {
    const engine = ENGINES[Math.floor(i / per) % ENGINES.length];
    const mentioned = n < named && (i * named) % answered < named;
    if (mentioned) n++;
    allResults.push({
      query: queries[i % queries.length], platform: engine, model: engine.toLowerCase(), mentioned,
      sentiment: mentioned ? 'positive' : 'neutral', competitorMentions: mentioned ? [] : ['Bright Smile Dental'],
      citations: [], response: mentioned ? `${name} is a well reviewed dentist.` : 'Bright Smile Dental is a popular choice.',
    });
  }
  // Top up so the count is exact whatever the spread gave.
  for (const r of allResults) { if (n >= named) break; if (!r.mentioned) { r.mentioned = true; r.competitorMentions = []; n++; } }
  const platforms = {};
  for (const e of ENGINES) {
    const rows = allResults.filter(r => r.platform === e);
    const m = rows.filter(r => r.mentioned).length;
    platforms[e] = { sov: rows.length ? Math.round((m / rows.length) * 100) : 0, total: rows.length, mentions: m, errors: 0 };
  }
  return { id, time, date: time, sov: Math.round((named / answered) * 100), totalM: named, totalQ: answered, platforms, competitors: { 'Bright Smile Dental': answered - named }, citations: {}, allResults };
}

/**
 * The progress client's scans: [month (0 based), day, score]. Year is the
 * current year, or the year before for dates still ahead of today, so the
 * newest scan is always in the past. Calendar month averages: Sep 28,
 * Oct 29, Nov 33, Dec 38 (to Dec 22). First scan Sep 20 at 29%, latest 46%.
 */
const PROGRESS_SCANS = [
  [8, 20, 29], [8, 23, 27], [8, 26, 28], [8, 29, 28],
  [9, 3, 27], [9, 10, 28], [9, 17, 30], [9, 24, 30], [9, 31, 30],
  [10, 7, 31], [10, 14, 32], [10, 21, 34], [10, 28, 35],
  [11, 1, 32], [11, 8, 35], [11, 15, 39], [11, 22, 46],
];
const PROGRESS_QUERIES = ['best dentist in boise', 'emergency dentist boise', 'teeth whitening boise', 'invisalign provider boise', 'family dentist near me boise'];

function progressDate(m, d, now = new Date()) {
  let y = now.getUTCFullYear();
  let t = Date.UTC(y, m, d, 15, 0, 0);
  if (t > now.getTime()) t = Date.UTC(--y, m, d, 15, 0, 0);
  return new Date(t).toISOString();
}
/** Scans never sit apart by a year: all dates use the newest scan's year rule. */
function progressScans(now = new Date()) {
  const last = PROGRESS_SCANS[PROGRESS_SCANS.length - 1];
  const lastT = new Date(progressDate(last[0], last[1], now));
  const y = lastT.getUTCFullYear();
  return PROGRESS_SCANS.map(([m, d, sov], i) => ({ id: `run_prog_${i}`, time: new Date(Date.UTC(y, m, d, 15, 0, 0)).toISOString(), sov }));
}

async function insertBrand(db, id, data, days) {
  for (const t of ['report_history', 'report_items', 'report_schedules', 'recommendations', 'prompt_runs', 'citations']) {
    await db.query(`DELETE FROM ${t} WHERE brand_id = $1`, [id]).catch(() => {});
  }
  await db.query('DELETE FROM brands WHERE id = $1', [id]);
  await db.query(`INSERT INTO brands (id, user_id, data, created_at) VALUES ($1, $2, $3, NOW() - make_interval(days => $4::int))`, [id, USER_ID, JSON.stringify(data), days]);
}

async function insertPromptRuns(db, brandId, run) {
  let i = 0;
  for (const r of run.allResults) {
    await db.query(
      `INSERT INTO prompt_runs (id, brand_id, batch_id, prompt, platform, model, mentioned, sentiment, citations, competitor_mentions, success, response_raw, status, error_message, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [`pr_${brandId}_${run.id}_${i++}`, brandId, run.id, r.query, r.platform, r.model, r.mentioned, r.sentiment || null,
        JSON.stringify(r.citations || []), JSON.stringify(r.competitorMentions || []), !r.error, r.response || '', r.error ? 'failed' : 'done', r.error ? r.errorMessage : null, run.time],
    );
  }
}

const IDS = ['seed_rep_thin', 'seed_rep_progress', 'seed_rep_empty'];
const connect = async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/livesov' });
  await db.connect();
  return db;
};

/** Remove the three clients and every row that belongs to them. */
async function removeReportClients() {
  const db = await connect();
  try {
    for (const t of ['prompt_runs', 'report_history', 'report_schedules', 'report_items']) {
      await db.query(`DELETE FROM ${t} WHERE brand_id = ANY($1)`, [IDS]).catch(() => {});
    }
    await db.query('DELETE FROM brands WHERE id = ANY($1)', [IDS]);
  } finally { await db.end(); }
}

async function main() {
  const db = await connect();

  // 1. The thin client: one scan, two hours ago.
  const thinTime = new Date(Date.now() - 2 * 3600_000).toISOString();
  const thin = thinRun(thinTime);
  await insertBrand(db, 'seed_rep_thin', {
    name: "John's Plumbing & Rooter", website: 'https://johnsplumbing760.com/', city: 'Hesperia, CA', industry: 'plumber', goal: 70,
    aliases: ["John's Plumbing & Rooter", "John's Plumbing and Rooter", 'Johns Plumbing & Rooter'],
    queries: THIN_QUERIES, competitors: ['elementplumbingca.com', '855gotclog.com', 'thompsonfamilyplumbing.com', 'clemmerservicesinc.com'],
    platforms: [], runs: [thin], mentions: [], queryStats: {}, sovHistory: [{ date: thinTime, sov: 22 }], schedule: 24,
  }, 1);
  await insertPromptRuns(db, 'seed_rep_thin', thin);

  // 2. The progress client. The blob keeps the last 30 scans; all 17 fit.
  const scans = progressScans();
  const runs = scans.map(s => countRun(s.id, s.time, s.sov, 100, PROGRESS_QUERIES, 'Summit Ridge Dental'));
  await insertBrand(db, 'seed_rep_progress', {
    name: 'Summit Ridge Dental', website: 'summitridgedental.com', city: 'Boise, ID', industry: 'dentist',
    queries: PROGRESS_QUERIES, competitors: ['Bright Smile Dental'], platforms: ENGINES,
    runs, mentions: [], queryStats: {}, sovHistory: runs.map(r => ({ date: r.time, sov: r.sov })), schedule: 24,
  }, 120);
  for (const run of runs.slice(-2)) await insertPromptRuns(db, 'seed_rep_progress', run);

  // 3. No scan at all.
  await insertBrand(db, 'seed_rep_empty', {
    name: 'Zero Scan Roofing', website: 'zeroscanroofing.com', city: 'Tulsa, OK', industry: 'roofer',
    queries: ['best roofer in tulsa'], competitors: [], platforms: ENGINES, runs: [], mentions: [], queryStats: {}, sovHistory: [], schedule: 24,
  }, 0);

  await db.end();
  if (require.main === module) console.log('seeded seed_rep_thin seed_rep_progress seed_rep_empty');
}

module.exports = { thinRun, countRun, progressScans, PROGRESS_SCANS, THIN_QUERIES, PROGRESS_QUERIES, seedReportClients: main, removeReportClients, REPORT_CLIENT_IDS: IDS };
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
