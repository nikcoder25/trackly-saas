import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandLiteWithAccess } from '@/lib/helpers';
import { logError, serverError } from '@/lib/api-error';
import { rivalHost } from '@/lib/parser';
import { buildBoard, sortBoard, splitDiscovered, NOT_RIVALS_RULE } from '@/lib/rivals';
import { loadLatestScanAnswers, loadCitedHosts, rivalLimitFor } from '@/lib/competitors-data';

export const dynamic = 'force-dynamic';

const DISCOVER_DAYS = 30;

/**
 * GET /api/brands/:id/rivals
 *
 * The v3 Rivals tab for ONE brand (the client picked in the sidebar):
 * leaderboard from its latest scan, rivals AI cites for it, the not-rivals
 * group and its plan's rival limit. Rival mentions are matched in the
 * stored answer text at read time (domain and business name); nothing is
 * written, no scan is started and no credits are used.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    const access = await getBrandLiteWithAccess(id, auth.id);
    if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
    const brand = access.brand as Record<string, unknown> & { id: string; userId: string };
    const competitors = Array.isArray(brand.competitors) ? (brand.competitors as unknown[]).filter((c): c is string => typeof c === 'string') : [];
    const names = brand.competitorNames && typeof brand.competitorNames === 'object' ? brand.competitorNames as Record<string, string> : {};
    const overrides = brand.rivalHostOverrides && typeof brand.rivalHostOverrides === 'object' ? brand.rivalHostOverrides as Record<string, string> : {};
    const website = typeof brand.website === 'string' ? brand.website : '';

    const [scan, cited, limit] = await Promise.all([
      loadLatestScanAnswers(id),
      loadCitedHosts(id, DISCOVER_DAYS),
      rivalLimitFor(brand.userId, auth.id),
    ]);
    const board = buildBoard({ brandName: String(brand.name || ''), website, competitors, competitorNames: names, answers: scan.answers });
    const discovered = splitDiscovered(cited, { ownHost: rivalHost(website), tracked: competitors, overrides });

    return Response.json({
      brandId: brand.id,
      brandName: String(brand.name || ''),
      canEdit: access.role !== 'viewer',
      limit: { max: limit.max, used: competitors.length, plan: limit.plan },
      scan: scan.id || scan.answers.length ? { id: scan.id, time: scan.time, answered: board.answered, failed: board.failed } : null,
      engines: board.engines,
      rows: sortBoard(board.rows),
      needNames: board.needNames,
      shareReady: board.shareReady,
      competitorNames: names,
      discovered: { days: DISCOVER_DAYS, rivals: discovered.rivals.slice(0, 20), notRivals: discovered.notRivals.slice(0, 30) },
      notRivalsRule: NOT_RIVALS_RULE,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    logError('rivals.get_failed', e);
    return serverError({ message: 'Failed to load rivals' });
  }
}
