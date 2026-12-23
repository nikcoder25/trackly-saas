/**
 * GET    /api/rank-tracking/websites/:id?period= - the website's keywords with ranks, AI status and groups.
 * PATCH  /api/rank-tracking/websites/:id {owner: 'own'} | {owner: 'client', brandId} - whose site this is.
 *        Only the link to a client changes; keywords, history, alerts and schedules stay as they are.
 * DELETE /api/rank-tracking/websites/:id - stop tracking the website and delete its history.
 */
import { logger } from '@/lib/logger';
import { rankCaller, noStore, brandScope, jsonBody, str } from '@/lib/rank-tracking/http';
import { siteInScope, setSiteOwner } from '@/lib/rank-tracking/brand-scope';
import { parsePeriod, websiteDetail } from '@/lib/rank-tracking/queries';
import { deleteWebsite } from '@/lib/rank-tracking/keywords';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const { id } = await params;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  if (!siteInScope(scope, id)) return Response.json({ error: 'Website not found' }, { status: 404 });
  try {
    const d = await websiteDetail(c.accountId, id, parsePeriod(new URL(request.url).searchParams.get('period')));
    if (!d) return Response.json({ error: 'Website not found' }, { status: 404 });
    return Response.json(d, noStore);
  } catch (e) {
    logger.error('rank.website_failed', { err: (e as Error).message, userId: c.userId });
    return Response.json({ error: 'Failed to load the website' }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const { id } = await params;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  if (!siteInScope(scope, id)) return Response.json({ error: 'Website not found' }, { status: 404 });
  const b = await jsonBody(request);
  const brandId = str(b?.brandId, 64);
  if (b?.owner !== 'own' && !(b?.owner === 'client' && brandId)) return Response.json({ error: 'Pick a client, or My own website.' }, { status: 400 });
  const ok = await setSiteOwner(c.accountId, id, b.owner === 'own' ? { kind: 'own' } : { kind: 'client', brandId });
  return ok ? Response.json({ ok: true, owner: b.owner, brandId: b.owner === 'own' ? null : brandId }) : Response.json({ error: 'Website or client not found' }, { status: 404 });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const { id } = await params;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  if (!siteInScope(scope, id)) return Response.json({ error: 'Website not found' }, { status: 404 });
  const ok = await deleteWebsite(c.accountId, id);
  return ok ? Response.json({ ok: true }) : Response.json({ error: 'Website not found' }, { status: 404 });
}
