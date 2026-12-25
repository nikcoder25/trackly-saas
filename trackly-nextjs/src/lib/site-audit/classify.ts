/**
 * What kind of page this is. Pure, no I/O, safe to import from the browser.
 *
 * The checks that are about service pages ("service plus city in the title
 * and H1", "Service schema", "direct answers on key pages") must only judge
 * real service and location pages. A blog post about furnace repair is not a
 * service page, even when its address has "furnace-repair" in it, so the
 * address alone is not enough: the page itself is asked first.
 *
 *   home      the home page
 *   legal     privacy, terms, cookies and the like
 *   blog      a post or article, and the blog index
 *   location  a page for one city or area served
 *   service   a page that sells one service, or lists the services
 *   other     about, contact, financing, galleries, everything else
 */
export type PageKind = 'home' | 'service' | 'location' | 'blog' | 'legal' | 'other';

export const PAGE_KIND_LABEL: Record<PageKind, string> = {
  home: 'Home', service: 'Service', location: 'Location', blog: 'Blog', legal: 'Legal', other: 'Other',
};

export const isPageKind = (v: unknown): v is PageKind => typeof v === 'string' && v in PAGE_KIND_LABEL;

/** What the classifier needs from a page. Every field but `url` is optional, so an old stored page still works. */
export interface KindInput {
  url: string;
  /** WordPress body class: 'post' (a blog post) or 'page'. */
  wpKind?: 'post' | 'page' | '';
  /** The page has a publish date. */
  published?: boolean;
  schemaTypes?: string[];
}

const pathOf = (url: string) => { try { return new URL(url).pathname.toLowerCase(); } catch { return String(url || '').toLowerCase(); } };
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const samePage = (a: string, b: string) => { try { const x = new URL(a), y = new URL(b); return x.host.replace(/^www\./, '') === y.host.replace(/^www\./, '') && x.pathname.replace(/\/+$/, '') === y.pathname.replace(/\/+$/, ''); } catch { return a === b; } };

const LEGAL = /(^|[-/])(privacy|terms|terms-conditions?|terms-and-conditions|terms-of-(use|service)|cookies?|cookie-policy|disclaimer|legal|gdpr|ccpa|accessibility(-statement)?|refund-policy|imprint)([-/]|$)/;
const BLOG_PATH = /(^|\/)(blog|news|posts?|articles?|insights|resources|guides|tips|category|tag|author)(\/|$)|\/\d{4}\/\d{2}(\/|$)/;
/** An address that reads like a question or a guide, on a site that does not say what its pages are. */
const ARTICLE_SLUG = /(^|\/)(how|what|why|when|where|which|who|can|should|is|are|do|does|will|top|best|\d+)-[a-z0-9-]+\/?$|-(guide|tips|explained|checklist|mistakes|myths|signs|vs|versus|faqs?)(-|\/|$)/;
const SERVICE_WORDS = /(^|[-/])(services?|repairs?|installations?|install|replacements?|maintenance|cleaning|tune-?ups?|inspections?|remodel(ing)?|removal|restoration|treatment|plumbing|heating|cooling|hvac|roofing|electrical|drain|furnace|air-conditioning|ac-repair|water-heater|pest-control|landscaping|painting|flooring|paving|hire|rental|contractors?|pumps?|systems?|diagnostics|ductless|boiler|heat-pump|mini-split|purifiers?|humidifiers|duct|transportation|chauffeur|limo|car-service|airport)([-/]|$)/;
const NOT_SERVICE = /(^|\/)(about|about-us|contact|contact-us|careers?|jobs|reviews?|testimonials?|gallery|portfolio|projects|faqs?|sitemap|thank-you|thanks|login|account|cart|checkout|financing|special-offers?|offers|coupons?|team|our-team)(\/|$)/;
const AREA_INDEX = /(^|\/)(service-areas?|areas?|areas-we-(serve|cover)|locations?|cities|where-we-work)(\/|$)/;
const US_STATE = /-(al|ak|az|ar|ca|co|ct|de|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy)\/?$/;

/**
 * Class a page. `cities` are the saved city and the other cities served,
 * `mainCity` the saved city itself. The order matters: what the page says
 * about itself wins over its address.
 *
 * "furnace-repair-billings" on a Billings business is its furnace repair
 * page, so a service word plus the main city is a service page. A page for
 * another city served ("hvac-contractor-laurel-mt", "/laurel") is a
 * location page.
 */
export function classifyPage(p: KindInput, home: string, cities: string[] = [], mainCity = ''): PageKind {
  if (samePage(p.url, home)) return 'home';
  const path = pathOf(p.url);
  if (LEGAL.test(path)) return 'legal';

  // 1. The page says what it is.
  if (p.wpKind === 'post') return 'blog';
  const types = p.schemaTypes || [];
  const knownPage = p.wpKind === 'page';
  if (!knownPage) {
    if (types.some(t => /^(BlogPosting|NewsArticle|LiveBlogPosting)$/.test(t))) return 'blog';
    if (p.published) return 'blog';
  }
  // 2. Its address says it.
  if (BLOG_PATH.test(path)) return 'blog';
  if (!knownPage && ARTICLE_SLUG.test(path)) return 'blog';
  if (NOT_SERVICE.test(path)) return 'other';

  const slug = slugify(path);
  const parts = path.split('/').filter(Boolean);
  const names = (city: string) => { const c = slugify(city); return c.length >= 3 && new RegExp(`(^|-)${c}(-|$)`).test(slug); };
  const service = SERVICE_WORDS.test(path);
  if (AREA_INDEX.test(path)) return parts.length > 1 ? 'location' : 'other';
  if (parts.length > 1 && /^services?$/.test(parts[0])) return 'service';
  if (mainCity && names(mainCity) && service) return 'service';
  if (cities.some(names)) return 'location';
  if (US_STATE.test(path) && service) return 'location';

  return service ? 'service' : 'other';
}

/** Legal pages by address alone, for audits stored before pages had a class. */
export const looksLegal = (url: string) => LEGAL.test(pathOf(url));
