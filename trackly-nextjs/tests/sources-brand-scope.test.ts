import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * OWNER RULE: the Sources page shows and touches only the client picked in
 * the sidebar switcher. The API takes that client from the path and every
 * query is filtered by it, so client A never sees client B's sources, and
 * "Add to fixes" only writes to A.
 */

type Row = Record<string, unknown>;
const CITES: Row[] = [
  { brand_id: 'brand_a', prompt_run_id: 'ra1', domain: 'bbb.org', url: 'https://bbb.org/a', prompt: 'best hvac billings', platform: 'ChatGPT', created_at: new Date() },
  { brand_id: 'brand_a', prompt_run_id: 'ra2', domain: 'platinumhvacllc.com', url: 'https://platinumhvacllc.com/', prompt: 'best hvac billings', platform: 'Gemini', created_at: new Date() },
  { brand_id: 'brand_b', prompt_run_id: 'rb1', domain: 'secret-rival-of-b.com', url: 'https://secret-rival-of-b.com/', prompt: 'plumber boulder', platform: 'Claude', created_at: new Date() },
  { brand_id: 'brand_b', prompt_run_id: 'rb2', domain: 'thumbtack.com', url: 'https://thumbtack.com/b', prompt: 'plumber boulder', platform: 'Claude', created_at: new Date() },
];
const queries: { sql: string; params: unknown[] }[] = [];
const inserted: unknown[][] = [];

const query = vi.fn(async (sql: string, params: unknown[] = []) => {
  queries.push({ sql, params });
  if (/FROM citations WHERE brand_id = \$1 LIMIT 1/.test(sql)) return { rows: CITES.filter(c => c.brand_id === params[0]).slice(0, 1) };
  if (/FROM citations/.test(sql)) return { rows: CITES.filter(c => c.brand_id === params[0]) };
  if (/INSERT INTO recommendations/.test(sql)) { inserted.push(params); return { rows: [{ id: 'new' }] }; }
  if (/FROM users/.test(sql)) return { rows: [{ plan: 'pro' }] };
  return { rows: [] };
});

vi.mock('../src/lib/db', () => ({ pool: { query: (sql: string, params?: unknown[]) => query(sql, params) } }));
vi.mock('../src/lib/auth', () => ({ requireVerifiedAuth: vi.fn(async () => ({ id: 'owner_a', email: 'a@test.dev' })) }));
vi.mock('../src/lib/rate-limit', () => ({
  checkUserIpRateLimit: vi.fn(async () => ({ allowed: true })), getClientIp: () => '127.0.0.1', rateLimitResponse: () => new Response(null, { status: 429 }),
}));
// owner_a can open brand_a only.
vi.mock('../src/lib/helpers', () => ({
  uid: () => 'uid1',
  getBrandLiteWithAccess: vi.fn(async (brandId: string, userId: string) => (brandId === 'brand_a' && userId === 'owner_a'
    ? { role: 'owner', brand: { id: 'brand_a', userId: 'owner_a', name: 'Platinum HVAC LLC', website: 'platinumhvacllc.com', industry: 'HVAC', competitors: [] } }
    : null)),
}));

import { GET } from '../src/app/api/brands/[id]/sources/route';
import { POST } from '../src/app/api/brands/[id]/sources/fixes/route';

const params = (id: string) => ({ params: Promise.resolve({ id }) });
beforeEach(() => { queries.length = 0; inserted.length = 0; });

describe('GET /api/brands/:id/sources brand scoping', () => {
  it('returns only the selected client\'s sources', async () => {
    const res = await GET(new Request('http://x/api/brands/brand_a/sources?days=30'), params('brand_a'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.brandId).toBe('brand_a');
    expect(body.sources.map((s: { site: string }) => s.site).sort()).toEqual(['bbb.org', 'platinumhvacllc.com']);
    expect(JSON.stringify(body)).not.toMatch(/secret-rival-of-b|thumbtack|plumber boulder/);
    const scoped = queries.filter(q => /FROM (citations|recommendations|nap_audits|brands)/.test(q.sql));
    expect(scoped.length).toBeGreaterThan(0);
    for (const q of scoped) expect(q.params[0]).toBe('brand_a');
  });

  it('answers for an opened row come from the selected client only', async () => {
    const res = await GET(new Request('http://x/api/brands/brand_a/sources?days=30&sites=thumbtack.com,bbb.org'), params('brand_a'));
    const body = await res.json();
    expect(body.answers.map((a: { id: string }) => a.id)).toEqual(['ra1']);
  });

  it('client B is not found for the owner of client A', async () => {
    const res = await GET(new Request('http://x/api/brands/brand_b/sources?days=30'), params('brand_b'));
    expect(res.status).toBe(404);
    expect(queries.some(q => q.params[0] === 'brand_b' && /citations/.test(q.sql))).toBe(false);
  });
});

describe('POST /api/brands/:id/sources/fixes brand scoping', () => {
  it('adds fixes to the selected client only', async () => {
    const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ sites: ['bbb.org'], days: 30 }), headers: { 'content-type': 'application/json' } }), params('brand_a'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ brandId: 'brand_a', added: ['bbb.org'], already: [] });
    expect(inserted).toHaveLength(1);
    expect(inserted[0][1]).toBe('brand_a');
  });
  it('refuses a site that is not a cited directory of this client (B\'s thumbtack)', async () => {
    const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ sites: ['thumbtack.com'] }), headers: { 'content-type': 'application/json' } }), params('brand_a'));
    expect(res.status).toBe(400);
    expect(inserted).toHaveLength(0);
  });
  it('cannot write to client B', async () => {
    const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ sites: ['thumbtack.com'] }), headers: { 'content-type': 'application/json' } }), params('brand_b'));
    expect(res.status).toBe(404);
    expect(inserted).toHaveLength(0);
  });
});
