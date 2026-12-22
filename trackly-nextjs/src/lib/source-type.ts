/**
 * Sources AI cites: one site per row, and what kind of site it is.
 *
 * Pure and dependency light so the API route, the page and the unit tests
 * (tests/source-type.test.ts) share one rule. Nothing here rewrites stored
 * data: hosts are merged when the data is read.
 *
 * Type rule, first match wins:
 *   1. You         the client's own domain (any subdomain of it).
 *   2. Rival       a tracked rival's domain (the brand's competitors list).
 *   3. Directory   a listing or review site (DIRECTORY_SITES).
 *   4. Rival       a local business of the same trade that AI names: the
 *                  site's name holds a trade word of the client's trade
 *                  (TRADE_TERMS, picked from the client's industry and name)
 *                  and it is not a known non-business host
 *                  (isNonCompetitorHost: social, news, gov, big brands).
 *   5. Other       news, brands, social and everything unrelated.
 */
import { isNonCompetitorHost, normalizeCompetitorHost } from './non-competitor-hosts';

export type SourceType = 'you' | 'rival' | 'directory' | 'other';

// Second-level labels that sit under a country code (example.co.uk).
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'ltd', 'plc', 'me', 'nom', 'sch']);
// Hosts where each subdomain is a different site, so they never merge.
const MULTI_TENANT = new Set([
  'blogspot.com', 'wordpress.com', 'github.io', 'wixsite.com', 'business.site', 'squarespace.com',
  'weebly.com', 'webflow.io', 'netlify.app', 'vercel.app', 'pages.dev', 'substack.com', 'tumblr.com',
  'myshopify.com', 'godaddysites.com', 'carrd.co', 'site123.me', 'jimdosite.com',
]);

/** Bare lower case host from a URL, host or "host/path" string. */
export function hostOf(raw: string): string {
  return normalizeCompetitorHost(String(raw || '')).replace(/:\d+$/, '').replace(/\.$/, '');
}

/**
 * The site a host belongs to: m.yelp.com and yelp.com are yelp.com,
 * request.angi.com is angi.com, book.housecallpro.com is housecallpro.com,
 * shop.example.co.uk is example.co.uk. Multi-tenant hosts keep their
 * subdomain (joe.blogspot.com is its own site).
 */
export function siteOf(raw: string): string {
  const host = hostOf(raw);
  if (!host || /^\d+(\.\d+){3}$/.test(host)) return host;
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const cc = parts[parts.length - 1].length === 2 && SECOND_LEVEL.has(parts[parts.length - 2]);
  const keep = cc ? 3 : 2;
  const base = parts.slice(-keep).join('.');
  if (MULTI_TENANT.has(base)) return parts.slice(-(keep + 1)).join('.');
  return base;
}

/** Name part of a site without its suffix: "platinumhvacllc" for platinumhvacllc.com. */
export function siteLabel(site: string): string {
  const parts = siteOf(site).split('.');
  if (parts.length <= 1) return parts[0] || '';
  const cc = parts.length >= 3 && parts[parts.length - 1].length === 2 && SECOND_LEVEL.has(parts[parts.length - 2]);
  return parts.slice(0, cc ? -2 : -1).join('.');
}

