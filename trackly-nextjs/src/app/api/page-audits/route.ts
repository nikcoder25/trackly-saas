/**
 * GET /api/page-audits?brandId=  - page checks for one client.
 *
 * Returns the client's own checks, checks with no client linked to it by
 * domain at read time, and (separately) checks linked to no client. Also
 * the monthly page-check allowance left and the quick-pick pages the app
 * knows for the client. Without a brandId of the caller's own, nothing.
 */
import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { clientBrandOf } from '@/lib/client-access/guard';
import { getEffectivePlan, getPlanLimits } from '@/lib/constants';
import { peekRateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { pageCheckQuota, quickPicks } from '@/lib/audits-model';
import { accountBrands, knownPagesForBrand, listPageAuditsForBrand, pageCheckMonthlyKey } from '@/lib/page-audits';

export async function GET(request: Request): Promise<Response> {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  const brandId = (new URL(request.url).searchParams.get('brandId') || '').trim();
  // ?unlinked=1: only the checks that match no client. Shown in the own
  // websites view and when no client is picked, never on a client's page.
  if (!brandId && new URL(request.url).searchParams.get('unlinked') === '1') {
    try {
      const { unlinked } = await listPageAuditsForBrand(auth.id, '', await accountBrands(auth.id));
      return Response.json({ unlinked }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (e) {
      logger.error('page_audits.unlinked_failed', { err: (e as Error).message, userId: auth.id });
      return Response.json({ error: 'Failed to load page checks' }, { status: 500 });
    }
  }
  if (!brandId) return Response.json({ error: 'brandId is required' }, { status: 400 });
  try {
    const brands = await accountBrands(auth.id);
    if (!brands.some((b) => b.id === brandId)) {
      return Response.json({ error: 'Client not found' }, { status: 404 });
    }
    const website = brands.find((b) => b.id === brandId)?.website ?? null;
    const [{ audits, unlinked }, pages, planRow, used] = await Promise.all([
      listPageAuditsForBrand(auth.id, brandId, brands),
      knownPagesForBrand(brandId),
      pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1 LIMIT 1', [auth.id]),
      peekRateLimit(pageCheckMonthlyKey(auth.id)),
    ]);
    const plan = getEffectivePlan(planRow.rows[0]?.plan || 'free', planRow.rows[0]?.trial_ends_at);
    return Response.json({
      brandId,
      website,
      audits,
      // Checks linked to no client belong to the agency, not to a client login.
      unlinked: clientBrandOf(auth) ? [] : unlinked,
      quickPicks: quickPicks(website, pages),
      quota: pageCheckQuota(getPlanLimits(plan).geoAudits, used),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    logger.error('page_audits.list_failed', { err: (e as Error).message, userId: auth.id });
    return Response.json({ error: 'Failed to load page checks' }, { status: 500 });
  }
}
