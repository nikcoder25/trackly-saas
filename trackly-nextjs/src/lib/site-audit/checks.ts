/**
 * The site audit's checks: 37 checks in 8 groups. Pure: crawl data in,
 * results out. No network, no database, no clock.
 *
 * Every check ends as pass, warning, error or not measured, with the pages
 * it affects and one plain line on how to fix it. "Not measured" is used
 * when the audit could not know (no key for Core Web Vitals, no saved
 * address to compare with): it never invents a result.
 */
import { AI_CRAWLERS, LIMITS, SITE_AUDIT_PAGE_CAP } from './constants';
import { classifyPage, classifySite, type PageKind, type SiteKind } from './classify';
import { parseRobotsFile, rulesFor, robotsAllow } from './robots';
import { digitsOf, pageKey, type PageFacts } from './html';
import type { CrawlState, ImageInfo } from './crawler';

export type CheckStatus = 'pass' | 'warning' | 'error' | 'not_measured';
export type GroupId = 'crawl' | 'onpage' | 'links' | 'speed' | 'schema' | 'local' | 'images' | 'ai';

export const GROUPS: { id: GroupId; title: string; question: string }[] = [
  { id: 'crawl', title: 'Crawl and indexing', question: 'Can Google and AI bots reach and index the site?' },
  { id: 'onpage', title: 'On-page', question: 'Does each page say clearly what it is about?' },
  { id: 'links', title: 'Links', question: 'Can people and bots move through the site?' },
  { id: 'speed', title: 'Speed and mobile', question: 'Is the site fast and easy to use on a phone?' },
  { id: 'schema', title: 'Schema', question: 'Does the site hand structured facts to Google and AI?' },
  { id: 'local', title: 'Local SEO', question: 'Is the business tied to its city in a clear way?' },
  { id: 'images', title: 'Images', question: 'Are images described and light?' },
  { id: 'ai', title: 'AI readiness', question: 'Can AI engines read, trust and quote the site?' },
];

interface Def { id: string; group: GroupId; label: string; weight: 1 | 2 | 3; why: string; fix: string; done: string }

