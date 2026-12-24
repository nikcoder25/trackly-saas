/**
 * Seeds site audits for the browser tests, without touching any real site.
 *
 *   DATABASE_URL=postgres://... npx tsx tests/e2e-v3/seed-site-audit.ts
 *
 * It starts a small website on 127.0.0.1, runs the real audit engine on it
 * twice for seed_brand_1 (an older audit with more problems, then today's),
 * and then names the saved rows after the client's own domain so the pages
 * read like the real thing. seed_brand_2 is left with no audit (the empty
 * state). Run after seed.cjs. Safe to run again: it clears its own rows.
 */
import { pool } from '@/lib/db';
import { ensureSiteAuditSchema, enqueueSiteAudit, brandTarget } from '@/lib/site-audit/store';
import { CWV_NOT_SET_UP } from '@/lib/site-audit/checks';
import { processSiteAudit } from '@/lib/site-audit/run';
import { page, startSite, testDeps } from '../site-audit/fixture-site';

const USER = 'seed_owner_1';
const BRAND = 'seed_brand_1';
const SITE = 'https://coolbreezehvac.com';
const cool = (html: string) => html.replaceAll('Platinum HVAC LLC', 'Cool Breeze HVAC').replaceAll('Platinum HVAC', 'Cool Breeze HVAC').replaceAll('Billings, MT 59101', 'Denver, CO 80202').replaceAll('Billings', 'Denver');
const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
const NAV = ['/', '/services/ac-repair-denver', '/services/furnace-repair-denver', '/services/heat-pump-installation', '/about', '/contact', '/blog'];

function routes(fixed: boolean): Record<string, string | number> {
  const lb = ld({ '@context': 'https://schema.org', '@type': 'HVACBusiness', name: 'Cool Breeze HVAC', telephone: '+1-406-555-0134', address: { '@type': 'PostalAddress', streetAddress: '120 Main Street' }, ...(fixed ? { openingHours: 'Mo-Fr 08:00-17:00' } : {}) });
  const r: Record<string, string | number> = {
    '/': page({ title: 'Heating and Cooling in Denver CO | Cool Breeze HVAC', description: 'Heating and cooling repair in Denver.', h1: 'Heating and Cooling in Denver', canonical: '{ORIGIN}/', links: NAV, seed: 'home', head: lb,
      body: `<img src="/img/team.jpg"${fixed ? ' alt="Our team"' : ''}><img src="/img/van.webp" alt="Service van"><a href="https://maps.app.goo.gl/abc">Find us on Google</a><p>Rated 5 stars in 212 reviews. Licensed and insured.</p>` }),
    '/services/ac-repair-denver': page({ title: 'AC Repair in Denver CO | Cool Breeze HVAC', description: 'AC repair in Denver, same day.', h1: 'AC Repair in Denver', canonical: '{ORIGIN}/services/ac-repair-denver', links: NAV, seed: 'ac',
      head: fixed ? ld({ '@context': 'https://schema.org', '@type': 'Service', name: 'AC repair' }) : '', body: '<h2>How much does AC repair cost?</h2><h2>How fast can you come?</h2><h3>Do you repair every brand?</h3>' }),
    '/services/furnace-repair-denver': page({ title: fixed ? 'Furnace Repair in Denver CO | Cool Breeze HVAC' : 'Furnace Repair by Certified Technicians | Cool Breeze', description: 'Furnace repair, same day.', h1: fixed ? 'Furnace Repair in Denver' : 'Furnace Repair', canonical: '{ORIGIN}/services/furnace-repair-denver', links: [...NAV, '/old-offer'], seed: 'furnace' }),
    '/services/heat-pump-installation': page({ title: 'Heat Pump Installation', description: null, h1: 'Heat Pump Installation', canonical: null, links: NAV, seed: 'hp', words: 60 }),
    '/about': page({ title: 'About Cool Breeze HVAC, a Denver Family Company', description: 'About our Denver family company.', h1: 'About Cool Breeze HVAC', canonical: '{ORIGIN}/about', links: NAV, seed: 'about' }),
    '/contact': page({ title: 'Contact Cool Breeze HVAC in Denver Colorado', description: 'Call or visit us in Denver.', h1: 'Contact Cool Breeze HVAC', canonical: '{ORIGIN}/contact', links: NAV, seed: 'contact', noViewport: !fixed }),
    '/blog': page({ title: 'Heating and Cooling Tips from Cool Breeze HVAC', description: 'Tips for Denver homes.', h1: 'Heating and Cooling Tips', canonical: '{ORIGIN}/blog', links: [...NAV, '/blog/when-to-replace-a-furnace', '/blog/ac-maintenance-checklist'], seed: 'blog' }),
    '/blog/when-to-replace-a-furnace': page({ title: 'When to Replace a Furnace in a Denver Home', description: 'Signs your furnace is done.', h1: 'When to Replace a Furnace', canonical: '{ORIGIN}/blog/when-to-replace-a-furnace', links: NAV, seed: 'b1' }),
    '/blog/ac-maintenance-checklist': page({ title: 'When to Replace a Furnace in a Denver Home', description: 'Signs your furnace is done.', h1: ['AC Maintenance', 'Checklist'], canonical: '{ORIGIN}/blog/ac-maintenance-checklist', links: NAV, seed: 'b2' }),
    '/robots.txt': fixed ? 'User-agent: *\nDisallow: /wp-admin/\nSitemap: {ORIGIN}/sitemap.xml\n' : 'User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /wp-admin/\n',
    '/sitemap.xml': `<urlset>${['/', '/services/ac-repair-denver', '/services/furnace-repair-denver', '/services/heat-pump-installation', '/about', '/contact', '/blog', '/spring-offer'].map(p => `<url><loc>{ORIGIN}${p}</loc></url>`).join('')}</urlset>`,
    '/spring-offer': page({ title: 'Spring Tune-Up Offer for Denver Homes', description: 'Spring offer.', h1: 'Spring Tune-Up Offer', canonical: '{ORIGIN}/spring-offer', seed: 'spring', head: '<meta name="robots" content="noindex">' }),
  };
  if (fixed) r['/llms.txt'] = '# Cool Breeze HVAC\nHeating and cooling in Denver.\n';
  for (const k of Object.keys(r)) if (typeof r[k] === 'string') r[k] = cool(r[k] as string);
  return r;
}

