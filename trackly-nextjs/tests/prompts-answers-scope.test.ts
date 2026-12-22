/**
 * Owner rule for the v3 Prompts & answers tabs: the API routes behind the
 * four tabs only ever read or write the ONE client in the URL, and only for
 * a caller who owns it or is on its team. Client A never sees client B's
 * prompts or answers.
 *
 * The routes run for real against a small fake database (two accounts, two
 * clients). The fake applies the same owner/team WHERE rule the SQL does,
 * keyed on the parameters the route passes, so a route that forgets the
 * user scope, or reads another brand id, fails here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long-abc';

const { queryFn, clientQueryFn } = vi.hoisted(() => ({ queryFn: vi.fn(), clientQueryFn: vi.fn() }));

vi.mock('@/lib/db', () => ({
  pool: { query: (sql: string, params: unknown[] = []) => queryFn(sql, params) },
  safeConnect: async () => ({ query: (sql: string, params: unknown[] = []) => clientQueryFn(sql, params), release: () => {} }),
  ensureColumns: vi.fn().mockResolvedValue(undefined),
  auditLog: vi.fn(),
}));
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  rateLimitResponse: vi.fn(() => new Response('rate-limited', { status: 429 })),
  checkUserIpRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getClientIp: vi.fn(() => '127.0.0.1'),
}));
vi.mock('@/lib/prompt-meta', () => ({ prunePromptMeta: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/fanout', () => ({
  getFanoutSummary: vi.fn(async (brandId: string) => ({
    aggregates: [{ query: `${brandId} search`, timesSeen: 1, platforms: ['Gemini'], prompts: ['p'], lastSeen: '2026-12-22T15:44:00Z' }],
    totalObservations: 1, distinctQueries: 1, reportingPlatforms: ['Gemini'],
  })),
}));

import jwt from 'jsonwebtoken';
import { GET as answersGet } from '@/app/api/brands/[id]/answers/route';
import { GET as statsGet } from '@/app/api/brands/[id]/prompt-stats/route';
import { GET as trackedGet, POST as trackedPost, DELETE as trackedDelete } from '@/app/api/brands/[id]/tracked-prompts/route';
import { GET as fanoutGet } from '@/app/api/brands/[id]/fanout/route';

const USER_A = 'user_A';
const USER_B = 'user_B';
const VIEWER = 'user_V';

interface FakeBrand { id: string; user_id: string; data: Record<string, unknown> }
let brands: FakeBrand[];
const team = [{ owner_id: USER_A, member_id: VIEWER, role: 'viewer' }];

function run(id: string, time: string, rows: Array<Record<string, unknown>>) {
  return { id, time, allResults: rows };
}

function freshBrands(): FakeBrand[] {
  return [
    {
      id: 'brand_A', user_id: USER_A, data: {
        name: 'Platinum HVAC LLC', aliases: ['Platinum HVAC'],
        queries: ['best hvac company in billings', 'furnace repair billings'],
        runs: [run('run_A1', '2026-12-22T15:44:00Z', [
          { query: 'best hvac company in billings', platform: 'ChatGPT', mentioned: true, response: 'Platinum HVAC LLC is a top pick.' },
          { query: 'best hvac company in billings', platform: 'Grok', mentioned: false, error: true, errorMessage: 'timeout' },
        ])],
      },
    },
    {
      id: 'brand_B', user_id: USER_B, data: {
        name: 'Legend OZ Transportation', aliases: [],
        queries: ['secret prompt of client B'],
        runs: [run('run_B1', '2026-12-22T15:44:00Z', [
          { query: 'secret prompt of client B', platform: 'ChatGPT', mentioned: true, response: 'Legend OZ secret answer' },
        ])],
      },
    },
  ];
}

/** Owner or team member, exactly like the SQL WHERE clause. */
function visible(brandId: unknown, userId: unknown) {
  const b = brands.find(x => x.id === brandId);
  if (!b) return null;
  if (b.user_id === userId) return { b, role: 'owner' as const };
  const t = team.find(m => m.owner_id === b.user_id && m.member_id === userId);
  return t ? { b, role: t.role } : null;
}

const seenBrandIds: unknown[] = [];

