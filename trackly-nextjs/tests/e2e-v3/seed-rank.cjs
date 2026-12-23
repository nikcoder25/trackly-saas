/**
 * Seeds rank tracking rows for owner@test.dev so the v3 Rank tracking tabs
 * have real-shaped data. Needs the rt_* tables, which the app creates on its
 * first rank request (tests/e2e-v3/rank.cjs makes that request first).
 *
 *   Cool Breeze HVAC  coolbreezehvac.com, NOT linked yet (brand_id NULL): the
 *                     app links it by domain on first use. 16 keywords, 12
 *                     weekly checks, 2 not rechecked for 20 days, 1 stored
 *                     with the doubled location name.
 *   Aspen Plumbing    aspenplumbing.com, linked. 4 keywords, 3 checks.
 *   Summit Roofing    a brand with no website (the "no site yet" state).
 *   oldagency-site.com  a tracked site no brand matches: stays unlinked, so it
 *                     is one of the owner's own websites (own-sites.cjs).
 *
 * Idempotent: removes the seed rows and inserts them again.
 */
const { Client } = require('pg');

const ACCOUNT = 'seed_owner_1';
const DAY = 86400_000;
const LOC = { code: 1014221, name: 'Denver,Colorado,United States' };
const LOC_DOUBLED = 'Denver,Denver,Colorado,United States';
const BOULDER = { code: 1014217, name: 'Boulder,Colorado,United States' };

// Weekly ranks, oldest first (12 weeks). null = not in the top 30.
const COOL = [
  ['best hvac company in denver', [6, 5, 5, 4, 4, 3, 3, 2, 2, 1, 1, 1], { starred: true }],
  ['emergency furnace repair denver', [14, 12, 12, 11, 10, 9, 8, 7, 6, 5, 4, 2], { starred: true }],
  ['who installs heat pumps in denver', [null, null, 28, 25, 24, 22, 20, 21, 22, 22, 21, 8], {}],
  ['affordable ac repair near me denver', [9, 9, 8, 8, 9, 9, 10, 10, 9, 9, 9, 13], {}],
  ['denver hvac company with best reviews', [3, 3, 3, 2, 2, 2, 2, 2, 3, 3, 3, 3], { doubled: true }],
  ['furnace installation denver', [18, 17, 16, 16, 15, 15, 14, 14, 13, 12, 12, 11], {}],
  ['ac installation denver', [7, 7, 6, 6, 6, 5, 5, 5, 5, 4, 4, 4], {}],
  ['heat pump repair denver', [null, null, null, null, null, null, null, null, null, null, null, null], {}],
  ['ductless mini split denver', [25, 24, 22, 20, 19, 18, 17, 16, 16, 15, 15, 16], {}],
  ['hvac maintenance plan denver', [11, 11, 10, 10, 9, 9, 9, 8, 8, 8, 7, 7], {}],
  ['boiler repair denver', [null, null, null, 29, 27, 26, 26, 25, 24, 23, 22, 24], {}],
  ['commercial hvac denver', [8, 8, 8, 9, 9, 9, 9, 10, 10, 10, 9, 9], {}],
  ['thermostat installation denver', [4, 4, 4, 4, 4, 3, 3, 3, 3, 3, 3, 3], {}],
  ['air duct cleaning denver', [null, null, null, null, null, null, null, null, null, null, null, null], {}],
  // Not rechecked since their week 10 check: they keep their last rank.
  ['water heater repair denver', [5, 5, 4, 4, 4, 3, 3, 3, 3, 3], { stale: true }],
  ['emergency ac repair denver', [12, 11, 11, 10, 10, 9, 9, 8, 8, 7], { stale: true }],
];
const ASPEN = [
  ['plumber boulder', [9, 7, 5]],
  ['water heater installation boulder', [15, 14, 12]],
  ['drain cleaning boulder', [null, 30, 27]],
  ['emergency plumber boulder', [4, 4, 3]],
];

