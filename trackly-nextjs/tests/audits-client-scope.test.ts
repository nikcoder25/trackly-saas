import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Owner rule for the Audits area: every list, score and action shows and
 * touches only the client picked in the sidebar switcher, in the API too.
 * One account (u1) with two clients, A and B. Client A must never see or
 * change client B's audits, and the reverse. Rows with no client stay
 * listed (never dropped), linked by domain at read time when exactly one
 * client matches. Real route handlers run against an in-memory table set.
 */

const USER = 'u1';
const A = 'brand-a';
const B = 'brand-b';
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

const db = {
  brands: [
    { id: A, user_id: USER, website: 'https://www.platinumhvacllc.com' },
    { id: B, user_id: USER, website: 'https://ridgeline.example' },
    { id: 'brand-x', user_id: 'u2', website: 'https://elsewhere.example' },
  ],
  page_audits: [
    { id: uuid(1), user_id: USER, brand_id: A, url: 'https://platinumhvacllc.com/', score: 71, title: 'A home', created_at: '2026-10-23T10:00:00Z', result: { overallScore: 71 } },
    { id: uuid(2), user_id: USER, brand_id: B, url: 'https://ridgeline.example/', score: 55, title: 'B home', created_at: '2026-10-22T10:00:00Z', result: { overallScore: 55 } },
    { id: uuid(3), user_id: USER, brand_id: null, url: 'https://platinumhvacllc.com/contact', score: 60, title: null, created_at: '2026-10-21T10:00:00Z', result: {} },
    { id: uuid(4), user_id: USER, brand_id: null, url: 'https://livesov.com', score: 64, title: null, created_at: '2026-10-20T10:00:00Z', result: {} },
  ],
  geo_audits: [
    { id: 'g-a', user_id: USER, brand_id: A, status: 'completed' },
    { id: 'g-b', user_id: USER, brand_id: B, status: 'queued' },
  ],
};

function geoRow(g: { id: string; user_id: string; brand_id: string; status: string }) {
  return {
    ...g, regions: ['Billings, MT'], prompts: ['best hvac'], prompts_count: 1, mentions_count: 0,
    total_expected: 5, received: 0, error: null, created_at: '2026-10-04T00:00:00Z', started_at: null, completed_at: null,
  };
}

const writes: string[] = [];
type Q = { rows: unknown[]; rowCount?: number };
async function fakeQuery(sql: string, p: unknown[] = []): Promise<Q> {
  const s = sql.replace(/\s+/g, ' ').trim();
  if (/^(CREATE|ALTER|DO|SELECT pg_advisory)/i.test(s) || /CREATE (UNIQUE )?INDEX/i.test(s)) return { rows: [] };
  if (/FROM brands WHERE user_id = \$1/i.test(s)) return { rows: db.brands.filter((b) => b.user_id === p[0]).map(({ id, website }) => ({ id, website })) };
  if (/FROM brands WHERE id = \$1 AND user_id = \$2/i.test(s)) return { rows: db.brands.filter((b) => b.id === p[0] && b.user_id === p[1]).map(({ id }) => ({ id })) };
  if (/FROM page_audits WHERE user_id = \$1 AND \(brand_id = \$2 OR brand_id IS NULL\)/i.test(s)) {
    return { rows: db.page_audits.filter((r) => r.user_id === p[0] && (r.brand_id === p[1] || r.brand_id === null)) };
  }
  if (/FROM page_audits WHERE id = \$1 AND user_id = \$2/i.test(s)) return { rows: db.page_audits.filter((r) => r.id === p[0] && r.user_id === p[1]) };
  if (/FROM fix_seen_pages/i.test(s)) return { rows: [] };
  if (/FROM users WHERE id = \$1/i.test(s)) return { rows: [{ plan: 'pro', trial_ends_at: null }] };
  if (/COUNT\(\*\)::int AS used FROM geo_audits/i.test(s)) return { rows: [{ used: 0 }] };
  if (/FROM geo_audits WHERE id = \$1 LIMIT 1/i.test(s)) return { rows: db.geo_audits.filter((g) => g.id === p[0]).map(geoRow) };
  if (/FROM geo_audit_results/i.test(s)) return { rows: [] };
  if (/FROM geo_audits WHERE user_id = \$1 AND \(\$2::text IS NULL OR brand_id = \$2\)/i.test(s)) {
    return { rows: db.geo_audits.filter((g) => g.user_id === p[0] && (p[1] == null || g.brand_id === p[1])).map(geoRow) };
  }
  if (/^UPDATE geo_audits SET status = 'cancelled'/i.test(s)) {
    const hit = db.geo_audits.filter((g) => g.id === p[0] && g.user_id === p[1] && g.status === 'queued' && (p[2] == null || g.brand_id === p[2]));
    if (hit.length) writes.push(`cancel ${p[0]}`);
    return { rows: hit.map(() => ({ total_expected: 0 })), rowCount: hit.length };
  }
  throw new Error(`unexpected SQL in test: ${s.slice(0, 120)}`);
}

