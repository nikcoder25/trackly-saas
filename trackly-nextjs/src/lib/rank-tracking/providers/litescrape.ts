/**
 * Litescrape adapter (real Google results, synchronous, city-level via
 * `location`). Cheapest tested provider at a flat $0.15 per 1,000 pages.
 * Becomes the primary automatically when LITESCRAPE_API_KEY is set and
 * RANK_SERP_PROVIDER is not, so DataForSEO/Serper only answer the pages
 * Litescrape fails on.
 *
 * Every page, 1 to 10. Page 1 is a plain search. Later pages:
 *   1. page_token: Litescrape's own way to page. Page N returns
 *      pagination.next_page_token, which repeats the same search (query,
 *      location, device) on page N+1. It is good for 5 minutes, and the
 *      checker carries it from one page to the next.
 *   2. start offset ((page - 1) * 10), when there is no token (a check that
 *      resumes on a later page) or the token call fails or comes back empty.
 * Tested Dec 2026 from High Point, NC: start=10 and start=20 returned the
 * right local results. (In Oct 2026 offsets came back unrelated, which is
 * why later pages used to be refused and left to Serper.)
 *
 * Later pages number their results from 1 again, so they are moved to
 * 11-20, 21-30, ... here. About 1 to 5 s a page; 503 under load is
 * retryable and falls through to the next provider.
 *
 * LITESCRAPE_COST_PER_PAGE sets the price used for the spend log
 * (default $0.00015).
 */
import { normalizeDomain } from '../domain';
import { ProviderError, type OrganicResult, type SerpPage, type SerpPageRequest, type SerpProvider } from './types';

const COST = Number(process.env.LITESCRAPE_COST_PER_PAGE) || 0.00015;
const ENDPOINT = 'https://api.litescrape.com/api/google/search';

interface LitescrapeOrganic { title?: string; link?: string; position?: number }
interface LitescrapeBody { organic_results?: LitescrapeOrganic[]; error?: string; pagination?: { next_page_token?: string } }

/** Query for a plain search: page 1, or a later page by start offset. */
export function litescrapeQuery(req: SerpPageRequest): URLSearchParams {
  const parts = req.locationName.split(',').map((s) => s.trim()).filter(Boolean);
  const country = parts[parts.length - 1] || 'United States';
  const params = new URLSearchParams({
    q: req.keyword,
    hl: req.language || 'en',
    device: req.device === 'mobile' ? 'mobile' : 'desktop',
  });
  if (parts.length) params.set('location', parts.join(', '));
  if (country.toLowerCase() === 'united states') params.set('gl', 'us');
  if (req.page > 1) params.set('start', String((req.page - 1) * 10));
  return params;
}

/**
 * Organic results with their real Google position. A later page that
 * numbers from 1 again is moved on by 10 a page; one that already
 * continues the count (11, 12, ...) is left as it is.
 */
export function litescrapeOrganic(rows: LitescrapeOrganic[] | undefined, page: number): OrganicResult[] {
  const list = (rows || []).filter((o) => o.link);
  const raw = list.map((o, i) => Number(o.position) || i + 1);
  const offset = page > 1 && raw.length && Math.min(...raw) <= 5 ? (page - 1) * 10 : 0;
  return list.map((o, i) => ({
    position: raw[i] + offset,
    url: String(o.link),
    domain: normalizeDomain(o.link),
    title: String(o.title || ''),
  }));
}

async function call(key: string, params: URLSearchParams): Promise<LitescrapeBody> {
  let res: Response;
  try {
    res = await fetch(`${ENDPOINT}?${params}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(Number(process.env.LITESCRAPE_TIMEOUT_MS) || 45000),
    });
  } catch (e) {
    throw new ProviderError('litescrape', `request failed: ${(e as Error).message}`);
  }
  if (!res.ok) {
    throw new ProviderError('litescrape', `HTTP ${res.status}`, res.status === 429 || res.status >= 500);
  }
  const j = (await res.json()) as LitescrapeBody;
  if (j.error) throw new ProviderError('litescrape', j.error);
  return j;
}

function toPage(j: LitescrapeBody, page: number, cost: number): SerpPage {
  const next = j.pagination?.next_page_token;
  return { organic: litescrapeOrganic(j.organic_results, page), raw: j, cost, ...(next ? { nextPageToken: String(next) } : {}) };
}

export const litescrapeProvider: SerpProvider = {
  name: 'litescrape',
  costPerPage: COST,
  configured: () => !!process.env.LITESCRAPE_API_KEY,

  async fetchSerpPage(req) {
    const key = process.env.LITESCRAPE_API_KEY;
    if (!key) throw new ProviderError('litescrape', 'not configured', false);
    const token = req.page > 1 ? req.pageTokens?.litescrape : undefined;
    let spent = 0;
    if (token) {
      // A failed call is not billed. A page that comes back empty is asked for once more by offset.
      try {
        const byToken = toPage(await call(key, new URLSearchParams({ page_token: token })), req.page, COST);
        if (byToken.organic.length) return byToken;
        spent = COST;
      } catch {
        // Expired or refused token: the offset below asks for the same page.
      }
    }
    return toPage(await call(key, litescrapeQuery(req)), req.page, COST + spent);
  },
};
