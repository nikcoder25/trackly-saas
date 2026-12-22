/**
 * Litescrape adapter (real Google results, synchronous, city-level via
 * `location`). Cheapest tested provider at a flat $0.15 per 1,000 pages.
 * Becomes the primary automatically when LITESCRAPE_API_KEY is set and
 * RANK_SERP_PROVIDER is not, so DataForSEO/Serper only answer the pages
 * Litescrape fails on.
 *
 * Every page, 1 to 10, by start offset: page N is start = (N - 1) * 10.
 * Each page numbers its results from 1, so later pages are moved to
 * 11-20, 21-30, ... here.
 *
 * Checked 22 Dec 2026 from High Point, NC against Google itself and
 * DataForSEO: "plumber elon nc" had the tracked site as result 10 of
 * start=30 (rank 40); Google showed it 10th on page 4 and DataForSEO at 39.
 *
 * Do NOT page by pagination.next_page_token. It was live for an hour on
 * 22 Dec 2026 and its pages did not line up with Google's: the same site
 * came back as rank 30. (In Oct 2026 offsets came back unrelated, which
 * is why later pages used to be refused and left to Serper. They are
 * right now.)
 *
 * About 1 s for page 1, up to 15 s for deep pages; 503 under load is
 * retryable and falls through to the next provider.
 *
 * LITESCRAPE_COST_PER_PAGE sets the price used for the spend log
 * (default $0.00015).
 */
import { normalizeDomain } from '../domain';
import { ProviderError, type OrganicResult, type SerpPageRequest, type SerpProvider } from './types';

const COST = Number(process.env.LITESCRAPE_COST_PER_PAGE) || 0.00015;
const ENDPOINT = 'https://api.litescrape.com/api/google/search';

interface LitescrapeOrganic { title?: string; link?: string; position?: number }
interface LitescrapeBody { organic_results?: LitescrapeOrganic[]; error?: string }

/** The search for one page: page 1 plain, later pages by start offset. */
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

export const litescrapeProvider: SerpProvider = {
  name: 'litescrape',
  costPerPage: COST,
  configured: () => !!process.env.LITESCRAPE_API_KEY,

  async fetchSerpPage(req) {
    const key = process.env.LITESCRAPE_API_KEY;
    if (!key) throw new ProviderError('litescrape', 'not configured', false);
    let res: Response;
    try {
      res = await fetch(`${ENDPOINT}?${litescrapeQuery(req)}`, {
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
    return { organic: litescrapeOrganic(j.organic_results, req.page), raw: j, cost: COST };
  },
};
