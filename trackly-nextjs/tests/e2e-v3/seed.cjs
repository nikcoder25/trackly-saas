/**
 * Seeds a local Postgres with one owner account and two brands whose run
 * history, recommendations and accuracy issues exercise every dashboard page.
 * Idempotent: wipes and re-creates the seed rows on every call.
 *
 *   DATABASE_URL=postgres://postgres@localhost:5432/livesov node tests/e2e-v3/seed.cjs
 *
 * The app must have booted once against the database so its migrations have
 * created the tables. Password for every account: Passw0rd!Passw0rd
 *   owner@test.dev  owner plan, two brands with full history
 *   free@test.dev   free plan, out of credits, two brands: one never scanned,
 *                   one over the plan limit (locked)
 *   new@test.dev    trial, no brands (onboarding)
 */
const { Client } = require('pg');
const bcrypt = require('bcryptjs');

const EMAIL = 'owner@test.dev';
const PASSWORD = 'Passw0rd!Passw0rd';
const USER_ID = 'seed_owner_1';
const ENGINES = ['ChatGPT', 'Claude', 'Gemini', 'Perplexity', 'Grok', 'Google AI Overview', 'Google AI Mode'];
// In the main brand's latest scan Perplexity fails every answer the way a
// provider out of credits does, so the Overview shows its no-answer state.
const FAILED_ENGINE = 'Perplexity';
const FAILED_MSG = "Perplexity account can't serve requests (HTTP 401): You exceeded your current quota.";
const RIVALS = ['Polar Air Pros', 'Summit Heating', 'BlueFlame HVAC'];
const QUERIES = [
  'best hvac company in denver',
  'emergency furnace repair denver',
  'who installs heat pumps in denver',
  'affordable ac repair near me denver',
  'denver hvac company with best reviews',
  'polar air pros vs cool breeze hvac',
  'which hvac company in the denver metro area offers the fastest same day emergency furnace and ac repair service',
];
// The second client tracks its own prompts, so a client switch visibly swaps
// every list (owner rule: a tab shows only the selected client's data).
const QUERIES_2 = [
  'best plumber in boulder',
  'emergency plumber boulder co',
  'water heater installation boulder',
];
const CITES = ['legendoztransportationservicesdetroitmetro.com', 'yelp.com', 'angi.com', 'coolbreezehvac.com', 'reddit.com', 'bbb.org', 'homeadvisor.com', 'google.com'];

// Deterministic pseudo-random so screenshots are stable run to run.
let seed = 42;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function buildRun(i, total, brandName, failEngine, queries = QUERIES) {
  const time = new Date(Date.now() - (total - 1 - i) * 3 * 86400_000 - 2 * 3600_000).toISOString();
  const allResults = [];
  const platforms = {};
  const competitors = {};
  const citations = {};
  for (const engine of ENGINES) {
    // Grok is the deliberate weak spot; everything else improves over time.
    const base = engine === 'Grok' ? 0.12 : 0.32 + i * 0.03 + (engine === 'ChatGPT' ? 0.1 : 0);
    let m = 0;
    if (engine === failEngine) {
      for (const q of queries) {
        allResults.push({
          query: q, platform: engine, model: engine.toLowerCase() + '-model', mentioned: false, sentiment: 'neutral',
          competitorMentions: [], citations: [], response: '', error: true, errorMessage: FAILED_MSG,
        });
      }
      platforms[engine] = { sov: 0, total: queries.length, mentions: 0, errors: queries.length };
      continue;
    }
    for (const q of queries) {
      const mentioned = rnd() < base;
      if (mentioned) m++;
      const comps = RIVALS.filter(() => rnd() < 0.35);
      for (const c of comps) competitors[c] = (competitors[c] || 0) + 1;
      const cits = CITES.filter(() => rnd() < 0.3).map(d => `https://${d}/${q.split(' ')[0]}`);
      for (const c of cits) { const h = new URL(c).hostname; citations[h] = (citations[h] || 0) + 1; }
      allResults.push({
        query: q, platform: engine, model: engine.toLowerCase() + '-model', mentioned,
        sentiment: mentioned ? (rnd() < 0.7 ? 'positive' : 'neutral') : undefined,
        position: mentioned ? 1 + Math.floor(rnd() * 3) : undefined,
        competitorMentions: comps, citations: cits,
        // Real engine answers are Markdown with [n] citation markers.
        // Google AI Overview writes business cards: bold name, the name again,
        // then a rating with a dot in it. The quote must keep "(5.0 stars)"
        // whole and name the client once.
        response: mentioned && engine === 'Google AI Overview'
          ? `Here are top rated options:\n\n* **${brandName}** ${brandName} (5.0 stars) is praised by Dr. Lee and other U.S. customers for fast, honest repairs.\n* ${comps.join(', ') || 'Others'} (4.7 stars) also serve the area.`
          : mentioned
          ? `## Top picks\n1. **${brandName}** is a well reviewed HVAC company in Denver [1].\n2. ${comps.join(', ') || 'Others'} are also options [2, 3].`
          : `Popular choices include **${comps.join(', ') || 'several local firms'}** [1].`,
      });
    }
    platforms[engine] = { sov: Math.round((m / queries.length) * 100), total: queries.length, mentions: m, errors: 0 };
  }
  const totalM = allResults.filter(r => r.mentioned).length;
  return {
    id: `run_${brandName.replace(/\W/g, '')}_${i}`, time, date: time,
    sov: Math.round((totalM / allResults.length) * 100), totalM, totalQ: allResults.length,
    platforms, competitors, citations, allResults,
  };
}

