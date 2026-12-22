/** GET /api/rank/keywords/:id/history?range=30d|90d|1y|all - [{date, position|null, url}], oldest first. */
import { rankCaller, noStore, brandScope } from '@/lib/rank-tracking/http';
import { keywordIdsInScope } from '@/lib/rank-tracking/brand-scope';
import { parseHistoryRange, rankKeywordHistory } from '@/lib/rank-tracking/sites';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const { id } = await params;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  if (scope && !(await keywordIdsInScope(c.accountId, scope, [id])).length) return Response.json({ error: 'Keyword not found' }, { status: 404 });
  const range = parseHistoryRange(new URL(request.url).searchParams.get('range'));
  const h = await rankKeywordHistory(c.accountId, id, range);
  if (!h) return Response.json({ error: 'Keyword not found' }, { status: 404 });
  return Response.json({ range, depth: h.depth, history: h.points }, noStore);
}
