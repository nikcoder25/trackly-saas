/**
 * DELETE /api/brands/:id/client-access/:personId - remove one person's access.
 * Their sessions end at once; their link and password stop working.
 */
import { pool, auditLog } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getClientIp } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { removeClientAccess } from '@/lib/client-access/store';

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string; personId: string }> }): Promise<Response> {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  const { id, personId } = await params;
  try {
    if (!(await removeClientAccess(auth.id, id, personId))) return Response.json({ error: 'Person not found' }, { status: 404 });
    auditLog(auth.id, 'client_access_removed', 'client_access', personId, { brandId: id }, getClientIp(request));
    return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    logger.error('client_access.remove_failed', { err: (e as Error).message, brandId: id });
    return Response.json({ error: 'Could not remove access' }, { status: 500 });
  }
}