async function ensureFanout(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS prompt_fanout (
    id TEXT PRIMARY KEY, prompt_run_id TEXT NOT NULL, brand_id TEXT NOT NULL, prompt TEXT NOT NULL,
    platform TEXT NOT NULL, fanout_query TEXT NOT NULL, position INT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
}

// Sources AI cites: rows in the citations table (one per cited URL per
// answer), the page's source of truth. Split hosts of one site (m.yelp.com,
// request.angi.com, book./pro.housecallpro.com), sites that share the
// client's name, local rivals, a long domain, 30 other sites so the table
// pages, sites cited once, and one site cited 40 days ago (90 day range
// only). Brand 2 never has its own site cited (honest empty state) and has
// a site no other brand has, for the switcher check.
const SOURCE_POOLS = {
  seed_brand_1: [
    ['coolbreezehvac.com', 0.35], ['bbb.org', 0.3], ['m.yelp.com', 0.2], ['yelp.com', 0.1], ['angi.com', 0.12],
    ['request.angi.com', 0.08], ['thumbtack.com', 0.22], ['mapquest.com', 0.15], ['expertise.com', 0.12],
    ['google.com', 0.25], ['facebook.com', 0.1], ['book.housecallpro.com', 0.08], ['pro.housecallpro.com', 0.04],
    ['reddit.com', 0.06], ['denverheatingandcooling.com', 0.1], ['milehighhvac.com', 0.08],
    ['coolbreezeheatingdallas.com', 0.05], ['coolbreezeairtx.com', 0.03],
    ['legendoztransportationservicesdetroitmetro.com', 0.05],
    ...Array.from({ length: 30 }, (_, i) => [`denver-home-guide-${String(i + 1).padStart(2, '0')}.com`, 0.05]),
  ],
  seed_brand_2: [
    ['thumbtack.com', 0.3], ['homeadvisor.com', 0.2], ['boulderplumbingpros.com', 0.15], ['google.com', 0.2],
    ['boulder-only-source-b.com', 0.2],
  ],
};
const ONCE = { seed_brand_1: Array.from({ length: 8 }, (_, i) => `one-time-mention-${i + 1}.com`), seed_brand_2: ['boulder-once.com'] };

async function seedCitations(db, b) {
  await db.query('DELETE FROM citations WHERE brand_id = $1', [b.id]);
  const pool = SOURCE_POOLS[b.id] || [];
  let s = b.id === 'seed_brand_1' ? 7 : 11;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const runs = (await db.query("SELECT id, prompt, platform, created_at FROM prompt_runs WHERE brand_id = $1 AND success AND id !~ '_h[0-9]+$' ORDER BY id", [b.id])).rows;
  const rows = [];
  runs.forEach((pr, i) => {
    let pos = 0;
    for (const [host, p] of pool) if (r() < p) rows.push([pr, host, ++pos, pr.created_at]);
    const once = (ONCE[b.id] || [])[i];
    if (once) rows.push([pr, once, ++pos, pr.created_at]);
  });
  if (b.id === 'seed_brand_1' && runs[0]) {
    rows.push([runs[0], 'cited-forty-days-ago.com', 9, new Date(Date.now() - 40 * 86400_000)]);
    rows.push([runs[1], 'cited-forty-days-ago.com', 9, new Date(Date.now() - 40 * 86400_000)]);
  }
  for (const [pr, host, pos, at] of rows) {
    await db.query(
      `INSERT INTO citations (id, prompt_run_id, brand_id, prompt, platform, url, domain, position, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
      [`cit_${pr.id}_${host}`, pr.id, b.id, pr.prompt, pr.platform, `https://${host}/${b.id}`, host.replace(/^www\./, ''), pos, at],
    );
  }
  // A real NAP audit for brand 1 that checked bbb.org (matches) and
  // thumbtack.com (wrong phone); mapquest and expertise stay unchecked.
  await db.query(`CREATE TABLE IF NOT EXISTS nap_audits (
      id UUID PRIMARY KEY, user_id TEXT NOT NULL, brand_id TEXT, label TEXT NOT NULL, canonical JSONB NOT NULL,
      urls TEXT[] NOT NULL, status TEXT NOT NULL DEFAULT 'done', error TEXT, schedule TEXT NOT NULL DEFAULT 'off',
      score INTEGER, summary JSONB, duplicates JSONB NOT NULL DEFAULT '[]'::jsonb, results JSONB NOT NULL DEFAULT '[]'::jsonb,
      history JSONB NOT NULL DEFAULT '[]'::jsonb, overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
      progress_done INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ, last_run_at TIMESTAMPTZ)`);
  await db.query('DELETE FROM nap_audits WHERE brand_id = $1', [b.id]);
  if (b.id === 'seed_brand_1') {
    const urls = ['https://www.bbb.org/us/co/denver/profile/hvac/cool-breeze-hvac', 'https://www.thumbtack.com/co/denver/hvac/cool-breeze-hvac'];
    const field = { status: 'match' };
    const results = [
      { url: urls[0], httpStatus: 200, reachable: true, extracted: {}, fields: { name: field, phone: field, address: field, postcode: field, suite: field }, tags: [], matchScore: 100 },
      { url: urls[1], httpStatus: 200, reachable: true, extracted: {}, fields: { name: field, phone: { status: 'mismatch' }, address: field, postcode: field, suite: field }, tags: ['wrong phone'], matchScore: 70 },
    ];
    await db.query(
      `INSERT INTO nap_audits (id, user_id, brand_id, label, canonical, urls, status, score, summary, results, last_run_at, created_at)
       VALUES ('00000000-0000-4000-8000-00000000c001', $1, $2, 'Cool Breeze listings', $3, $4, 'done', 85, $5, $6, NOW() - interval '4 days', NOW() - interval '4 days')`,
      [USER_ID, b.id, JSON.stringify({ name: b.name, phone: '(303) 555-0142' }), urls,
        JSON.stringify({ total: 2, clean: 1, withIssues: 1, deadLinks: 0, blocked: 0, avgScore: 85 }), JSON.stringify(results)],
    );
  }
  await seedAudits(db, b);
}

/**
 * Audits area (v3): page checks, city audits and a listings check with no
 * client. Brand 1 has page checks, a listings check and no city audit;
 * brand 2 has a city audit, no listings check, and an old page check with
 * no client whose domain is its website (linked at read time). One page
 * check of livesov.com belongs to no client ("Not linked to a client").
 */
async function seedAudits(db, b) {
  await db.query(`CREATE TABLE IF NOT EXISTS page_audits (
      id UUID PRIMARY KEY, user_id TEXT NOT NULL, brand_id TEXT, url TEXT NOT NULL, host TEXT NOT NULL DEFAULT '',
      score INTEGER NOT NULL, title TEXT, result JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db.query(`CREATE TABLE IF NOT EXISTS geo_audits (
      id UUID PRIMARY KEY, user_id TEXT NOT NULL, brand_id TEXT NOT NULL, regions TEXT[] NOT NULL,
      prompts TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[], prompts_count INTEGER NOT NULL DEFAULT 0,
      total_expected INTEGER NOT NULL DEFAULT 0, received INTEGER NOT NULL DEFAULT 0, mentions_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'queued', error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ, completed_at TIMESTAMPTZ)`);
  await db.query('ALTER TABLE geo_audits ADD COLUMN IF NOT EXISTS mention_rate NUMERIC');
  // Same shape POST /api/geo-audit saves.
  const pageResult = (url, score) => JSON.stringify({
    url, overallScore: score,
    categories: [
      { name: 'Content Structure', score: Math.min(100, score + 10), findings: ['Has clear H1 heading', 'Missing FAQ section - adding questions in headings helps AI citation'] },
      { name: 'Schema & Structured Data', score: Math.max(0, score - 30), findings: ['No JSON-LD structured data found'] },
      { name: 'AI Readability', score, findings: ['Paragraphs have good depth'] },
    ],
    recommendations: ['Add LocalBusiness JSON-LD with your name, address and phone.', 'Add an FAQ section with real customer questions.'],
    meta: { title: 'Seed page', description: '', wordCount: 800, fetchTimeMs: 300 },
  });
  if (b.id === 'seed_brand_1') {
    await db.query("DELETE FROM page_audits WHERE user_id = $1 AND (brand_id IS NULL OR brand_id = ANY($2))", [USER_ID, ['seed_brand_1', 'seed_brand_2']]);
    await db.query('DELETE FROM geo_audits WHERE user_id = $1', [USER_ID]).catch(() => {});
    await db.query("DELETE FROM nap_audits WHERE id = '00000000-0000-4000-8000-00000000c0f1'");
    const rows = [
      ['00000000-0000-4000-8000-0000000a0001', 'seed_brand_1', 'https://coolbreezehvac.com/', 72, 3],
      ['00000000-0000-4000-8000-0000000a0002', 'seed_brand_1', 'https://coolbreezehvac.com/', 58, 20],
      ['00000000-0000-4000-8000-0000000a0003', null, 'https://livesov.com', 64, 9],
      ['00000000-0000-4000-8000-0000000a0004', null, 'https://www.aspenplumbing.com/contact', 47, 12],
    ];
    for (const [id, brand, url, score, days] of rows) {
      await db.query(
        `INSERT INTO page_audits (id, user_id, brand_id, url, host, score, title, result, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'Seed page', $7, NOW() - ($8 || ' days')::interval)`,
        [id, USER_ID, brand, url, new URL(url).hostname.replace(/^www\./, ''), score, pageResult(url, score), String(days)],
      );
    }
    // A listings check saved before checks were tied to a client, for a
    // site no client has: stays listed under "Not linked to a client".
    await db.query(
      `INSERT INTO nap_audits (id, user_id, brand_id, label, canonical, urls, status, score, summary, results, last_run_at, created_at)
       VALUES ('00000000-0000-4000-8000-00000000c0f1', $1, NULL, 'Old listings check', $2, $3, 'done', 60, $4, '[]'::jsonb, NOW() - interval '40 days', NOW() - interval '40 days')`,
      [USER_ID, JSON.stringify({ name: 'Livesov', website: 'livesov.com' }), ['https://www.yelp.com/biz/livesov'],
        JSON.stringify({ total: 1, clean: 0, withIssues: 1, deadLinks: 0, blocked: 0, avgScore: 60 })],
    );
  }
  if (b.id === 'seed_brand_2') {
    await db.query(
      `INSERT INTO geo_audits (id, user_id, brand_id, regions, prompts, prompts_count, total_expected, received, mentions_count,
                               mention_rate, status, created_at, started_at, completed_at)
       VALUES ('00000000-0000-4000-8000-0000000b0001', $1, $2, ARRAY['Boulder, CO','Denver, CO'], ARRAY['best plumber in boulder'], 1, 10, 10, 4,
               0.4, 'done', NOW() - interval '6 days', NOW() - interval '6 days', NOW() - interval '6 days')`,
      [USER_ID, b.id],
    );
  }
}

async function main() {
  const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/livesov' });
  await db.connect();
  const hash = await bcrypt.hash(PASSWORD, 10);
  // Login and refresh limits live in Postgres (rate_limits) and outlast a
  // run. Without this, running the user-story suite and then this one within
  // 15 minutes spends the owner account's 10 sign-ins, and the next sign-in
  // here gets 429 halfway through. Re-seeding resets them like every other
  // seed row (the user-story setup does the same).
  await db.query('DELETE FROM rate_limits').catch(() => {});
  await db.query('DELETE FROM users WHERE email = $1 OR id = $2', [EMAIL, USER_ID]);
  await db.query(`DELETE FROM brands WHERE user_id = $1`, [USER_ID]);
  await db.query(
    `INSERT INTO users (id, email, username, name, password_hash, plan, role, email_verified, settings)
     VALUES ($1, $2, 'nikowner', 'Nik Owner', $3, 'owner', 'admin', true, '{}')`,
    [USER_ID, EMAIL, hash],
  );
  const brands = [
    { id: 'seed_brand_1', name: 'Cool Breeze HVAC', city: 'Denver', website: 'coolbreezehvac.com', runs: 8, goal: 70 },
    // Brand 2 has no SOV goal, so the Overview hides the goal bar and line.
    { id: 'seed_brand_2', name: 'Aspen Plumbing Co', city: 'Boulder', website: 'aspenplumbing.com', runs: 3, queries: QUERIES_2 },
  ];
  for (const b of brands) {
    await db.query('DELETE FROM recommendations WHERE brand_id = $1', [b.id]);
    await db.query('DELETE FROM accuracy_issues WHERE brand_id = $1', [b.id]);
    await db.query('DELETE FROM alert_rules WHERE brand_id = $1', [b.id]);
    await db.query('DELETE FROM brand_facts WHERE brand_id = $1', [b.id]);
    await db.query('DELETE FROM brands WHERE id = $1', [b.id]);
    const queries = b.queries || QUERIES;
    const runs = Array.from({ length: b.runs }, (_, i) => buildRun(i, b.runs, b.name, b.id === 'seed_brand_1' && i === b.runs - 1 ? FAILED_ENGINE : null, queries));
    const data = {
      name: b.name, website: b.website, city: b.city, industry: 'HVAC', ...(b.goal ? { goal: b.goal } : {}),
      description: `${b.name} is a family owned home services company.`,
      queries, competitors: RIVALS, platforms: ENGINES,
      runs, mentions: [], queryStats: {}, sovHistory: runs.map(r => ({ date: r.time, sov: r.sov })),
      schedule: 24,
    };
    await db.query(
      `INSERT INTO brands (id, user_id, data, created_at) VALUES ($1, $2, $3, NOW() - interval '30 days')`,
      [b.id, USER_ID, JSON.stringify(data)],
    );
    // prompt_runs mirrors every scan (one batch per scan, failed answers as
    // success = false), so the Prompts tab has a real previous window to
    // compare against. Recommendations and global search read it too.
    await db.query('DELETE FROM prompt_runs WHERE brand_id = $1', [b.id]);
    await db.query('DELETE FROM prompt_fanout WHERE brand_id = $1', [b.id]).catch(() => {});
    let pr = 0, older = 0;
    for (const [ri, run] of runs.entries()) {
      const recent = ri >= runs.length - 2;
      for (const r of run.allResults) {
        const id = recent && !r.error ? `pr_${b.id}_${pr++}` : `pr_${b.id}_h${older++}`;
        await db.query(
          `INSERT INTO prompt_runs (id, brand_id, batch_id, prompt, platform, model, mentioned, sentiment, list_position, citations,
             competitor_mentions, success, response_raw, status, error_message, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
          [id, b.id, run.id, r.query, r.platform, r.model, r.mentioned, r.sentiment || null, r.position || null,
            JSON.stringify(r.citations), JSON.stringify(r.competitorMentions), !r.error, r.response,
            r.error ? 'failed' : 'done', r.error ? r.errorMessage : null, run.time],
        );
      }
    }
    // Hidden searches: the follow-up searches Gemini reported for the last
    // two scans (only Gemini reports them, as in production).
    const hidden = b.id === 'seed_brand_1'
      ? [['hvac companies denver reviews', 0], ['denver furnace repair same day', 1], ['heat pump installers denver co', 2], ['hvac company denver bbb rating', 0]]
      : [['boulder plumbers open now', 0], ['water heater installers boulder', 2]];
    await ensureFanout(db);
    let fo = 0;
    for (const run of runs.slice(-2)) {
      for (const [q, qi] of hidden) {
        await db.query(
          `INSERT INTO prompt_fanout (id, prompt_run_id, brand_id, prompt, platform, fanout_query, position, created_at)
           VALUES ($1, $2, $3, $4, 'Gemini', $5, 1, $6)`,
          [`fo_${b.id}_${fo++}`, `pr_${b.id}_fanout_${fo}`, b.id, queries[qi], q, run.time]);
      }
    }
    // Citations come from the answered rows of the last two scans, the same
    // rows (same ids) the Sources suite was written against.
    await seedCitations(db, b);
    const recs = [
      ['critical', 'Get listed on Angi with your Denver service area', 'Angi is cited in 1 of 3 answers for your category.'],
      ['high', 'Add an FAQ page answering "emergency furnace repair"', 'AI engines quote FAQ pages for urgent service questions.'],
      ['high', 'Fix your opening hours on Yelp', 'Two engines repeat the wrong hours from Yelp.'],
      ['medium', 'Publish a heat pump install guide for Denver', 'Rivals win this prompt with a local guide.'],
      ['low', 'Ask happy customers for Google reviews', 'Review volume trails the category leader.'],
    ];
    let n = 0;
    for (const [severity, title, description] of recs) {
      await db.query(
        `INSERT INTO recommendations (id, brand_id, type, severity, title, description, status, created_at)
         VALUES ($1, $2, 'content', $3, $4, $5, 'open', NOW() - ($6 || ' hours')::interval)`,
        [`rec_${b.id}_${n}`, b.id, severity, title, description, String(n++)],
      );
    }
    // One move already done today, so the Overview shows "1 of 3 done".
    await db.query(
      `INSERT INTO recommendations (id, brand_id, type, severity, title, description, status, created_at, updated_at)
       VALUES ($1, $2, 'content', 'high', 'Claim your Bing Places listing', 'Copilot reads Bing Places for local answers.', 'done', NOW() - interval '2 days', NOW())`,
      [`rec_${b.id}_done`, b.id]);
    // A recommendation left over from before prompts were cleaned up: it names
    // a prompt the brand no longer tracks, so regenerating should retire it.
    await db.query(
      `INSERT INTO recommendations (id, brand_id, prompt, type, severity, title, description, status, created_at)
       VALUES ($1, $2, 'top 10 transportation companies detroit', 'query_blind_spot', 'medium',
               'Never mentioned for "top 10 Transportation companies Detroit" (+49 more)',
               'Stale row from an old prompt list.', 'open', NOW() - interval '20 days')`,
      [`rec_${b.id}_stale`, b.id]);
    await db.query(
      `INSERT INTO brand_facts (brand_id, fact_key, fact_value, category) VALUES
       ($1, 'phone', '(303) 555-0142', 'contact'), ($1, 'hours', 'Mon-Sat 7am-7pm', 'hours')`, [b.id]);
    await db.query(
      `INSERT INTO accuracy_issues (brand_id, platform, fact_key, expected, found, severity, category, explanation, query, date, fixed)
       VALUES ($1, 'Gemini', 'hours', 'Mon-Sat 7am-7pm', 'Open 24/7', 'high', 'hours', 'Gemini says you are open 24/7.', $2, NOW(), false),
              ($1, 'Grok', 'phone', '(303) 555-0142', '(303) 555-0100', 'medium', 'contact', 'Grok lists an old phone number.', $2, NOW(), true)`,
      [b.id, QUERIES[1]],
    );
  }
  await seedUrlRivalsBrand(db);
  // Edge-state accounts for the empty, locked and low-balance screens.
  const extra = [
    { id: 'seed_free_1', email: 'free@test.dev', name: 'Fran Free', plan: 'free' },
    { id: 'seed_new_1', email: 'new@test.dev', name: 'Nia New', plan: 'trial' },
  ];
  for (const u of extra) {
    await db.query('DELETE FROM brands WHERE user_id = $1', [u.id]);
    await db.query('DELETE FROM usage_counters WHERE user_id = $1', [u.id]);
    await db.query('DELETE FROM users WHERE email = $1 OR id = $2', [u.email, u.id]);
    await db.query(
      `INSERT INTO users (id, email, username, name, password_hash, plan, role, email_verified, settings, trial_ends_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'user', true, '{}', NOW() + interval '5 days')`,
      [u.id, u.email, u.email.split('@')[0], u.name, hash, u.plan],
    );
  }
  const fresh = { name: 'Fresh Bakery', website: 'freshbakery.com', city: 'Austin', industry: 'Bakery', queries: QUERIES.slice(0, 3), competitors: [], runs: [] };
  const lockedRuns = Array.from({ length: 2 }, (_, i) => buildRun(i, 2, 'Locked Cafe'));
  const locked = { name: 'Locked Cafe', website: 'lockedcafe.com', city: 'Austin', industry: 'Cafe', queries: QUERIES, competitors: RIVALS, runs: lockedRuns };
  await db.query(`INSERT INTO brands (id, user_id, data, created_at) VALUES ('seed_free_b1', 'seed_free_1', $1, NOW() - interval '3 days'), ('seed_free_b2', 'seed_free_1', $2, NOW() - interval '1 day')`,
    [JSON.stringify(fresh), JSON.stringify(locked)]);
  await db.query(
    `INSERT INTO usage_counters (user_id, period_month, monthly_used, daily_date, manual_daily_used)
     VALUES ('seed_free_1', date_trunc('month', NOW())::date, 99999, CURRENT_DATE, 0)`);

  await db.end();
  console.log('seeded', EMAIL, 'free@test.dev', 'new@test.dev');
}

