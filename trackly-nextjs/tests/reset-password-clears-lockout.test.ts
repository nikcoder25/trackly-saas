/**
 * A user locked out after 5 wrong passwords resets the password, is told
 * "You can now log in", and was then still refused for up to 15 minutes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { poolQuery } = vi.hoisted(() => ({ poolQuery: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query: (sql: string, p: unknown[] = []) => poolQuery(sql, p) } }));
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: async () => ({ allowed: true, retryAfter: 0 }),
  rateLimitResponse: () => Response.json({ error: 'Rate limited' }, { status: 429 }),
  getClientIp: () => '127.0.0.1',
}));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('bcryptjs', () => ({ default: { hash: async () => 'hashed' } }));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/auth/reset-password/route';

const post = (body: unknown) => POST(new NextRequest('http://t/api/auth/reset-password', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}));
const token = 'a'.repeat(64);

beforeEach(() => { poolQuery.mockReset(); });

describe('password reset', () => {
  it('clears the failed-login lockout for that user', async () => {
    const sqls: Array<{ sql: string; params: unknown[] }> = [];
    poolQuery.mockImplementation(async (sql: string, params: unknown[]) => {
      sqls.push({ sql: sql.replace(/\s+/g, ' '), params });
      if (/FROM password_reset_tokens/.test(sql) && /^SELECT/i.test(sql.trim())) return { rows: [{ user_id: 'user_A', email: 'a@test.com' }] };
      return { rows: [] };
    });
    const res = await post({ token, newPassword: 'Str0ng!Passw0rd#2026' });
    expect(res.status).toBe(200);
    const upd = sqls.find(q => /^UPDATE users SET password_hash/.test(q.sql));
    expect(upd?.sql).toContain('"failed_login_attempts":0');
    expect(upd?.sql).toContain('"last_failed_login":null');
    expect(upd?.params).toEqual(['hashed', 'user_A']);
  });

  it('a bad token changes nothing', async () => {
    poolQuery.mockResolvedValue({ rows: [] });
    const res = await post({ token, newPassword: 'Str0ng!Passw0rd#2026' });
    expect(res.status).toBe(400);
    expect(poolQuery.mock.calls.some(c => /^UPDATE users/.test(String(c[0])))).toBe(false);
  });
});
