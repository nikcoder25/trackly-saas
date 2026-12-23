import { afterEach, describe, expect, it, vi } from 'vitest';

import { litescrapeProvider } from '../rank-tracking/providers/litescrape';
import { fetchPageWithFallback, primaryProvider } from '../rank-tracking/providers';
import { runCheck } from '../rank-tracking/checker';
import { ProviderError, type SerpPageRequest } from '../rank-tracking/providers/types';

const req = (page: number): SerpPageRequest => ({
  keyword: 'ac repair clinton ma',
  locationCode: null,
  locationName: 'Clinton,Massachusetts,United States',
  device: 'desktop',
  language: 'en',
  page,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('litescrape provider', () => {
  it('sends city location and bearer key for page 1', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      organic_results: [
        { position: 1, link: 'https://www.tcs-ma.com/ac-repair/', title: 'AC Repair' },
        { position: 2, link: 'https://yelp.com/x', title: 'Yelp' },
        { position: 3, title: 'no link' },
      ],
    })));
    vi.stubGlobal('fetch', fetchMock);
    const page = await litescrapeProvider.fetchSerpPage(req(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.searchParams.get('location')).toBe('Clinton, Massachusetts, United States');
    expect(u.searchParams.get('gl')).toBe('us');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer k1');
    expect(page.organic.map((o) => [o.position, o.domain])).toEqual([[1, 'tcs-ma.com'], [2, 'yelp.com']]);
  });

  it('asks for later pages by start offset and numbers them on from the page before', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      organic_results: [
        { position: 1, link: 'https://www.rotorooter.com/x', title: 'a' },
        { position: 2, link: 'https://www.tcs-ma.com/ac-repair/', title: 'b' },
      ],
    })));
    vi.stubGlobal('fetch', fetchMock);
    const page = await litescrapeProvider.fetchSerpPage(req(3));
    const u = new URL((fetchMock.mock.calls[0] as unknown as [string])[0]);
    expect(u.searchParams.get('start')).toBe('20');
    expect(u.searchParams.get('q')).toBe('ac repair clinton ma');
    expect(u.searchParams.get('location')).toBe('Clinton, Massachusetts, United States');
    expect(page.organic.map((o) => [o.position, o.domain])).toEqual([[21, 'rotorooter.com'], [22, 'tcs-ma.com']]);
  });

  it('sends no start offset on page 1 and never a page token', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      organic_results: [{ position: 1, link: 'https://yelp.com/x', title: 'Yelp' }],
      pagination: { current: 1, next_page_token: 'tok-2' },
    })));
    vi.stubGlobal('fetch', fetchMock);
    await litescrapeProvider.fetchSerpPage(req(1));
    const u = new URL((fetchMock.mock.calls[0] as unknown as [string])[0]);
    expect(u.searchParams.has('start')).toBe(false);
    expect(u.searchParams.has('page_token')).toBe(false);
  });

  it('leaves positions alone when a later page already continues the count', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      organic_results: [{ position: 11, link: 'https://a.com/x', title: 'a' }, { position: 12, link: 'https://b.com/x', title: 'b' }],
    }))));
    const page = await litescrapeProvider.fetchSerpPage(req(2));
    expect(page.organic.map((o) => o.position)).toEqual([11, 12]);
  });

  it('answers page 2 itself, so the fallback is not paid for', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ organic_results: [{ position: 1, link: 'https://a.com/x', title: 'a' }] }))));
    const other = { name: 'serper', costPerPage: 0.001, configured: () => true, fetchSerpPage: vi.fn() };
    const r = await fetchPageWithFallback(req(2), [litescrapeProvider, other], async () => {});
    expect(r.provider).toBe('litescrape');
    expect(other.fetchSerpPage).not.toHaveBeenCalled();
  });

  it('runs a whole deep check on Litescrape by start offset, page after page', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const p = new URL(url).searchParams;
      const start = Number(p.get('start') || 0);
      seen.push(p.has('page_token') ? 'token' : `start:${start}`);
      const link = start === 30 ? 'https://www.tcs-ma.com/ac-repair/' : `https://other${start}.com/`;
      // Every page hands back a token. It must not be used.
      return new Response(JSON.stringify({
        organic_results: [...Array(9)].map((_, i) => ({ position: i + 1, link: `https://filler${start}-${i}.com/` })).concat([{ position: 10, link }]),
        pagination: { next_page_token: `tok-${start}` },
      }));
    }));
    const out = await runCheck(
      { keyword: 'ac repair clinton ma', locationCode: null, locationName: 'Clinton,Massachusetts,United States', device: 'desktop', language: 'en', depth: 100, domain: 'tcs-ma.com' },
      (r) => fetchPageWithFallback(r, [litescrapeProvider], async () => {}));
    expect(seen).toEqual(['start:0', 'start:10', 'start:20', 'start:30']);
    // Result 10 of start=30 is Google rank 40 (checked against Google on 22 Dec 2026).
    expect(out).toMatchObject({ rank: 40, pagesFetched: 4, provider: 'litescrape' });
    expect(out.cost).toBeCloseTo(0.0006);
  });

  it('treats 503 as retryable and 401 as final', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    const e1 = await litescrapeProvider.fetchSerpPage(req(1)).catch((e) => e);
    expect(e1).toBeInstanceOf(ProviderError);
    expect(e1.retryable).toBe(true);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
    const e2 = await litescrapeProvider.fetchSerpPage(req(1)).catch((e) => e);
    expect(e2.retryable).toBe(false);
  });

  it('is the default primary only when its key is set', () => {
    vi.stubEnv('RANK_SERP_PROVIDER', '');
    vi.stubEnv('LITESCRAPE_API_KEY', '');
    expect(primaryProvider().name).toBe('dataforseo');
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    expect(primaryProvider().name).toBe('litescrape');
    vi.stubEnv('RANK_SERP_PROVIDER', 'serper');
    expect(primaryProvider().name).toBe('serper');
  });
});
