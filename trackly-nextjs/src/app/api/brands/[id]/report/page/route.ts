/**
 * GET /api/brands/:id/report/page?days=30
 *
 * Everything the v3 Reports page shows for ONE client: the hero score and
 * the scan it compares with, Past reports, the schedule, the live prompt
 * win rates and saved proof quotes for the custom report panel, fixes done
 * and the agency branding. The brand comes from the path, after the
 * caller's access to it is checked; every query filters on that id.
 */
import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandWithAccess } from '@/lib/helpers';
import { logError } from '@/lib/api-error';
import { checkUserIpRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { parseRange, reportPageData } from '@/lib/client-report-data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;

  const rl = await checkUserIpRateLimit('reports_page', user.id, getClientIp(request), {
    user: { max: 600, windowMs: 60 * 60 * 1000 },
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);

  const { id } = await params;
  const access = await getBrandWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });

  try {
    const days = parseRange(new URL(request.url).searchParams.get('days'));
    const brand = access.brand as Record<string, unknown> & { id: string; userId: string; name?: string };
    return Response.json(await reportPageData(brand, access.role, days), { headers: { 'Cache-Control': 'no-store, private' } });
  } catch (e) {
    logError('brands.report_page_failed', e, { brand_id: id });
    return Response.json({ error: 'Failed to load reports' }, { status: 500 });
  }
}