/** Listing and review sites a local business can get listed on. */
export const DIRECTORY_SITES = new Set([
  'yelp.com', 'yelp.ca', 'yelp.co.uk', 'bbb.org', 'angi.com', 'angieslist.com', 'thumbtack.com', 'homeadvisor.com',
  'houzz.com', 'nextdoor.com', 'mapquest.com', 'foursquare.com', 'manta.com', 'chamberofcommerce.com',
  'birdeye.com', 'trustpilot.com', 'yellowpages.com', 'yp.com', 'yell.com', 'expertise.com', 'threebestrated.com',
  'porch.com', 'superpages.com', 'citysearch.com', 'merchantcircle.com', 'find-us-here.com', 'hotfrog.com',
  'brownbook.net', 'n49.com', 'buildzoom.com', 'networx.com', 'bark.com', 'alignable.com', 'ezlocal.com',
  'showmelocal.com', 'local.com', 'dexknows.com', 'insiderpages.com', 'citysquares.com', 'judysbook.com',
  'tripadvisor.com', 'checkatrade.com', 'trustatrader.com', 'mybuilder.com', 'ratedpeople.com', 'freeindex.co.uk',
  'scoot.co.uk', 'thomsonlocal.com', 'cylex.us.com', 'cylex-usa.com', 'bizapedia.com', 'buzzfile.com',
  'kudzu.com', 'servicemaster.com', 'fixr.com', 'homeguide.com', 'homeyou.com', 'craftjack.com', 'quotatis.com',
  'bestprosintown.com', 'topratedlocal.com', 'chamberorganizer.com', 'opencorporates.com', 'zoominfo.com',
  'clutch.co', 'upcity.com', 'goodfirms.co', 'yably.com', 'storeboard.com', 'callupcontact.com',
]);

/** Trade words, keyed by a word that names the trade in an industry or brand name. */
const TRADES: { match: RegExp; terms: string[] }[] = [
  { match: /\b(hvac|heating|cooling|air ?condition\w*|furnace|heat ?pump)\b/i, terms: ['hvac', 'heating', 'cooling', 'furnace', 'heatpump', 'airconditioning', 'mechanical'] },
  { match: /\b(plumb\w*|drain|sewer|water heater)\b/i, terms: ['plumbing', 'plumber', 'plumbers', 'drain', 'sewer', 'rooter'] },
  { match: /\b(roof\w*)\b/i, terms: ['roofing', 'roofer', 'roofers', 'roof'] },
  { match: /\b(electric\w*)\b/i, terms: ['electric', 'electrical', 'electrician'] },
  { match: /\b(paving|asphalt|concrete|driveway)\b/i, terms: ['paving', 'asphalt', 'concrete', 'sealcoat', 'driveway'] },
  { match: /\b(mov(ing|ers?)|relocation)\b/i, terms: ['moving', 'movers', 'mover', 'relocation'] },
  { match: /\b(landscap\w*|lawn)\b/i, terms: ['landscaping', 'landscape', 'lawn'] },
  { match: /\b(pest|termite|exterminat\w*)\b/i, terms: ['pest', 'termite', 'exterminator', 'exterminating'] },
  { match: /\b(clean\w*|maid|janitor\w*)\b/i, terms: ['cleaning', 'cleaners', 'maid', 'janitorial'] },
  { match: /\b(limo\w*|transport\w*|chauffeur|car service)\b/i, terms: ['limo', 'limousine', 'transportation', 'chauffeur', 'carservice'] },
  { match: /\b(dent\w*)\b/i, terms: ['dental', 'dentist', 'dentistry', 'orthodont'] },
  { match: /\b(law|attorney|lawyer|legal)\b/i, terms: ['law', 'attorney', 'attorneys', 'lawyer', 'lawyers', 'legal'] },
  { match: /\b(garage door)\b/i, terms: ['garagedoor', 'garagedoors'] },
  { match: /\b(solar)\b/i, terms: ['solar'] },
  { match: /\b(pool)\b/i, terms: ['pool', 'pools'] },
];

/** Trade words for a client, from its industry and name (HVAC: hvac, heating, cooling...). */
export function tradeTerms(industry?: string | null, name?: string | null): string[] {
  const text = `${industry || ''} ${name || ''}`;
  const out = new Set<string>();
  for (const t of TRADES) if (t.match.test(text)) t.terms.forEach(w => out.add(w));
  return [...out];
}

// Words that never identify one firm: legal suffixes, fillers, trade words.
const GENERIC = new Set([
  'llc', 'inc', 'co', 'corp', 'corporation', 'company', 'ltd', 'limited', 'plc', 'the', 'and', 'of', 'group',
  'services', 'service', 'solutions', 'pros', 'pro', 'experts', 'specialists', 'contractors', 'contractor',
  'home', 'local', 'best', 'family', 'sons', 'brothers', 'bros', 'air', 'heat', 'ac', 'repair', 'install',
]);
const TRADE_WORDS = new Set(TRADES.flatMap(t => t.terms).concat(['conditioning', 'heating', 'hvac', 'plumbing']));