/** Every check, in the order the page lists them. `weight` is its share of the score (3 = matters most). */
export const CHECKS: Def[] = [
  { id: 'robots_txt', group: 'crawl', weight: 3, label: 'robots.txt found and not blocking key pages', why: 'A wrong line in robots.txt can hide the whole site from Google.', fix: 'Add a robots.txt file at the root of the site and remove any rule that blocks pages people should find.', done: 'Fixed the robots.txt file so search engines can read the site.' },
  { id: 'sitemap', group: 'crawl', weight: 2, label: 'XML sitemap found and listed in robots.txt', why: 'A sitemap tells Google and AI bots about every page, so new pages are found faster.', fix: 'Create an XML sitemap (most site builders have a setting for it) and add a "Sitemap:" line with its address to robots.txt.', done: 'Added the XML sitemap and listed it in robots.txt.' },
  { id: 'noindex', group: 'crawl', weight: 3, label: 'Pages set to noindex by mistake', why: 'A noindex page cannot show in Google at all.', fix: 'Remove the noindex tag from every page that should be found in search.', done: 'Removed the noindex tag from pages that should show in search.' },
  { id: 'canonical', group: 'crawl', weight: 2, label: 'Canonical tags point to the right page', why: 'A canonical tag tells Google which address is the real one. A wrong one sends the credit to another page.', fix: 'Give every page a canonical tag that points to its own address.', done: 'Corrected the canonical tags.' },
  { id: 'redirects', group: 'crawl', weight: 1, label: 'Redirect chains and loops', why: 'Each extra redirect slows the page and loses some ranking strength.', fix: 'Point each old address straight at its final page, in one step.', done: 'Shortened the redirect chains.' },
  { id: 'http_errors', group: 'crawl', weight: 3, label: 'Pages that return 404 or 500', why: 'A dead page loses its visitors and its ranking.', fix: 'Bring the page back, or redirect its address to the closest live page.', done: 'Fixed or redirected the pages that returned an error.' },
  { id: 'https', group: 'crawl', weight: 3, label: 'HTTPS on every page, no mixed content', why: 'Browsers warn visitors away from pages that are not fully secure.', fix: 'Serve every page and every file over https:// and redirect http:// to https://.', done: 'Made every page and file load over HTTPS.' },

  { id: 'title', group: 'onpage', weight: 3, label: 'Title tag: missing, duplicate, too long or too short', why: 'The title is the blue link in Google. It is the strongest on-page signal.', fix: `Give every page its own title of ${LIMITS.titleMin} to ${LIMITS.titleMax} characters that names the service and the city.`, done: 'Rewrote the page titles.' },
  { id: 'meta_description', group: 'onpage', weight: 2, label: 'Meta description: missing or duplicate', why: 'The description is the text under the blue link. A good one gets more clicks.', fix: 'Write a different one or two sentence description for every page.', done: 'Wrote the missing meta descriptions.' },
  { id: 'h1', group: 'onpage', weight: 2, label: 'One H1 per page, and it matches the topic', why: 'The H1 is the headline. It tells readers and Google what the page is about.', fix: 'Give every page exactly one H1 that says the same thing as its title.', done: 'Fixed the main headings (H1).' },
  { id: 'thin', group: 'onpage', weight: 2, label: 'Thin pages with very little text', why: 'A page with little text gives Google and AI nothing to rank or quote.', fix: `Add useful text to these pages (at least ${LIMITS.thinWords} words), or merge them into a fuller page.`, done: 'Added content to the thin pages.' },
  { id: 'duplicate', group: 'onpage', weight: 2, label: 'Duplicate pages', why: 'Two pages with the same text compete with each other and both rank worse.', fix: 'Keep one of the pages and redirect the others to it, or rewrite them so each is different.', done: 'Removed the duplicate pages.' },
  { id: 'service_city', group: 'onpage', weight: 3, label: 'Service plus city in title and H1 on service and location pages', why: 'People search for a service in a place. A page that names both is the one that ranks.', fix: 'Add the city to the title and H1 of each service and location page, for example "Furnace repair in Billings".', done: 'Added the city to the service page titles and headings.' },

  { id: 'broken_internal', group: 'links', weight: 3, label: 'Broken internal links', why: 'A link to a dead page is a dead end for visitors and for Google.', fix: 'Change each broken link to a live page, or remove it.', done: 'Fixed the broken links inside the site.' },
  { id: 'broken_outbound', group: 'links', weight: 1, label: 'Broken outbound links', why: 'Links to pages that no longer exist make the site look out of date.', fix: 'Update or remove the links that go to pages that no longer exist.', done: 'Fixed the broken links to other sites.' },
  { id: 'orphans', group: 'links', weight: 2, label: 'Orphan pages with no link pointing to them', why: 'A page that no other page links to is hard to find and rarely ranks.', fix: 'Link to each of these pages from the menu or from a related page.', done: 'Linked the orphan pages from the rest of the site.' },
  { id: 'depth', group: 'links', weight: 1, label: 'Pages more than 3 clicks from the home page', why: 'Pages buried deep in the site get less attention from Google.', fix: 'Link to these pages from the home page, the menu or a service page.', done: 'Brought deep pages closer to the home page.' },

  { id: 'cwv', group: 'speed', weight: 3, label: 'Core Web Vitals: LCP, INP and CLS', why: 'These are Google\'s three speed measures. Slow pages lose visitors and rank lower.', fix: 'Make the largest image or block load first, cut heavy scripts, and reserve space for images so the page does not jump.', done: 'Improved the Core Web Vitals.' },
  { id: 'viewport', group: 'speed', weight: 3, label: 'Mobile friendly layout', why: 'Most local searches are on a phone. A page without a mobile layout is hard to use there.', fix: 'Add a viewport meta tag to every page (a responsive theme does this).', done: 'Made every page fit a phone screen.' },
  { id: 'image_weight', group: 'speed', weight: 1, label: 'Image weight and next-gen formats', why: 'Heavy images are the most common reason a page loads slowly.', fix: 'Save photos as WebP or AVIF and keep each one under 100 KB where possible.', done: 'Converted heavy images to lighter formats.' },
  { id: 'render_blocking', group: 'speed', weight: 1, label: 'Render-blocking scripts and styles', why: 'Files that load before the page shows keep visitors looking at a blank screen.', fix: 'Load scripts with "defer" or "async" and combine style files.', done: 'Deferred the scripts that held up page loading.' },

  { id: 'localbusiness_schema', group: 'schema', weight: 3, label: 'LocalBusiness schema with name, address, phone and hours', why: 'This code hands Google and AI the business facts in a form they trust.', fix: 'Add LocalBusiness schema to the home page with the name, address, phone and opening hours.', done: 'Added LocalBusiness schema with the business details.' },
  { id: 'service_schema', group: 'schema', weight: 2, label: 'Service schema on service and location pages', why: 'Service schema tells search engines exactly what the business offers.', fix: 'Add Service schema to each service and location page.', done: 'Added Service schema to the service and location pages.' },
  { id: 'faq_schema', group: 'schema', weight: 1, label: 'FAQ schema on question content', why: 'AI engines lift answers straight from marked-up questions.', fix: 'Add FAQPage schema to the pages that answer questions.', done: 'Added FAQ schema to the question content.' },
  { id: 'review_schema', group: 'schema', weight: 1, label: 'Review and rating markup', why: 'Rating markup shows that real customers vouch for the business.', fix: 'Add AggregateRating or Review schema where real customer reviews are shown.', done: 'Added review and rating markup.' },
  { id: 'schema_errors', group: 'schema', weight: 2, label: 'Schema errors', why: 'Schema with an error is ignored, as if it were not there.', fix: 'Fix the schema code on these pages and test it with Google\'s Rich Results Test.', done: 'Fixed the schema errors.' },

  { id: 'nap_match', group: 'local', weight: 3, label: 'Name, address and phone on the site match the listings', why: 'Google trusts a business more when its name, address and phone are the same everywhere.', fix: 'Show the exact saved name, address and phone on the site, in text, in the footer or on the contact page.', done: 'Matched the name, address and phone on the site to the listings.' },
  { id: 'city_pages', group: 'local', weight: 2, label: 'A page for each city served', why: 'A page about a city is what ranks when someone there searches.', fix: 'Add one page for each city served, with real details about work done there.', done: 'Added pages for the cities served.' },
  { id: 'gbp_map', group: 'local', weight: 2, label: 'Google Business Profile link and map embed', why: 'Linking the site and the Google profile tells Google they are the same business.', fix: 'Add a link to the Google Business Profile and embed its map on the contact page.', done: 'Added the Google Business Profile link and map.' },
  { id: 'click_to_call', group: 'local', weight: 2, label: 'Click-to-call phone number', why: 'On a phone, a number people can tap turns into a call.', fix: 'Make the phone number a tap-to-call link (tel:) in the header of every page.', done: 'Made the phone number tap-to-call.' },

  { id: 'alt_text', group: 'images', weight: 1, label: 'Alt text missing', why: 'Alt text tells Google and screen readers what an image shows.', fix: 'Add a short description to each image that has none.', done: 'Added the missing image descriptions.' },
  { id: 'oversized_images', group: 'images', weight: 2, label: 'Oversized image files', why: 'One huge image can slow a whole page.', fix: 'Resize and compress these images to under 300 KB.', done: 'Compressed the oversized images.' },

  { id: 'ai_crawlers', group: 'ai', weight: 3, label: 'AI crawlers allowed in robots.txt (GPTBot, ClaudeBot, PerplexityBot, Google-Extended)', why: 'An AI engine that is blocked cannot read the site, so it cannot name the business.', fix: 'Remove the robots.txt rules that block these AI crawlers.', done: 'Allowed AI crawlers in robots.txt.' },
  { id: 'llms_txt', group: 'ai', weight: 1, label: 'llms.txt present', why: 'llms.txt is a short guide that points AI engines to the most useful pages.', fix: 'Add an llms.txt file at the root of the site that lists the main pages.', done: 'Added an llms.txt file.' },
  { id: 'direct_answers', group: 'ai', weight: 2, label: 'Direct answers near the top of key pages', why: 'AI engines quote the first clear answer they find on a page.', fix: 'Start each key page with two or three plain sentences that say what the business does and where.', done: 'Added direct answers at the top of the key pages.' },
  { id: 'plain_facts', group: 'ai', weight: 2, label: 'Business facts stated in plain text, not only in images', why: 'AI cannot read a phone number or an address that is only inside a picture.', fix: 'Write the business name and phone number as text on the home page.', done: 'Wrote the business facts as text on the site.' },
  { id: 'trust', group: 'ai', weight: 2, label: 'Author, reviews and trust signals', why: 'AI engines prefer businesses that show who they are and that customers trust them.', fix: 'Add an About page, a contact page, customer reviews, and licence or insurance details.', done: 'Added trust signals to the site.' },
];

