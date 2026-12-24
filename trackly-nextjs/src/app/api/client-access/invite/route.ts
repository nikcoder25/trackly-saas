/**
 * GET /api/client-access/invite?token= - what an invite link is for.
 * Public: the link is the proof. An unknown, used or expired link is a 404
 * that says nothing else.
 */
import { rateLimit, rateLimitResponse, getClientIp } from '@/lib/rate-limit';
import { inviteByToken } from '@/lib/client-access/store';

export async function GET(request: Request): Promise<Response> {
  const rl = await rateLimit('client_access_link:' + getClientIp(request), 15 * 60 * 1000, 30);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);
  try {
    const invite = await inviteByToken(new URL(request.url).searchParams.get('token'));
    if (!invite) return Response.json({ error: 'This link is no longer active' }, { status: 404 });
    return Response.json({ invite }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ error: 'Could not check the link' }, { status: 500 });
  }
}
