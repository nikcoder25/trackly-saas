/**
 * POST /api/rank-tracking/websites/:id/link?brand=<id> - link a website that belongs to no client to this
 * client. A website already linked to a client is never moved.
 */
import { pool } from '@/lib/db';
import { rankCaller, brandScope } from '@/lib/rank-tracking/http';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  if (!scope) return Response.json({ error: 'Pick a client first.' }, { status: 400 });
  const { id } = await params;
  const r = await pool.query(`UPDATE rt_websites SET brand_id = $3 WHERE id = $1 AND account_id = $2 AND brand_id IS NULL RETURNING id`, [id, c.accountId, scope.brandId]);
  return r.rowCount ? Response.json({ ok: true }) : Response.json({ error: 'Website not found' }, { status: 404 });
}
