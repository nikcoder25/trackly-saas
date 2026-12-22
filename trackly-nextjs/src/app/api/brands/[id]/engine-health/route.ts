import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandLiteWithAccess } from '@/lib/helpers';
import { logError, serverError } from '@/lib/api-error';
import { summarizeEngines } from '@/lib/engine-status';
import { sortRuns } from '@/lib/sov-trend';
import { loadLiteRuns } from '@/lib/competitors-data';

export const dynamic = 'force-dynamic';

/**
 * GET /api/brands/:id/engine-health
 *
 * Per engine for ONE brand's latest scan: answered and failed calls, the
 * "Named in answers" score, and for an engine with no answers the plain
 * reason from its own error text. Same summary the Overview cards use.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    const access = await getBrandLiteWithAccess(id, auth.id);
    if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
    const brand = access.brand as Record<string, unknown> & { id: string };
    const sorted = sortRuns(await loadLiteRuns(id));
    const last = sorted[sorted.length - 1] || null;
    const prev = sorted.length >= 2 ? sorted[sorted.length - 2] : null;
    return Response.json({
      brandId: brand.id,
      scanTime: last ? String(last.time || last.date || '') || null : null,
      engines: summarizeEngines(last, prev, sorted),
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    logError('engine_health.get_failed', e);
    return serverError({ message: 'Failed to load engine health' });
  }
}
