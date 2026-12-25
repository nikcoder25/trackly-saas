/**
 * Team sharing limited to chosen brands. A member with brand_ids set must
 * never reach another brand of the same owner. The SQL semantics were checked
 * against Postgres; here every query is held to carrying the condition.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { execSync } from 'child_process';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long-abc';
const { queryFn } = vi.hoisted(() => ({ queryFn: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query: (s: string, p: unknown[] = []) => queryFn(s, p) }, ensureColumns: vi.fn().mockResolvedValue(undefined), auditLog: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkUserIpRateLimit: vi.fn().mockResolvedValue({ allowed: true }), getClientIp: () => '127.0.0.1', rateLimitResponse: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ verifyRequestAuthLive: vi.fn().mockResolvedValue({ id: 'owner' }) }));
import { POST } from '@/app/api/team/invite/route';

const invite = (body: unknown) => POST(new Request('http://t/api/team/invite', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));

beforeEach(() => {
  queryFn.mockReset();
  queryFn.mockImplementation(async (sql: string, params: unknown[]) => {
    if (/FROM brands/.test(sql)) return { rows: (params[1] as string[]).filter(x => ['a', 'b'].includes(x)).map(id => ({ id })) };
    if (/FROM users/.test(sql)) return { rows: [{ id: 'member' }] };
    return { rows: [] };
  });
});
const insert = () => queryFn.mock.calls.find(([s]) => /INSERT INTO team_members/.test(s));

describe('team brand scope', () => {
  it('stores only the chosen brands', async () => {
    expect((await invite({ email: 'x@y.co', brandIds: ['a', 'b', 'a'] })).status).toBe(200);
    expect(insert()![1]).toEqual(['owner', 'member', 'viewer', '["a","b"]']);
  });
  it('refuses a brand the owner does not own, an empty list and a bad value', async () => {
    expect((await invite({ email: 'x@y.co', brandIds: ['a', 'other'] })).status).toBe(404);
    for (const brandIds of [[], 'a', null, [1]]) expect((await invite({ email: 'x@y.co', brandIds })).status).toBe(400);
    expect(insert()).toBeUndefined();
  });
  it('does not widen an existing limit when brandIds is left out', async () => {
    await invite({ email: 'x@y.co', role: 'editor' });
    expect(insert()![1][3]).toBeNull();
    expect(insert()![0]).toContain('COALESCE($4::jsonb, team_members.brand_ids)');
  });
  it('every query that joins team_members to brands carries the brand condition', () => {
    const files = execSync("grep -rlE '(JOIN|FROM) team_members' src", { encoding: 'utf8' }).trim().split('\n')
      .filter(f => !/api\/team\/|delete-user/.test(f));
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const f of files) {
      const s = readFileSync(f, 'utf8');
      expect(s.match(/teamBrandSql\('tm', 'b\.id'\)/g)?.length, f).toBe(s.match(/(JOIN|FROM) team_members/g)!.length);
    }
  });
});
