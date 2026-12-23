import { describe, expect, it, vi } from 'vitest';

/**
 * Engine count agreement: Settings > Client details, GET /api/brands/:id/settings
 * and the MCP get_brand tool name the same engines for a client, and that list
 * is what a scan runs on. Before, a client with no saved engines was shown as
 * "7 / 7" next to "5 of 5 AI chat platforms" and the MCP returned engines [].
 * Limits are read from the plan config here too, never typed in.
 */

let ownerPlan = 'agency';
const BRAND: Record<string, unknown> = { id: 'b1', userId: 'u1', name: 'Cool Breeze HVAC', platforms: [] };

vi.mock('../src/lib/db', () => ({
  ensureColumns: async () => {},
  pool: {
    query: async (sql: string) => {
      if (/SELECT plan, role FROM users/.test(sql)) return { rows: [{ plan: ownerPlan, role: 'user' }] };
      if (/SELECT plan, trial_ends_at FROM users/.test(sql)) return { rows: [{ plan: ownerPlan, trial_ends_at: null }] };
      return { rows: [] };
    },
  },
}));
vi.mock('../src/lib/auth', () => ({ requireVerifiedAuth: vi.fn(async () => ({ id: 'u1' })) }));
vi.mock('../src/lib/helpers', () => ({
  getBrandLiteWithAccess: vi.fn(async (id: string) => (id === 'b1' ? { brand: BRAND, role: 'owner' } : null)),
}));

import { GET as settingsGET } from '../src/app/api/brands/[id]/settings/route';
import { MANAGE_TOOLS } from '../src/lib/mcp/tools-manage';
import { ALL_ENGINES, CHAT_ENGINES, effectiveEngines, engineState } from '../src/lib/brand-engines';
import { getPlanLimits, getPlanPlatforms, capPlatformsForPlan, isGoogleAiEngine, PLATFORM_COLORS } from '../src/lib/constants';

async function apiEngines() {
  const res = await settingsGET(new Request('http://localhost/api/brands/b1/settings'), { params: Promise.resolve({ id: 'b1' }) });
  return (await res.json()).engines as { on: string[]; usingPlanDefault: boolean; chatLimit: number; total: number };
}
async function mcpEngines() {
  const tool = MANAGE_TOOLS.find(t => t.name === 'get_brand')!;
  const ctx = {
    api: async (method: string, path: string) => {
      if (path === '/api/brands/b1') return { status: 200, data: { brand: BRAND } };
      if (path === '/api/brands/b1/settings') {
        const res = await settingsGET(new Request(`http://localhost${path}`), { params: Promise.resolve({ id: 'b1' }) });
        return { status: res.status, data: await res.json() };
      }
      if (path === '/api/brands') return { status: 200, data: [BRAND] };
      return { status: 404, data: {} };
    },
  };
  const out = await tool.handler({ brand_id: 'b1' }, ctx as never);
  return out as { structuredContent: { engines: string[]; enginesFromPlanDefault: boolean }; content: Array<{ text: string }> };
}

describe('engine count agreement', () => {
  it('knows all engines from the plan config', () => {
    expect(ALL_ENGINES).toEqual(Object.keys(PLATFORM_COLORS));
    expect(CHAT_ENGINES.every(e => !isGoogleAiEngine(e))).toBe(true);
  });

  for (const plan of ['free', 'starter', 'pro', 'agency', 'owner']) {
    it(`${plan}: no saved engines -> page, API and MCP all show the plan default the scan uses`, async () => {
      ownerPlan = plan;
      BRAND.platforms = [];
      const scanUses = capPlatformsForPlan(getPlanPlatforms(plan), getPlanLimits(plan).platforms);
      const api = await apiEngines();
      expect([...api.on].sort()).toEqual([...scanUses].sort());
      expect(api.usingPlanDefault).toBe(true);
      expect(api.chatLimit).toBe(getPlanLimits(plan).platforms);
      expect(api.total).toBe(ALL_ENGINES.length);
      // The chat count shown next to the limit can never pass the limit.
      expect(api.on.filter(e => !isGoogleAiEngine(e)).length).toBeLessThanOrEqual(api.chatLimit);
      const mcp = await mcpEngines();
      expect(mcp.structuredContent.engines).toEqual(api.on);
      expect(mcp.structuredContent.engines.length).toBeGreaterThan(0);
      expect(mcp.structuredContent.enginesFromPlanDefault).toBe(true);
      expect(mcp.content[0].text).toContain('(plan default)');
    });
  }

  it('saved engines over the chat limit are capped in saved order, Google AI engines never count', () => {
    const plan = 'pro';
    const limit = getPlanLimits(plan).platforms;
    const google = ALL_ENGINES.filter(isGoogleAiEngine);
    const saved = [...[...CHAT_ENGINES].reverse(), ...google];
    const on = effectiveEngines(saved, plan);
    const keptChat = [...CHAT_ENGINES].reverse().slice(0, limit);
    expect(on.filter(e => !isGoogleAiEngine(e)).sort()).toEqual(keptChat.sort());
    for (const g of google) expect(on).toContain(g);
    // Display order.
    expect(on).toEqual(ALL_ENGINES.filter(e => on.includes(e)));
  });

  it('a saved list is used as is (minus unknown names), the page and MCP agree', async () => {
    ownerPlan = 'agency';
    BRAND.platforms = ['Claude', 'ChatGPT', 'NotAnEngine'];
    const api = await apiEngines();
    expect(api.on).toEqual(ALL_ENGINES.filter(e => e === 'Claude' || e === 'ChatGPT'));
    expect(api.usingPlanDefault).toBe(false);
    expect((await mcpEngines()).structuredContent.engines).toEqual(api.on);
    expect(engineState(BRAND.platforms, 'agency').on).toEqual(api.on);
  });
});
