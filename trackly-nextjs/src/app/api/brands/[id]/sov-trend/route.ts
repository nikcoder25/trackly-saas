import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandLiteWithAccess } from '@/lib/helpers';
import { logError, serverError } from '@/lib/api-error';
import { summarizeEngines } from '@/lib/engine-status';
import { buildTrendPoints, latestChange, sortRuns } from '@/lib/sov-trend';
import { loadLiteRuns, loadArchivedScans } from '@/lib/competitors-data';

export const dynamic = 'force-dynamic';

/**
 * GET /api/brands/:id/sov-trend
 *
 * "Named in answers" for every scan of ONE brand from its first scan (up to
 * 90 days back), the change since the scan before (same numbers as the
 * Overview), the brand's own goal, and each engine's last two scores.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    const access = await getBrandLiteWithAccess(id, auth.id);
    if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
    const brand = access.brand as Record<string, unknown> & { id: string };
    const [runs, archived] = await Promise.all([loadLiteRuns(id), loadArchivedScans(id, 95)]);
    const sorted = sortRuns(runs);
    const points = buildTrendPoints(sorted, archived);
    const latest = latestChange(sorted);
    const last = sorted[sorted.length - 1] || null;
    const prev = sorted.length >= 2 ? sorted[sorted.length - 2] : null;
    const engines = summarizeEngines(last, prev, sorted).map(e => ({
      name: e.name, state: e.state, sov: e.sov, delta: e.delta, hasPrev: e.hasPrev, answered: e.answered, total: e.total,
    }));
    const goal = Number(brand.goal);
    return Response.json({
      brandId: brand.id,
      points: points.map(p => ({ t: p.t, sov: p.sov, found: p.found, answered: p.answered, failed: p.failed })),
      firstScan: points.length ? points[0].t : null,
      latest,
      goal: Number.isFinite(goal) && goal > 0 ? Math.round(goal) : null,
      engines,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    logError('sov_trend.get_failed', e);
    return serverError({ message: 'Failed to load the trend' });
  }
}