vi.mock('../src/lib/db', () => ({ pool: { query: (sql: string, p?: unknown[]) => fakeQuery(sql, p) } }));
vi.mock('../src/lib/auth', () => ({
  requireVerifiedAuth: vi.fn(async () => ({ id: USER, email: 'owner@test.dev' })),
  verifyRequestAuthLive: vi.fn(async () => ({ id: USER, email: 'owner@test.dev' })),
}));
vi.mock('../src/lib/geo-audits', async (orig) => ({ ...(await orig<object>()), ensureGeoAuditsSchema: async () => {} }));
vi.mock('../src/lib/credits', () => ({ refundCredits: vi.fn(async () => {}) }));
const rateLimitSpend = vi.fn(async () => ({ allowed: true, retryAfter: 0 }));
vi.mock('../src/lib/rate-limit', async (orig) => ({
  ...(await orig<object>()),
  peekRateLimit: async () => 2,
  rateLimit: (...a: unknown[]) => rateLimitSpend(...(a as [])),
  checkUserIpRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
}));
const safeFetchSpy = vi.fn(async () => { throw new Error('no network in tests'); });
vi.mock('../src/lib/safe-fetch', async (orig) => ({ ...(await orig<object>()), safeFetch: (...a: unknown[]) => safeFetchSpy(...(a as [])) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));

// NAP rows: the lib's own visibility rule is real; storage is faked.
const napRows: Record<string, { id: string; brandId: string | null; canonical: { name: string; website?: string } }> = {
  'n-a': { id: 'n-a', brandId: A, canonical: { name: 'Platinum' } },
  'n-b': { id: 'n-b', brandId: B, canonical: { name: 'Ridgeline' } },
  'n-linked': { id: 'n-linked', brandId: null, canonical: { name: 'Old', website: 'platinumhvacllc.com' } },
  'n-free': { id: 'n-free', brandId: null, canonical: { name: 'Free', website: 'livesov.com' } },
};
const napWrites: string[] = [];
vi.mock('../src/lib/nap-audits', async (orig) => {
  const real = await orig<typeof import('../src/lib/nap-audits')>();
  return {
    ...real,
    getNapAudit: async (_u: string, id: string) => napRows[id] ?? null,
    deleteNapAudit: async (_u: string, id: string) => { napWrites.push(`delete ${id}`); return true; },
    requeueNapAudit: async (_u: string, id: string) => { napWrites.push(`rerun ${id}`); return napRows[id]; },
    processNapAudit: async () => null,
    setNapAuditSchedule: async (_u: string, id: string) => { napWrites.push(`schedule ${id}`); return napRows[id]; },
    setNapAuditOverride: async (_u: string, id: string) => { napWrites.push(`override ${id}`); return napRows[id]; },
  };
});

import { GET as pageList } from '../src/app/api/page-audits/route';
import { GET as pageOne } from '../src/app/api/page-audits/[id]/route';
import { GET as geoList } from '../src/app/api/geo-audits/route';
import { GET as geoOne, POST as geoCancel } from '../src/app/api/geo-audits/[id]/route';
import { GET as napOne, POST as napRerun, DELETE as napDelete, PATCH as napPatch } from '../src/app/api/nap-audits/[id]/route';
import { POST as napOverride } from '../src/app/api/nap-audits/[id]/override/route';
import { POST as pageCheck } from '../src/app/api/geo-audit/route';

const req = (path: string, init?: RequestInit) => new Request(`http://localhost${path}`, init);
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => { writes.length = 0; napWrites.length = 0; rateLimitSpend.mockClear(); safeFetchSpy.mockClear(); });

