/**
 * Extra rows for the "Fixes to make" suite (fixes.cjs), on top of seed.cjs.
 * Cool Breeze gets fixes of the types the rule engine writes (so steps are
 * built from its seeded scans), the duplicate facts the real accounts have,
 * and a stored fact check. Aspen gets every fix done (the all-done state).
 * removeFixExtras() puts both brands back the way seed.cjs left them.
 */
const B1 = 'seed_brand_1';
const B2 = 'seed_brand_2';
const EXTRA_FACTS = [
  ['address', '1200 Larimer St, Denver, CO 80204', 'contact'],
  ['headquarters_address', '1200 larimer st, Denver CO 80204', 'contact'],
  ['company_type', 'LLC', 'company'],
  ['ownership_type', 'llc', 'company'],
  ['operating_hours', '24/7 emergency service', 'hours'],
  ['availability', '24/7 Emergency Service', 'hours'],
  ['bbb_accreditation_date', '2014-03-01', 'company'],
  ['service_area_towns', 'Denver, Aurora, Lakewood', 'service_area'],
];

async function seedFixes(db) {
  await removeFixExtras(db);
  const ins = (id, brand, type, prompt, severity, title, status, hoursAgo) => db.query(
    `INSERT INTO recommendations (id, brand_id, prompt, type, severity, title, description, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'Stored by the rule engine.', $7, NOW() - ($8 || ' hours')::interval, NOW() - ($8 || ' hours')::interval)`,
    [id, brand, prompt, type, severity, title, status, String(hoursAgo)]);
  await ins('fxe_gap', B1, 'platform_gap', 'Grok', 'high', 'Low visibility on Grok (9% vs 44% average)', 'open', 1);
  await ins('fxe_decl', B1, 'visibility_declining', null, 'high', 'Visibility declined 23% over recent scans', 'open', 2);
  await ins('fxe_cite', B1, 'missing_citations', null, 'medium', '29 mentions without citations', 'open', 3);
  await ins('fxe_gone', B1, 'low_visibility', null, 'medium', 'Low overall visibility', 'done', 30);
  await db.query(`UPDATE recommendations SET payload = '{"superseded":true}' WHERE id = 'fxe_gone'`);
  for (const [k, v, c] of EXTRA_FACTS) {
    await db.query(`INSERT INTO brand_facts (brand_id, fact_key, fact_value, category) VALUES ($1, $2, $3, $4)
                    ON CONFLICT (brand_id, fact_key) DO UPDATE SET fact_value = $3, category = $4`, [B1, k, v, c]);
  }
  const at = (d) => new Date(Date.now() - d * 86400_000).toISOString();
  const check = {
    accuracyRate: 80, checkedRuns: 9, checkedAt: at(0.2),
    platformStats: { ChatGPT: { total: 3, accurate: 3 }, Claude: { total: 2, accurate: 2 }, Gemini: { total: 3, accurate: 2 }, Grok: { total: 1, accurate: 1 } },
    categoryStats: {},
  };
  const history = [{ at: at(6), rate: 60 }, { at: at(3), rate: 70 }, { at: at(0.2), rate: 80 }];
  await db.query(`UPDATE brands SET data = jsonb_set(jsonb_set(data::jsonb, '{accuracy_last_check}', $2::jsonb), '{accuracy_history}', $3::jsonb) WHERE id = $1`,
    [B1, JSON.stringify(check), JSON.stringify(history)]);
  // Aspen: every fix done.
  await db.query(`UPDATE recommendations SET status = 'done', updated_at = NOW() - interval '1 hour' WHERE brand_id = $1`, [B2]);
}

async function removeFixExtras(db) {
  await db.query(`DELETE FROM recommendations WHERE id LIKE 'fxe_%'`);
  await db.query(`DELETE FROM brand_facts WHERE brand_id = $1 AND fact_key = ANY($2)`, [B1, EXTRA_FACTS.map(f => f[0])]);
  await db.query(`UPDATE brands SET data = (data::jsonb - 'accuracy_last_check' - 'accuracy_history') WHERE id = $1`, [B1]);
  // seed.cjs state: every rec open except rec_<brand>_done.
  for (const b of [B1, B2]) {
    await db.query(`UPDATE recommendations SET status = CASE WHEN id = $2 THEN 'done' ELSE 'open' END WHERE brand_id = $1 AND id LIKE 'rec_%'`, [b, `rec_${b}_done`]);
  }
  await db.query(`UPDATE brand_facts SET fact_value = '(303) 555-0142' WHERE fact_key = 'phone' AND brand_id = ANY($1)`, [[B1, B2]]);
}

module.exports = { seedFixes, removeFixExtras, B1, B2 };
