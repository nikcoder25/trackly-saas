/**
 * GET /api/rank-tracking/own-sites - the owner's own websites: tracked websites that belong to no client,
 * each with its keyword count. Read only. The client switcher lists them under "My own websites".
 */
import { logger } from '@/lib/logger';
import { rankCaller, noStore } from '@/lib/rank-tracking/http';
import { ownSites } from '@/lib/rank-tracking/brand-scope';

export async function GET(request: Request): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  try {
    return Response.json({ sites: await ownSites(c.accountId) }, noStore);
  } catch (e) {
    logger.error('rank.own_sites_failed', { err: (e as Error).message, userId: c.userId });
    return Response.json({ error: 'Failed to load your websites' }, { status: 500 });
  }
}