export interface AffectedPage { url: string; note?: string }
export interface CheckResult {
  id: string;
  group: GroupId;
  label: string;
  weight: number;
  status: CheckStatus;
  /** What the audit found, in one plain line. */
  summary: string;
  why: string;
  fix: string;
  pages: AffectedPage[];
}

/** What the audit knows about the business, for the local checks. */
export interface AuditContext {
  name: string;
  /** Main city, '' when not saved. */
  city: string;
  /** Other cities served. */
  areas: string[];
  /** Saved name, address and phone (from the latest Listings check), or null. */
  nap: { name: string; phone: string; street: string; postcode: string } | null;
}

export interface CwvResult { lcpMs: number | null; inpMs: number | null; cls: number | null; source: 'field' | 'lab' }

export interface SiteData {
  ctx: AuditContext;
  state: CrawlState;
  pages: PageFacts[];
  /** Outbound link statuses, or null when they were not checked. */
  outbound: Record<string, number> | null;
  images: Record<string, ImageInfo> | null;
  /** Core Web Vitals of the home page, or null when no key is set or the measure failed. */
  cwv: CwvResult | null;
  cwvNote?: string;
}

/** Core Web Vitals without a PageSpeed key: the plain reason shown on the row. */
export const CWV_NOT_SET_UP = 'Not measured: the speed check is not set up. It needs a Google PageSpeed key (PAGESPEED_API_KEY) on the server.';
/** A check with no result at all still says why. */
const NO_REASON = 'Not measured: this check could not be run in this audit.';

export { notMeasuredReason } from './reason';
export { classifyPage, classifySite, type PageKind } from './classify';

const MAX_PAGES_PER_CHECK = 500;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const pathOf = (url: string) => { try { const u = new URL(url); return u.pathname + u.search; } catch { return url; } };
const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const STOP = new Set(['the', 'and', 'for', 'with', 'your', 'our', 'you', 'from', 'that', 'this', 'are', 'home', 'page', 'llc', 'inc', 'company', 'services', 'service', 'best', 'top']);
const wordsOf = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w)));
const fmtBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);
const fileOf = (url: string) => { try { return decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || url); } catch { return url; } };

/** A service page (kept for callers that only have an address). The checks use classifySite. */
export function isServicePage(url: string, home: string): boolean {
  return classifyPage({ url }, home) === 'service';
}

/** The class of every page read, by address. Stored with the audit and shown on the page row. */
export function pageKinds(d: Pick<SiteData, 'pages' | 'state' | 'ctx'>): Map<string, PageKind> {
  return new Map([...siteKinds(d)].map(([url, k]) => [url, k.kind]));
}

/** Class and place of every page, from the whole site (see classifySite). */
function siteKinds(d: Pick<SiteData, 'pages' | 'state' | 'ctx'>): Map<string, SiteKind> {
  const cities = [d.ctx.city, ...d.ctx.areas].map(c => c.trim()).filter(Boolean);
  return classifySite(d.pages, d.state.home, cities, d.ctx.city.trim());
}

const worst = (levels: CheckStatus[]): CheckStatus => (levels.includes('error') ? 'error' : levels.includes('warning') ? 'warning' : 'pass');

