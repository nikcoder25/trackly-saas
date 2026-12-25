import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandLiteWithAccess } from '@/lib/helpers';
import { getPlanLimits, getEffectivePlan, hasFixesAccess } from '@/lib/constants';
import { checkUserIpRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { logError } from '@/lib/api-error';
import { siteOf } from '@/lib/source-type';
import {
  answersFor, buildReport, listingResults, loadCites, parseDays, sitesInFixes,
} from '@/lib/sources-report';

const MAX_SITES = 20;
const MAX_ANSWERS = 500;

/**
 * GET /api/brands/:id/sources?days=30
 *   The "Sources AI cites" page for ONE brand: the brand in the path, after
 *   the caller's access to it is checked. Every query below is filtered by
 *   that id, so a caller never sees another client's sources.
 * GET /api/brands/:id/sources?days=30&sites=bbb.org,yelp.com
 *   The answers of this brand that cited those sites (the opened row).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;

  const rl = await checkUserIpRateLimit('sources_page', user.id, getClientIp(request), {
    user: { max: 600, windowMs: 60 * 60 * 1000 },
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);

  const { id } = await params;
  const access = await getBrandLiteWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
  const brand = access.brand as { id: string; userId: string; [k: string]: unknown };

  const url = new URL(request.url);
  const days = parseDays(url.searchParams.get('days'));
  const sitesParam = url.searchParams.get('sites');

  try {
    if (sitesParam != null) {
      const sites = [...new Set(sitesParam.split(',').map(s => siteOf(s.trim())).filter(Boolean))].slice(0, MAX_SITES);
      if (sites.length === 0) return Response.json({ error: 'No sites given' }, { status: 400 });
      const cites = await loadCites(id, days, sites);
      const answers = answersFor(cites);
      return Response.json({ brandId: id, days, sites, total: answers.length, answers: answers.slice(0, MAX_ANSWERS) });
    }

    const [cites, listing, inFixes, planRow] = await Promise.all([
      loadCites(id, days),
      listingResults(id),
      sitesInFixes(id),
      pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [brand.userId || user.id]),
    ]);
    const plan = getEffectivePlan(planRow.rows[0]?.plan || 'free', planRow.rows[0]?.trial_ends_at);
    const canAddFixes = access.role !== 'viewer' && hasFixesAccess(plan);
    return Response.json(buildReport(brand, cites, days, listing, inFixes, canAddFixes));
  } catch (e) {
    logError('brands.sources_failed', e);
    return Response.json({ error: 'Failed to load sources' }, { status: 500 });
  }
}
