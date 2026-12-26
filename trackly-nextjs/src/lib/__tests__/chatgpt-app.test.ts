/** ChatGPT read from the real app (chatgpt-app.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: vi.fn() } }));
vi.mock('../db', () => ({ pool: { query: vi.fn().mockResolvedValue({ rows: [] }) } }));
vi.mock('../redis-platform-state', () => ({
  acquireSlot: vi.fn(), recordRateLimit: vi.fn(), isRateLimited: vi.fn().mockResolvedValue(false),
  coalesceCall: vi.fn(), distributedLimiterEnabled: vi.fn().mockReturnValue(false),
}));
const { recordCallMock } = vi.hoisted(() => ({ recordCallMock: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../cost-tracker', async () => ({
  ...(await vi.importActual<typeof import('../cost-tracker')>('../cost-tracker')),
  enforceCostCap: vi.fn().mockResolvedValue(undefined),
  enforcePlatformDailyCap: vi.fn().mockResolvedValue(undefined),
  recordCostEvent: vi.fn().mockResolvedValue(undefined),
  recordCall: recordCallMock,
}));

import { queryAI, isTransientError } from '../ai-platforms';
import { parseResponse, buildBrandMatcher } from '../parser';
import { askChatGptApp, chatGptAppCountry, chatGptAppEnabled, CHATGPT_APP_MODEL, parseChatGptApp } from '../chatgpt-app';
import { cleanChatGptText, _resetLitescrapeStateForTests } from '../litescrape';

// Trimmed from a real answer, 26 Dec 2026.
const RESULT = {
  fan_out_queries: ['emergency plumber High Point NC'],
  items: [
    { type: 'chat_gpt_text', markdown: '**my top recommendation is All-Star Plumbing in High Point, NC.**\n\n' },
    { type: 'chat_gpt_images', markdown: '![All Star Plumbing](https://images.openai.com/x)' },
    { type: 'chat_gpt_text', markdown: '\n\n**1\\. All-Star Plumbing**\n\n- Phone: (336) 462-1080\n', sources: [{ url: 'https://allstarplumbing.co/plumbing/emergency/?utm_source=chatgpt.com' }] },
    { type: 'chat_gpt_text', markdown: '**2\\. Wright Choice Plumbing**', sources: [{ url: 'https://callwrightchoiceplumbing.com/' }] },
    { type: 'chat_gpt_local_businesses', items: [{ title: 'Wright Choice Plumbing' }, { title: 'Card Only Plumbing' }] },
  ],
};
const ok = (result: unknown = RESULT) => new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [result] }] }), { status: 200 });
const ENV = { ...process.env };
let fetchMock: ReturnType<typeof vi.fn>;
const stub = (r: () => Response) => { fetchMock = vi.fn().mockImplementation(async () => r()); globalThis.fetch = fetchMock as unknown as typeof fetch; };

beforeEach(() => { delete process.env.LITESCRAPE_API_KEY; _resetLitescrapeStateForTests(); process.env.DATAFORSEO_LOGIN = 'l'; process.env.DATAFORSEO_PASSWORD = 'p'; });
afterEach(() => { process.env = { ...ENV }; vi.clearAllMocks(); });

describe('parseChatGptApp', () => {
  it('keeps text, list numbers, sources, cards and fan-out, and drops images', () => {
    const a = parseChatGptApp(RESULT);
    expect(a.text).toContain('**1. All-Star Plumbing**');
    expect(a.text).toContain('- Card Only Plumbing');
    expect(a.text).not.toContain('images.openai.com');
    expect(a.text.match(/Wright Choice Plumbing/g)).toHaveLength(1);
    expect(a.citations).toEqual(['https://allstarplumbing.co/plumbing/emergency/', 'https://callwrightchoiceplumbing.com/']);
    expect(a.fanout).toEqual(['emergency plumber High Point NC']);
  });
  it('lets the brand parser find the brand', () => {
    const brand = { name: 'All-Star Plumbing', website: 'https://allstarplumbing.co/' };
    const p = parseResponse(parseChatGptApp(RESULT).text, brand as never, 'best emergency plumber', buildBrandMatcher(brand as never));
    expect(p.mentioned).toBe(true);
  });
});

describe('settings', () => {
  it('needs a reader key and can be switched off', () => {
    expect(chatGptAppEnabled()).toBe(true);
    process.env.CHATGPT_VIA_APP = 'false';
    expect(chatGptAppEnabled()).toBe(false);
    delete process.env.CHATGPT_VIA_APP; delete process.env.DATAFORSEO_LOGIN;
    expect(chatGptAppEnabled()).toBe(false);
  });
  it('picks the country from the brand city', () => {
    expect(chatGptAppCountry('High Point, NC')).toBe('United States');
    expect(chatGptAppCountry('Hatfield, England')).toBe('United Kingdom');
    expect(chatGptAppCountry('Uk')).toBe('United Kingdom');
    expect(chatGptAppCountry(null)).toBe('United States');
  });
});

describe('queryAI(ChatGPT) through DataForSEO', () => {
  it('calls it and records its price', async () => {
    stub(() => ok());
    const r = await queryAI('ChatGPT', 'plumber 100% + fast', 'sk-x', CHATGPT_APP_MODEL, { city: 'High Point, NC' } as never);
    expect(r.model).toBe(CHATGPT_APP_MODEL);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/chat_gpt/llm_scraper/live/advanced');
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)[0];
    expect(sent).toEqual({ keyword: 'plumber 100%25 %2B fast', location_name: 'United States', language_code: 'en' });
    expect(recordCallMock).toHaveBeenCalledWith(expect.objectContaining({ costUsd: 0.004 }));
  });
  it('fails instead of guessing offline', async () => {
    stub(() => new Response('{}', { status: 402 }));
    await expect(queryAI('ChatGPT', 'q402', 'sk-x', CHATGPT_APP_MODEL)).rejects.toThrow('HTTP 402');
    expect(fetchMock.mock.calls.every((c) => !String(c[0]).includes('openai'))).toBe(true);
  });
  it('never treats an empty read as "not named"', async () => {
    stub(() => ok({ items: [] }));
    const e = await askChatGptApp('q').catch((x) => x);
    expect(e.message).toContain('empty answer');
    expect(isTransientError(e)).toBe(true);
  });
});

// Same shape as a live Litescrape reply, 26 Dec 2026.
const RAW = 'I\u2019d compare providers based on\\:\n\n## My top recommendation: All Star Plumbing\n\n'
  + 'image_group{"entity_refs":["turn943500business1"],"layout":"carousel","query":["a } b"]}\n\n'
  + '**\uE200entity\uE202["turn943500business1","All Star Plumbing"]\uE201**\n\nCall first. \uE200cite\uE202turn943500search2\uE202turn943500search4\uE201\n\n'
  + '**entity["company","Roto-Rooter","Plumbing [and] water"]**\n\ngenui{"map_widget_v3":{"points":[{"ref":"turn1business1"}]}}\n\nDone';
const ls = (content = RAW) => new Response(JSON.stringify({ choices: [{ message: { content } }], citations: [{ url: 'https://allstarplumbing.co/?utm_source=chatgpt.com' }] }), { status: 200 });

describe('through Litescrape', () => {
  beforeEach(() => { process.env.LITESCRAPE_API_KEY = 'ls'; });
  it('cleans widgets and markers but keeps business names', () => {
    const t = cleanChatGptText(RAW);
    expect(t).toContain('**All Star Plumbing**');
    expect(t).toContain('based on:');
    expect(t).toContain('Done');
    expect(t).not.toMatch(/image_group|genui|entity_refs|citeturn|turn943500|[\uE000-\uF8FF]/);
  });
  it('finds brands with "&" in the name', () => {
    const brand = { name: 'Girdner Heat & Air', website: 'https://girdner.example/' };
    const text = cleanChatGptText('1. **entity["turn1business1","Girdner Heat &amp; Air"]**');
    expect(text).toContain('Girdner Heat & Air');
    expect(parseResponse(text, brand as never, 'best hvac', buildBrandMatcher(brand as never)).mentioned).toBe(true);
    expect(parseChatGptApp({ items: [{ type: 'chat_gpt_text', markdown: 'A &amp; B' }] }).text).toBe('A & B');
  });
  it('is asked first, with the plain question, at its own price', async () => {
    stub(() => ls());
    const r = await queryAI('ChatGPT', 'best plumber ls', 'sk-x', CHATGPT_APP_MODEL);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.litescrape.com/api/chatgpt/chat/completions');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ messages: [{ role: 'user', content: 'best plumber ls' }] });
    expect(r.citations).toEqual(['https://allstarplumbing.co/']);
    expect(recordCallMock).toHaveBeenCalledWith(expect.objectContaining({ costUsd: 0.00015 }));
  });
  it('retries once, then reads the app through DataForSEO', async () => {
    fetchMock = vi.fn().mockImplementation(async (u: string) => (String(u).includes('litescrape') ? new Response('{}', { status: 503 }) : ok()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const a = await askChatGptApp('q');
    expect(fetchMock.mock.calls.map((c) => new URL(String(c[0])).host)).toEqual(['api.litescrape.com', 'api.litescrape.com', 'api.dataforseo.com']);
    expect(a.costUsd).toBe(0.004);
  });
});
