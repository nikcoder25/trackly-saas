/**
 * Serper.dev adapter (real Google results, synchronous). Used as the
 * fallback when the primary provider errors or returns nothing, or as the
 * primary when RANK_SERP_PROVIDER=serper. Serper has no device switch, so
 * mobile checks are answered with its default (desktop) results.
 *
 * SERPER_API_KEY is the same key the Fix Engine's SERP lookups use.
 * SERPER_COST_PER_PAGE sets the price used for the spend log (default
 * $0.001, the pay-as-you-go list price of one 10-result search).
 */
import { normalizeDomain } from '../domain';
import { ProviderError, type SerpProvider } from './types';
import cities from '../data/cities.json';

/** Country name (lower case) to ISO code, from the bundled city list. */
let countryIso: Map<string, string> | null = null;
export function serperCountryCode(country: string): string | undefined {
  if (!countryIso) {
    countryIso = new Map();
    for (const [name, iso] of cities as [string, string][]) {
      const c = name.split(',').pop()!.trim().toLowerCase();
      if (!countryIso.has(c)) countryIso.set(c, iso.toLowerCase());
    }
    countryIso.set('united kingdom', 'gb');
    countryIso.set('uk', 'gb');
    countryIso.set('united states', 'us');
    countryIso.set('usa', 'us');
  }
  return countryIso.get(country.trim().toLowerCase());
}

/**
 * Serper rejects (HTTP 400) a location whose country does not match gl,
 * and gl defaults to "us". So gl always follows the location's country,
 * and a country-only location is sent as gl alone.
 */
export function serperGeo(locationName: string): { gl?: string; location?: string } {
  const parts = locationName.split(',').map((s) => s.trim()).filter(Boolean);
  const country = parts[parts.length - 1] || 'United States';
  const gl = serperCountryCode(country);
  if (parts.length <= 1) return { gl: gl || 'us' };
  return gl ? { gl, location: parts.join(', ') } : { location: parts.join(', ') };
}

const COST = Number(process.env.SERPER_COST_PER_PAGE) || 0.001;

interface SerperOrganic { title?: string; link?: string; position?: number }

export const serperProvider: SerpProvider = {
  name: 'serper',
  costPerPage: COST,
  configured: () => !!process.env.SERPER_API_KEY,

  async fetchSerpPage(req) {
    const key = process.env.SERPER_API_KEY;
    if (!key) throw new ProviderError('serper', 'not configured', false);
    let res: Response;
    try {
      res = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'X-API-KEY': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          q: req.keyword,
          ...serperGeo(req.locationName),
          hl: req.language || 'en',
          num: 10,
          page: req.page,
        }),
        signal: AbortSignal.timeout(Number(process.env.SERPER_TIMEOUT_MS) || 20000),
      });
    } catch (e) {
      throw new ProviderError('serper', `request failed: ${(e as Error).message}`);
    }
    if (!res.ok) {
      const detail = await res.text().then((t) => {
        try { return String((JSON.parse(t) as { message?: unknown }).message || ''); } catch { return t; }
      }).catch(() => '');
      throw new ProviderError('serper', `HTTP ${res.status}${detail ? ` (${detail.slice(0, 120)})` : ''}`, res.status === 429 || res.status >= 500);
    }
    const j = (await res.json()) as { organic?: SerperOrganic[] };
    const offset = (req.page - 1) * 10;
    const organic = (j.organic || [])
      .filter((o) => o.link)
      .map((o, i) => {
        const pos = Number(o.position) || i + 1;
        return {
          // Serper numbers each page from 1 or continues the count, depending on the request.
          position: pos <= 10 && req.page > 1 ? pos + offset : pos,
          url: String(o.link),
          domain: normalizeDomain(o.link),
          title: String(o.title || ''),
        };
      });
    return { organic, raw: j, cost: COST };
  },
};
