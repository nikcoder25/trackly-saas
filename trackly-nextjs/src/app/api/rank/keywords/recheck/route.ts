/** POST /api/rank/keywords/recheck {ids} - check these keywords again now (the scheduler finishes any still pending). */
import { after } from 'next/server';
import { logger } from '@/lib/logger';
import { checkUserIpRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { rankCaller, jsonBody, strList, brandScope } from '@/lib/rank-tracking/http';
import { keywordIdsInScope } from '@/lib/rank-tracking/brand-scope';
import { queueRecheck } from '@/lib/rank-tracking/sites';
import { startFirstChecks } from '@/lib/rank-tracking/scheduler';

export async function POST(request: Request): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const rl = await checkUserIpRateLimit('rank_keywords_recheck', c.userId, getClientIp(request), {
    user: { max: 30, windowMs: 60 * 60 * 1000 },
    ip: { max: 60, windowMs: 60 * 60 * 1000 },
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);
  const b = await jsonBody(request);
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  const asked = strList(b?.ids, 5000);
  if (!asked.length) return Response.json({ error: 'ids is required' }, { status: 400 });
  // A client's view only ever rechecks that client's keywords.
  const ids = scope ? await keywordIdsInScope(c.accountId, scope, asked) : asked;
  const r = await queueRecheck(c.accountId, c.plan, ids);
  if (!r.ok) return Response.json({ error: r.error, credit: r.credit }, { status: r.status });
  if (r.queued.length) {
    after(async () => {
      try { await startFirstChecks(r.queued); } catch (e) { logger.error('rank.recheck_start_failed', { err: (e as Error).message }); }
    });
  }
  return Response.json({ queued: r.queued.length });
}
