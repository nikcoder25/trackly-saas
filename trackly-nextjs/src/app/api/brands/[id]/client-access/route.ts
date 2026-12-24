/**
 * Client access for one client (brand): who can sign in to see it.
 *
 * GET  /api/brands/:id/client-access                 - people with access
 * POST /api/brands/:id/client-access {email, name?}  - invite one person (sends the invite email)
 *
 * Account owner only. A client login can never reach this route
 * (lib/client-access/guard.ts).
 */
import { pool, auditLog } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { rateLimit, rateLimitResponse, getClientIp } from '@/lib/rate-limit';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';
import { logger } from '@/lib/logger';
import { CLIENT_SEAT_LIMIT, INVITE_TTL_DAYS, inviteClient, listClientAccess } from '@/lib/client-access/store';
import { getBranding, logoSrc } from '@/lib/rank-tracking/reports';

const noStore = { headers: { 'Cache-Control': 'no-store' } };

async function owns(userId: string, brandId: string): Promise<boolean> {
  const r = await pool.query('SELECT 1 FROM brands WHERE id = $1 AND user_id = $2', [brandId, userId]);
  return r.rows.length > 0;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    if (!(await owns(auth.id, id))) return Response.json({ error: 'Client not found' }, { status: 404 });
    const b = await getBranding(auth.id);
    return Response.json({
      brandId: id,
      people: await listClientAccess(auth.id, id),
      seatLimit: CLIENT_SEAT_LIMIT,
      inviteDays: INVITE_TTL_DAYS,
      branding: { agencyName: b.agencyName, logoSrc: logoSrc(auth.id, b.logoUrl), color: b.primaryColor },
    }, noStore);
  } catch (e) {
    logger.error('client_access.list_failed', { err: (e as Error).message, brandId: id });
    return Response.json({ error: 'Could not load client access' }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  const rl = await rateLimit('client_access_invite:' + auth.id, 60 * 60 * 1000, 30);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);
  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  try {
    if (!(await owns(auth.id, id))) return Response.json({ error: 'Client not found' }, { status: 404 });
    const r = await inviteClient(auth.id, id, { email: body.email, name: body.name }, request);
    if (!r.ok) return Response.json({ error: r.error }, { status: r.status });
    auditLog(auth.id, 'client_access_invited', 'client_access', r.person.id, { brandId: id }, getClientIp(request));
    return Response.json({ person: r.person }, { status: 201, ...noStore });
  } catch (e) {
    logger.error('client_access.invite_failed', { err: (e as Error).message, brandId: id });
    return Response.json({ error: 'We could not send the invite. Nothing was saved. Try again.' }, { status: 500 });
  }
}
