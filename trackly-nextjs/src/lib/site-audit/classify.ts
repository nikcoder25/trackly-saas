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
  /** The fields below are only used by classifySite, which looks at the whole site. */
  title?: string;
  h1?: string[];
  /** Same-site links on the page. */
  links?: string[];
  /** Places named in the page's schema. */
  places?: string[];
  /** Visible text, lower case. */
  text?: string;
  html?: boolean;
}

const pathOf = (url: string) => { try { return new URL(url).pathname.toLowerCase(); } catch { return String(url || '').toLowerCase(); } };
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const samePage = (a: string, b: string) => { try { const x = new URL(a), y = new URL(b); return x.host.replace(/^www\./, '') === y.host.replace(/^www\./, '') && x.pathname.replace(/\/+$/, '') === y.pathname.replace(/\/+$/, ''); } catch { return a === b; } };

const LEGAL = /(^|[-/])(privacy|terms|terms-conditions?|terms-and-conditions|terms-of-(use|service)|cookies?|cookie-policy|disclaimer|legal|gdpr|ccpa|accessibility(-statement)?|refund-policy|imprint)([-/]|$)/;
const BLOG_PATH = /(^|\/)(blog|news|posts?|articles?|insights|resources|guides|tips|category|tag|author)(\/|$)|\/\d{4}\/\d{2}(\/|$)/;
/** An address that reads like a question or a guide, on a site that does not say what its pages are. */
const ARTICLE_SLUG = /(^|\/)(how|what|why|when|where|which|who|can|should|is|are|do|does|will|top|best|\d+)-[a-z0-9-]+\/?$|-(guide|tips|explained|checklist|mistakes|myths|signs|vs|versus|faqs?)(-|\/|$)/;
const SERVICE_SRC = 'services?|repairs?|installations?|install|replacements?|maintenance|cleaning|tune-?ups?|inspections?|remodel(ing)?|removal|restoration|treatment|plumbing|heating|cooling|hvac|roofing|electrical|drain|furnace|air-conditioning|ac-repair|water-heater|pest-control|landscaping|painting|flooring|paving|hire|rental|contractors?|pumps?|systems?|diagnostics|ductless|boiler|heat-pump|mini-split|purifiers?|humidifiers|duct|transportation|chauffeur|limo|car-service|airport';
const SERVICE_WORDS = new RegExp(`(^|[-/])(${SERVICE_SRC})([-/]|$)`);
/** One word of an address or a title that names a trade, not a place. */
const TRADE_WORD = new RegExp(`^(${SERVICE_SRC}|ac|air|conditioning|water|heater|heat|pest|control|car|plumbers?|electricians?|roofers?|movers?|moving|pumping|builders?|building|construction|concrete|supply|suppliers?|delivery|company|companies|specialists?|experts?|pros?|solutions?)$`);
const NOT_SERVICE = /(^|\/)(about|about-us|contact|contact-us|careers?|jobs|reviews?|testimonials?|gallery|portfolio|projects|faqs?|sitemap|thank-you|thanks|login|log-in|sign-in|sign-up|register|account|my-account|cart|checkout|financing|special-offers?|offers|coupons?|team|our-team)(\/|$)/;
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


/* ---------------------------------------------------------------------------
 * The whole site at once.
 *
 * One page alone cannot say "I am the page for Luton": /luton/ and /pricing/
 * look the same from the address. The site can. A town page is linked from
 * the "areas we cover" page (or from a county page that is), it names its
 * place in the title and the H1, and it sits beside other pages built the
 * same way. classifySite reads those signals, so a location page does not
 * need its city to be saved in Settings.
 *
 * It only ever turns an "other" page (and, with stronger proof, a "service"
 * page) into a location page. Home, legal, blog, the hub itself and pages
 * such as contact or FAQs are never touched.
 * ------------------------------------------------------------------------- */

export interface SiteKind { kind: PageKind; /** The place a location page is for, as written in its address. */ place?: string }

/** Words that describe a page or an offer, never a place. */
const GENERIC = new Set(('home index page pages info information welcome main new old test demo sample default uncategorized '
  + 'pricing prices price cost costs rates quote quotes estimate estimates booking book order shop store products product '
  + 'domestic commercial residential industrial emergency local national trade business corporate private public '
  + 'accreditations accreditation certifications awards warranty guarantee guarantees history mission values story news '
  + 'videos video photos media press partners brands clients customers careers downloads brochure brochures '
  + 'privacy policy terms conditions cookies help support search results feedback newsletter subscribe '
  + 'small large mini big cheap best top free fast same day next near me and the for with our your in of to a an').split(' '));
/** Two-letter state codes that are also common English words: they need more proof. */
const AMBIGUOUS_STATE = new Set(['in', 'or', 'me', 'ok', 'hi', 'la', 'pa', 'ma', 'de', 'co', 'id', 'oh', 'al', 'mo']);
const STATE_CODE = /^(al|ak|az|ar|ca|co|ct|de|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy)$/;