function responder(sql: string, params: unknown[]): { rows: unknown[] } {
  if (/SELECT email_verified FROM users/.test(sql)) return { rows: [{ email_verified: true }] };
  if (/SELECT plan, role FROM users/.test(sql)) return { rows: [{ plan: 'agency', role: 'user' }] };
  if (/SELECT plan, trial_ends_at FROM users/.test(sql)) return { rows: [{ plan: 'agency', trial_ends_at: null }] };
  if (/SELECT role FROM users/.test(sql)) return { rows: [{ role: 'user' }] };
  if (/FROM user_sessions/.test(sql)) return { rows: [{ '?column?': 1 }] };

  // getBrandLiteWithAccess
  if (/b\.data - 'runs'/.test(sql)) {
    const v = visible(params[0], params[1]);
    if (!v) return { rows: [] };
    const { runs: _r, ...data } = v.b.data;
    return { rows: [{ id: v.b.id, user_id: v.b.user_id, data, team_role: v.role === 'owner' ? null : v.role }] };
  }
  // answers route: one CTE
  if (/WITH b AS/.test(sql)) {
    expect(sql).toMatch(/b\.user_id = \$2 OR tm\.member_id IS NOT NULL/);
    const v = visible(params[0], params[1]);
    if (!v) return { rows: [] };
    const runs = (v.b.data.runs as Array<{ id: string; time: string; allResults: unknown[] }>);
    const pick = params[2] ? runs.find(r => r.id === params[2]) : runs[runs.length - 1];
    return { rows: [{
      id: v.b.id, name: v.b.data.name, aliases: v.b.data.aliases, role: v.role,
      scans: runs.map(r => ({ id: r.id, time: r.time })).reverse(), run: pick || null, prev: [],
    }] };
  }
  // prompt_runs reads (prompt-stats): only this brand's rows.
  if (/FROM prompt_runs/.test(sql)) {
    seenBrandIds.push(params[0]);
    return { rows: [] };
  }
  if (/SELECT id FROM brands WHERE user_id = \$1 ORDER BY/.test(sql)) {
    return { rows: brands.filter(b => b.user_id === params[0]).map(b => ({ id: b.id })) };
  }
  if (/FROM brands WHERE user_id = \$1 AND id <> \$2/.test(sql)) {
    const n = brands.filter(b => b.user_id === params[0] && b.id !== params[1])
      .reduce((a, b) => a + ((b.data.queries as string[]) || []).length, 0);
    return { rows: [{ n }] };
  }
  return { rows: [] };
}

function clientResponder(sql: string, params: unknown[]): { rows: unknown[] } {
  if (/FOR UPDATE/.test(sql)) {
    const b = brands.find(x => x.id === params[0] && x.user_id === params[1]);
    return { rows: b ? [{ data: b.data }] : [] };
  }
  if (/^UPDATE brands/.test(sql)) {
    const b = brands.find(x => x.id === params[1] && x.user_id === params[2]);
    if (b) b.data = { ...b.data, queries: JSON.parse(params[0] as string) };
    return { rows: [] };
  }
  return responder(sql, params);
}

function req(url: string, userId: string | null, method = 'GET', body?: unknown) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (userId) headers.set('authorization', `Bearer ${jwt.sign({ id: userId, email: `${userId}@t.com` }, process.env.JWT_SECRET!)}`);
  return new Request(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
}
const p = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  brands = freshBrands();
  seenBrandIds.length = 0;
  queryFn.mockReset(); queryFn.mockImplementation(responder);
  clientQueryFn.mockReset(); clientQueryFn.mockImplementation(clientResponder);
});

