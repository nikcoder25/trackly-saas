/**
 * POST /api/client-access/accept {token, password} - set the password from
 * an invite link. The link works once. No session is started: the person
 * then signs in at the normal login with their email.
 */
import { rateLimit, rateLimitResponse, getClientIp } from '@/lib/rate-limit';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';
import { validatePasswordComplexity } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { acceptInvite } from '@/lib/client-access/store';

export async function POST(request: Request): Promise<Response> {
  const rl = await rateLimit('client_access_accept:' + getClientIp(request), 15 * 60 * 1000, 10);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);
  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  const password = typeof body.password === 'string' ? body.password : '';
  const weak = validatePasswordComplexity(password);
  if (weak) return Response.json({ error: weak }, { status: 400 });
  try {
    const done = await acceptInvite(body.token, password);
    if (!done) return Response.json({ error: 'This link is no longer active. Ask for a new one.' }, { status: 404 });
    return Response.json({ ok: true, email: done.email }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    logger.error('client_access.accept_failed', { err: (e as Error).message });
    return Response.json({ error: 'Could not save your password. Try again.' }, { status: 500 });
  }
}