async function runOne(fixed: boolean): Promise<string> {
  const site = await startSite(routes(fixed));
  try {
    const t = (await brandTarget(USER, BRAND))!;
    const { audit } = await enqueueSiteAudit({ ...t, domain: site.origin }, fixed ? 'manual' : 'auto_first');
    const r = await processSiteAudit(audit.id, { deps: testDeps(), measureSpeed: async () => ({ cwv: null, note: CWV_NOT_SET_UP }) });
    if (r !== 'finished') throw new Error(`seed audit ended as ${r}`);
    // Name the rows after the client's own domain (the audit read 127.0.0.1 only).
    await pool.query(`UPDATE site_audits SET domain = 'coolbreezehvac.com', summary = replace(summary::text, $2, $3)::jsonb WHERE id = $1`, [audit.id, site.origin, SITE]);
    await pool.query(`UPDATE site_audit_pages SET url = replace(url, $2, $3), report = replace(report::text, $2, $3)::jsonb WHERE audit_id = $1`, [audit.id, site.origin, SITE]);
    // The first audit stands for one stored before pages had a class and audits a rules version.
    if (!fixed) {
      await pool.query(`UPDATE site_audits SET summary = summary - 'rules' WHERE id = $1`, [audit.id]);
      await pool.query(`UPDATE site_audit_pages SET kind = NULL WHERE audit_id = $1`, [audit.id]);
    }
    return audit.id;
  } finally { await site.close(); }
}

async function main() {
  await ensureSiteAuditSchema();
  await pool.query(`DELETE FROM site_audits WHERE user_id = $1`, [USER]);
  await pool.query(`DELETE FROM recommendations WHERE brand_id = ANY($1) AND type = 'site_audit'`, [[BRAND, 'seed_brand_2']]);
  const old = await runOne(false);
  await pool.query(`UPDATE site_audits SET created_at = NOW() - INTERVAL '31 days', started_at = NOW() - INTERVAL '31 days', finished_at = NOW() - INTERVAL '31 days' WHERE id = $1`, [old]);
  const now = await runOne(true);
  const rows = await pool.query(`SELECT id, status, score, pages_done FROM site_audits WHERE user_id = $1 ORDER BY created_at`, [USER]);
  console.log(JSON.stringify({ old, now, rows: rows.rows }));
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
