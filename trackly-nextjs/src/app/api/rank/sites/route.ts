/** GET /api/rank/sites[?domain=|?brand=] - every tracked site: keyword count, high, low, net change, improved/dropped counts. */
import { logger } from '@/lib/logger';
import { rankCaller, noStore, brandScope, siteFilter } from '@/lib/rank-tracking/http';
import { rankSites } from '@/lib/rank-tracking/sites';

export async function GET(request: Request): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  try {
    return Response.json({ sites: await rankSites(c.accountId, siteFilter(request, scope)) }, noStore);
  } catch (e) {
    logger.error('rank.sites_failed', { err: (e as Error).message, userId: c.userId });
    return Response.json({ error: 'Failed to load sites' }, { status: 500 });
  }
}
