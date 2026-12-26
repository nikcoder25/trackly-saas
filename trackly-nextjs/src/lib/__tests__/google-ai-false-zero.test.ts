/**
 * A Google AI answer that is empty, or read from the wrong place, must not
 * be stored as a real answer that does not name the brand. That turns a
 * provider problem into a false 0% share of voice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: vi.fn(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })) },
}));
vi.mock('../db', () => ({ pool: { query: vi.fn().mockResolvedValue({ rows: [] }) } }));
vi.mock('../redis-platform-state', () => ({
  acquireSlot: vi.fn(), recordRateLimit: vi.fn(), isRateLimited: vi.fn().mockResolvedValue(false),
  coalesceCall: vi.fn(), distributedLimiterEnabled: vi.fn().mockReturnValue(false),
}));
vi.mock('../metrics', () => ({ recordAiCall: vi.fn(), classifyOutcome: vi.fn().mockReturnValue('success') }));
vi.mock('../cost-tracker', () => ({
  enforceCostCap: vi.fn().mockResolvedValue(undefined), enforcePlatformDailyCap: vi.fn().mockResolvedValue(undefined),
  estimateAnthropicCostUsd: vi.fn().mockReturnValue(null), recordCostEvent: vi.fn().mockResolvedValue(undefined),
  recordCall: vi.fn().mockResolvedValue(undefined), CHATGPT_WEB_SEARCH_CALL_USD: 0.03, GEMINI_GROUNDING_CALL_USD: 0.035,
  estimateCostUsd: vi.fn().mockReturnValue(0.0004), CostCapExceededError: class extends Error {},
}));
vi.mock('../fairness-scheduler', () => ({ acquirePlatformSlotFair: vi.fn().mockResolvedValue(() => {}) }));
vi.mock('../response-cache', async () => {
  const actual = await vi.importActual<typeof import('../response-cache')>('../response-cache');
  return { buildCacheKey: vi.fn().mockReturnValue('k'), getCached: vi.fn().mockResolvedValue(null), setCached: vi.fn().mockResolvedValue(undefined),
    getCacheTtl: vi.fn().mockReturnValue(60), geminiGroundingEnabled: actual.geminiGroundingEnabled, __cacheStats: { hits: 0, misses: 0, writes: 0, errors: 0 } };
});
const loc = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock('../rank-tracking/locations', () => ({ resolveLocation: (...a: unknown[]) => loc.resolve(...a) }));

import { queryAI } from '../ai-platforms';
import { _resetLitescrapeStateForTests } from '../litescrape';

const ENV = { ...process.env };
let fetchMock: ReturnType<typeof vi.fn>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const dfs = (items: unknown[]) => json({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ items }] }] });
const dfsAnswer = () => dfs([{ type: 'ai_overview', markdown: 'Top plumbers: Roto-Rooter.' }]);
const isDfs = (u: unknown) => String(u).includes('dataforseo.com');
const dfsBody = () => JSON.parse(String((fetchMock.mock.calls.find((c) => isDfs(c[0]))![1] as RequestInit).body))[0];
const route = (litescrape: () => Response, dataforseo: () => Response) => {
  fetchMock = vi.fn(async (u: unknown) => (isDfs(u) ? dataforseo() : litescrape()));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
};

beforeEach(() => {
  process.env.LITESCRAPE_API_KEY = 'ls-key';
  process.env.DATAFORSEO_LOGIN = 'login';
  process.env.DATAFORSEO_PASSWORD = 'pw';
  loc.resolve.mockReset();
  _resetLitescrapeStateForTests();
});
afterEach(() => { vi.clearAllMocks(); process.env = { ...ENV }; });

describe('empty Google AI Mode answer', () => {
  it('is an error, not an answer without the brand', async () => {
    delete process.env.DATAFORSEO_LOGIN; delete process.env.DATAFORSEO_PASSWORD;
    route(() => json({ text_blocks: [], references: [] }), dfsAnswer);
    await expect(queryAI('Google AI Mode', 'best plumber', 'ls-key', undefined, { city: 'Greensboro, NC' }))
      .rejects.toThrow(/temporarily unavailable/);
  });
  it('the second source is asked before giving up, from the same city', async () => {
    loc.resolve.mockResolvedValue({ code: 1021278, name: 'Greensboro,North Carolina,United States', type: 'City' });
    route(() => json({ text_blocks: [], references: [] }), dfsAnswer);
    const r = await queryAI('Google AI Mode', 'best plumber', 'ls-key', undefined, { city: 'Greensboro, NC' });
    expect(r.text).toContain('Roto-Rooter');
    expect(dfsBody().location_code).toBe(1021278);
    expect(dfsBody().location_name).toBeUndefined();
  });
  it('both sources empty is an error too', async () => {
    loc.resolve.mockResolvedValue({ code: 1021278, name: 'Greensboro,North Carolina,United States', type: 'City' });
    route(() => json({ text_blocks: [], references: [] }), () => dfs([]));
    await expect(queryAI('Google AI Mode', 'best plumber', 'ls-key', undefined, { city: 'Greensboro, NC' })).rejects.toThrow(/temporarily unavailable/);
  });
  it('no AI Overview stays a real "not shown" result', async () => {
    route(() => json({ ai_overview: null }), dfsAnswer);
    const r = await queryAI('Google AI Overview', 'obscure query', 'ls-key', undefined, { city: 'Greensboro, NC' });
    expect(r.text).toBe('');
    expect(fetchMock.mock.calls.some((c) => isDfs(c[0]))).toBe(false);
  });
});

describe('fallback when the first source is down', () => {
  const down = () => json({ error: 'out of balance' }, 402);

  it.each(['Google AI Mode', 'Google AI Overview'] as const)('%s: a brand with a city is searched from that city', async (platform) => {
    loc.resolve.mockResolvedValue({ code: 1021278, name: 'Greensboro,North Carolina,United States', type: 'City' });
    route(down, dfsAnswer);
    await queryAI(platform, 'best plumber', 'ls-key', undefined, { city: 'Greensboro, NC' });
    expect(loc.resolve).toHaveBeenCalledWith({ name: 'Greensboro, NC' });
    expect(dfsBody().location_code).toBe(1021278);
  });
  it.each(['Google AI Mode', 'Google AI Overview'] as const)('%s: a city that cannot be matched gives an error, never a US-wide answer', async (platform) => {
    loc.resolve.mockResolvedValue(null);
    route(down, dfsAnswer);
    await expect(queryAI(platform, 'best plumber', 'ls-key', undefined, { city: 'Nowhereville, ZZ' })).rejects.toThrow(/temporarily unavailable/);
    expect(fetchMock.mock.calls.some((c) => isDfs(c[0]))).toBe(false);
  });
  it('a location lookup failure is treated the same way', async () => {
    loc.resolve.mockRejectedValue(new Error('db down'));
    route(down, dfsAnswer);
    await expect(queryAI('Google AI Mode', 'best plumber', 'ls-key', undefined, { city: 'Greensboro, NC' })).rejects.toThrow(/temporarily unavailable/);
  });
  it('a brand with no city is still searched US-wide', async () => {
    route(down, dfsAnswer);
    const r = await queryAI('Google AI Mode', 'best crm software', 'ls-key');
    expect(r.text).toContain('Roto-Rooter');
    expect(dfsBody().location_name).toBe('United States');
    expect(loc.resolve).not.toHaveBeenCalled();
  });
});
