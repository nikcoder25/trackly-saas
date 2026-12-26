import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  userId: 'member',
  access: null as null | { brand: Record<string, unknown>; role: string },
  handler: null as null | ((sql: string, params: unknown[]) => { rows: unknown[]; rowCount?: number } | undefined),
  sql: [] as Array<{ sql: string; params: unknown[] }>,
}));
vi.mock('@/lib/db', () => ({
  pool: {
    query: async (sql: string, params: unknown[] = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      h.sql.push({ sql: s, params });
      return h.handler?.(s, params) || { rows: [], rowCount: 0 };
    },
  },
}));
vi.mock('@/lib/auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth')>()),
  requireVerifiedAuth: async () => ({ id: h.userId, email: 'm@test.com' }),
}));
vi.mock('@/lib/helpers', async (orig) => ({
  ...(await orig<typeof import('@/lib/helpers')>()),
  getBrandWithAccess: async () => h.access,
  getUserEffectivePlan: async () => 'agency',
}));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/fix-engine/schema', () => ({ ensureFixEngineSchema: async () => {}, logFixEvent: async () => {} }));
vi.mock('@/lib/rank-tracking/schema', () => ({ ensureRankSchema: async () => {} }));
vi.mock('@/lib/run-reconciler', () => ({ reconcileStaleRuns: async () => {} }));

import { listConnections } from '@/lib/fix-engine/connections';
import { GET as runStatus } from '@/app/api/brands/[id]/run-status/[runId]/route';
import { buildReport, type ReportRow } from '@/lib/rank-tracking/reports';
import { rotateSession } from '@/lib/auth';
import { AUTH } from '@/lib/constants';
import { POST as alertsPost } from '@/app/api/rank-tracking/alerts/route';

beforeEach(() => { h.userId = 'member'; h.access = null; h.handler = null; h.sql = []; });

describe('Search Console properties of the owner', () => {
  it('the connections list does not hand out the owner\'s other properties', async () => {
    h.handler = (s) => (s.includes('FROM fix_connections') ? { rows: [{
      id: 'c1', provider: 'gsc', status: 'active', created_at: 'x', updated_at: 'x',
      meta: { siteUrl: 'https://client-x.com/', allSites: ['https://client-x.com/', 'https://other-client.com/'] },
    }] } : undefined);
    const list = await listConnections('bx');
    expect(JSON.stringify(list)).not.toContain('other-client.com');
    expect(list[0].meta).toEqual({ siteUrl: 'https://client-x.com/' });
  });
});

describe('scan results after a team member is removed', () => {
  const run = { id: 'run123456', brand_id: 'brand12345', user_id: 'member', status: 'done', results: [{ answer: 'secret' }], final_data: {} };
  const call = () => runStatus(new Request('http://t/api/brands/brand12345/run-status/run123456') as never,
    { params: Promise.resolve({ id: 'brand12345', runId: 'run123456' }) } as never);
  beforeEach(() => { h.handler = (s) => (s.includes('FROM active_runs') ? { rows: [run] } : undefined); });

  it('the person who started a scan cannot read it once they have no access to the brand', async () => {
    h.access = null;
    const res = await call();
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
  });
  it('they can while they still have access', async () => {
    h.access = { brand: { id: 'brand12345', userId: 'owner' }, role: 'editor' };
    expect((await call()).status).toBe(200);
  });
});