/**
 * The client's main name word: its name without legal suffixes, filler and
 * trade words, joined ("Platinum HVAC LLC" is "platinum", "Cool Breeze HVAC"
 * is "coolbreeze"). Empty when nothing distinctive is left or it is shorter
 * than 4 letters, so no warning is raised on a weak match.
 */
export function mainNameWord(name?: string | null): string {
  const words = String(name || '').toLowerCase().replace(/&/g, ' ').split(/[^a-z0-9]+/).filter(Boolean);
  const kept = words.filter(w => !GENERIC.has(w) && !TRADE_WORDS.has(w));
  const word = kept.join('');
  return word.length >= 4 ? word : '';
}

export interface SourceContext {
  /** The client's own site, from its website. */
  ownSite: string;
  /** Sites of the tracked rivals. */
  rivalSites: Set<string>;
  /** Trade words of the client's trade. */
  trade: string[];
}

export function buildSourceContext(brand: { website?: unknown; competitors?: unknown; industry?: unknown; name?: unknown }): SourceContext {
  const ownSite = siteOf(String(brand.website || ''));
  const rivals = Array.isArray(brand.competitors) ? brand.competitors : [];
  const rivalSites = new Set<string>();
  for (const r of rivals) {
    const s = String(r || '');
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(hostOf(s))) rivalSites.add(siteOf(s));
  }
  if (ownSite) rivalSites.delete(ownSite);
  return { ownSite, rivalSites, trade: tradeTerms(String(brand.industry || ''), String(brand.name || '')) };
}

/** Type of one site under the rule at the top of this file. */
export function sourceType(site: string, ctx: SourceContext): SourceType {
  const s = siteOf(site);
  if (!s) return 'other';
  if (ctx.ownSite && s === ctx.ownSite) return 'you';
  if (ctx.rivalSites.has(s)) return 'rival';
  if (DIRECTORY_SITES.has(s)) return 'directory';
  const label = siteLabel(s).replace(/[^a-z0-9]/g, '');
  if (ctx.trade.length > 0 && ctx.trade.some(t => label.includes(t)) && !isNonCompetitorHost(s)) return 'rival';
  return 'other';
}

/**
 * Cited sites that share the client's main name word but are not the
 * client's site (Platinum HVAC: platinumhvac.us, platinumhvacflorida.com).
 * AI may be mixing the client up with these firms.
 */
export function isMixupSite(site: string, ctx: SourceContext, nameWord: string): boolean {
  if (!nameWord) return false;
  const s = siteOf(site);
  if (!s || s === ctx.ownSite) return false;
  return siteLabel(s).replace(/[^a-z0-9]/g, '').includes(nameWord);
}

export interface CiteRow {
  /** Host as stored (www. already stripped or not). */
  host: string;
}

export interface MergedSite {
  site: string;
  /** Other hosts merged into this row, for the "includes m.yelp.com" note. */
  merged: string[];
  cites: number;
}

/** Count cites per site, merging split hosts. Sorted by cites, then name. */
export function mergeHosts(counts: Record<string, number>): MergedSite[] {
  const map = new Map<string, { cites: number; hosts: Set<string> }>();
  for (const [h, n] of Object.entries(counts)) {
    const host = hostOf(h);
    const site = siteOf(host);
    if (!site) continue;
    const e = map.get(site) || { cites: 0, hosts: new Set<string>() };
    e.cites += Math.max(0, Number(n) || 0);
    if (host !== site) e.hosts.add(host);
    map.set(site, e);
  }
  return [...map.entries()]
    .map(([site, e]) => ({ site, merged: [...e.hosts].sort(), cites: e.cites }))
    .sort((a, b) => b.cites - a.cites || a.site.localeCompare(b.site));
}
