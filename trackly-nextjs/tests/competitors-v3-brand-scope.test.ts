import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Owner rule for the v3 Competitors area: every read touches ONLY the client
 * picked in the sidebar. The three routes 404 for a brand the caller cannot
 * open, and every query they run is scoped to the requested brand id.
 */

type Q = { sql: string; params: unknown[] };
const queries: Q[] = [];

const RUNS = [
  { id: 'r1', time: '2026-12-19T15:00:00Z', allResults: [{ platform: 'ChatGPT', mentioned: true }, { platform: 'ChatGPT', mentioned: false }] },
  { id: 'r2', time: '2026-12-22T15:00:00Z', allResults: [
    { platform: 'ChatGPT', mentioned: true, query: 'q1', raw: 'Cool Breeze HVAC and Bryant.' },
    { platform: 'Perplexity', error: true, errorMessage: 'HTTP 402 insufficient credits', query: 'q1' },
  ] },
];

vi.mock('../src/lib/db', () => ({
  pool: {
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (/data->'runs'->-1/.test(sql)) return { rows: [{ run: RUNS[1] }] };
      if (/jsonb_array_elements\(CASE/.test(sql) && /ORDINALITY AS r/.test(sql)) {
        return { rows: RUNS.map(r => ({ run: { id: r.id, time: r.time }, results: r.allResults })) };
      }
      if (/FROM citations/.test(sql)) return { rows: [{ host: 'book.housecallpro.com', n: 4 }, { host: 'polarairpros.com', n: 6 }] };
      if (/FROM users/.test(sql)) return { rows: [{ id: 'u1', plan: 'starter', role: 'user' }] };
      return { rows: [] };
    },
  },
}));

vi.mock('../src/lib/auth', () => ({
  requireVerifiedAuth: vi.fn(async () => ({ id: 'u1', email: 'a@b.com' })),
}));

const BRANDS: Record<string, { owner: string; brand: Record<string, unknown> }> = {
  b1: { owner: 'u1', brand: { id: 'b1', userId: 'u1', name: 'Cool Breeze HVAC', website: 'coolbreeze.com', goal: 70, competitors: ['bryant.com/en/us'] } },
  b2: { owner: 'u2', brand: { id: 'b2', userId: 'u2', name: 'Other Co', competitors: ['x.com'] } },
};
vi.mock('../src/lib/helpers', () => ({
  getBrandLiteWithAccess: vi.fn(async (id: string, userId: string) => {
    const b = BRANDS[id];
    return b && b.owner === userId ? { brand: b.brand, role: 'owner' } : null;
  }),
}));

import { GET as rivalsGET } from '../src/app/api/brands/[id]/rivals/route';
import { GET as trendGET } from '../src/app/api/brands/[id]/sov-trend/route';
import { GET as healthGET } from '../src/app/api/brands/[id]/engine-health/route';

const call = (fn: typeof rivalsGET, id: string) => fn(new Request(`http://localhost/api/brands/${id}/x`), { params: Promise.resolve({ id }) });

beforeEach(() => { queries.length = 0; });

describe('v3 Competitors API brand scoping', () => {
  for (const [name, fn] of [['rivals', rivalsGET], ['sov-trend', trendGET], ['engine-health', healthGET]] as const) {
    it(`${name}: 404 for a brand the caller cannot open, and no data query runs`, async () => {
      const res = await call(fn, 'b2');
      expect(res.status).toBe(404);
      expect(queries).toHaveLength(0);
    });

    it(`${name}: answers for the selected brand only, every query scoped to it`, async () => {
      const res = await call(fn, 'b1');
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toMatch(/no-store/);
      const body = await res.json();
      expect(body.brandId).toBe('b1');
      const data = queries.filter(q => !/FROM users/.test(q.sql));
      expect(data.length).toBeGreaterThan(0);
      for (const q of data) {
        expect(q.params[0], q.sql).toBe('b1');
        expect(q.sql).toMatch(/(b\.id|brand_id) = \$1/);
      }
      expect(JSON.stringify(queries.map(q => q.params))).not.toContain('b2');
    });
  }

  it('rivals: counts the URL-saved rival from stored text, flags the name, sorts not-rivals out', async () => {
    const body = await (await call(rivalsGET, 'b1')).json();
    const bryant = body.rows.find((r: { value: string }) => r.value === 'bryant.com/en/us');
    expect(bryant.named.found).toBe(1);
    expect(bryant.needsName).toBe(true);
    expect(body.shareReady).toBe(false);
    expect(body.scan).toMatchObject({ answered: 1, failed: 1 });
    expect(body.limit).toEqual({ max: 3, used: 1, plan: 'starter' });
    expect(body.discovered.rivals.map((d: { host: string }) => d.host)).toEqual(['polarairpros.com']);
    expect(body.discovered.notRivals.map((d: { host: string }) => d.host)).toEqual(['book.housecallpro.com']);
  });

  it('sov-trend: goal and change come from the brand\'s own data', async () => {
    const body = await (await call(trendGET, 'b1')).json();
    expect(body.goal).toBe(70);
    expect(body.points.map((p: { sov: number }) => p.sov)).toEqual([50, 100]);
    expect(body.latest).toMatchObject({ sov: 100, delta: 50, hasPrev: true });
  });

  it('engine-health: failed engine reads as not answering with its call counts', async () => {
    const body = await (await call(healthGET, 'b1')).json();
    const p = body.engines.find((e: { name: string }) => e.name === 'Perplexity');
    expect(p).toMatchObject({ state: 'no-answers', failed: 1, total: 1 });
    expect(body.engines.find((e: { name: string }) => e.name === 'ChatGPT')).toMatchObject({ state: 'ok', sov: 100 });
  });
});
