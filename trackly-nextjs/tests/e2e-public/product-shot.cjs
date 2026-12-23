/**
 * Rebuilds public/product-overview-shot.webp, the product picture on the
 * public money pages (ProductScreenshot and the AI visibility use-case pages).
 *
 * It seeds one local account with one made-up client, "Example HVAC" in
 * Austin, TX (example.com), opens the real Overview and saves the screenshot.
 * Nothing in it is a real person, client or measurement: the account has no
 * name, the rivals are "Rival A/B/C HVAC" and the numbers come from the fixed
 * pattern below. No scan runs and nothing leaves this machine.
 *
 * Needs the same setup as the dashboard suites (local Postgres the app has
 * booted against, production build on :3000):
 *   DATABASE_URL=postgres://postgres@localhost:5432/livesov \
 *   NODE_PATH=$(npm root -g) node tests/e2e-public/product-shot.cjs
 *
 * Env: BASE (default http://localhost:3000), OUT (default the public file).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('pg');
const bcrypt = require('bcryptjs');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const OUT = process.env.OUT || path.join(__dirname, '..', '..', 'public', 'product-overview-shot.webp');
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find((p) => fs.existsSync(p));

const USER_ID = 'seed_shot_1';
const BRAND_ID = 'seed_shot_b1';
const EMAIL = 'shot@test.dev';
const PASSWORD = 'Passw0rd!Passw0rd';
const BRAND = 'Example HVAC';
// The five engines the public copy names.
const ENGINES = ['ChatGPT', 'Claude', 'Gemini', 'Perplexity', 'Grok'];
const RIVALS = ['Rival A HVAC', 'Rival B HVAC', 'Rival C HVAC'];
const QUERIES = [
  'best hvac company in austin',
  'emergency ac repair austin',
  'who installs heat pumps in austin',
  'affordable ac repair near me',
  'austin hvac company with best reviews',
  'ac installation cost austin',
  'same day furnace repair austin',
  'hvac maintenance plan austin',
];
// Answers (out of 8 prompts) that name the client, per engine, oldest scan
// to newest. A fixed pattern, so the picture is the same on every rebuild.
const NAMED = {
  ChatGPT: [3, 4, 4, 5, 5, 6],
  Claude: [2, 3, 3, 4, 4, 5],
  Gemini: [3, 3, 4, 4, 5, 5],
  Perplexity: [2, 2, 3, 3, 4, 4],
  Grok: [1, 1, 1, 2, 2, 2],
};
const SCANS = NAMED.ChatGPT.length;

function buildRun(i) {
  const time = new Date(Date.now() - (SCANS - 1 - i) * 5 * 86400_000 - 2 * 3600_000).toISOString();
  const allResults = [];
  const platforms = {};
  const competitors = {};
  for (const engine of ENGINES) {
    const named = NAMED[engine][i];
    QUERIES.forEach((q, qi) => {
      const mentioned = qi < named;
      const comps = [RIVALS[(qi + engine.length) % 3]];
      competitors[comps[0]] = (competitors[comps[0]] || 0) + 1;
      allResults.push({
        query: q, platform: engine, model: engine.toLowerCase() + '-model', mentioned,
        sentiment: mentioned ? (qi % 3 === 2 ? 'neutral' : 'positive') : undefined,
        position: mentioned ? 1 + (qi % 3) : undefined,
        competitorMentions: comps, citations: [],
        response: mentioned
          ? `**${BRAND}** is a well reviewed HVAC company in Austin. ${comps[0]} is another option.`
          : `Popular choices include ${comps[0]}.`,
      });
    });
    platforms[engine] = { sov: Math.round((named / QUERIES.length) * 100), total: QUERIES.length, mentions: named, errors: 0 };
  }
  const totalM = allResults.filter((r) => r.mentioned).length;
  return {
    id: `run_shot_${i}`, time, date: time, sov: Math.round((totalM / allResults.length) * 100),
    totalM, totalQ: allResults.length, platforms, competitors, citations: {}, allResults,
  };
}

async function seed() {
  const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/livesov' });
  await db.connect();
  await db.query('DELETE FROM rate_limits').catch(() => {});
  for (const t of ['recommendations', 'accuracy_issues', 'brand_facts', 'prompt_runs']) {
    await db.query(`DELETE FROM ${t} WHERE brand_id = $1`, [BRAND_ID]).catch(() => {});
  }
  await db.query('DELETE FROM brands WHERE user_id = $1', [USER_ID]);
  await db.query('DELETE FROM users WHERE email = $1 OR id = $2', [EMAIL, USER_ID]);
  // No name on the account: the greeting then reads "Good morning" alone.
  await db.query(
    `INSERT INTO users (id, email, username, name, password_hash, plan, role, email_verified, settings)
     VALUES ($1, $2, 'example', '', $3, 'agency', 'user', true, '{}')`,
    [USER_ID, EMAIL, await bcrypt.hash(PASSWORD, 10)],
  );
  const runs = Array.from({ length: SCANS }, (_, i) => buildRun(i));
  const data = {
    name: BRAND, website: 'example.com', city: 'Austin, TX', industry: 'HVAC', goal: 70,
    description: `${BRAND} is a made-up home services company used for product pictures.`,
    queries: QUERIES, competitors: RIVALS, platforms: ENGINES,
    runs, mentions: [], queryStats: {}, sovHistory: runs.map((r) => ({ date: r.time, sov: r.sov })),
    schedule: 24,
  };
  await db.query(`INSERT INTO brands (id, user_id, data, created_at) VALUES ($1, $2, $3, NOW() - interval '40 days')`,
    [BRAND_ID, USER_ID, JSON.stringify(data)]);
  let n = 0;
  for (const run of runs) {
    for (const r of run.allResults) {
      await db.query(
        `INSERT INTO prompt_runs (id, brand_id, batch_id, prompt, platform, model, mentioned, sentiment, list_position, citations,
           competitor_mentions, success, response_raw, status, error_message, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, '[]', $10, true, $11, 'done', NULL, $12)`,
        [`pr_shot_${n++}`, BRAND_ID, run.id, r.query, r.platform, r.model, r.mentioned, r.sentiment || null,
          r.position || null, JSON.stringify(r.competitorMentions), r.response, run.time],
      );
    }
  }
  const recs = [
    ['critical', 'open', 'Add your Austin service area to your Google Business Profile', 'AI answers read it for local questions.'],
    ['high', 'open', 'Add an FAQ page answering "emergency ac repair"', 'AI engines quote FAQ pages for urgent service questions.'],
    ['high', 'done', 'Publish a heat pump install guide for Austin', 'A local guide gives AI a page to quote.'],
    ['medium', 'open', 'Ask happy customers for Google reviews', 'Review volume trails the category leader.'],
  ];
  for (const [i, [severity, status, title, description]] of recs.entries()) {
    await db.query(
      `INSERT INTO recommendations (id, brand_id, type, severity, title, description, status, created_at, updated_at)
       VALUES ($1, $2, 'content', $3, $4, $5, $6, NOW() - ($7 || ' hours')::interval, NOW())`,
      [`rec_shot_${i}`, BRAND_ID, severity, title, description, status, String(i + 1)],
    );
  }
  await db.query(
    `INSERT INTO brand_facts (brand_id, fact_key, fact_value, category) VALUES
     ($1, 'phone', '(512) 555-0142', 'contact'), ($1, 'hours', 'Mon-Sat 7am-7pm', 'hours')`, [BRAND_ID]);
  await db.end();
}

async function shoot() {
  // 1232x720 at 1.5x gives 1848x1080: twice the 924x540 box it is shown in.
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  const ctx = await browser.newContext({ viewport: { width: 1232, height: 720 }, deviceScaleFactor: 1.5, reducedMotion: 'reduce' });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('cookie-consent', 'accepted');
      // Dismiss every one-time notice so only the page itself is in the picture.
      localStorage.setItem('livesov_credits_v2_seen:seed_shot_1', '1');
      localStorage.setItem('livesov_credits_v2_seen:anon', '1');
    } catch { /* */ }
  });
  await ctx.addCookies([{ name: 'lvx_ui', value: 'v3', url: BASE }]);
  const page = await ctx.newPage();
  const r = await page.request.post(BASE + '/api/auth/login', { data: { email: EMAIL, password: PASSWORD }, headers: { origin: BASE } });
  if (!r.ok()) throw new Error('login failed ' + r.status());
  await page.goto(BASE + '/dashboard', { waitUntil: 'networkidle' });
  await page.waitForSelector('.v3-main', { timeout: 20000 });
  await page.waitForTimeout(1500);
  const text = await page.evaluate(() => document.body.innerText);
  if (!text.includes(BRAND)) throw new Error('the Overview does not show ' + BRAND);
  // Nothing a real person or the old mock would put in the picture.
  const bad = text.match(/\u2014|\b(Nikhil|Nik|Rathod|Welcome back|Acme)\b/);
  if (bad) throw new Error(`"${bad[0]}" is in the picture`);
  const png = path.join(os.tmpdir(), `product-shot-${process.pid}.png`);
  await page.screenshot({ path: png });
  await browser.close();
  // sharp ships with Next.js, so no extra tool is needed.
  await require('sharp')(png).webp({ quality: 88 }).toFile(OUT);
  fs.unlinkSync(png);
  console.log('wrote', OUT, fs.statSync(OUT).size, 'bytes');
}

seed().then(shoot).catch((e) => { console.error(e); process.exit(1); });