describe('rank report CSV', () => {
  const report = { id: 'r', account_id: 'acct', title: 'T', format: 'csv_changes', website_id: null, group_id: null, starred_only: false,
    include_ai: false, use_logo: false, start_date: '2026-12-01', end_date: '2026-12-20', schedule: null, recipients: [], last_sent_at: null, created_at: new Date() } as unknown as ReportRow;
  const kw = (keyword: string, group: string | null = null) => ({
    id: 'k' + keyword, keyword, domain: 'x.com', location_name: 'Austin,Texas,United States', device: 'desktop', group_name: group, starred: false, depth: 30,
    checks: [{ at: '2026-12-01', rank: 4, url: 'https://x.com/a' }, { at: '2026-12-20', rank: 9, url: 'https://x.com/a' }],
  });
  const build = async (rows: unknown[], format = 'csv_changes') => {
    h.handler = (s) => (s.includes('FROM rt_keywords k JOIN rt_websites') ? { rows } : s.includes('FROM users') ? { rows: [{ settings: {}, plan: 'agency' }] } : undefined);
    return String((await buildReport({ ...report, format } as ReportRow, new Date('2026-12-21T00:00:00Z'))).body);
  };

  it('a keyword that looks like a formula is written as text', async () => {
    const csv = await build([kw('=HYPERLINK("http://evil","x")'), kw('+1 plumber'), kw('@brand'), kw('-2+3')]);
    for (const line of csv.trim().split('\n').slice(1)) {
      const cell = line.split(',')[1];
      expect(cell.replace(/^"/, '')).toMatch(/^'/);
    }
  });
  it('real numbers keep their sign, and a dash stays a dash', async () => {
    const csv = await build([kw('plumber')]);
    const row = csv.trim().split('\n')[1].split(',');
    expect(row[row.length - 1]).toBe('-5'); // lost 5 positions
    const full = await build([{ ...kw('plumber'), checks: [{ at: '2026-12-01', rank: null, url: null }] }], 'csv');
    expect(full).toContain(',-,');
  });
  it('a group name is guarded too', async () => {
    const csv = await build([kw('plumber', '=cmd')], 'csv');
    expect(csv).toContain(",'=cmd,");
  });
});

describe('refresh token age limit', () => {
  it('a session unused for longer than the refresh lifetime cannot be rotated', async () => {
    const pool = { query: vi.fn(async () => ({ rows: [] })) };
    expect(await rotateSession(pool as never, 'old-token')).toBeNull();
    const [sql, params] = pool.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/last_used_at\s*>\s*NOW\(\) - make_interval\(secs => \$5\)/);
    expect(params[4]).toBe(Math.floor(AUTH.refreshTokenMaxAge / 1000));
  });
  it('the limit equals the cookie lifetime, so nobody signed in now is logged out', () => {
    // The refresh cookie lives exactly this long after the last rotation, and
    // last_used_at is set at each rotation: a browser that still holds the
    // cookie is always inside the window.
    expect(AUTH.refreshTokenMaxAge).toBe(7 * 24 * 60 * 60 * 1000);
  });
  it('an active session rotates as before', async () => {
    const pool = { query: vi.fn(async (sql: string) => (/^\s*UPDATE user_sessions/.test(sql) ? { rows: [{ id: 's1', user_id: 'u1' }] } : { rows: [] })) };
    const r = await rotateSession(pool as never, 'live-token');
    expect(r?.userId).toBe('u1');
  });
});

describe('rank alert without a threshold', () => {
  const post = (body: unknown) => alertsPost(new Request('http://t/api/rank-tracking/alerts', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  beforeEach(() => { h.handler = (s) => (s.startsWith('SELECT COUNT(*)') ? { rows: [{ n: 0 }] } : undefined); });

  it.each([[undefined], [0], ['abc'], [-3], [101], [2.5]])('threshold %s is an error, not "top 1"', async (threshold) => {
    const res = await post({ type: 'enters_top', threshold, channels: ['email'] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Enter a number from 1 to 100.');
    expect(h.sql.some((q) => q.sql.startsWith('INSERT INTO rt_alert_rules'))).toBe(false);
  });
  it('a valid threshold is saved as given', async () => {
    const res = await post({ type: 'enters_top', threshold: 10, channels: ['email'] });
    expect(res.status).toBe(200);
    expect(h.sql.find((q) => q.sql.startsWith('INSERT INTO rt_alert_rules'))!.params[3]).toBe(10);
  });
  it('a rule that needs no threshold still saves', async () => {
    expect((await post({ type: 'new_best', channels: ['email'] })).status).toBe(200);
  });
});
