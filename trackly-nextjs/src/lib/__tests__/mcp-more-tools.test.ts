import { describe, it, expect } from 'vitest';
import { TOOLS, type McpContext } from '../mcp/tools';

const tool = (n: string) => {
  const t = TOOLS.find(x => x.name === n);
  if (!t) throw new Error(`missing tool ${n}`);
  return t;
};
type Call = { method: string; path: string; body: unknown };

function ctx(routes: Record<string, { status: number; data: unknown }>, calls: Call[] = []): McpContext {
  return {
    async api(method, path, body) {
      calls.push({ method, path, body });
      return routes[`${method} ${path}`] || { status: 404, data: { error: 'nope' } };
    },
  };
}

const oneBrand = { status: 200, data: { brands: [{ id: 'b1', name: 'Acme' }], sharedBrands: [] } };
const brand = { status: 200, data: { brand: { id: 'b1', name: 'Acme', queries: ['best plumber', 'cheap plumber'] } } };

describe('MCP tool registry', () => {
  it('has unique names and object schemas', () => {
    const names = TOOLS.map(t => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(TOOLS.length).toBeGreaterThan(50);
    for (const t of TOOLS) expect(t.inputSchema.type).toBe('object');
  });
});

describe('brand management tools', () => {
  it('add_questions merges without duplicates', async () => {
    const calls: Call[] = [];
    const c = ctx({
      'GET /api/brands': oneBrand, 'GET /api/brands/b1': brand,
      'PUT /api/brands/b1': { status: 200, data: { brand: { queries: ['best plumber', 'cheap plumber', 'emergency plumber'] } } },
    }, calls);
    const r = await tool('add_questions').handler({ questions: ['Best Plumber', 'emergency plumber'] }, c);
    expect(calls.at(-1)).toEqual({ method: 'PUT', path: '/api/brands/b1', body: { queries: ['best plumber', 'cheap plumber', 'emergency plumber'] } });
    expect(r.structuredContent?.added).toBe(1);
  });

  it('remove_questions drops matches and errors when nothing matches', async () => {
    const calls: Call[] = [];
    const c = ctx({ 'GET /api/brands': oneBrand, 'GET /api/brands/b1': brand, 'PUT /api/brands/b1': { status: 200, data: { brand: { queries: ['cheap plumber'] } } } }, calls);
    await tool('remove_questions').handler({ questions: ['BEST PLUMBER'] }, c);
    expect(calls.at(-1)?.body).toEqual({ queries: ['cheap plumber'] });
    await expect(tool('remove_questions').handler({ questions: ['nope'] }, c)).rejects.toThrow(/None of those/);
  });

  it('delete_brand needs confirm', async () => {
    await expect(tool('delete_brand').handler({ brand_id: 'b1', confirm: false }, ctx({}))).rejects.toThrow(/confirm/);
    const r = await tool('delete_brand').handler({ brand_id: 'b1', confirm: true }, ctx({ 'DELETE /api/brands/b1': { status: 200, data: { ok: true } } }));
    expect(r.structuredContent?.deleted).toBe(true);
  });

  it('set_accuracy_issue_fixed only toggles when the state differs', async () => {
    const calls: Call[] = [];
    const c = ctx({
      'GET /api/brands': oneBrand,
      'GET /api/brands/b1/accuracy': { status: 200, data: { issues: [{ id: 7, fixed: false }, { id: 8, fixed: true }] } },
      'PATCH /api/brands/b1/accuracy/issues/7': { status: 200, data: { id: 7, fixed: true } },
    }, calls);
    await tool('set_accuracy_issue_fixed').handler({ issue_id: '8', fixed: true }, c);
    expect(calls.some(x => x.method === 'PATCH')).toBe(false);
    const r = await tool('set_accuracy_issue_fixed').handler({ issue_id: '7' }, c);
    expect(r.structuredContent?.fixed).toBe(true);
  });

  it('create_alert maps to the alert route shape', async () => {
    const calls: Call[] = [];
    await tool('create_alert').handler({ name: 'Drop', condition: 'sov_below', threshold: 20 }, ctx({ 'GET /api/brands': oneBrand, 'POST /api/brands/b1/alerts': { status: 200, data: { alert: { id: 'a1' } } } }, calls));
    expect(calls.at(-1)?.body).toMatchObject({ name: 'Drop', condition_type: 'sov_below', threshold: 20, action_type: 'email' });
  });
});

describe('fix engine tools', () => {
  it('fix_action routes restore to dismiss with restore: true', async () => {
    const calls: Call[] = [];
    await tool('fix_action').handler({ fix_id: 'f1', action: 'restore' }, ctx({ 'GET /api/brands': oneBrand, 'POST /api/brands/b1/fixes/f1/dismiss': { status: 200, data: { fix: { id: 'f1', status: 'detected' } } } }, calls));
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/brands/b1/fixes/f1/dismiss', body: { restore: true } });
  });

  it('fix_action surfaces a failed ship', async () => {
    const c = ctx({ 'GET /api/brands': oneBrand, 'POST /api/brands/b1/fixes/f1/ship': { status: 422, data: { ok: false, error: 'No CMS connected' } } });
    await expect(tool('fix_action').handler({ fix_id: 'f1', action: 'ship' }, c)).rejects.toThrow('No CMS connected');
  });
});

describe('rank tracking tools', () => {
  const sites = { status: 200, data: { websites: [{ id: 'w1', domain: 'acme.com' }] } };
  const detail = { status: 200, data: { website: { domain: 'acme.com' }, keywords: [{ id: 'k1', keyword: 'plumber bristol' }, { id: 'k2', keyword: 'boiler repair' }] } };

  it('recheck_rank_keywords resolves keyword texts to ids', async () => {
    const calls: Call[] = [];
    const r = await tool('recheck_rank_keywords').handler({ keywords: ['Plumber Bristol'] }, ctx({
      'GET /api/rank-tracking/websites': sites, 'GET /api/rank-tracking/websites/w1': detail,
      'POST /api/rank/keywords/recheck': { status: 200, data: { queued: 1 } },
    }, calls));
    expect(calls.at(-1)?.body).toEqual({ ids: ['k1'] });
    expect(r.structuredContent?.queued).toBe(1);
  });

  it('create_rank_alert validates the type', async () => {
    await expect(tool('create_rank_alert').handler({ type: 'bogus' }, ctx({}))).rejects.toThrow(/type must be/);
  });
});