/** Run every check. The result keeps the order of CHECKS. */
export function runChecks(d: SiteData): CheckResult[] {
  const { state, ctx } = d;
  const home = state.home;
  const homeKey = pageKey(home);
  const live = d.pages.filter(p => p.status === 200 && p.html);
  const indexable = live.filter(p => !p.noindex);
  const homePage = live.find(p => pageKey(p.url) === homeKey) || null;
  const byKey = new Map(d.pages.map(p => [pageKey(p.url), p]));
  const complete = !state.stop;
  const robots = parseRobotsFile(state.robotsText);
  const resolve = (url: string): string => state.redirects[url]?.to || url;
  const out = new Map<string, Omit<CheckResult, 'id' | 'group' | 'label' | 'weight' | 'why' | 'fix'>>();
  const set = (id: string, status: CheckStatus, summary: string, pages: AffectedPage[] = []) => {
    out.set(id, { status, summary, pages: pages.slice(0, MAX_PAGES_PER_CHECK) });
  };

  /* ── Crawl and indexing ── */
  {
    const google = rulesFor(robots, 'Googlebot');
    if (state.robotsStatus === 200) {
      if (!robotsAllow(google, '/')) set('robots_txt', 'error', 'robots.txt blocks the whole site for Google.');
      else if (state.robotsBlocked.length) set('robots_txt', 'warning', `robots.txt is there, but it blocks ${plural(state.robotsBlocked.length, 'page')} the site links to or lists in its sitemap.`, state.robotsBlocked.map(url => ({ url, note: 'Blocked by robots.txt' })));
      else set('robots_txt', 'pass', 'robots.txt is there and blocks no page the site links to.');
    } else if (state.robotsStatus === 404 || state.robotsStatus === 410) set('robots_txt', 'warning', 'The site has no robots.txt file.');
    else set('robots_txt', 'warning', `robots.txt could not be read${state.robotsStatus ? ` (HTTP ${state.robotsStatus})` : ''}.`);
  }
  if (!state.sitemap.found) set('sitemap', 'error', 'No XML sitemap was found.');
  else if (!state.sitemap.listedInRobots) set('sitemap', 'warning', `A sitemap with ${plural(state.sitemap.count, 'page')} was found, but robots.txt does not list it.`);
  else set('sitemap', 'pass', `The sitemap lists ${plural(state.sitemap.count, 'page')} and robots.txt points to it.`);
  {
    const hit = live.filter(p => p.noindex);
    const serious = hit.some(p => p.inSitemap || pageKey(p.url) === homeKey);
    if (!hit.length) set('noindex', 'pass', 'No page is set to noindex.');
    else set('noindex', serious ? 'error' : 'warning', `${plural(hit.length, 'page')} ${hit.length === 1 ? 'is' : 'are'} set to noindex${serious ? ', including pages in the sitemap' : ''}. Check that each one is meant to be hidden.`,
      hit.map(p => ({ url: p.url, note: pageKey(p.url) === homeKey ? 'The home page' : p.inSitemap ? 'Listed in the sitemap' : 'Not in the sitemap' })));
  }
  {
    const pages: AffectedPage[] = [];
    let wrong = false;
    for (const p of indexable) {
      if (!p.canonical) { pages.push({ url: p.url, note: 'No canonical tag' }); continue; }
      const ck = pageKey(p.canonical);
      if (ck === pageKey(p.url)) continue;
      let note: string;
      try {
        const sameSite = new URL(p.canonical).host.replace(/^www\./, '') === state.host;
        const target = byKey.get(pageKey(resolve(p.canonical)));
        if (!sameSite) note = 'Points to another site';
        else if (target && target.status !== 200) note = `Points to a page that does not load (HTTP ${target.status})`;
        else if (ck === homeKey) note = 'Points to the home page';
        else note = `Points to ${pathOf(p.canonical)}`;
      } catch { note = 'Canonical address cannot be read'; }
      wrong = true;
      pages.push({ url: p.url, note });
    }
    if (!pages.length) set('canonical', 'pass', 'Every page has a canonical tag that points to itself.');
    else set('canonical', wrong ? 'error' : 'warning', wrong ? `${plural(pages.filter(x => x.note !== 'No canonical tag').length, 'page')} point${pages.filter(x => x.note !== 'No canonical tag').length === 1 ? 's' : ''} to a different address with the canonical tag.` : `${plural(pages.length, 'page')} ${pages.length === 1 ? 'has' : 'have'} no canonical tag.`, pages);
  }
  {
    const pages: AffectedPage[] = [];
    let loop = false;
    for (const [from, r] of Object.entries(state.redirects)) {
      if (r.loop) { loop = true; pages.push({ url: from, note: 'Redirect loop' }); }
      else if (r.chain.length >= 3) pages.push({ url: from, note: `${r.chain.length - 1} redirects to reach ${pathOf(r.chain[r.chain.length - 1])}` });
    }
    if (!pages.length) set('redirects', 'pass', 'No redirect chains or loops.');
    else set('redirects', loop ? 'error' : 'warning', `${plural(pages.length, 'address', 'addresses')} ${loop ? 'loop or ' : ''}go through more than one redirect.`, pages);
  }
  {
    const dead = d.pages.filter(p => p.status >= 400 && ![401, 403, 429].includes(p.status));
    const silent = d.pages.filter(p => p.status === 0);
    const soft = live.filter(p => p.soft404);
    const pages = [...dead.map(p => ({ url: p.url, note: `HTTP ${p.status}` })), ...soft.map(p => ({ url: p.url, note: 'Says "page not found" but answers as a normal page (soft 404)' })), ...silent.map(p => ({ url: p.url, note: p.error === 'timeout' ? 'Did not answer in time' : 'Did not load' }))];
    if (!pages.length) set('http_errors', 'pass', 'Every page the site links to loads.');
    else set('http_errors', dead.length ? 'error' : 'warning', !dead.length && soft.length && !silent.length ? `${plural(soft.length, 'page')} ${soft.length === 1 ? 'says' : 'say'} "page not found" but ${soft.length === 1 ? 'answers' : 'answer'} as a normal page.` : dead.length ? `${plural(dead.length, 'page')} the site links to ${dead.length === 1 ? 'returns' : 'return'} an error.` : `${plural(silent.length, 'page')} did not load during the audit.`, pages);
  }
  {
    const insecure = !state.origin.startsWith('https://');
    const mixed = live.filter(p => p.mixed.length);
    const httpPages = live.filter(p => !insecure && p.url.startsWith('http://'));
    const pages = [...httpPages.map(p => ({ url: p.url, note: 'Loads over http://' })), ...mixed.map(p => ({ url: p.url, note: `Loads ${plural(p.mixed.length, 'file')} over http://, for example ${fileOf(p.mixed[0])}` }))];
    if (insecure) set('https', 'error', 'The site does not use HTTPS.');
    else if (state.httpToHttps === false) set('https', 'error', 'The http:// address of the site does not redirect to https://.', pages);
    else if (pages.length) set('https', 'error', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'is' : 'are'} not fully secure.`, pages);
    else set('https', 'pass', 'Every page loads over HTTPS with no insecure files.');
  }

  /* ── On-page ── */
  const dupNotes = (list: PageFacts[], pick: (p: PageFacts) => string, what: string): Map<string, string> => {
    const groups = new Map<string, PageFacts[]>();
    for (const p of list) { const k = pick(p).trim().toLowerCase(); if (k) groups.set(k, [...(groups.get(k) || []), p]); }
    const notes = new Map<string, string>();
    for (const g of groups.values()) if (g.length > 1) for (const p of g) { const other = g.find(x => x !== p)!; notes.set(p.url, `Same ${what} as ${pathOf(other.url)}`); }
    return notes;
  };
  {
    const dups = dupNotes(indexable, p => p.title, 'title');
    const pages: AffectedPage[] = [];
    let missing = 0;
    for (const p of indexable) {
      const len = p.title.length;
      if (!len) { missing++; pages.push({ url: p.url, note: 'No title' }); }
      else if (dups.has(p.url)) pages.push({ url: p.url, note: dups.get(p.url) });
      else if (len > LIMITS.titleMax) pages.push({ url: p.url, note: `Too long (${len} characters)` });
      else if (len < LIMITS.titleMin) pages.push({ url: p.url, note: `Too short (${len} characters)` });
    }
    if (!pages.length) set('title', 'pass', `Every page has its own title of ${LIMITS.titleMin} to ${LIMITS.titleMax} characters.`);
    else set('title', missing ? 'error' : 'warning', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'has' : 'have'} a title that is missing, repeated, too long or too short.`, pages);
  }
  {
    const dups = dupNotes(indexable, p => p.description, 'description');
    const pages: AffectedPage[] = [];
    for (const p of indexable) {
      if (!p.description) pages.push({ url: p.url, note: 'No meta description' });
      else if (dups.has(p.url)) pages.push({ url: p.url, note: dups.get(p.url) });
    }
    const homeMissing = !!homePage && !homePage.description;
    if (!pages.length) set('meta_description', 'pass', 'Every page has its own meta description.');
    else set('meta_description', homeMissing ? 'error' : 'warning', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'has' : 'have'} a meta description that is missing or repeated.`, pages);
  }
  {
    const pages: AffectedPage[] = [];
    let none = 0;
    for (const p of indexable) {
      if (!p.h1.length) { none++; pages.push({ url: p.url, note: 'No H1 heading' }); continue; }
      if (p.h1.length > 1) { pages.push({ url: p.url, note: `${p.h1.length} H1 headings` }); continue; }
      const t = wordsOf(p.title);
      const h = wordsOf(p.h1[0]);
      if (t.size && h.size && ![...h].some(w => t.has(w))) pages.push({ url: p.url, note: 'H1 and title are about different things' });
    }
    if (!pages.length) set('h1', 'pass', 'Every page has one H1 that matches its title.');
    else set('h1', none && homePage && !homePage.h1.length ? 'error' : 'warning', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'has' : 'have'} no H1, more than one, or one that does not match the title.`, pages);
  }
  {
    const pages = indexable.filter(p => p.words < LIMITS.thinWords).map(p => ({ url: p.url, note: `${plural(p.words, 'word')}` }));
    if (!pages.length) set('thin', 'pass', `Every page has at least ${LIMITS.thinWords} words.`);
    else set('thin', 'warning', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'has' : 'have'} fewer than ${LIMITS.thinWords} words.`, pages);
  }
  {
    // Pages that name another page as canonical have already said which one is real.
    const own = indexable.filter(p => p.textHash && (!p.canonical || pageKey(p.canonical) === pageKey(p.url)));
    const dups = dupNotes(own, p => p.textHash, 'text');
    const pages = own.filter(p => dups.has(p.url)).map(p => ({ url: p.url, note: dups.get(p.url) }));
    if (!pages.length) set('duplicate', 'pass', 'No two pages have the same text.');
    else set('duplicate', 'warning', `${plural(pages.length, 'page')} share the same text with another page.`, pages);
  }
  const cities = [...new Set([ctx.city, ...ctx.areas].map(c => c.trim()).filter(Boolean))];
  // The class comes from the whole site: a town page is known by the pages that link to it and by
  // its siblings, so it does not need its town to be saved in Settings.
  const kinds = siteKinds(d);
  const kindOf = (p: PageFacts) => kinds.get(p.url)?.kind ?? 'other';
  const placeOf = (p: PageFacts) => kinds.get(p.url)?.place || '';
  // Real service pages, and the pages for one city. Blog posts, legal pages and the rest are left out.
  const servicePages = indexable.filter(p => kindOf(p) === 'service');
  const locationPages = indexable.filter(p => kindOf(p) === 'location');
  const moneyPages = [...servicePages, ...locationPages];
  {
    // The places the site's own location pages are for count as cities, beside the saved ones.
    const known = [...new Set([...cities, ...locationPages.map(placeOf).filter(Boolean)].map(c => c.toLowerCase()))];
    if (!known.length) set('service_city', 'not_measured', 'Not measured: no city is saved for this business and the site has no location pages. Add the city in Settings.');
    else if (!moneyPages.length) set('service_city', 'not_measured', 'Not measured: the audit found no service or location pages on this site.');
    else if (!cities.length && !locationPages.length) set('service_city', 'not_measured', 'Not measured: no city is saved for this business. Add the city in Settings.');
    else {
      const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
      const has = (s: string) => known.some(c => flat(s).includes(flat(c)));
      const pages: AffectedPage[] = [];
      // With no saved city a service page cannot be judged (we do not know the city it should name).
      // A location page can: it must name its own place.
      const judged = cities.length ? moneyPages : locationPages;
      for (const p of judged) {
        const inTitle = has(p.title);
        const inH1 = p.h1.some(has);
        if (!inTitle || !inH1) pages.push({ url: p.url, note: !inTitle && !inH1 ? 'No city in the title or the H1' : !inTitle ? 'No city in the title' : 'No city in the H1' });
      }
      const what = cities.length ? `${plural(servicePages.length, 'service page')} and ${plural(locationPages.length, 'location page')}` : plural(locationPages.length, 'location page');
      const left = !cities.length && servicePages.length ? ` The ${plural(servicePages.length, 'service page')} ${servicePages.length === 1 ? 'was' : 'were'} not judged: no city is saved for this business. Add the city in Settings.` : '';
      if (!pages.length) set('service_city', 'pass', `All ${what} name a city in the title and the H1.${left}`);
      else set('service_city', pages.length > judged.length / 2 ? 'error' : 'warning', `${pages.length} of ${judged.length} pages (${what}) ${pages.length === 1 ? 'does' : 'do'} not name a city in the title and the H1. Blog posts are not counted.${left}`, pages);
    }
  }

  /* ── Links ── */
  const inlinks = new Map<string, number>();
  {
    const pages: AffectedPage[] = [];
    for (const p of live) {
      const dead: string[] = [];
      const self = pageKey(p.url);
      const counted = new Set<string>();
      for (const link of p.links) {
        const k = pageKey(resolve(link));
        if (k !== self && !counted.has(k)) { counted.add(k); inlinks.set(k, (inlinks.get(k) || 0) + 1); }
        const target = byKey.get(k);
        if (target && target.status >= 400 && ![401, 403, 429].includes(target.status)) dead.push(`${pathOf(link)} (${target.status})`);
        else if (target && target.status === 200 && target.soft404) dead.push(`${pathOf(link)} (says "not found")`);
        else if (state.redirects[link]?.loop) dead.push(`${pathOf(link)} (redirect loop)`);
      }
      if (dead.length) pages.push({ url: p.url, note: `Links to ${dead.slice(0, 3).join(', ')}${dead.length > 3 ? ` and ${dead.length - 3} more` : ''}` });
    }
    // Every link the audit read was opened. On a partial audit the links to pages it did not reach were not.
    const opened = d.pages.length;
    if (!pages.length) set('broken_internal', 'pass', complete
      ? `No page links to a dead page on this site. All ${plural(opened, 'page')} the site links to ${opened === 1 ? 'was' : 'were'} opened.`
      : `No dead link among the ${plural(opened, 'page')} the audit opened. Links to pages it did not reach were not tested.`);
    else set('broken_internal', 'error', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'links' : 'link'} to a page on this site that does not load.`, pages);
  }
  {
    if (!d.outbound) set('broken_outbound', 'not_measured', 'Not measured: the links to other sites were not checked in this audit.');
    else {
      const broken = (u: string) => { const s = d.outbound![u]; return s === 404 || s === 410 || s === -1; };
      const pages: AffectedPage[] = [];
      for (const p of live) {
        const bad = p.outLinks.filter(broken);
        if (bad.length) pages.push({ url: p.url, note: `Links to ${bad.slice(0, 2).join(', ')}${bad.length > 2 ? ` and ${bad.length - 2} more` : ''}` });
      }
      const checked = Object.keys(d.outbound).length;
      if (!pages.length) set('broken_outbound', 'pass', checked ? `None of the ${plural(checked, 'outbound link')} checked is broken.` : 'The site has no outbound links to check.');
      else set('broken_outbound', 'warning', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'links' : 'link'} to a page on another site that no longer exists.`, pages);
    }
  }
  {
    if (!state.sitemap.found) set('orphans', 'not_measured', 'Not measured: without a sitemap the audit cannot know about pages nothing links to.');
    else if (!complete) set('orphans', 'not_measured', /more than [\d,]+ pages/.test(state.stop || '')
      ? `Not measured: the site has more pages than the audit reads (${SITE_AUDIT_PAGE_CAP.toLocaleString('en-US')}). A page that looks unlinked may be linked from a page that was not read.`
      : 'Not measured: the audit stopped before it read every page. A page that looks unlinked may be linked from a page that was not read.');
    else {
      const pages = live.filter(p => p.inSitemap && pageKey(p.url) !== homeKey && !inlinks.get(pageKey(p.url))).map(p => ({ url: p.url, note: 'In the sitemap, but no page links to it' }));
      if (!pages.length) set('orphans', 'pass', 'Every page in the sitemap is linked from another page.');
      else set('orphans', 'warning', `${plural(pages.length, 'page')} in the sitemap ${pages.length === 1 ? 'is' : 'are'} not linked from any other page.`, pages);
    }
  }
  {
    const pages = live.filter(p => p.depth != null && p.depth > LIMITS.depthMax).map(p => ({ url: p.url, note: `${p.depth} clicks from the home page` }));
    if (!pages.length) set('depth', 'pass', `Every page is within ${LIMITS.depthMax} clicks of the home page.`);
    else set('depth', 'warning', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'is' : 'are'} more than ${LIMITS.depthMax} clicks from the home page.`, pages);
  }

  /* ── Speed and mobile ── */
  {
    const c = d.cwv;
    if (!c || (c.lcpMs == null && c.inpMs == null && c.cls == null)) set('cwv', 'not_measured', d.cwvNote || CWV_NOT_SET_UP);
    else {
      const levels: CheckStatus[] = [];
      const parts: string[] = [];
      const grade = (v: number | null, good: number, poor: number, text: (v: number) => string, name: string) => {
        if (v == null) { parts.push(`${name} not measured`); return; }
        levels.push(v <= good ? 'pass' : v <= poor ? 'warning' : 'error');
        parts.push(`${name} ${text(v)}`);
      };
      grade(c.lcpMs, 2500, 4000, v => `${(v / 1000).toFixed(1)} s`, 'LCP');
      grade(c.inpMs, 200, 500, v => `${Math.round(v)} ms`, 'INP');
      grade(c.cls, 0.1, 0.25, v => v.toFixed(2), 'CLS');
      set('cwv', worst(levels), `Home page on a phone: ${parts.join(', ')} (${c.source === 'field' ? 'real visitors, last 28 days' : 'lab test'}).`, worst(levels) === 'pass' ? [] : [{ url: home }]);
    }
  }
  {
    const pages = live.filter(p => !p.viewport).map(p => ({ url: p.url, note: 'No viewport tag' }));
    if (!pages.length) set('viewport', 'pass', 'Every page is set up to fit a phone screen.');
    else set('viewport', 'error', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'is' : 'are'} not set up to fit a phone screen.`, pages);
  }
  const imageInfo = d.images;
  const measured = imageInfo ? Object.keys(imageInfo).length : 0;
  // Images are on the pages, but no size came back. Say which of the two reasons it was.
  const imageAddresses = live.reduce((n, p) => n + p.imgSrcs.length, 0);
  const imagesWhy = imageAddresses
    ? 'Not measured: the server that holds the image files did not tell our checker their size. This often means the image host or its firewall does not answer bots.'
    : 'Not measured: the pages load their images with a script, so the audit found no image file address to check.';
  {
    if (!imageInfo) set('image_weight', 'not_measured', 'Not measured: image files were not checked in this audit.');
    else if (!measured) set('image_weight', live.some(p => p.imgs) ? 'not_measured' : 'pass', live.some(p => p.imgs) ? imagesWhy : 'The site has no images to check.');
    else {
      const heavy = (u: string) => { const i = imageInfo[u]; return !!i && i.bytes != null && i.bytes > LIMITS.heavyImageBytes && /jpe?g|png|gif|bmp/.test(i.type); };
      const pages: AffectedPage[] = [];
      for (const p of live) {
        const bad = p.imgSrcs.filter(heavy);
        if (bad.length) pages.push({ url: p.url, note: `${plural(bad.length, 'heavy image')} in an old format, for example ${fileOf(bad[0])} (${fmtBytes(imageInfo[bad[0]].bytes!)})` });
      }
      if (!pages.length) set('image_weight', 'pass', `None of the ${plural(measured, 'image')} checked is a heavy JPG or PNG.`);
      else set('image_weight', 'warning', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'loads' : 'load'} JPG or PNG images over 100 KB that would be lighter as WebP or AVIF.`, pages);
    }
  }
  {
    const pages = live.filter(p => p.blockingScripts > LIMITS.blockingScripts || p.stylesheets > LIMITS.stylesheets)
      .map(p => ({ url: p.url, note: `${plural(p.blockingScripts, 'blocking script')}, ${plural(p.stylesheets, 'style file')}` }));
    const maxScripts = live.reduce((n, p) => Math.max(n, p.blockingScripts), 0);
    const maxStyles = live.reduce((n, p) => Math.max(n, p.stylesheets), 0);
    if (!pages.length) set('render_blocking', 'pass', `No page loads a pile of files before it shows. The heaviest page loads ${plural(maxScripts, 'blocking script')} and ${plural(maxStyles, 'style file')}.`);
    else set('render_blocking', 'warning', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'loads' : 'load'} more than ${LIMITS.blockingScripts} blocking scripts or ${LIMITS.stylesheets} style files before showing.`, pages);
  }

  /* ── Schema ── */
  const hasType = (p: PageFacts, re: RegExp) => p.schemaTypes.some(t => re.test(t));
  {
    const withLb = live.filter(p => p.localBusiness);
    const best = (homePage?.localBusiness ? homePage : null) || withLb.sort((a, b) => Object.values(b.localBusiness!).filter(v => v === true).length - Object.values(a.localBusiness!).filter(v => v === true).length)[0];
    if (!best) set('localbusiness_schema', 'error', 'No LocalBusiness schema was found on the site.');
    else {
      const lb = best.localBusiness!;
      const missing = [!lb.name && 'name', !lb.address && 'address', !lb.telephone && 'phone', !lb.hours && 'opening hours'].filter(Boolean) as string[];
      if (!missing.length) set('localbusiness_schema', 'pass', `${lb.type} schema is there with the name, address, phone and hours.`);
      else set('localbusiness_schema', 'warning', `${lb.type} schema is there, but it is missing: ${missing.join(', ')}.`, [{ url: best.url, note: `Missing: ${missing.join(', ')}` }]);
    }
  }
  {
    const offers = (p: PageFacts) => hasType(p, /^(Service|Offer|OfferCatalog)$/);
    if (moneyPages.length) {
      // A location page sells the service in one place, so it is judged like a service page.
      const what = `${plural(servicePages.length, 'service page')} and ${plural(locationPages.length, 'location page')}`;
      const pages = moneyPages.filter(p => !offers(p)).map(p => ({ url: p.url, note: 'No Service schema' }));
      if (!pages.length) set('service_schema', 'pass', `All ${what} have Service schema.`);
      else set('service_schema', 'warning', `${pages.length} of ${moneyPages.length} pages (${what}) ${pages.length === 1 ? 'has' : 'have'} no Service schema.`, pages);
    } else if (live.some(offers)) set('service_schema', 'pass', 'Service schema is on the site.');
    else set('service_schema', 'warning', 'No Service schema was found on the site.');
  }
  {
    const asking = live.filter(p => p.questionHeadings >= 3);
    if (!asking.length) set('faq_schema', 'not_measured', 'Not measured: the audit found no page with question and answer content.');
    else {
      const pages = asking.filter(p => !hasType(p, /^(FAQPage|QAPage)$/)).map(p => ({ url: p.url, note: `${p.questionHeadings} questions, no FAQ schema` }));
      if (!pages.length) set('faq_schema', 'pass', `All ${plural(asking.length, 'page')} with questions have FAQ schema.`);
      else set('faq_schema', 'warning', `${pages.length} of ${plural(asking.length, 'page')} with questions ${pages.length === 1 ? 'has' : 'have'} no FAQ schema.`, pages);
    }
  }
  if (live.some(p => hasType(p, /^(AggregateRating|Review)$/))) set('review_schema', 'pass', 'Review or rating markup is on the site.');
  else set('review_schema', 'warning', 'No review or rating markup was found on the site.');
  {
    const pages = live.filter(p => p.schemaErrors > 0).map(p => ({ url: p.url, note: `${plural(p.schemaErrors, 'schema block')} cannot be read` }));
    if (!pages.length) set('schema_errors', 'pass', live.some(p => p.schemaTypes.length) ? 'All schema on the site can be read.' : 'No schema with errors (the site has no schema yet).');
    else set('schema_errors', 'error', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'has' : 'have'} schema code that cannot be read.`, pages);
  }

  /* ── Local SEO ── */
  const allText = (p: PageFacts) => p.text;
  {
    const nap = ctx.nap;
    if (!nap || (!nap.phone && !nap.street)) set('nap_match', 'not_measured', 'Not measured: no address or phone is saved for this client, so there is nothing to compare the site with. Add them in Settings, or run a Listings check to save them.');
    else {
      const phone = digitsOf(nap.phone);
      const tail = phone.slice(-10);
      const phoneOk = !phone || live.some(p => [...p.tel, ...p.phones].some(x => x.slice(-10) === tail));
      const nameKey = nap.name.toLowerCase().replace(/[,.]|\b(llc|inc|co|corp|ltd)\b/g, '').replace(/\s+/g, ' ').trim();
      const nameOk = !nameKey || live.some(p => allText(p).replace(/[,.]/g, '').includes(nameKey));
      const streetKey = nap.street.toLowerCase().split(/\s+/).slice(0, 2).join(' ');
      const addressOk = !streetKey || live.some(p => allText(p).includes(streetKey) && (!nap.postcode || allText(p).includes(nap.postcode.toLowerCase().slice(0, 5))));
      const missing = [!nameOk && 'the name', !addressOk && 'the address', !phoneOk && 'the phone number'].filter(Boolean) as string[];
      if (!missing.length) set('nap_match', 'pass', 'The saved name, address and phone are all on the site.');
      else set('nap_match', !phoneOk ? 'error' : 'warning', `Not found on the site as saved: ${missing.join(', ')}.`);
    }
  }
  {
    const places = [...new Set(locationPages.map(placeOf).filter(Boolean))];
    const sample = places.slice(0, 3).join(', ') + (places.length > 3 ? ' and more' : '');
    const found = `The site has ${plural(locationPages.length, 'location page')}${sample ? ` (${sample})` : ''}.`;
    if (!cities.length && !locationPages.length) set('city_pages', 'not_measured', 'Not measured: no city is saved for this business and the site has no location pages. Add the cities served in Settings.');
    else if (!cities.length) set('city_pages', 'pass', `${found} No city is saved for this business, so add the cities served in Settings to check that each one has a page.`);
    else {
      const covered = (city: string, i: number) => {
        const s = slug(city);
        const c = city.toLowerCase();
        return live.some(p => {
          const isHome = pageKey(p.url) === homeKey;
          if (placeOf(p).toLowerCase() === c) return true;
          if (isHome) return i === 0 && ctx.city.trim() !== '' && (p.title.toLowerCase().includes(c) || p.h1.some(h => h.toLowerCase().includes(c)));
          return slug(pathOf(p.url)).includes(s) || p.title.toLowerCase().includes(c) || p.h1.some(h => h.toLowerCase().includes(c));
        });
      };
      const missing = cities.filter((c, i) => !covered(c, i));
      if (!missing.length) set('city_pages', 'pass', `Every saved city has a page: ${cities.join(', ')}. ${found}`);
      else set('city_pages', missing.length === cities.length ? 'error' : 'warning', `No page was found for: ${missing.join(', ')}. ${found}`);
    }
  }
  {
    const link = live.some(p => p.gbpLink);
    const map = live.some(p => p.mapEmbed);
    if (link && map) set('gbp_map', 'pass', 'The site links to Google Maps and embeds a map.');
    else if (link || map) set('gbp_map', 'warning', link ? 'The site links to Google Maps, but no page embeds the map.' : 'A map is embedded, but no page links to the Google Business Profile.');
    else set('gbp_map', 'error', 'No link to the Google Business Profile and no embedded map were found.');
  }
  {
    const without = live.filter(p => !p.tel.length);
    if (!live.length || without.length === live.length) set('click_to_call', 'error', 'No page has a phone number people can tap to call.');
    else if (homePage && !homePage.tel.length) set('click_to_call', 'warning', 'The home page has no phone number people can tap to call.', without.map(p => ({ url: p.url, note: 'No tap-to-call number' })));
    else if (without.length > live.length / 2) set('click_to_call', 'warning', `${plural(without.length, 'page')} have no phone number people can tap to call.`, without.map(p => ({ url: p.url, note: 'No tap-to-call number' })));
    else set('click_to_call', 'pass', 'The phone number is a tap-to-call link.');
  }

  /* ── Images ── */
  {
    const pages = live.filter(p => p.imgsNoAlt > 0).map(p => ({ url: p.url, note: `${p.imgsNoAlt} of ${plural(p.imgs, 'image')} ${p.imgsNoAlt === 1 ? 'has' : 'have'} no alt text` }));
    if (!pages.length) set('alt_text', 'pass', 'Every image has alt text.');
    else set('alt_text', 'warning', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'has' : 'have'} images with no alt text.`, pages);
  }
  {
    if (!imageInfo) set('oversized_images', 'not_measured', 'Not measured: image files were not checked in this audit.');
    else if (!measured) set('oversized_images', live.some(p => p.imgs) ? 'not_measured' : 'pass', live.some(p => p.imgs) ? imagesWhy : 'The site has no images to check.');
    else {
      const big = (u: string) => (imageInfo[u]?.bytes ?? 0) > LIMITS.oversizedImageBytes;
      const pages: AffectedPage[] = [];
      let huge = false;
      for (const p of live) {
        const bad = p.imgSrcs.filter(big).sort((a, b) => imageInfo[b].bytes! - imageInfo[a].bytes!);
        if (!bad.length) continue;
        if (imageInfo[bad[0]].bytes! > LIMITS.hugeImageBytes) huge = true;
        pages.push({ url: p.url, note: `${fileOf(bad[0])} is ${fmtBytes(imageInfo[bad[0]].bytes!)}${bad.length > 1 ? `, and ${bad.length - 1} more` : ''}` });
      }
      if (!pages.length) set('oversized_images', 'pass', `None of the ${plural(measured, 'image')} checked is over 300 KB.`);
      else set('oversized_images', huge ? 'error' : 'warning', `${plural(pages.length, 'page')} ${pages.length === 1 ? 'loads' : 'load'} an image over 300 KB.`, pages);
    }
  }

  /* ── AI readiness ── */
  {
    const blocked = AI_CRAWLERS.filter(bot => !robotsAllow(rulesFor(robots, bot), '/'));
    if (!blocked.length) set('ai_crawlers', 'pass', state.robotsStatus === 200 ? 'robots.txt lets GPTBot, ClaudeBot, PerplexityBot and Google-Extended read the site.' : 'Nothing blocks GPTBot, ClaudeBot, PerplexityBot or Google-Extended.');
    else set('ai_crawlers', 'error', `robots.txt blocks ${blocked.join(', ')}.`);
  }
  if (state.llms === null) set('llms_txt', 'not_measured', 'Not measured: the llms.txt address did not answer.');
  else if (state.llms) set('llms_txt', 'pass', 'The site has an llms.txt file: plain text with a title and links, not a web page.');
  else if (state.llmsNote) set('llms_txt', 'warning', state.llmsNote);
  else set('llms_txt', 'warning', 'The site has no llms.txt file.');
  {
    const key = [homePage, ...moneyPages].filter((p): p is PageFacts => !!p);
    const pages = key.filter(p => p.firstAnswerAt == null || p.firstAnswerAt > LIMITS.directAnswerChars)
      .map(p => ({ url: p.url, note: p.firstAnswerAt == null ? 'No paragraph of 20 words or more' : `The first real paragraph starts ${p.firstAnswerAt.toLocaleString('en-US')} characters after the main heading` }));
    const what = [homePage ? 'the home page' : '', plural(servicePages.length, 'service page'), plural(locationPages.length, 'location page')].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1');
    if (!key.length) set('direct_answers', 'not_measured', 'Not measured: no key page could be read.');
    else if (!pages.length) set('direct_answers', 'pass', `All ${plural(key.length, 'key page')} (${what}) have a clear paragraph soon after the main heading.`);
    else set('direct_answers', pages.some(p => pageKey(p.url) === homeKey) ? 'error' : 'warning', `${pages.length} of ${plural(key.length, 'key page')} (${what}) ${pages.length === 1 ? 'has' : 'have'} no clear paragraph within ${LIMITS.directAnswerChars.toLocaleString('en-US')} characters of the main heading. The site menu is not counted.`, pages);
  }
  {
    if (!homePage) set('plain_facts', 'not_measured', 'Not measured: the home page could not be read.');
    else {
      const name = (ctx.nap?.name || ctx.name).toLowerCase().replace(/[,.]|\b(llc|inc|co|corp|ltd)\b/g, '').replace(/\s+/g, ' ').trim();
      const nameOk = !name || homePage.text.replace(/[,.]/g, '').includes(name);
      const phoneOk = homePage.phones.length > 0;
      const missing = [!nameOk && 'the business name', !phoneOk && 'a phone number'].filter(Boolean) as string[];
      if (!missing.length) set('plain_facts', 'pass', 'The home page states the business name and a phone number as text.');
      else set('plain_facts', missing.length === 2 ? 'error' : 'warning', `The home page does not state ${missing.join(' or ')} as text.`, [{ url: homePage.url, note: `Not in the text: ${missing.join(', ')}` }]);
    }
  }
  {
    const path = (re: RegExp) => live.some(p => re.test(pathOf(p.url).toLowerCase()));
    const said = (re: RegExp) => live.some(p => re.test(p.text));
    const signals: [string, boolean][] = [
      ['an About page', path(/about|our-(story|team|company)|who-we-are|meet-/)],
      ['a contact page', path(/contact/)],
      ['customer reviews', path(/review|testimonial/) || said(/\b(reviews?|testimonials?|rated \d|stars?)\b/)],
      ['licence, insurance or certification details', said(/\b(licen[sc]ed?|insured|bonded|certified|accredited|bbb|warrant(y|ies))\b/)],
    ];
    const missing = signals.filter(s => !s[1]).map(s => s[0]);
    const have = signals.length - missing.length;
    if (!missing.length) set('trust', 'pass', 'The site has an About page, a contact page, reviews and licence details.');
    else set('trust', have === 0 ? 'error' : 'warning', `Not found on the site: ${missing.join(', ')}.`);
  }

  return CHECKS.map(def => {
    const r = out.get(def.id) || { status: 'not_measured' as CheckStatus, summary: NO_REASON, pages: [] };
    return { id: def.id, group: def.group, label: def.label, weight: def.weight, why: def.why, fix: def.fix, ...r };
  });
}