describe('Page check: client A never sees client B', () => {
  it('lists own checks plus domain-linked ones, and keeps unlinked ones in a separate note', async () => {
    const res = await pageList(req(`/api/page-audits?brandId=${A}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.brandId).toBe(A);
    expect(body.audits.map((a: { id: string }) => a.id)).toEqual([uuid(1), uuid(3)]);
    expect(body.audits[1].linkedByDomain).toBe(true);
    expect(body.unlinked.map((a: { url: string }) => a.url)).toEqual(['https://livesov.com']);
    expect(body.quickPicks).toEqual([{ label: 'Home page', url: 'https://www.platinumhvacllc.com' }]);
    expect(body.quota.left).toBe(body.quota.limit - 2);
  });

  it('client B gets only its own, and the same unlinked note', async () => {
    const body = await (await pageList(req(`/api/page-audits?brandId=${B}`))).json();
    expect(body.audits.map((a: { id: string }) => a.id)).toEqual([uuid(2)]);
    expect(body.unlinked).toHaveLength(1);
  });

  it('refuses a missing or foreign client', async () => {
    expect((await pageList(req('/api/page-audits'))).status).toBe(400);
    expect((await pageList(req('/api/page-audits?brandId=brand-x'))).status).toBe(404);
  });

  it('opens one check only from its own client', async () => {
    expect((await pageOne(req(`/api/page-audits/${uuid(1)}?brandId=${A}`), ctx(uuid(1)))).status).toBe(200);
    expect((await pageOne(req(`/api/page-audits/${uuid(1)}?brandId=${B}`), ctx(uuid(1)))).status).toBe(404);
    expect((await pageOne(req(`/api/page-audits/${uuid(2)}?brandId=${A}`), ctx(uuid(2)))).status).toBe(404);
    expect((await pageOne(req(`/api/page-audits/${uuid(3)}?brandId=${B}`), ctx(uuid(3)))).status).toBe(404);
    expect((await pageOne(req(`/api/page-audits/${uuid(4)}?brandId=${B}`), ctx(uuid(4)))).status).toBe(200);
  });

  it('a new check for a foreign client is refused before anything is spent or fetched', async () => {
    const res = await pageCheck(req('/api/geo-audit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://platinumhvacllc.com', brandId: 'brand-x' }),
    }) as never);
    expect(res.status).toBe(404);
    expect(rateLimitSpend.mock.calls.some((c) => String(c[0]).startsWith('geo-audit-monthly'))).toBe(false);
    expect(safeFetchSpy).not.toHaveBeenCalled();
  });
});

describe('By city: client A never sees or cancels client B', () => {
  it('scopes the list to the selected client', async () => {
    const a = await (await geoList(req(`/api/geo-audits?brandId=${A}`))).json();
    expect(a.audits.map((x: { id: string }) => x.id)).toEqual(['g-a']);
    expect(a.monthly).toBeTruthy();
    const b = await (await geoList(req(`/api/geo-audits?brandId=${B}`))).json();
    expect(b.audits.map((x: { id: string }) => x.id)).toEqual(['g-b']);
    const foreign = await (await geoList(req('/api/geo-audits?brandId=brand-x'))).json();
    expect(foreign.audits).toEqual([]);
  });

  it('opens and cancels only from the owning client', async () => {
    expect((await geoOne(req(`/api/geo-audits/g-b?brandId=${A}`), ctx('g-b'))).status).toBe(404);
    expect((await geoOne(req(`/api/geo-audits/g-b?brandId=${B}`), ctx('g-b'))).status).toBe(200);
    const blocked = await geoCancel(req(`/api/geo-audits/g-b?action=cancel&brandId=${A}`, { method: 'POST' }), ctx('g-b'));
    expect(blocked.status).toBe(409);
    expect(writes).toEqual([]);
  });
});

describe('Listings: client A never sees or changes client B', () => {
  it('reads own and domain-linked rows, and unlinked rows read-only', async () => {
    expect((await napOne(req(`/api/nap-audits/n-a?brandId=${A}`), ctx('n-a'))).status).toBe(200);
    expect((await napOne(req(`/api/nap-audits/n-b?brandId=${A}`), ctx('n-b'))).status).toBe(404);
    expect((await napOne(req(`/api/nap-audits/n-linked?brandId=${A}`), ctx('n-linked'))).status).toBe(200);
    expect((await napOne(req(`/api/nap-audits/n-linked?brandId=${B}`), ctx('n-linked'))).status).toBe(404);
    expect((await napOne(req(`/api/nap-audits/n-free?brandId=${B}`), ctx('n-free'))).status).toBe(200);
  });

  it('re-run, delete, schedule and override are refused across clients and on unlinked rows', async () => {
    expect((await napRerun(req(`/api/nap-audits/n-b?brandId=${A}`, { method: 'POST' }), ctx('n-b'))).status).toBe(404);
    expect((await napDelete(req(`/api/nap-audits/n-b?brandId=${A}`, { method: 'DELETE' }), ctx('n-b'))).status).toBe(404);
    expect((await napDelete(req(`/api/nap-audits/n-free?brandId=${A}`, { method: 'DELETE' }), ctx('n-free'))).status).toBe(404);
    expect((await napPatch(req(`/api/nap-audits/n-b?brandId=${A}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ schedule: 'weekly' }),
    }), ctx('n-b'))).status).toBe(404);
    expect((await napOverride(req(`/api/nap-audits/n-b/override?brandId=${A}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://x.com', ok: true }),
    }), ctx('n-b'))).status).toBe(404);
    expect(napWrites).toEqual([]);
  });

  it('the owning client can still act on its own and domain-linked rows', async () => {
    expect((await napRerun(req(`/api/nap-audits/n-a?brandId=${A}`, { method: 'POST' }), ctx('n-a'))).status).toBe(200);
    expect((await napDelete(req(`/api/nap-audits/n-linked?brandId=${A}`, { method: 'DELETE' }), ctx('n-linked'))).status).toBe(200);
    expect(napWrites).toEqual(['rerun n-a', 'delete n-linked']);
  });
});
