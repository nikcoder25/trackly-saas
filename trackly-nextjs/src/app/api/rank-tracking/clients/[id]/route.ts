/** DELETE /api/rank-tracking/clients/:id - revoke a client login (its link stops working at once). */
import { pool } from '@/lib/db';
import { rankCaller, brandScope } from '@/lib/rank-tracking/http';
import { clientLoginInScope } from '@/lib/rank-tracking/brand-scope';
import { revokeClientUser } from '@/lib/rank-tracking/clients';

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const { id } = await params;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  if (scope) {
    const r = await pool.query(`SELECT scope, website_ids, group_ids FROM rt_client_users WHERE id = $1 AND account_id = $2`, [id, c.accountId]);
    const gs = await pool.query(`SELECT id, website_id FROM rt_groups WHERE id = ANY($1::text[])`, [r.rows[0]?.group_ids || []]);
    if (!r.rows.length || !clientLoginInScope(scope, r.rows[0], new Map(gs.rows.map((g) => [g.id, g.website_id])))) return Response.json({ error: 'Client not found' }, { status: 404 });
  }
  return (await revokeClientUser(c.accountId, id)) ? Response.json({ ok: true }) : Response.json({ error: 'Client not found' }, { status: 404 });
}
