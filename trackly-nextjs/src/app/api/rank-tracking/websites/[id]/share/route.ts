/** POST /api/rank-tracking/websites/:id/share - a read-only link to this website's rankings. */
import { rankCaller, brandScope } from '@/lib/rank-tracking/http';
import { siteInScope } from '@/lib/rank-tracking/brand-scope';
import { ownWebsite } from '@/lib/rank-tracking/keywords';
import { createClientUser } from '@/lib/rank-tracking/clients';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const { id } = await params;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  if (!siteInScope(scope, id)) return Response.json({ error: 'Website not found' }, { status: 404 });
  const site = await ownWebsite(c.accountId, id);
  if (!site) return Response.json({ error: 'Website not found' }, { status: 404 });
  const r = await createClientUser(c.accountId, { name: `${site.domain} share link`, email: null, scope: 'websites', websiteIds: [site.id], groupIds: [] }, request);
  return Response.json({ url: r.url });
}