/**
 * Third owner brand for the Competitors tabs. Its rivals were saved as web
 * addresses (the real-world bug: they never matched, every rival read 0),
 * AI cites booking, news and equipment-brand sites next to it, and its
 * answer rows go back further than the stored scans (the Trend chart used to
 * start late).
 */
const URL_RIVALS = ['bryant.com/en/us', 'aireserv.com/billings', 'aireserv.com/'];
const BIG_SKY_CITES = {
  'polarairpros.com': 9, 'book.housecallpro.com': 7, 'markets.financialcontent.com': 5, 'todayshomeowner.com': 4,
  'www.lennox.com': 4, 'frostyairbillings.com': 3, 'yelp.com': 6, 'bigskyheating.com': 8,
};
async function seedUrlRivalsBrand(db) {
  const id = 'seed_brand_3';
  const name = 'Big Sky Heating';
  for (const t of ['recommendations', 'accuracy_issues', 'alert_rules', 'brand_facts', 'citations', 'prompt_runs']) {
    await db.query(`DELETE FROM ${t} WHERE brand_id = $1`, [id]).catch(() => {});
  }
  await db.query('DELETE FROM brands WHERE id = $1', [id]);
  const engines = ENGINES.filter(e => e !== 'Grok');
  const answer = (j, q, e, k) => {
    // Bryant is named in a third of answers, Aire Serv of Billings in a quarter.
    const bryant = (j + e.length) % 3 === 0;
    const aire = (j + e.length) % 4 === 0;
    const me = ((j * 7 + e.length) % 10) < 2 + (k % 5);
    const names = [me && `**${name}**`, bryant && 'Bryant', aire && 'Aire Serv of Billings'].filter(Boolean);
    return { mentioned: me, text: names.length ? `For "${q}", AI suggests ${names.join(', ')}.` : 'Several local firms serve Billings.' };
  };
  const mkRun = (k, daysAgo) => {
    const time = new Date(Date.now() - daysAgo * 86400_000 - 3 * 3600_000).toISOString();
    const allResults = [];
    let j = k;
    for (const e of ENGINES) {
      for (const q of QUERIES.slice(0, 4)) {
        j++;
        if (e === 'Grok') {
          allResults.push({ query: q, platform: e, mentioned: false, response: '', error: true, errorMessage: 'Grok request failed (HTTP 429): rate limit' });
          continue;
        }
        const a = answer(j, q, e, k);
        allResults.push({ query: q, platform: e, mentioned: a.mentioned, response: a.text, raw: a.text, competitorMentions: [], citations: [] });
      }
    }
    const m = allResults.filter(r => r.mentioned).length;
    return { id: `run_bigsky_${k}`, time, date: time, sov: Math.round((m / allResults.length) * 100), totalM: m, totalQ: allResults.length, platforms: {}, competitors: {}, citations: {}, allResults };
  };
  // Stored scans: the last 4 (every 3 days). Older scans exist only as answer rows.
  const runs = [9, 6, 3, 0].map((d, k) => mkRun(k + 10, d));
  const data = {
    name, website: 'bigskyheating.com', city: 'Billings', industry: 'HVAC', goal: 60,
    queries: QUERIES.slice(0, 4), competitors: URL_RIVALS, platforms: ENGINES,
    runs, mentions: [], queryStats: {}, sovHistory: runs.map(r => ({ date: r.time, sov: r.sov })), schedule: 72,
  };
  await db.query(`INSERT INTO brands (id, user_id, data, created_at) VALUES ($1, $2, $3, NOW() - interval '29 days')`, [id, USER_ID, JSON.stringify(data)]);
  let pr = 0;
  const addRows = async (batch, time, results) => {
    for (const r of results) {
      await db.query(
        `INSERT INTO prompt_runs (id, brand_id, prompt, platform, model, mentioned, success, error_message, batch_id, response_raw, status, created_at)
         VALUES ($1, $2, $3, $4, 'm', $5, $6, $7, $8, $9, 'done', $10)`,
        [`pr_${id}_${pr++}`, id, r.query, r.platform, !!r.mentioned, !r.error, r.error ? r.errorMessage : null, batch, r.error ? null : r.response, time],
      );
    }
  };
  // Archived scans 27, 21 and 15 days ago (not in the stored blob any more).
  for (const [k, d] of [[1, 27], [2, 21], [3, 15]]) { const r = mkRun(k, d); await addRows(r.id, r.time, r.allResults); }
  for (const r of runs) await addRows(r.id, r.time, r.allResults);
  let c = 0;
  for (const [host, n] of Object.entries(BIG_SKY_CITES)) {
    for (let i = 0; i < n; i++) {
      await db.query(
        `INSERT INTO citations (id, prompt_run_id, brand_id, prompt, platform, url, domain, position, created_at)
         VALUES ($1, $2, $3, 'q', 'ChatGPT', $4, $5, 1, NOW() - ($6 || ' days')::interval)`,
        [`cit_${id}_${c}`, `pr_${id}_${c}`, id, `https://${host}/p${i}`, host, String(i % 20)],
      );
      c++;
    }
  }
}

main().catch(e => { console.error(e); process.exit(1); });
