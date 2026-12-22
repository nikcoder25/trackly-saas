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

  it('sends no start offset on page 1 and hands back the next page token', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      organic_results: [{ position: 1, link: 'https://yelp.com/x', title: 'Yelp' }],
      pagination: { current: 1, next_page_token: 'tok-2' },
    })));
    vi.stubGlobal('fetch', fetchMock);
    const page = await litescrapeProvider.fetchSerpPage(req(1));
    const u = new URL((fetchMock.mock.calls[0] as unknown as [string])[0]);
    expect(u.searchParams.has('start')).toBe(false);
    expect(page.nextPageToken).toBe('tok-2');
  });

  it('uses the page token from the page before when it has one', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      organic_results: [{ position: 1, link: 'https://a.com/x', title: 'a' }],
      pagination: { current: 2, next_page_token: 'tok-3' },
    })));
    vi.stubGlobal('fetch', fetchMock);
    const page = await litescrapeProvider.fetchSerpPage({ ...req(2), pageTokens: { litescrape: 'tok-2' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const u = new URL((fetchMock.mock.calls[0] as unknown as [string])[0]);
    expect(u.searchParams.get('page_token')).toBe('tok-2');
    expect(u.searchParams.has('q')).toBe(false);
    expect(page.organic[0].position).toBe(11);
    expect(page.nextPageToken).toBe('tok-3');
    expect(page.cost).toBeCloseTo(0.00015);
  });

  it('leaves positions alone when a later page already continues the count', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      organic_results: [{ position: 11, link: 'https://a.com/x', title: 'a' }, { position: 12, link: 'https://b.com/x', title: 'b' }],
    }))));
    const page = await litescrapeProvider.fetchSerpPage(req(2));
    expect(page.organic.map((o) => o.position)).toEqual([11, 12]);
  });

  it('falls back to the start offset when the page token is refused', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    const fetchMock = vi.fn(async (url: string) => (new URL(url).searchParams.has('page_token')
      ? new Response('', { status: 400 })
      : new Response(JSON.stringify({ organic_results: [{ position: 1, link: 'https://a.com/x', title: 'a' }] }))));
    vi.stubGlobal('fetch', fetchMock);
    const page = await litescrapeProvider.fetchSerpPage({ ...req(2), pageTokens: { litescrape: 'old' } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new URL((fetchMock.mock.calls[1] as unknown as [string])[0]).searchParams.get('start')).toBe('10');
    expect(page.organic[0].position).toBe(11);
    expect(page.cost).toBeCloseTo(0.00015);
  });

  it('asks again by offset when the token page comes back empty, and counts both calls', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    const fetchMock = vi.fn(async (url: string) => (new URL(url).searchParams.has('page_token')
      ? new Response(JSON.stringify({ organic_results: [] }))
      : new Response(JSON.stringify({ organic_results: [{ position: 1, link: 'https://a.com/x', title: 'a' }] }))));
    vi.stubGlobal('fetch', fetchMock);
    const page = await litescrapeProvider.fetchSerpPage({ ...req(2), pageTokens: { litescrape: 'tok' } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(page.organic).toHaveLength(1);
    expect(page.cost).toBeCloseTo(0.0003);
  });

  it('ignores another provider\'s token', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ organic_results: [{ position: 1, link: 'https://a.com/x', title: 'a' }] })));
    vi.stubGlobal('fetch', fetchMock);
    await litescrapeProvider.fetchSerpPage({ ...req(2), pageTokens: { serper: 'x' } });
    const u = new URL((fetchMock.mock.calls[0] as unknown as [string])[0]);
    expect(u.searchParams.has('page_token')).toBe(false);
    expect(u.searchParams.get('start')).toBe('10');
  });

  it('answers page 2 itself, so the fallback is not paid for', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ organic_results: [{ position: 1, link: 'https://a.com/x', title: 'a' }] }))));
    const other = { name: 'serper', costPerPage: 0.001, configured: () => true, fetchSerpPage: vi.fn() };
    const r = await fetchPageWithFallback(req(2), [litescrapeProvider, other], async () => {});
    expect(r.provider).toBe('litescrape');
    expect(other.fetchSerpPage).not.toHaveBeenCalled();
  });

  it('runs a whole deep check on Litescrape, carrying the token page to page', async () => {
    vi.stubEnv('LITESCRAPE_API_KEY', 'k1');
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const p = new URL(url).searchParams;
      const tok = p.get('page_token');
      seen.push(tok ? `token:${tok}` : `start:${p.get('start') || '0'}`);
      const n = tok ? Number(tok.split('-')[1]) : 1;
      const link = n === 3 ? 'https://www.tcs-ma.com/ac-repair/' : `https://other${n}.com/`;
      return new Response(JSON.stringify({
        organic_results: [{ position: 1, link: 'https://filler.com/' }, { position: 2, link }],
        pagination: { next_page_token: `tok-${n + 1}` },
      }));
    }));
    const out = await runCheck(
      { keyword: 'ac repair clinton ma', locationCode: null, locationName: 'Clinton,Massachusetts,United States', device: 'desktop', language: 'en', depth: 100, domain: 'tcs-ma.com' },
      (r) => fetchPageWithFallback(r, [litescrapeProvider], async () => {}));
    expect(seen).toEqual(['start:0', 'token:tok-2', 'token:tok-3']);
    expect(out).toMatchObject({ rank: 22, pagesFetched: 3, provider: 'litescrape' });
    expect(out.cost).toBeCloseTo(0.00045);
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
