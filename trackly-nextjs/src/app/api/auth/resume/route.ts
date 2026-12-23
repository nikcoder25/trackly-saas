/**
 * GET /api/auth/resume?to=/dashboard/proof?brand=...
 *
 * The middleware sends a dashboard page load here when the 15 minute access
 * token is gone but a refresh cookie is present. The refresh token is
 * rotated exactly as POST /api/auth/refresh does it, the new cookies are set,
 * and the browser goes back to the page it asked for.
 *
 * Auth is not weakened: a missing, unknown or revoked refresh token gets no
 * cookies and ends on /login (through one retry of the page, see below).
 */
import { NextRequest } from 'next/server';
import { pool, ensureColumns } from '@/lib/db';
import {
  signAccessToken,
  createTokenCookieHeaders,
  rotateSession,
  sessionContextFromRequest,
  getRefreshTokenFromRequest,
} from '@/lib/auth';
import { getEffectivePlan } from '@/lib/constants';
import { rateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { appPagePath, loginPathFor, RESUME_TRIED_COOKIE, RESUME_TRIED_MAX_AGE } from '@/lib/session-resume';

const SECURE = process.env.NODE_ENV === 'production' ? '; Secure' : '';

function redirect(location: string, cookies: string[] = []): Response {
  // A relative Location keeps the browser on the public origin (behind the
  // platform proxy request.url can carry an internal host).
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(null, { status: 307, headers });
}

const triedCookie = (maxAge: number) => `${RESUME_TRIED_COOKIE}=${maxAge ? '1' : ''}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${SECURE}`;

export async function GET(request: NextRequest) {
  const target = appPagePath(new URL(request.url).searchParams.get('to')) || '/dashboard';
  const refreshToken = getRefreshTokenFromRequest(request);
  if (!refreshToken) return redirect(loginPathFor(target));

  // Not resumed: go back to the page once with the "tried" mark. If another
  // tab rotated this session a moment ago its fresh access cookie is already
  // in the browser and the page opens; otherwise the middleware sees the mark
  // and sends the user to /login with the page remembered.
  const notResumed = () => redirect(target, [triedCookie(RESUME_TRIED_MAX_AGE)]);

  try {
    const { allowed } = await rateLimit(`refresh:${refreshToken.slice(-12)}`, 60 * 1000, 5);
    if (!allowed) return notResumed();

    await ensureColumns();
    const rotated = await rotateSession(pool, refreshToken, sessionContextFromRequest(request));
    if (!rotated) return notResumed();

    const userResult = await pool.query(
      'SELECT id, email, role, plan, trial_ends_at FROM users WHERE id = $1',
      [rotated.userId],
    );
    if (!userResult.rows.length) return notResumed();
    const user = userResult.rows[0];
    const accessToken = signAccessToken({
      id: user.id, email: user.email, role: user.role || undefined,
      plan: getEffectivePlan(user.plan, user.trial_ends_at), sid: rotated.sessionId,
    });
    return redirect(target, [...createTokenCookieHeaders(accessToken, rotated.refreshToken), triedCookie(0)]);
  } catch (e) {
    logger.error('auth.resume_failed', { error: (e as Error).message });
    return notResumed();
  }
}
