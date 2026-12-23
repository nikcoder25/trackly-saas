import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Owner rule for v3 Settings: every "This client" section reads and writes
 * ONLY the client picked top-left, in the API too. Settings > Client
 * details, Alerts (list, add, change, delete) 404 for a client the caller
 * cannot open, and every query they run names the requested client.
 * Prompts is covered by prompts-answers-scope.test.ts (same endpoints).
 */

type Q = { sql: string; params: unknown[] };
const queries: Q[] = [];
const RULES: Record<string, { id: string; brand_id: string }> = {
  r1: { id: 'r1', brand_id: 'b1' },
  r2: { id: 'r2', brand_id: 'b2' },
};

vi.mock('../src/lib/db', () => ({
  ensureColumns: async () => {},
  pool: {
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (/FROM users/.test(sql)) return { rows: [{ plan: 'starter', role: 'user', trial_ends_at: null }] };
      if (/SELECT id, action_params FROM alert_rules WHERE id = \$1 AND brand_id = \$2/.test(sql)) {
        const r = RULES[params[0] as string];
        return { rows: r && r.brand_id === params[1] ? [{ id: r.id, action_params: {} }] : [] };
      }
      if (/FROM alert_rules WHERE brand_id = \$1/.test(sql)) {
        return { rows: Object.values(RULES).filter(r => r.brand_id === params[0]).map(r => ({
          ...r, user_id: 'u1', name: 'x', condition_type: 'sov_below', condition_params: { threshold: 30 },
          action_type: 'email', action_params: {}, cooldown_hours: 24, enabled: false, turned_on_at: null, last_triggered_at: null,
        })) };
      }
      return { rows: [] };
    },
  },
}));

vi.mock('../src/lib/auth', () => ({
  requireVerifiedAuth: vi.fn(async () => ({ id: 'u1' })),
}));

const BRANDS: Record<string, { owner: string; brand: Record<string, unknown> }> = {
  b1: { owner: 'u1', brand: {
    id: 'b1', userId: 'u1', name: 'Cool Breeze HVAC', website: 'coolbreeze.com', goal: 70, industry: 'HVAC',
    competitors: ['bryant.com/en/us', 'Polar Air'], competitorNames: {}, platforms: [],
  } },
  b2: { owner: 'u2', brand: { id: 'b2', userId: 'u2', name: 'Other Co', competitors: ['x.com'] } },
};
async function access(id: string, userId: string) {
  const b = BRANDS[id];
  return b && b.owner === userId ? { brand: b.brand, role: 'owner' } : null;
}
vi.mock('../src/lib/helpers', () => ({
  getBrandLiteWithAccess: vi.fn((id: string, u: string) => access(id, u)),
  getBrandWithAccess: vi.fn((id: string, u: string) => access(id, u)),
  uid: () => 'new1',
}));

import { GET as settingsGET } from '../src/app/api/brands/[id]/settings/route';
import { GET as alertsGET, POST as alertsPOST } from '../src/app/api/brands/[id]/alerts/route';
import { PUT as rulePUT, DELETE as ruleDELETE } from '../src/app/api/brands/[id]/alerts/[ruleId]/route';

const req = (method = 'GET', body?: unknown) => new Request('http://localhost/api/x', {
  method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
});
const p = (id: string) => ({ params: Promise.resolve({ id }) });
const pr = (id: string, ruleId: string) => ({ params: Promise.resolve({ id, ruleId }) });
const dataQueries = () => queries.filter(q => !/FROM users/.test(q.sql));

beforeEach(() => { queries.length = 0; });

describe('Settings > Client details API', () => {
  it('404 for a client the caller cannot open, no data query runs', async () => {
    const res = await settingsGET(req(), p('b2'));
    expect(res.status).toBe(404);
    expect(queries).toHaveLength(0);
  });

  it('answers with the selected client only, values from the stored client', async () => {
    const res = await settingsGET(req(), p('b1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.brandId).toBe('b1');
    expect(body.website).toBe('coolbreeze.com');
    expect(body.goal).toBe(70);
    expect(body.rivals).toEqual([
      { value: 'bryant.com/en/us', needsName: true },
      { value: 'Polar Air', needsName: false },
    ]);
    expect(JSON.stringify(queries.map(q => q.params))).not.toContain('b2');
  });
});

describe('Settings > Alerts API', () => {
  it('list and add: 404 for another client, no rule query runs', async () => {
    expect((await alertsGET(req(), p('b2'))).status).toBe(404);
    expect((await alertsPOST(req('POST', { name: 'x', condition: 'sov_below', threshold: 30 }), p('b2'))).status).toBe(404);
    expect(dataQueries()).toHaveLength(0);
  });

  it('list returns this client\'s rules only, scoped by brand_id', async () => {
    const res = await alertsGET(req(), p('b1'));
    const body = await res.json();
    expect(body.rules.map((r: { id: string }) => r.id)).toEqual(['r1']);
    for (const q of dataQueries()) expect(q.params[0]).toBe('b1');
  });

  it('a new rule is saved OFF for the selected client', async () => {
    const res = await alertsPOST(req('POST', { name: 'Below 30', condition: 'sov_below', threshold: 30, channels: ['email', 'slack'] }), p('b1'));
    expect(res.status).toBe(200);
    const ins = queries.find(q => /INSERT INTO alert_rules/.test(q.sql))!;
    expect(ins.sql).toMatch(/FALSE, NULL\)/);
    expect(ins.params[1]).toBe('b1');
    expect(JSON.parse(ins.params[7] as string)).toEqual({ channels: ['email', 'slack'] });
  });

  it('change and delete: a rule of another client is not found, even through your own client', async () => {
    // r2 belongs to b2; asking through b1 must not touch it.
    expect((await rulePUT(req('PUT', { enabled: true }), pr('b1', 'r2'))).status).toBe(404);
    expect((await ruleDELETE(req('DELETE'), pr('b1', 'r2'))).status).toBe(404);
    // And b2 itself cannot be opened by this caller.
    expect((await rulePUT(req('PUT', { enabled: true }), pr('b2', 'r2'))).status).toBe(404);
    expect(queries.some(q => /^UPDATE|^DELETE/.test(q.sql.trim()))).toBe(false);
  });

  it('turning a rule on stamps turned_on_at, turning off clears it, both scoped to the client', async () => {
    await rulePUT(req('PUT', { enabled: true }), pr('b1', 'r1'));
    let up = queries.find(q => /UPDATE alert_rules/.test(q.sql))!;
    expect(up.sql).toMatch(/turned_on_at = COALESCE\(turned_on_at, NOW\(\)\)/);
    expect(up.sql).toMatch(/WHERE id = \$\d+ AND brand_id = \$\d+/);
    expect(up.params.slice(-2)).toEqual(['r1', 'b1']);
    queries.length = 0;
    await rulePUT(req('PUT', { enabled: false }), pr('b1', 'r1'));
    up = queries.find(q => /UPDATE alert_rules/.test(q.sql))!;
    expect(up.sql).toMatch(/turned_on_at = NULL/);
    queries.length = 0;
    expect((await ruleDELETE(req('DELETE'), pr('b1', 'r1'))).status).toBe(200);
    const del = queries.find(q => /DELETE FROM alert_rules/.test(q.sql))!;
    expect(del.params).toEqual(['r1', 'b1']);
  });
});
