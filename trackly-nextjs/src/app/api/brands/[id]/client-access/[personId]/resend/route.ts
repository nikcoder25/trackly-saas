/**
 * POST /api/brands/:id/client-access/:personId/resend - send a fresh link.
 * The earlier link stops working. Sends one email.
 */
import { pool, auditLog } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { rateLimit, rateLimitResponse, getClientIp } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { resendInvite } from '@/lib/client-access/store';

export async function POST(request: Request, { params }: { params: Promise<{ id: string; personId: string }> }): Promise<Response> {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  const { id, personId } = await params;
  const rl = await rateLimit('client_access_invite:' + auth.id, 60 * 60 * 1000, 30);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);
  try {
    const r = await resendInvite(auth.id, id, personId, request);
    if (!r.ok) return Response.json({ error: r.error }, { status: r.status });
    auditLog(auth.id, 'client_access_resent', 'client_access', personId, { brandId: id }, getClientIp(request));
    return Response.json({ person: r.person }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    logger.error('client_access.resend_failed', { err: (e as Error).message, brandId: id });
    return Response.json({ error: 'We could not send the link. Try again.' }, { status: 500 });
  }
}