const keyOf = (url: string) => { try { const u = new URL(url); return u.pathname.replace(/\/+$/, '').toLowerCase() || '/'; } catch { return String(url || '').toLowerCase(); } };
const plain = (s: string) => ` ${String(s || '').toLowerCase().replace(/&amp;/g, ' ').replace(/&#?[a-z0-9]+;/g, ' ').normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim()} `;
const titleCase = (s: string) => s.replace(/\b[a-z]/g, c => c.toUpperCase());

interface Candidate { url: string; key: string; base: PageKind; place: string; state: string; slugShape: string; inTitle: boolean; inH1: boolean; tradeBeside: boolean; title: string; h1: string; rawTitle: string; text: string }

/**
 * Class every page of a site, using the site's own signals for location
 * pages. `cities` and `mainCity` work as in classifyPage and are optional.
 */
export function classifySite(pages: KindInput[], home: string, cities: string[] = [], mainCity = ''): Map<string, SiteKind> {
  const out = new Map<string, SiteKind>();
  const base = new Map<string, PageKind>();
  for (const p of pages) base.set(p.url, classifyPage(p, home, cities, mainCity));

  // Trade words this site uses in the addresses of its service pages ("concrete" on a concrete pump site).
  const seen = new Map<string, number>();
  for (const p of pages) if (base.get(p.url) === 'service') for (const w of new Set(pathOf(p.url).split(/[^a-z0-9]+/).filter(x => x.length >= 3))) seen.set(w, (seen.get(w) || 0) + 1);
  const siteTrade = new Set([...seen].filter(([, n]) => n >= 2).map(([w]) => w));
  const isTrade = (w: string) => TRADE_WORD.test(w) || siteTrade.has(w);
  const notPlace = (w: string) => isTrade(w) || GENERIC.has(w) || /\d/.test(w) || w.length < 2;

  const hubs = new Set<string>();
  const cand = new Map<string, Candidate>();
  const confirmed = new Map<string, string>();          // page key -> place
  for (const p of pages) {
    const b = base.get(p.url)!;
    const path = pathOf(p.url);
    const parts = path.split('/').filter(Boolean);
    const key = keyOf(p.url);
    if (b === 'other' && parts.length === 1 && AREA_INDEX.test(path)) { hubs.add(key); continue; }
    if (b === 'location') {
      const hit = cities.find(c => { const s = slugify(c); return s.length >= 3 && new RegExp(`(^|-)${s}(-|$)`).test(slugify(path)); });
      const words = (parts[parts.length - 1] || '').split('-').filter(w => w && !TRADE_WORD.test(w));
      if (words.length > 1 && STATE_CODE.test(words[words.length - 1])) words.pop();
      confirmed.set(key, hit ? hit.trim() : titleCase(words.join(' ')));
      continue;
    }
    if ((b !== 'other' && b !== 'service') || p.html === false || !parts.length) continue;
    if (b === 'other' && (NOT_SERVICE.test(path) || parts.length > 2)) continue;
    // "hvac-billings" on a Billings business is its HVAC page: classifyPage already said so.
    if (b === 'service' && mainCity && new RegExp(`(^|-)${slugify(mainCity)}(-|$)`).test(slugify(path))) continue;
    let words = parts[parts.length - 1].split('-').filter(Boolean);
    let state = '';
    if (words.length > 1 && STATE_CODE.test(words[words.length - 1])) state = words.pop()!;
    while (words.length && /^(in|near|around)$/.test(words[0])) words.shift();
    const shape = words.map(w => (TRADE_WORD.test(w) ? w : '*')).join('-').replace(/(\*-?)+/g, '*');
    // A service page keeps its trade words out of the place ("hvac-billings" is for "billings").
    if (b === 'service') words = words.filter(w => !TRADE_WORD.test(w));
    if (!words.length || words.length > 4 || words.some(notPlace)) continue;
    const place = words.join(' ');
    const title = plain(p.title || '');
    const h1 = plain((p.h1 || []).join(' '));
    const rest = (title + h1).replace(new RegExp(` ${place} `, 'g'), ' ').split(' ').filter(Boolean);
    cand.set(key, { url: p.url, key, base: b, place, state, slugShape: shape, title, h1, rawTitle: p.title || '', text: plain(`${p.title || ''} ${(p.h1 || []).join(' ')} ${(p.text || '').slice(0, 20_000)}`), inTitle: title.includes(` ${place} `), inH1: h1.includes(` ${place} `), tradeBeside: rest.some(isTrade) });
  }

  // Who links to whom, and which pages every page links to (the menu and the footer).
  const from = new Map<string, Set<string>>();
  let readable = 0;
  for (const p of pages) {
    if (p.html === false) continue;
    readable++;
    const k = keyOf(p.url);
    for (const l of new Set((p.links || []).map(keyOf))) { if (l === k) continue; if (!from.has(l)) from.set(l, new Set()); from.get(l)!.add(k); }
  }
  const siteWide = (key: string) => readable >= 5 && (from.get(key)?.size || 0) >= readable * 0.6;
  const shapeCount = new Map<string, number>();
  for (const c of cand.values()) if (c.base === 'service') shapeCount.set(c.slugShape, (shapeCount.get(c.slugShape) || 0) + 1);
  // The title and the H1 with the place taken out: "concrete pump hire * call now".
  const shapes = (c: Candidate) => [c.inTitle ? `t:${c.title.replace(` ${c.place} `, ' * ')}` : '', c.inH1 ? `h:${c.h1.replace(` ${c.place} `, ' * ')}` : ''].filter(x => x && x.split(' ').some(isTrade));
  const knownShapes = new Set<string>();
  const confirm = (c: Candidate) => { confirmed.set(c.key, titleCase(c.place)); cand.delete(c.key); if (c.base === 'other') for (const x of shapes(c)) knownShapes.add(x); };

  // The page speaks of the word as a place: "in Luton", "across Luton", "Luton's".
  const placeWords = (c: Candidate) => new RegExp(` (in|across|near|around|throughout|serving|covering) ${c.place} | ${c.place} s `);
  const asPlace = (c: Candidate) => placeWords(c).test(c.text);
  /** The same, in the title or the H1 only: the strongest place a page can say it. */
  const asPlaceUpTop = (c: Candidate) => placeWords(c).test(c.title) || placeWords(c).test(c.h1);
  // Signal: the page's own schema names the place.
  for (const c of [...cand.values()]) {
    const p = pages.find(x => x.url === c.url)!;
    if ((c.inTitle || c.inH1) && (p.places || []).some(x => plain(x).includes(` ${c.place} `))) confirm(c);
  }
  // Signal: a US city and state in the address ("/billings-mt/"), with the city in the title and the H1.
  for (const c of [...cand.values()]) {
    if (!c.state || !c.inTitle || !c.inH1) continue;
    // "in", "or", "me" are words too: then the title must write the state as a state ("Columbus, IN").
    const written = new RegExp(`${c.place.split(' ').join('[\\s.-]+')}\\s*,?\\s+([A-Za-z]{2})\\b`, 'i').exec(c.rawTitle);
    if (!AMBIGUOUS_STATE.has(c.state) || (written && written[1] === c.state.toUpperCase())) confirm(c);
  }
  // Signal: sibling pages built from one template that differ only by the place.
  {
    const groups = new Map<string, Candidate[]>();
    for (const c of cand.values()) {
      if (c.base !== 'other' || !c.inTitle || !c.inH1) continue;
      const t = c.title.replace(` ${c.place} `, ' * '), h = c.h1.replace(` ${c.place} `, ' * ');
      if (!(t + h).split(' ').some(isTrade)) continue;
      // With no link to go by, the page must also speak of the word as a place ("in Leeds", "across Leeds").
      if (!asPlace(c)) continue;
      const k = `${t}|${h}`;
      groups.set(k, [...(groups.get(k) || []), c]);
    }
    for (const g of groups.values()) if (g.length >= 3) g.forEach(confirm);
  }
  // Signal: linked from the areas hub, or from a page already known to be a location page (a county page links its towns).
  const linkedFromArea = (c: Candidate) => [...(from.get(c.key) || [])].some(k => hubs.has(k) || confirmed.has(k));
  for (let again = true; again;) {
    again = false;
    for (const c of [...cand.values()]) {
      if (!c.inTitle || !c.inH1 || !linkedFromArea(c)) continue;
      // A link in the menu or the footer is on every page, the areas page included, so it proves
      // little: such a page must name a trade beside the place AND speak of the word as a place in its title or H1.
      // A link only area pages carry needs one of the two.
      const ok = c.base === 'other'
        ? (siteWide(c.key) ? c.tradeBeside && asPlaceUpTop(c) : c.tradeBeside || asPlace(c))
        : !siteWide(c.key) && (shapeCount.get(c.slugShape) || 0) >= 2;
      if (ok) { confirm(c); again = true; }
    }
    // A page no area page links to still counts when it is built like one that is: the same title
    // or the same H1 as a known location page, with only the place changed.
    if (!again) {
      for (const c of [...cand.values()]) if (c.base === 'other' && c.inTitle && c.inH1 && shapes(c).some(x => knownShapes.has(x))) { confirm(c); again = true; }
    }
  }

  for (const p of pages) {
    const place = confirmed.get(keyOf(p.url));
    const b = base.get(p.url)!;
    out.set(p.url, place !== undefined && (b === 'other' || b === 'service' || b === 'location') ? { kind: 'location', place: place || undefined } : { kind: b });
  }
  return out;
}
