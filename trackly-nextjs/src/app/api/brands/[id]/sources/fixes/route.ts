import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandLiteWithAccess, uid } from '@/lib/helpers';
import { getPlanLimits, getEffectivePlan, hasFixesAccess } from '@/lib/constants';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';
import { logError } from '@/lib/api-error';
import { siteOf } from '@/lib/source-type';
import { buildReport, loadCites, parseDays, sitesInFixes } from '@/lib/sources-report';

/**
 * POST /api/brands/:id/sources/fixes  { sites: ["bbb.org"], days: 30 }
 * Adds "Get listed on <site>" to Fixes to make for this one brand. Only
 * sites that are directories AI cited for this brand in the range are
 * accepted, and a site already in its fixes is never added twice.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;
  const { id } = await params;
  const access = await getBrandLiteWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
  if (access.role === 'viewer') return Response.json({ error: 'Viewers cannot add fixes.' }, { status: 403 });
  const brand = access.brand as { id: string; userId: string; [k: string]: unknown };

  const planRow = await pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [brand.userId || user.id]);
  const plan = getEffectivePlan(planRow.rows[0]?.plan || 'free', planRow.rows[0]?.trial_ends_at);
  if (!hasFixesAccess(plan)) {
    return Response.json({ error: 'Fixes to make are available on Starter plans and above.', planLimit: true }, { status: 403 });
  }

  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  const asked = Array.isArray(body.sites) ? [...new Set(body.sites.map((s: unknown) => siteOf(String(s || ''))).filter(Boolean))] : [];
  if (asked.length === 0 || asked.length > 20) return Response.json({ error: 'Give 1 to 20 sites' }, { status: 400 });
  const days = parseDays(String(body.days ?? ''));

  try {
    const cites = await loadCites(id, days);
    const report = buildReport(brand, cites, days, new Map(), new Set(), true);
    const dirs = new Map(report.sources.filter(s => s.type === 'directory').map(s => [s.site, s.cites]));
    const notDirectory = asked.filter(s => !dirs.has(s as string));
    if (notDirectory.length) {
      return Response.json({ error: `Not a cited directory for this client: ${notDirectory.join(', ')}` }, { status: 400 });
    }
    const existing = await sitesInFixes(id);
    const added: string[] = [];
    const already: string[] = [];
    for (const site of asked as string[]) {
      if (existing.has(site)) { already.push(site); continue; }
      const n = dirs.get(site) || 0;
      // Guarded insert: a double click cannot create two rows.
      const r = await pool.query(
        `INSERT INTO recommendations (id, brand_id, prompt, type, severity, title, description, playbook_id, payload, status)
         SELECT $1, $2, $3, 'get_listed', 'medium', $4, $5, NULL, $6, 'open'
          WHERE NOT EXISTS (SELECT 1 FROM recommendations WHERE brand_id = $2 AND type = 'get_listed' AND prompt = $3)
         RETURNING id`,
        [uid(), id, site, `Get listed on ${site}`,
          `AI cited ${site} ${n} time${n === 1 ? '' : 's'} in the last ${days} days when it answered this client's prompts. Check the listing exists and its name, address and phone match.`,
          JSON.stringify({ site, cites: n, days, from: 'sources' })],
      );
      if (r.rows.length) added.push(site); else already.push(site);
    }
    return Response.json({ brandId: id, added, already });
  } catch (e) {
    logError('brands.sources_fixes_failed', e);
    return Response.json({ error: 'Failed to add fixes' }, { status: 500 });
  }
}
