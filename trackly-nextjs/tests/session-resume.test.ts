/**
 * A valid session is never sent to /login.
 *
 * Bug: the access token lives 15 minutes and the refresh token 7 days. The
 * middleware only looked at the access token, so the first deep link after a
 * break (for example right after a deploy) went to /login even though the
 * session was still good. /login then refreshed the session silently, which
 * is why opening /dashboard next, and then the deep link, worked.
 *
 * Fix under test: the middleware hands such a request to
 * GET /api/auth/resume, which rotates the refresh token and returns to the
 * page that was asked for with its query. No session still means /login.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long-abc';

const { queryFn, rateLimitFn } = vi.hoisted(() => ({ queryFn: vi.fn(), rateLimitFn: vi.fn() }));

vi.mock('@/lib/db', () => ({
  pool: { query: (sql: string, params: unknown[] = []) => queryFn(sql, params) },
  ensureColumns: vi.fn().mockResolvedValue(undefined),
  auditLog: vi.fn(),
}));
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: (...a: unknown[]) => rateLimitFn(...a),
  rateLimitResponse: vi.fn(() => new Response('rate-limited', { status: 429 })),
}));

import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';
import { GET as resume } from '@/app/api/auth/resume/route';
import { hashToken } from '@/lib/auth';
import { appPagePath, loginPathFor, RESUME_TRIED_COOKIE } from '@/lib/session-resume';

const ORIGIN = 'https://livesov.test';
const DEEP = '/dashboard/proof?brand=seed_brand_2&run=run_7';
const access = (exp: string | number = '15m') => jwt.sign({ id: 'u1', email: 'a@test.dev' }, process.env.JWT_SECRET!, { expiresIn: exp as never, algorithm: 'HS256' });
const req = (path: string, cookies: Record<string, string> = {}, method = 'GET') => new NextRequest(ORIGIN + path, {
  method, headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') },
});
const locationOf = (r: Response) => { const l = r.headers.get('location'); return l ? l.replace(ORIGIN, '') : null; };

describe('middleware: dashboard page with no valid access token', () => {
  it('valid access token: the page opens', async () => {
    const r = await middleware(req(DEEP, { livesov_token: access() }));
    expect(r.status).toBe(200);
    expect(r.headers.get('location')).toBeNull();
  });

  it('expired access token + refresh cookie: goes to resume with the page and its query, not to /login', async () => {
    const r = await middleware(req(DEEP, { livesov_token: access(-60), livesov_refresh: 'r'.repeat(80) }));
    expect(r.status).toBe(307);
    const loc = new URL(r.headers.get('location')!);
    expect(loc.pathname).toBe('/api/auth/resume');
    expect(loc.searchParams.get('to')).toBe(DEEP);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('access cookie gone (it expires with the token) + refresh cookie: goes to resume', async () => {
    const r = await middleware(req(DEEP, { livesov_refresh: 'r'.repeat(80) }));
    expect(new URL(r.headers.get('location')!).pathname).toBe('/api/auth/resume');
  });

  it('no session at all: /login as before, page remembered', async () => {
    const r = await middleware(req(DEEP));
    expect(r.status).toBe(307);
    expect(locationOf(r)).toBe(`/login?redirect=${encodeURIComponent(DEEP)}`);
  });

  it('a resume that already failed: /login, no loop', async () => {
    const r = await middleware(req(DEEP, { livesov_refresh: 'bogus', [RESUME_TRIED_COOKIE]: '1' }));
    expect(locationOf(r)).toBe(`/login?redirect=${encodeURIComponent(DEEP)}`);
  });

  it('a forged access token gets no page: resume when a refresh cookie is sent, else /login', async () => {
    const forged = jwt.sign({ id: 'u1', role: 'admin' }, 'another-secret-another-secret-another', { algorithm: 'HS256' });
    expect(locationOf(await middleware(req(DEEP, { livesov_token: forged })))).toBe(`/login?redirect=${encodeURIComponent(DEEP)}`);
    expect(new URL((await middleware(req(DEEP, { livesov_token: forged, livesov_refresh: 'x' }))).headers.get('location')!).pathname).toBe('/api/auth/resume');
  });

  it('signed in on /login?redirect=<dashboard page>: goes to that page with its query', async () => {
    const r = await middleware(req(`/login?redirect=${encodeURIComponent(DEEP)}`, { livesov_token: access() }));
    expect(locationOf(r)).toBe(DEEP);
  });

  it('signed in on /login with an outside or odd redirect: the Overview', async () => {
    for (const bad of ['https://evil.example/dashboard', '//evil.example', '/\\evil.example', '/pricing', '/dashboardx']) {
      const r = await middleware(req(`/login?redirect=${encodeURIComponent(bad)}`, { livesov_token: access() }));
      expect(locationOf(r)).toBe('/dashboard');
    }
  });
});

describe('GET /api/auth/resume', () => {
  const GOOD = 'g'.repeat(80);
  beforeEach(() => {
    queryFn.mockReset();
    rateLimitFn.mockReset();
    rateLimitFn.mockResolvedValue({ allowed: true, retryAfter: 0 });
    queryFn.mockImplementation(async (sql: string, params: unknown[]) => {
      if (/UPDATE user_sessions/.test(sql)) return params[3] === hashToken(GOOD) ? { rows: [{ id: 'sess_1', user_id: 'u1' }] } : { rows: [] };
      if (/FROM users WHERE id/.test(sql)) return { rows: [{ id: 'u1', email: 'a@test.dev', role: null, plan: 'pro', trial_ends_at: null }] };
      return { rows: [] };
    });
  });
  const call = (to: string | null, cookies: Record<string, string> = {}) =>
    resume(req(`/api/auth/resume${to == null ? '' : `?to=${encodeURIComponent(to)}`}`, cookies));
  const setCookies = (r: Response) => r.headers.getSetCookie();

  it('a live refresh token: new session cookies and back to the page with its query', async () => {
    const r = await call(DEEP, { livesov_refresh: GOOD });
    expect(r.status).toBe(307);
    expect(r.headers.get('location')).toBe(DEEP);
    const cookies = setCookies(r);
    const token = cookies.find(c => c.startsWith('livesov_token='))!.split(';')[0].split('=')[1];
    expect((jwt.verify(token, process.env.JWT_SECRET!) as { id: string; sid: string })).toMatchObject({ id: 'u1', sid: 'sess_1' });
    const refresh = cookies.find(c => c.startsWith('livesov_refresh='))!.split(';')[0].split('=')[1];
    expect(refresh).not.toBe(GOOD); // rotated, never reused
    expect(cookies.some(c => c.startsWith('livesov_csrf='))).toBe(true);
    // the middleware now lets the page through
    const next = await middleware(req(DEEP, { livesov_token: token }));
    expect(next.status).toBe(200);
  });

  it('an unknown or revoked refresh token: no session cookies, and the retry ends on /login', async () => {
    const r = await call(DEEP, { livesov_refresh: 'revoked' });
    expect(r.headers.get('location')).toBe(DEEP);
    const cookies = setCookies(r);
    expect(cookies.some(c => /livesov_(token|refresh|csrf)=/.test(c))).toBe(false);
    expect(cookies.some(c => c.startsWith(`${RESUME_TRIED_COOKIE}=1`))).toBe(true);
    const next = await middleware(req(DEEP, { livesov_refresh: 'revoked', [RESUME_TRIED_COOKIE]: '1' }));
    expect(locationOf(next)).toBe(`/login?redirect=${encodeURIComponent(DEEP)}`);
  });

  it('no refresh cookie: /login with the page remembered, nothing touched', async () => {
    const r = await call(DEEP);
    expect(r.headers.get('location')).toBe(`/login?redirect=${encodeURIComponent(DEEP)}`);
    expect(queryFn).not.toHaveBeenCalled();
  });

  it('never redirects off site or outside the dashboard', async () => {
    for (const bad of ['https://evil.example/', '//evil.example', '/\\evil.example', '/api/auth/logout', 'javascript:alert(1)', null]) {
      const r = await call(bad, { livesov_refresh: GOOD });
      expect(r.headers.get('location')).toBe('/dashboard');
    }
  });

  it('a rate limited or failing rotation issues no session', async () => {
    rateLimitFn.mockResolvedValueOnce({ allowed: false, retryAfter: 30 });
    expect(setCookies(await call(DEEP, { livesov_refresh: GOOD })).some(c => /livesov_token=/.test(c))).toBe(false);
    queryFn.mockRejectedValueOnce(new Error('db down'));
    const r = await call(DEEP, { livesov_refresh: GOOD });
    expect(r.status).toBe(307);
    expect(setCookies(r).some(c => /livesov_token=/.test(c))).toBe(false);
  });
});

describe('return path helpers', () => {
  it('keeps dashboard and onboarding pages with their query', () => {
    expect(appPagePath(DEEP)).toBe(DEEP);
    expect(appPagePath('/dashboard')).toBe('/dashboard');
    expect(appPagePath('/onboarding?step=2')).toBe('/onboarding?step=2');
    expect(loginPathFor(DEEP)).toBe(`/login?redirect=${encodeURIComponent(DEEP)}`);
    expect(loginPathFor(null)).toBe('/login');
  });
  it('rejects everything else', () => {
    for (const bad of ['', null, undefined, 42, '/pricing', '/dashboardx', '//evil.example/dashboard', '/\\evil.example', 'https://evil.example/dashboard', 'javascript:alert(1)']) {
      expect(appPagePath(bad)).toBeNull();
    }
  });
});

describe('client return path', () => {
  it('the dashboard guard and the login page agree on the parameter name', () => {
    const layout = readFileSync(join(__dirname, '../src/components/dashboard/DashboardLayoutClient.tsx'), 'utf8');
    const login = readFileSync(join(__dirname, '../src/app/(auth)/login/page.tsx'), 'utf8');
    expect(layout).not.toMatch(/\?next=/);
    expect(layout).toMatch(/loginPathFor\(/);
    expect(login).toMatch(/searchParams\.get\('redirect'\)/);
    // a session that is already live leaves /login for the page asked for
    expect(login).toMatch(/if \(!authLoading && user\) router\.replace\(redirect\)/);
  });
});