async function seedRank(db) {
  const has = await db.query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'rt_websites'`);
  if (!has.rows.length) throw new Error('rt_websites is missing: make one rank request so the app creates the tables, then seed again.');
  await db.query(`DELETE FROM rt_alert_log WHERE account_id = $1`, [ACCOUNT]);
  await db.query(`DELETE FROM rt_alert_rules WHERE account_id = $1`, [ACCOUNT]);
  await db.query(`DELETE FROM rt_reports WHERE account_id = $1`, [ACCOUNT]);
  await db.query(`DELETE FROM rt_client_users WHERE account_id = $1`, [ACCOUNT]);
  await db.query(`DELETE FROM rt_websites WHERE account_id = $1`, [ACCOUNT]);
  await db.query(`DELETE FROM brands WHERE id = 'seed_brand_3'`);
  await db.query(
    `INSERT INTO brands (id, user_id, data, created_at) VALUES ('seed_brand_3', $1, $2, NOW() - interval '2 days')`,
    [ACCOUNT, JSON.stringify({ name: 'Summit Roofing', website: 'https://www.summitroofing.com/', city: 'Golden', industry: 'Roofing', queries: [], competitors: [], runs: [] })]);

  const now = Date.now();
  const weekAt = (i, n) => new Date(now - (n - 1 - i) * 7 * DAY - 3600_000);

  async function site(id, domain, brandId) {
    await db.query(`INSERT INTO rt_websites (id, account_id, domain, brand_id, created_at) VALUES ($1, $2, $3, $4, NOW() - interval '90 days')`, [id, ACCOUNT, domain, brandId]);
  }
  async function keyword(id, websiteId, kw, loc, ranks, total, opts = {}) {
    await db.query(
      `INSERT INTO rt_keywords (id, website_id, keyword, location_code, location_name, device, frequency, depth, starred, next_check_at, created_at)
       VALUES ($1, $2, $3, $4, $5, 'desktop', 'weekly', 30, $6, $7, NOW() - interval '90 days')`,
      [id, websiteId, kw, loc.code, opts.doubled ? LOC_DOUBLED : loc.name, !!opts.starred,
        // Never due here, stale ones included (stale = old checked_at only), so no
        // scheduler run, in this suite or a unit test sharing the database, picks them up.
        new Date(now + 6 * DAY)]);
    for (let i = 0; i < ranks.length; i++) {
      const r = ranks[i];
      await db.query(
        `INSERT INTO rt_checks (keyword_id, checked_at, rank, url, pages_fetched, provider, cost_usd, credits) VALUES ($1, $2, $3, $4, 1, 'seed', 0, 0)`,
        [id, weekAt(i, total), r, r == null ? null : `https://${opts.domain}/${kw.split(' ').slice(0, 2).join('-')}/`]);
    }
  }

  await site('seed_site_cool', 'coolbreezehvac.com', null);
  const grp = 'seed_grp_cool_core';
  await db.query(`INSERT INTO rt_groups (id, website_id, name) VALUES ($1, 'seed_site_cool', 'Core services')`, [grp]);
  let n = 0;
  for (const [kw, ranks, opts] of COOL) {
    // The stale ones stopped at week 10 of 12, so their last check is ~15 days old.
    await keyword(`seed_kw_cool_${n++}`, 'seed_site_cool', kw, LOC, ranks, 12, { ...opts, domain: 'coolbreezehvac.com' });
  }
  await db.query(`UPDATE rt_keywords SET group_id = $1 WHERE website_id = 'seed_site_cool' AND starred`, [grp]);

  await site('seed_site_aspen', 'aspenplumbing.com', 'seed_brand_2');
  n = 0;
  for (const [kw, ranks] of ASPEN) await keyword(`seed_kw_aspen_${n++}`, 'seed_site_aspen', kw, BOULDER, ranks, 3, { domain: 'aspenplumbing.com' });

  await site('seed_site_old', 'oldagency-site.com', null);
  await keyword('seed_kw_old_0', 'seed_site_old', 'old agency keyword', LOC, [7, 6], 2, { domain: 'oldagency-site.com' });

  // Alerts: one rule per site, a few log rows each.
  await db.query(`INSERT INTO rt_alert_rules (id, account_id, type, threshold, website_id, channels) VALUES
    ('seed_rule_cool', $1, 'enters_top', 3, 'seed_site_cool', ARRAY['email']),
    ('seed_rule_aspen', $1, 'loses', 5, 'seed_site_aspen', ARRAY['email','slack'])`, [ACCOUNT]);
  const log = [
    ['seed_rule_cool', 'seed_kw_cool_1', 'alert', 'emergency furnace repair denver entered the top 3 on coolbreezehvac.com (now 2)', 1],
    [null, 'seed_kw_cool_2', 'event', 'who installs heat pumps in denver gained 13 positions on coolbreezehvac.com (now 8)', 1],
    [null, 'seed_kw_cool_3', 'event', 'affordable ac repair near me denver left the top 10 on coolbreezehvac.com (now 13)', 1],
    [null, 'seed_kw_cool_0', 'event', 'best hvac company in denver reached a new best: 1 on coolbreezehvac.com', 15],
    ['seed_rule_aspen', 'seed_kw_aspen_0', 'alert', 'plumber boulder entered the top 5 on aspenplumbing.com (now 5)', 2],
    [null, 'seed_kw_old_0', 'event', 'old agency keyword entered the top 10 on oldagency-site.com (now 6)', 3],
  ];
  for (const [rule, kw, kind, msg, daysAgo] of log) {
    await db.query(`INSERT INTO rt_alert_log (account_id, rule_id, keyword_id, kind, message, created_at) VALUES ($1, $2, $3, $4, $5, NOW() - ($6 || ' days')::interval)`,
      [ACCOUNT, rule, kw, kind, msg, String(daysAgo)]);
  }

  // Reports and client logins, one per site, so scoping is visible.
  await db.query(`INSERT INTO rt_reports (id, account_id, title, format, website_id, start_date, end_date, created_at) VALUES
    ('seed_rep_cool', $1, 'Cool Breeze November rankings', 'pdf_graphs', 'seed_site_cool', CURRENT_DATE - 60, CURRENT_DATE - 30, NOW() - interval '20 days'),
    ('seed_rep_aspen', $1, 'Aspen rankings', 'csv', 'seed_site_aspen', CURRENT_DATE - 30, CURRENT_DATE, NOW() - interval '3 days')`, [ACCOUNT]);
  await db.query(`INSERT INTO rt_reports (id, account_id, title, format, website_id, schedule, recipients) VALUES
    ('seed_rep_aspen_sched', $1, 'Aspen monthly', 'pdf', 'seed_site_aspen', 'monthly', ARRAY['owner@aspen.test'])`, [ACCOUNT]);
  await db.query(`INSERT INTO rt_client_users (id, account_id, name, email, scope, website_ids, status, token_hash, last_login_at) VALUES
    ('seed_cu_cool', $1, 'Cool Breeze owner', 'owner@coolbreeze.test', 'websites', ARRAY['seed_site_cool'], 'active', 'seed_hash_cool', NOW() - interval '4 days'),
    ('seed_cu_aspen', $1, 'Aspen office', NULL, 'websites', ARRAY['seed_site_aspen'], 'invited', 'seed_hash_aspen', NULL)`, [ACCOUNT]);
}

async function removeExtras(db) {
  await db.query(`DELETE FROM brands WHERE id = 'seed_brand_3'`);
}

module.exports = { seedRank, removeExtras };

if (require.main === module) {
  (async () => {
    const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/livesov' });
    await db.connect();
    await seedRank(db);
    await db.end();
    console.log('seeded rank tracking rows');
  })().catch((e) => { console.error(e); process.exit(1); });
}
