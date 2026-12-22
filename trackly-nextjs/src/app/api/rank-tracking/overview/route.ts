/** GET /api/rank-tracking/overview?period=last|30|90[&brand=] - gainers, losers, sites, activity. */
import { logger } from '@/lib/logger';
import { rankCaller, noStore, brandScope, siteFilter } from '@/lib/rank-tracking/http';
import { parsePeriod, rankOverview } from '@/lib/rank-tracking/queries';

export async function GET(request: Request): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  try {
    const period = parsePeriod(new URL(request.url).searchParams.get('period'));
    return Response.json(await rankOverview(c.accountId, period, siteFilter(request, scope)), noStore);
  } catch (e) {
    logger.error('rank.overview_failed', { err: (e as Error).message, userId: c.userId });
    return Response.json({ error: 'Failed to load the overview' }, { status: 500 });
  }
}