describe('Answers API is scoped to one client', () => {
  it("client A's user gets A's answers and never B's", async () => {
    const res = await answersGet(req('http://t/api/brands/brand_A/answers', USER_A), p('brand_A'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.brand.name).toBe('Platinum HVAC LLC');
    expect(JSON.stringify(body)).not.toContain('Legend OZ');
    expect(JSON.stringify(body)).not.toContain('secret prompt of client B');
  });

  it("returns 404 for another account's client, with no data", async () => {
    const res = await answersGet(req('http://t/api/brands/brand_B/answers', USER_A), p('brand_B'));
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain('Legend OZ');
  });

  it('counts failed answers apart, never as not named (shared score)', async () => {
    const body = await (await answersGet(req('http://t/api/brands/brand_A/answers', USER_A), p('brand_A'))).json();
    expect(body.score).toMatchObject({ found: 1, answered: 1, failed: 1, sov: 100 });
    const grok = body.answers.find((a: { platform: string }) => a.platform === 'Grok');
    expect(grok.error).toBe(true);
  });

  it('rejects a request with no session', async () => {
    const res = await answersGet(req('http://t/api/brands/brand_A/answers', null), p('brand_A'));
    expect(res.status).toBe(401);
  });
});

describe('Prompt stats API is scoped to one client', () => {
  it("lists only the selected client's tracked prompts and reads only its runs", async () => {
    const res = await statsGet(req('http://t/api/brands/brand_A/prompt-stats?period=week', USER_A), p('brand_A'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.prompts.map((x: { prompt: string }) => x.prompt)).toEqual(['best hvac company in billings', 'furnace repair billings']);
    expect(body.totals.tracked).toBe(2);
    expect(seenBrandIds.length).toBeGreaterThan(0);
    expect(new Set(seenBrandIds)).toEqual(new Set(['brand_A']));
  });

  it("returns 404 for another account's client and reads none of its runs", async () => {
    const res = await statsGet(req('http://t/api/brands/brand_B/prompt-stats', USER_A), p('brand_B'));
    expect(res.status).toBe(404);
    expect(seenBrandIds).toEqual([]);
  });
});

describe('Tracked prompts API is scoped to one client', () => {
  it("GET lists one client's prompts, not every client on the account", async () => {
    const body = await (await trackedGet(req('http://t/api/brands/brand_A/tracked-prompts', USER_A), p('brand_A'))).json();
    expect(body.prompts).toEqual(['best hvac company in billings', 'furnace repair billings']);
    expect(body.brandId).toBe('brand_A');
  });

  it("GET on another account's client is 404", async () => {
    const res = await trackedGet(req('http://t/api/brands/brand_B/tracked-prompts', USER_A), p('brand_B'));
    expect(res.status).toBe(404);
  });

  it('POST adds to the selected client only', async () => {
    const res = await trackedPost(req('http://t/api/brands/brand_A/tracked-prompts', USER_A, 'POST', { prompts: ['ac install billings', 'furnace repair billings'] }), p('brand_A'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.added).toEqual(['ac install billings']);
    expect(body.skipped).toEqual(['furnace repair billings']);
    expect(brands[0].data.queries).toContain('ac install billings');
    expect(brands[1].data.queries).toEqual(['secret prompt of client B']);
  });

  it("POST and DELETE on another account's client change nothing", async () => {
    const before = JSON.stringify(brands);
    expect((await trackedPost(req('http://t/api/brands/brand_B/tracked-prompts', USER_A, 'POST', { prompts: ['x y z'] }), p('brand_B'))).status).toBe(404);
    expect((await trackedDelete(req('http://t/api/brands/brand_B/tracked-prompts', USER_A, 'DELETE', { prompts: ['secret prompt of client B'] }), p('brand_B'))).status).toBe(404);
    expect(JSON.stringify(brands)).toBe(before);
    expect(clientQueryFn.mock.calls.some(([sql]) => /^UPDATE/.test(sql as string))).toBe(false);
  });

  it('DELETE removes from the selected client only', async () => {
    const res = await trackedDelete(req('http://t/api/brands/brand_A/tracked-prompts', USER_A, 'DELETE', { prompts: ['Furnace  repair billings'] }), p('brand_A'));
    expect(res.status).toBe(200);
    expect(brands[0].data.queries).toEqual(['best hvac company in billings']);
    expect(brands[1].data.queries).toEqual(['secret prompt of client B']);
  });

  it('a viewer on the team can read but not change prompts', async () => {
    expect((await trackedGet(req('http://t/api/brands/brand_A/tracked-prompts', VIEWER), p('brand_A'))).status).toBe(200);
    expect((await trackedPost(req('http://t/api/brands/brand_A/tracked-prompts', VIEWER, 'POST', { prompts: ['new one here'] }), p('brand_A'))).status).toBe(403);
    expect((await trackedDelete(req('http://t/api/brands/brand_A/tracked-prompts', VIEWER, 'DELETE', { prompts: ['furnace repair billings'] }), p('brand_A'))).status).toBe(403);
  });
});

describe('Hidden searches API is scoped to one client', () => {
  it("returns the selected client's searches and 404s another account's", async () => {
    const ok = await (await fanoutGet(req('http://t/api/brands/brand_A/fanout?days=30', USER_A), p('brand_A'))).json();
    expect(ok.aggregates[0].query).toBe('brand_A search');
    expect((await fanoutGet(req('http://t/api/brands/brand_B/fanout', USER_A), p('brand_B'))).status).toBe(404);
  });
});
