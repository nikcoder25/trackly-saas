/**
 * Session resume: keep a signed-in user signed in on a full page load after
 * the access token has run out.
 *
 * The access token (JWT cookie) lives 15 minutes; the refresh token lives 7
 * days. The edge middleware can check the JWT but cannot rotate a refresh
 * token (that needs Postgres). So when a dashboard page is asked for with an
 * expired or missing access token and a refresh cookie, the middleware sends
 * the request through GET /api/auth/resume, which rotates the session on the
 * server and redirects back to the page that was asked for, query included.
 * No refresh cookie, or a refresh token the server does not know, still ends
 * on /login exactly as before.
 *
 * Pure helpers only, safe for the Edge runtime (no node imports).
 */
import { safeRedirectPath } from './sanitize';

export const RESUME_PATH = '/api/auth/resume';

/**
 * Set for a few seconds when a resume did not work, so the middleware sends
 * the next attempt to /login and cannot loop. It grants nothing: with it or
 * without it a page still needs a valid access token.
 */
export const RESUME_TRIED_COOKIE = 'livesov_resume_tried';
export const RESUME_TRIED_MAX_AGE = 20;

/**
 * A signed-in page of this app, as a same-site path with its query, or null.
 * Used for where to go back to after a resume or a login, so the target can
 * only ever be a dashboard or onboarding page.
 */
export function appPagePath(raw: unknown): string | null {
  const path = safeRedirectPath(raw, '');
  if (!path) return null;
  return /^\/(dashboard|onboarding)(?:[/?#]|$)/.test(path) ? path : null;
}

/** /login, remembering the page to return to. */
export function loginPathFor(target: string | null): string {
  return target ? `/login?redirect=${encodeURIComponent(target)}` : '/login';
}
