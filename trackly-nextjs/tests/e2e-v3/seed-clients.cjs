/**
 * Accounts for the client switcher suite (client-switcher.cjs), on top of
 * seed.cjs. Idempotent: wipes and re-creates its own rows only.
 *
 *   DATABASE_URL=postgres://postgres:postgres@localhost:5432/livesov node tests/e2e-v3/seed-clients.cjs
 *
 * Password for both: Passw0rd!Passw0rd
 *   clients@test.dev  agency plan, 19 clients: one 43-character name, three
 *                     with no location, one never scanned, one whose latest
 *                     scan failed every answer, one with failed answers that
 *                     must not count, one with a real 0%
 *   few@test.dev      agency plan, 4 clients (no search box)
 */
const { Client } = require('pg');
const bcrypt = require('bcryptjs');

const PASSWORD = 'Passw0rd!Passw0rd';
const ENGINES = ['ChatGPT', 'Claude'];
const MANY = { id: 'seed_clients_1', email: 'clients@test.dev', name: 'Casey Clients' };
const FEW = { id: 'seed_few_1', email: 'few@test.dev', name: 'Fay Few' };

/** scan: [named, answered, failed] of the latest scan; null = never scanned. */
const CLIENTS = [
  ['Legend OZ Transportation Services', 'Detroit', [5, 8, 0]],
  // 43 characters, the longest name in the owner's screenshot family.
  ['Gerald Griffin Heating and Air Conditioning', 'Tulsa', [3, 6, 4]],
  ['Aspen Ridge Plumbing', 'Boulder', [2, 8, 0]],
  ['Big Sky Heating', 'Billings', [6, 8, 2]],
  ['Cool Breeze HVAC', 'Denver', [7, 8, 0]],
  ['Desert Sun Solar', 'Phoenix', [1, 8, 0]],
  ['Evergreen Tree Care', 'Portland', [4, 8, 1]],
  ['Front Range Roofing', 'Denver', [3, 8, 0]],
  ['Harbor Light Dental', '', [0, 8, 0]],
  ['Iron Gate Fence Co', 'Tulsa', [5, 8, 3]],
  ['Juniper Family Law', 'Boise', [2, 8, 0]],
  ['Keystone Garage Doors', 'Pittsburgh', [8, 8, 0]],
  ['Motor City Roofing', 'Detroit', [3, 8, 0]],
  ['North Shore Movers', '', [6, 8, 0]],
  ['Oak Hollow Veterinary Clinic', 'Austin', [1, 4, 4]],
  ['Prairie Wind Electric', '', [5, 8, 0]],
  ['Quick Fix Appliance Repair', 'Tulsa', [4, 8, 0]],
  ['Red Rock Landscaping', 'Sedona', null],
  ['Summit Peak Pest Control', 'Denver', [0, 0, 8]],
].map(([name, city, scan], i) => ({ id: `sw_client_${String(i + 1).padStart(2, '0')}`, name, city, scan }));

const FEW_CLIENTS = [
  ['Willow Creek Bakery', 'Austin', [4, 8, 0]],
  ['Xenia Auto Glass', 'Dayton', [2, 8, 0]],
  ['Yellow Door Realty', '', null],
  ['Zephyr Window Cleaning', 'Reno', [6, 8, 2]],
].map(([name, city, scan], i) => ({ id: `sw_few_${i + 1}`, name, city, scan }));

/** What the switcher must show for a client: the shared score rule. */
function expectedScore(c) {
  if (!c.scan) return 'No scan';
  const [named, answered] = c.scan;
  return answered > 0 ? `${Math.round((named / answered) * 100)}%` : 'No answers';
}

function buildRun(c, [named, answered, failed], daysAgo, tag) {
  const time = new Date(Date.now() - daysAgo * 86400_000 - 3600_000).toISOString();
  const allResults = [];
  const total = answered + failed;
  for (let k = 0; k < total; k++) {
    const base = { query: `best ${c.name.split(' ').pop().toLowerCase()} near me ${Math.floor(k / ENGINES.length) + 1}`, platform: ENGINES[k % ENGINES.length], model: 'm', competitorMentions: [], citations: [] };
    if (k < failed) allResults.push({ ...base, mentioned: false, response: '', error: true, errorMessage: 'Engine request failed (HTTP 429): rate limit' });
    else allResults.push({ ...base, mentioned: k - failed < named, response: k - failed < named ? `**${c.name}** is a good pick.` : 'Several local firms serve the area.' });
  }
  // Stored the way a real scan is: sov over every answer asked. The app
  // rebuilds it on read without the failed ones.
  return {
    id: `run_${c.id}_${tag}`, time, date: time, sov: total ? Math.round((named / total) * 100) : 0,
    totalM: named, totalQ: total, errorCount: failed, platforms: {}, competitors: {}, citations: {}, allResults,
  };
}

function brandData(c) {
  const runs = c.scan
    // An older scan with a different score, so "latest" is really checked.
    ? [buildRun(c, [Math.min(8, c.scan[0] + 2), 8, 0], 6, 'a'), buildRun(c, c.scan, 1, 'b')]
    : [];
  return {
    name: c.name, website: `${c.name.toLowerCase().replace(/[^a-z0-9]+/g, '')}.com`, ...(c.city ? { city: c.city } : {}), industry: 'Home services',
    queries: [...new Set(runs.flatMap(r => r.allResults.map(a => a.query)))].slice(0, 4), competitors: [], platforms: ENGINES,
    runs, mentions: [], queryStats: {}, sovHistory: runs.map(r => ({ date: r.time, sov: r.sov })), schedule: 24,
  };
}

async function seed(dbUrl) {
  const db = new Client({ connectionString: dbUrl || process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/livesov' });
  await db.connect();
  const hash = await bcrypt.hash(PASSWORD, 10);
  for (const [u, list] of [[MANY, CLIENTS], [FEW, FEW_CLIENTS]]) {
    for (const t of ['recommendations', 'accuracy_issues', 'alert_rules', 'brand_facts', 'citations', 'prompt_runs']) {
      await db.query(`DELETE FROM ${t} WHERE brand_id IN (SELECT id FROM brands WHERE user_id = $1)`, [u.id]).catch(() => {});
    }
    await db.query('DELETE FROM brands WHERE user_id = $1', [u.id]);
    await db.query('DELETE FROM users WHERE email = $1 OR id = $2', [u.email, u.id]);
    await db.query(
      `INSERT INTO users (id, email, username, name, password_hash, plan, role, email_verified, settings)
       VALUES ($1, $2, $3, $4, $5, 'agency', 'user', true, '{}')`,
      [u.id, u.email, u.email.split('@')[0], u.name, hash],
    );
    for (const [i, c] of list.entries()) {
      await db.query(`INSERT INTO brands (id, user_id, data, created_at) VALUES ($1, $2, $3, NOW() - ($4 || ' minutes')::interval)`,
        [c.id, u.id, JSON.stringify(brandData(c)), String((list.length - i) * 10)]);
    }
  }
  // Sign-in limits live in Postgres and outlast a run (see seed.cjs).
  await db.query('DELETE FROM rate_limits').catch(() => {});
  await db.end();
}

module.exports = { seed, PASSWORD, MANY, FEW, CLIENTS, FEW_CLIENTS, expectedScore };

if (require.main === module) {
  seed().then(() => console.log('seeded', MANY.email, `(${CLIENTS.length} clients)`, FEW.email, `(${FEW_CLIENTS.length} clients)`))
    .catch(e => { console.error(e); process.exit(1); });
}
