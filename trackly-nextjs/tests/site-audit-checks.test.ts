/**
 * Every site audit check against fixture HTML. No network: the pages are
 * strings, read by the same extractor the crawler uses.
 *
 * A well-made fixture site passes all 37 checks. Each test then breaks one
 * thing and shows that the matching check (and only the expected status)
 * changes.
 */
import { describe, expect, it } from 'vitest';
import { CHECKS, CWV_NOT_SET_UP, GROUPS, notMeasuredReason, runChecks, isServicePage, type CheckResult, type SiteData } from '@/lib/site-audit/checks';
import { emptyFacts, extractPage, normalizeUrl, crawlable, pageKey, phonesIn, scanSchema, type PageFacts } from '@/lib/site-audit/html';
import { parseRobotsFile, rulesFor, robotsAllow } from '@/lib/site-audit/robots';
import type { CrawlState } from '@/lib/site-audit/crawler';
import { page } from './site-audit/fixture-site';

const O = 'https://platinumhvac.test';
const HOST = 'platinumhvac.test';
const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
const LB = { '@context': 'https://schema.org', '@type': 'HVACBusiness', name: 'Platinum HVAC LLC', telephone: '+1-406-555-0134', address: { '@type': 'PostalAddress', streetAddress: '120 Main Street' }, openingHours: 'Mo-Fr 08:00-17:00' };
const NAV = ['/', '/services/furnace-repair-billings', '/about', '/contact', '/laurel'];

type Pages = Record<string, string>;
const good = (): Pages => ({
  '/': page({
    title: 'Heating and Cooling in Billings MT | Platinum HVAC', description: 'Heating and cooling repair in Billings.', h1: 'Heating and Cooling in Billings', canonical: `${O}/`, links: NAV, seed: 'home',
    head: ld(LB),
    body: `<img src="/img/team.webp" alt="Our team"><iframe src="https://www.google.com/maps/embed?pb=1"></iframe><a href="https://maps.app.goo.gl/abc">Find us on Google</a><p>Rated 5 stars in 212 reviews. Licensed and insured.</p>`,
  }),
  '/services/furnace-repair-billings': page({
    title: 'Furnace Repair in Billings MT | Platinum HVAC', description: 'Furnace repair in Billings, same day.', h1: 'Furnace Repair in Billings', canonical: `${O}/services/furnace-repair-billings`, links: NAV, seed: 'furnace',
    head: ld({ '@context': 'https://schema.org', '@graph': [{ '@type': 'Service', name: 'Furnace repair' }, { '@type': 'FAQPage', mainEntity: [] }, { '@type': 'AggregateRating', ratingValue: 5 }] }),
    body: '<h2>How much does furnace repair cost?</h2><h2>How fast can you come?</h2><h3>Do you repair every brand?</h3>',
  }),
  '/about': page({ title: 'About Platinum HVAC, a Billings Family Company', description: 'About our Billings family company.', h1: 'About Platinum HVAC', canonical: `${O}/about`, links: NAV, seed: 'about' }),
  '/contact': page({ title: 'Contact Platinum HVAC in Billings Montana', description: 'Call or visit us in Billings.', h1: 'Contact Platinum HVAC', canonical: `${O}/contact`, links: NAV, seed: 'contact' }),
  '/laurel': page({ title: 'Heating and Cooling in Laurel MT | Platinum HVAC', description: 'Heating and cooling in Laurel.', h1: 'Heating and Cooling in Laurel', canonical: `${O}/laurel`, links: NAV, seed: 'laurel', head: ld({ '@context': 'https://schema.org', '@type': 'Service', name: 'Heating and cooling', areaServed: 'Laurel' }) }),
});

function state(over: Partial<CrawlState> = {}): CrawlState {
  return {
    origin: O, host: HOST, home: `${O}/`, robotsStatus: 200, robotsText: `User-agent: *\nDisallow: /wp-admin/\nSitemap: ${O}/sitemap.xml\n`,
    sitemap: { found: true, listedInRobots: true, count: 5, sources: [`${O}/sitemap.xml`] }, sitemapKeys: [], linkQueue: [], sitemapQueue: [], seen: [],
    redirects: {}, robotsBlocked: [], fetched: 5, crawlMs: 0, delayMs: 0, blockedRun: 0, failRun: 0, httpToHttps: true, llms: true, stop: null, done: true, ...over,
  };
}

function facts(pages: Pages, tweak: (p: PageFacts, path: string) => void = () => {}): PageFacts[] {
  return Object.entries(pages).map(([path, html]) => {
    const url = `${O}${path}`;
    const f: PageFacts = { ...emptyFacts(url, 200), ...extractPage(html, url, HOST), status: 200, depth: path === '/' ? 0 : 1, inSitemap: true, ms: 120, bytes: html.length, score: 80 };
    tweak(f, path);
    return f;
  });
}

function data(over: Partial<SiteData> & { pages?: PageFacts[] } = {}): SiteData {
  return {
    ctx: { name: 'Platinum HVAC LLC', city: 'Billings', areas: ['Laurel'], nap: { name: 'Platinum HVAC LLC', phone: '(406) 555-0134', street: '120 Main Street', postcode: '59101' } },
    state: state(),
    pages: facts(good()),
    outbound: { 'https://maps.app.goo.gl/abc': 200 },
    images: { [`${O}/img/team.webp`]: { bytes: 48_000, type: 'image/webp' } },
    cwv: { lcpMs: 2100, inpMs: 150, cls: 0.04, source: 'field' },
    ...over,
  };
}

const get = (r: CheckResult[], id: string) => r.find(c => c.id === id)!;
/** Run the checks on the good site with one page replaced or added. */
const withPage = (path: string, html: string, over: Partial<SiteData> = {}) => runChecks(data({ pages: facts({ ...good(), [path]: html }), ...over }));
const paths = (c: CheckResult) => c.pages.map(p => new URL(p.url).pathname);
const svc = (o: Parameters<typeof page>[0]) => page({ title: 'Furnace Repair in Billings MT | Platinum HVAC', description: 'Furnace repair in Billings, same day.', h1: 'Furnace Repair in Billings', canonical: `${O}/services/furnace-repair-billings`, links: NAV, seed: 'furnace', head: ld({ '@context': 'https://schema.org', '@type': 'Service' }), ...o });

describe('site audit checks', () => {
  describe('a "Not measured" row always says why', () => {
    const CAP = 'This site has more than 200 pages. The first 200 were checked.';
    it('orphan pages on a site over the page cap: the reason is the cap, in plain words', () => {
      const c = get(runChecks(data({ state: state({ stop: CAP }) })), 'orphans');
      expect(c.status).toBe('not_measured');
      expect(c.summary).toBe('Not measured: the site has more pages than the audit reads (200). A page that looks unlinked may be linked from a page that was not read.');
      expect(c.pages).toEqual([]);
    });
    it('orphan pages when the audit stopped for another reason, or the site has no sitemap', () => {
      expect(get(runChecks(data({ state: state({ stop: 'The site stopped answering after 12 pages, so the rest could not be read.' }) })), 'orphans').summary)
        .toBe('Not measured: the audit stopped before it read every page. A page that looks unlinked may be linked from a page that was not read.');
      expect(get(runChecks(data({ state: state({ sitemap: { found: false, listedInRobots: false, count: 0, sources: [] } }) })), 'orphans').summary)
        .toBe('Not measured: without a sitemap the audit cannot know about pages nothing links to.');
    });
    it('Core Web Vitals with no key: the speed check is not set up', () => {
      for (const d of [data({ cwv: null, cwvNote: CWV_NOT_SET_UP }), data({ cwv: null })]) {
        expect(get(runChecks(d), 'cwv').summary).toBe('Not measured: the speed check is not set up. It needs a Google PageSpeed key (PAGESPEED_API_KEY) on the server.');
      }
    });
    it('every check that can be left unmeasured carries a reason, in every case tried', () => {
      const bare = { name: 'Platinum HVAC LLC', city: '', areas: [], nap: null };
      const cases: SiteData[] = [
        data({ cwv: null }),
        data({ cwv: null, outbound: null, images: null, state: state({ stop: CAP }) }),
        data({ cwv: null, outbound: null, images: {}, ctx: bare, state: state({ llms: null, sitemap: { found: false, listedInRobots: false, count: 0, sources: [] } }) }),
        data({ cwv: null, ctx: bare, pages: facts({ '/about': good()['/about'] }) }),
        data({ cwv: null, pages: [] }),
      ];
      const seen = new Set<string>();
      for (const d of cases) for (const c of runChecks(d)) {
        if (c.status !== 'not_measured') continue;
        seen.add(c.id);
        expect(c.summary, c.id).toMatch(/^Not measured: \S.{20,}\.$/);
        expect(notMeasuredReason(c.summary).length, c.id).toBeGreaterThan(20);
      }
      for (const id of ['cwv', 'orphans', 'broken_outbound', 'image_weight', 'oversized_images', 'nap_match', 'city_pages', 'service_city', 'llms_txt']) expect([...seen], id).toContain(id);
    });
    it('the reason shown on the row: the summary without "Not measured", never empty', () => {
      expect(notMeasuredReason('Not measured: the site has more pages than the audit reads (200).')).toBe('The site has more pages than the audit reads (200).');
      // Audits stored before this change.
      expect(notMeasuredReason('Not measured. Core Web Vitals need a Google PageSpeed key (PAGESPEED_API_KEY), which is not set.')).toBe('Core Web Vitals need a Google PageSpeed key (PAGESPEED_API_KEY), which is not set.');
      for (const bare of ['Not measured.', 'Not measured', '', null, undefined]) expect(notMeasuredReason(bare)).toBe('This check could not be run in this audit.');
    });
  });

  it('there are 37 checks in 8 groups, each with a plain why and how to fix', () => {
    expect(CHECKS.length).toBe(37);
    expect(GROUPS.map(g => g.title)).toEqual(['Crawl and indexing', 'On-page', 'Links', 'Speed and mobile', 'Schema', 'Local SEO', 'Images', 'AI readiness']);
    expect(GROUPS.map(g => CHECKS.filter(c => c.group === g.id).length)).toEqual([7, 6, 4, 4, 5, 4, 2, 5]);
    expect(new Set(CHECKS.map(c => c.id)).size).toBe(37);
    for (const c of CHECKS) {
      expect(c.why.length, c.id).toBeGreaterThan(20);
      expect(c.fix.length, c.id).toBeGreaterThan(20);
      expect(`${c.label}${c.why}${c.fix}${c.done}`, c.id).not.toMatch(/[\u2014\u2013]/);
    }
  });

  it('a well-made site passes every check', () => {
    const r = runChecks(data());
    expect(r.map(c => `${c.id}:${c.status}`).filter(x => !x.endsWith(':pass'))).toEqual([]);
    expect(r.every(c => c.pages.length === 0)).toBe(true);
    expect(r.map(c => c.id)).toEqual(CHECKS.map(c => c.id));
  });

  describe('Crawl and indexing', () => {
    it('robots.txt: missing is a warning, blocking Google is an error, blocking linked pages is a warning', () => {
      expect(get(runChecks(data({ state: state({ robotsStatus: 404, robotsText: '' }) })), 'robots_txt').status).toBe('warning');
      expect(get(runChecks(data({ state: state({ robotsText: 'User-agent: Googlebot\nDisallow: /\n' }) })), 'robots_txt')).toMatchObject({ status: 'error', summary: 'robots.txt blocks the whole site for Google.' });
      const blocked = get(runChecks(data({ state: state({ robotsBlocked: [`${O}/offers`] }) })), 'robots_txt');
      expect(blocked.status).toBe('warning');
      expect(paths(blocked)).toEqual(['/offers']);
    });
    it('sitemap: none is an error, one that robots.txt does not list is a warning', () => {
      expect(get(runChecks(data({ state: state({ sitemap: { found: false, listedInRobots: false, count: 0, sources: [] } }) })), 'sitemap').status).toBe('error');
      expect(get(runChecks(data({ state: state({ sitemap: { found: true, listedInRobots: false, count: 5, sources: [] } }) })), 'sitemap').status).toBe('warning');
    });
    it('noindex: a page in the sitemap is an error, a page outside it a warning', () => {
      const html = svc({ head: '<meta name="robots" content="noindex, follow">' });
      const c = get(withPage('/services/furnace-repair-billings', html), 'noindex');
      expect(c.status).toBe('error');
      expect(c.pages).toEqual([{ url: `${O}/services/furnace-repair-billings`, note: 'Listed in the sitemap' }]);
      const soft = get(runChecks(data({ pages: facts({ ...good(), '/thanks': page({ title: 'Thank you for contacting Platinum HVAC', description: 'Thanks.', h1: 'Thank you', canonical: `${O}/thanks`, seed: 'ty', head: '<meta name="robots" content="noindex">' }) }, (p, path) => { if (path === '/thanks') p.inSitemap = false; }) })), 'noindex');
      expect(soft.status).toBe('warning');
    });
    it('canonical: missing is a warning, pointing elsewhere is an error', () => {
      const missing = get(withPage('/about', page({ title: 'About Platinum HVAC, a Billings Family Company', description: 'About us in Billings.', h1: 'About Platinum HVAC', canonical: null, links: NAV, seed: 'about' })), 'canonical');
      expect(missing).toMatchObject({ status: 'warning', pages: [{ url: `${O}/about`, note: 'No canonical tag' }] });
      const wrong = get(withPage('/about', page({ title: 'About Platinum HVAC, a Billings Family Company', description: 'About us in Billings.', h1: 'About Platinum HVAC', canonical: `${O}/`, links: NAV, seed: 'about' })), 'canonical');
      expect(wrong).toMatchObject({ status: 'error', pages: [{ url: `${O}/about`, note: 'Points to the home page' }] });
      const other = get(withPage('/about', page({ title: 'About Platinum HVAC, a Billings Family Company', description: 'About us in Billings.', h1: 'About Platinum HVAC', canonical: 'https://other.test/about', links: NAV, seed: 'about' })), 'canonical');
      expect(other.pages[0].note).toBe('Points to another site');
      // http vs https, www and a trailing slash are the same page.
      const same = get(withPage('/about', page({ title: 'About Platinum HVAC, a Billings Family Company', description: 'About us in Billings.', h1: 'About Platinum HVAC', canonical: `http://www.${HOST}/about/`, links: NAV, seed: 'about' })), 'canonical');
      expect(same.status).toBe('pass');
    });
    it('redirects: a chain is a warning, a loop is an error, one hop is fine', () => {
      const chain = { chain: [`${O}/old`, `${O}/older`, `${O}/about`], loop: false, to: `${O}/about`, leaves: null, status: 200 };
      const oneHop = { chain: [`${O}/a`, `${O}/about`], loop: false, to: `${O}/about`, leaves: null, status: 200 };
      expect(get(runChecks(data({ state: state({ redirects: { [`${O}/a`]: oneHop } }) })), 'redirects').status).toBe('pass');
      expect(get(runChecks(data({ state: state({ redirects: { [`${O}/old`]: chain } }) })), 'redirects')).toMatchObject({ status: 'warning', pages: [{ url: `${O}/old`, note: '2 redirects to reach /about' }] });
      expect(get(runChecks(data({ state: state({ redirects: { [`${O}/x`]: { chain: [`${O}/x`, `${O}/y`, `${O}/x`], loop: true, to: null, leaves: null, status: 301 } } }) })), 'redirects').status).toBe('error');
    });
    it('404 and 500 pages are errors; a page that only timed out is a warning; a refusal is neither', () => {
      const dead = get(runChecks(data({ pages: [...facts(good()), emptyFacts(`${O}/gone`, 404), emptyFacts(`${O}/boom`, 500)] })), 'http_errors');
      expect(dead.status).toBe('error');
      expect(dead.pages).toEqual([{ url: `${O}/gone`, note: 'HTTP 404' }, { url: `${O}/boom`, note: 'HTTP 500' }]);
      expect(get(runChecks(data({ pages: [...facts(good()), emptyFacts(`${O}/slow`, 0, { error: 'timeout' })] })), 'http_errors')).toMatchObject({ status: 'warning', pages: [{ note: 'Did not answer in time' }] });
      expect(get(runChecks(data({ pages: [...facts(good()), emptyFacts(`${O}/login`, 403)] })), 'http_errors').status).toBe('pass');
    });
    it('HTTPS: an http site, a missing redirect and mixed content are errors', () => {
      expect(get(runChecks(data({ state: state({ origin: `http://${HOST}` }) })), 'https')).toMatchObject({ status: 'error', summary: 'The site does not use HTTPS.' });
      expect(get(runChecks(data({ state: state({ httpToHttps: false }) })), 'https').status).toBe('error');
      const mixed = get(withPage('/about', page({ title: 'About Platinum HVAC, a Billings Family Company', description: 'About us in Billings.', h1: 'About Platinum HVAC', canonical: `${O}/about`, links: NAV, seed: 'about', body: '<img src="http://cdn.test/old-logo.png" alt="Logo">' })), 'https');
      expect(mixed.status).toBe('error');
      expect(mixed.pages[0].note).toBe('Loads 1 file over http://, for example old-logo.png');
    });
  });

  describe('On-page', () => {
    const about = (o: Parameters<typeof page>[0]) => page({ title: 'About Platinum HVAC, a Billings Family Company', description: 'About our Billings family company.', h1: 'About Platinum HVAC', canonical: `${O}/about`, links: NAV, seed: 'about', ...o });
    it('title: missing is an error; duplicate, too long and too short are warnings', () => {
      expect(get(withPage('/about', about({ title: '' })), 'title')).toMatchObject({ status: 'error', pages: [{ url: `${O}/about`, note: 'No title' }] });
      const dup = get(withPage('/about', about({ title: 'Heating and Cooling in Billings MT | Platinum HVAC' })), 'title');
      expect(dup.status).toBe('warning');
      expect(dup.pages.map(p => p.note).sort()).toEqual(['Same title as /', 'Same title as /about']);
      expect(get(withPage('/about', about({ title: 'About Platinum HVAC, the Billings Family Heating and Cooling Company Since 1998' })), 'title').pages[0].note).toBe('Too long (79 characters)');
      expect(get(withPage('/about', about({ title: 'About us' })), 'title').pages[0].note).toBe('Too short (8 characters)');
    });
    it('meta description: missing or duplicate is a warning; missing on the home page is an error', () => {
      expect(get(withPage('/about', about({ description: null })), 'meta_description')).toMatchObject({ status: 'warning', pages: [{ note: 'No meta description' }] });
      expect(get(withPage('/about', about({ description: 'Call or visit us in Billings.' })), 'meta_description').pages.length).toBe(2);
      const pages = good();
      expect(get(withPage('/', pages['/'].replace(/<meta name="description"[^>]*>/, '')), 'meta_description').status).toBe('error');
    });
    it('H1: none, more than one, or one that does not match the title', () => {
      expect(get(withPage('/about', about({ h1: [] })), 'h1').pages[0].note).toBe('No H1 heading');
      expect(get(withPage('/about', about({ h1: ['About', 'Platinum HVAC'] })), 'h1').pages[0].note).toBe('2 H1 headings');
      expect(get(withPage('/about', about({ h1: 'Welcome friends' })), 'h1')).toMatchObject({ status: 'warning', pages: [{ note: 'H1 and title are about different things' }] });
      const pages = good();
      expect(get(withPage('/', pages['/'].replace(/<h1>.*?<\/h1>/, '')), 'h1').status).toBe('error');
    });
    it('thin pages: fewer than 200 words', () => {
      const c = get(withPage('/about', about({ words: 40 })), 'thin');
      expect(c.status).toBe('warning');
      expect(paths(c)).toEqual(['/about']);
      expect(c.pages[0].note).toMatch(/^\d+ words$/);
    });
    it('duplicate pages: the same text under two addresses, unless one names the other as canonical', () => {
      const copy = good()['/about'];
      const c = get(withPage('/about-us', copy.replace(`${O}/about"`, `${O}/about-us"`)), 'duplicate');
      expect(c.status).toBe('warning');
      expect(paths(c).sort()).toEqual(['/about', '/about-us']);
      expect(get(withPage('/about-us', copy), 'duplicate').status).toBe('pass');
    });
    it('service plus city: a service page with no city in its title and H1', () => {
      const c = get(withPage('/services/furnace-repair-billings', svc({ title: 'Furnace Repair by Certified Technicians | Platinum', h1: 'Furnace Repair' })), 'service_city');
      // 1 of the 2 pages judged (the service page and the Laurel location page): a warning. More than half is an error.
      expect(c).toMatchObject({ status: 'warning', pages: [{ note: 'No city in the title or the H1' }] });
      expect(c.summary).toBe('1 of 2 pages (1 service page and 1 location page) does not name a city in the title and the H1. Blog posts are not counted.');
      expect(get(runChecks(data({ pages: facts({ ...good(), '/services/furnace-repair-billings': svc({ title: 'Furnace Repair by Certified Technicians | Platinum', h1: 'Furnace Repair' }), '/laurel': page({ title: 'Heating and Cooling Near You | Platinum HVAC', h1: 'Heating and Cooling', canonical: `${O}/laurel`, links: NAV, seed: 'laurel' }) }) })), 'service_city').status).toBe('error');
      expect(get(withPage('/services/furnace-repair-billings', svc({ h1: 'Furnace Repair' })), 'service_city').pages[0].note).toBe('No city in the H1');
      // No saved city: the site's own location page is still judged, by its own place. The service page cannot be.
      const noCity = { name: 'X', city: '', areas: [], nap: null };
      expect(get(runChecks(data({ ctx: noCity })), 'service_city')).toMatchObject({ status: 'pass', summary: 'All 1 location page name a city in the title and the H1. The 1 service page was not judged: no city is saved for this business. Add the city in Settings.' });
      const { '/laurel': _gone, ...noLocation } = good();
      expect(get(runChecks(data({ ctx: noCity, pages: facts(noLocation) })), 'service_city')).toMatchObject({ status: 'not_measured', summary: 'Not measured: no city is saved for this business and the site has no location pages. Add the city in Settings.' });
      expect(isServicePage(`${O}/services/furnace-repair-billings`, `${O}/`)).toBe(true);
      expect(isServicePage(`${O}/blog/furnace-repair-tips`, `${O}/`)).toBe(false);
      expect(isServicePage(`${O}/about`, `${O}/`)).toBe(false);
    });
  });

  describe('Links', () => {
    it('broken internal links: the page that holds the link is listed', () => {
      const c = get(runChecks(data({ pages: [...facts({ ...good(), '/about': page({ title: 'About Platinum HVAC, a Billings Family Company', description: 'About our Billings family company.', h1: 'About Platinum HVAC', canonical: `${O}/about`, links: [...NAV, '/old-offer'], seed: 'about' }) }), emptyFacts(`${O}/old-offer`, 404)] })), 'broken_internal');
      expect(c).toMatchObject({ status: 'error', pages: [{ url: `${O}/about`, note: 'Links to /old-offer (404)' }] });
    });
    it('broken outbound links: only 404, 410 and dead domains count', () => {
      const html = good()['/about'].replace('</footer>', '<a href="https://partner.test/gone">Partner</a><a href="https://blocked.test/">Blocked</a></footer>');
      const c = get(withPage('/about', html, { outbound: { 'https://partner.test/gone': 404, 'https://blocked.test/': 403 } }), 'broken_outbound');
      expect(c).toMatchObject({ status: 'warning', pages: [{ url: `${O}/about`, note: 'Links to https://partner.test/gone' }] });
      expect(get(runChecks(data({ outbound: null })), 'broken_outbound').status).toBe('not_measured');
    });
    it('orphan pages: in the sitemap with no link to them; not measured without a sitemap or a full crawl', () => {
      const orphan = page({ title: 'Spring Tune-Up Offer for Billings Homes', description: 'Spring offer.', h1: 'Spring Tune-Up Offer', canonical: `${O}/spring-offer`, seed: 'spring' });
      expect(get(withPage('/spring-offer', orphan), 'orphans')).toMatchObject({ status: 'warning', pages: [{ url: `${O}/spring-offer` }] });
      expect(get(withPage('/spring-offer', orphan, { state: state({ sitemap: { found: false, listedInRobots: false, count: 0, sources: [] } }) }), 'orphans').status).toBe('not_measured');
      expect(get(withPage('/spring-offer', orphan, { state: state({ stop: 'This site has more than 200 pages. The first 200 were checked.' }) }), 'orphans').status).toBe('not_measured');
    });
    it('click depth: more than 3 clicks from the home page', () => {
      const c = get(runChecks(data({ pages: facts(good(), (p, path) => { if (path === '/laurel') p.depth = 5; }) })), 'depth');
      expect(c).toMatchObject({ status: 'warning', pages: [{ url: `${O}/laurel`, note: '5 clicks from the home page' }] });
    });
  });

  describe('Speed and mobile', () => {
    it('Core Web Vitals: not measured without a key, never a made-up value', () => {
      const c = get(runChecks(data({ cwv: null, cwvNote: CWV_NOT_SET_UP })), 'cwv');
      expect(c.status).toBe('not_measured');
      expect(c.summary).toContain('Not measured');
      expect(c.summary).not.toMatch(/\d+(\.\d+)? ?(s|ms)\b/);
    });
    it('Core Web Vitals: graded with Google\'s thresholds', () => {
      expect(get(runChecks(data({ cwv: { lcpMs: 3200, inpMs: 150, cls: 0.04, source: 'field' } })), 'cwv')).toMatchObject({ status: 'warning', summary: 'Home page on a phone: LCP 3.2 s, INP 150 ms, CLS 0.04 (real visitors, last 28 days).' });
      expect(get(runChecks(data({ cwv: { lcpMs: 2000, inpMs: 650, cls: 0.04, source: 'field' } })), 'cwv').status).toBe('error');
      expect(get(runChecks(data({ cwv: { lcpMs: 2000, inpMs: null, cls: 0.3, source: 'lab' } })), 'cwv')).toMatchObject({ status: 'error', summary: 'Home page on a phone: LCP 2.0 s, INP not measured, CLS 0.30 (lab test).' });
    });
    it('mobile layout: a page with no viewport tag', () => {
      const c = get(withPage('/contact', page({ title: 'Contact Platinum HVAC in Billings Montana', description: 'Call or visit us in Billings.', h1: 'Contact Platinum HVAC', canonical: `${O}/contact`, links: NAV, seed: 'contact', noViewport: true })), 'viewport');
      expect(c.status).toBe('error');
      expect(paths(c)).toEqual(['/contact']);
    });
    it('image weight: heavy JPG or PNG files; a light or WebP file is fine', () => {
      const html = good()['/about'].replace('</footer>', '<img src="/img/hero.jpg" alt="Hero"><img src="/img/icon.png" alt="Icon"></footer>');
      const images = { [`${O}/img/team.webp`]: { bytes: 480_000, type: 'image/webp' }, [`${O}/img/hero.jpg`]: { bytes: 240_000, type: 'image/jpeg' }, [`${O}/img/icon.png`]: { bytes: 9_000, type: 'image/png' } };
      const c = get(withPage('/about', html, { images }), 'image_weight');
      expect(c).toMatchObject({ status: 'warning', pages: [{ url: `${O}/about`, note: '1 heavy image in an old format, for example hero.jpg (234 KB)' }] });
      expect(get(runChecks(data({ images: null })), 'image_weight').status).toBe('not_measured');
    });
    it('render-blocking files: more than 5 blocking scripts or 60 style files', () => {
      const three = '<script src="/a.js"></script><script src="/b.js"></script><script src="/c.js"></script><script src="/d.js" defer></script>';
      // What real page builder sites load (3 blocking scripts, about 50 style files) is not a warning: a rule every site fails says nothing.
      const usual = get(withPage('/contact', page({ title: 'Contact Platinum HVAC in Billings Montana', description: 'Call or visit us in Billings.', h1: 'Contact Platinum HVAC', canonical: `${O}/contact`, links: NAV, seed: 'contact', head: three + '<link rel="stylesheet" href="/s.css">'.repeat(51) })), 'render_blocking');
      expect(usual).toMatchObject({ status: 'pass', summary: 'No page loads a pile of files before it shows. The heaviest page loads 3 blocking scripts and 51 style files.' });
      const head = three + '<script src="/e.js"></script><script src="/f.js"></script><script src="/g.js"></script>';
      const c = get(withPage('/contact', page({ title: 'Contact Platinum HVAC in Billings Montana', description: 'Call or visit us in Billings.', h1: 'Contact Platinum HVAC', canonical: `${O}/contact`, links: NAV, seed: 'contact', head })), 'render_blocking');
      expect(c).toMatchObject({ status: 'warning', pages: [{ url: `${O}/contact`, note: '6 blocking scripts, 0 style files' }] });
    });
  });

  describe('Schema', () => {
    const home = (head: string) => good()['/'].replace(ld(LB), head);
    it('LocalBusiness: none is an error, missing fields are a warning', () => {
      expect(get(withPage('/', home('')), 'localbusiness_schema').status).toBe('error');
      const noHours = { ...LB, openingHours: undefined, telephone: undefined };
      expect(get(withPage('/', home(ld(noHours))), 'localbusiness_schema')).toMatchObject({ status: 'warning', summary: 'HVACBusiness schema is there, but it is missing: phone, opening hours.' });
    });
    it('Service schema on service and location pages', () => {
      expect(get(runChecks(data()), 'service_schema')).toMatchObject({ status: 'pass', summary: 'All 1 service page and 1 location page have Service schema.' });
      expect(get(withPage('/services/furnace-repair-billings', svc({ head: '' })), 'service_schema')).toMatchObject({ status: 'warning', summary: '1 of 2 pages (1 service page and 1 location page) has no Service schema.', pages: [{ note: 'No Service schema' }] });
      // A location page is judged too.
      const noCity = get(withPage('/laurel', page({ title: 'Heating and Cooling in Laurel MT | Platinum HVAC', description: 'Heating and cooling in Laurel.', h1: 'Heating and Cooling in Laurel', canonical: `${O}/laurel`, links: NAV, seed: 'laurel' })), 'service_schema');
      expect(noCity).toMatchObject({ status: 'warning', pages: [{ url: `${O}/laurel`, note: 'No Service schema' }] });
    });
    it('FAQ schema on pages with questions; not measured when no page asks questions', () => {
      const qs = '<h2>How much does it cost?</h2><h2>How fast can you come?</h2><h3>Do you repair every brand?</h3>';
      expect(get(withPage('/services/furnace-repair-billings', svc({ body: qs })), 'faq_schema')).toMatchObject({ status: 'warning', pages: [{ note: '3 questions, no FAQ schema' }] });
      expect(get(withPage('/services/furnace-repair-billings', svc({})), 'faq_schema').status).toBe('not_measured');
    });
    it('review markup', () => {
      expect(get(withPage('/services/furnace-repair-billings', svc({})), 'review_schema').status).toBe('warning');
    });
    it('schema errors: a block that cannot be read', () => {
      const c = get(withPage('/contact', page({ title: 'Contact Platinum HVAC in Billings Montana', description: 'Call or visit us in Billings.', h1: 'Contact Platinum HVAC', canonical: `${O}/contact`, links: NAV, seed: 'contact', head: '<script type="application/ld+json">{ "@type": "LocalBusiness", }</script>' })), 'schema_errors');
      expect(c).toMatchObject({ status: 'error', pages: [{ url: `${O}/contact`, note: '1 schema block cannot be read' }] });
      expect(scanSchema(ld({ name: 'no type' })).errors).toBe(1);
      expect(scanSchema(ld([{ '@type': 'Plumber', name: 'P', address: 'x', telephone: '1', openingHoursSpecification: [] }])).localBusiness).toEqual({ type: 'Plumber', name: true, address: true, telephone: true, hours: true });
    });
  });

  describe('Local SEO', () => {
    it('name, address and phone: compared with the saved details', () => {
      const wrongPhone = runChecks(data({ ctx: { name: 'Platinum HVAC LLC', city: 'Billings', areas: ['Laurel'], nap: { name: 'Platinum HVAC LLC', phone: '406-555-0999', street: '120 Main Street', postcode: '59101' } } }));
      expect(get(wrongPhone, 'nap_match')).toMatchObject({ status: 'error', summary: 'Not found on the site as saved: the phone number.' });
      const wrongStreet = runChecks(data({ ctx: { name: 'Platinum HVAC LLC', city: 'Billings', areas: ['Laurel'], nap: { name: 'Platinum HVAC LLC', phone: '+1 (406) 555-0134', street: '77 Grand Avenue', postcode: '59102' } } }));
      expect(get(wrongStreet, 'nap_match')).toMatchObject({ status: 'warning', summary: 'Not found on the site as saved: the address.' });
      expect(get(runChecks(data({ ctx: { name: 'Platinum HVAC LLC', city: 'Billings', areas: [], nap: null } })), 'nap_match').status).toBe('not_measured');
    });
    it('a page for each city served', () => {
      const c = get(runChecks(data({ ctx: { name: 'Platinum HVAC LLC', city: 'Billings', areas: ['Laurel', 'Lockwood', 'Red Lodge'], nap: null } })), 'city_pages');
      expect(c).toMatchObject({ status: 'warning', summary: 'No page was found for: Lockwood, Red Lodge. The site has 1 location page (Laurel).' });
      const noCity = { name: 'X', city: '', areas: [], nap: null };
      expect(get(runChecks(data({ ctx: noCity })), 'city_pages')).toMatchObject({ status: 'pass', summary: 'The site has 1 location page (Laurel). No city is saved for this business, so add the cities served in Settings to check that each one has a page.' });
      const { '/laurel': _gone, ...noLocation } = good();
      expect(get(runChecks(data({ ctx: noCity, pages: facts(noLocation) })), 'city_pages').status).toBe('not_measured');
    });
    it('Google Business Profile link and map embed', () => {
      const pages = good();
      expect(get(withPage('/', pages['/'].replace(/<iframe[^>]*><\/iframe>/, '')), 'gbp_map')).toMatchObject({ status: 'warning', summary: 'The site links to Google Maps, but no page embeds the map.' });
      expect(get(withPage('/', pages['/'].replace(/<iframe[^>]*><\/iframe>/, '').replace(/<a href="https:\/\/maps[^>]*>[^<]*<\/a>/, '')), 'gbp_map').status).toBe('error');
    });
    it('click-to-call: no tel: link on the home page, or anywhere', () => {
      const strip = (h: string) => h.replace('<a href="tel:+14065550134">(406) 555-0134</a>', '(406) 555-0134');
      expect(get(withPage('/', strip(good()['/'])), 'click_to_call').status).toBe('warning');
      const all = Object.fromEntries(Object.entries(good()).map(([k, v]) => [k, strip(v)]));
      expect(get(runChecks(data({ pages: facts(all) })), 'click_to_call').status).toBe('error');
    });
  });

  describe('Images', () => {
    it('alt text missing (an empty alt is a decorative image and is fine)', () => {
      const html = good()['/about'].replace('</footer>', '<img src="/a.webp"><img src="/b.webp" alt=""><img src="/c.webp" alt="Van"></footer>');
      expect(get(withPage('/about', html), 'alt_text')).toMatchObject({ status: 'warning', pages: [{ url: `${O}/about`, note: '1 of 3 images has no alt text' }] });
    });
    it('oversized files: over 300 KB is a warning, over 1 MB an error', () => {
      expect(get(runChecks(data({ images: { [`${O}/img/team.webp`]: { bytes: 420_000, type: 'image/webp' } } })), 'oversized_images')).toMatchObject({ status: 'warning', pages: [{ url: `${O}/`, note: 'team.webp is 410 KB' }] });
      expect(get(runChecks(data({ images: { [`${O}/img/team.webp`]: { bytes: 2_400_000, type: 'image/webp' } } })), 'oversized_images').status).toBe('error');
      expect(get(runChecks(data({ images: {} })), 'oversized_images').status).toBe('not_measured');
    });
  });

  describe('AI readiness', () => {
    it('AI crawlers blocked in robots.txt are named', () => {
      const c = get(runChecks(data({ state: state({ robotsText: 'User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n' }) })), 'ai_crawlers');
      expect(c).toMatchObject({ status: 'error', summary: 'robots.txt blocks GPTBot, ClaudeBot.' });
      expect(get(runChecks(data({ state: state({ robotsStatus: 404, robotsText: '' }) })), 'ai_crawlers').status).toBe('pass');
    });
    it('llms.txt', () => {
      expect(get(runChecks(data({ state: state({ llms: false }) })), 'llms_txt').status).toBe('warning');
      expect(get(runChecks(data({ state: state({ llms: null }) })), 'llms_txt').status).toBe('not_measured');
    });
    it('direct answers near the top of the home and service pages', () => {
      // After the heading: a long strip of short items, and only then the paragraph.
      const strip = Array.from({ length: 120 }, (_, i) => `<div><span>Badge ${i} for trust</span></div>`).join('');
      const c = get(withPage('/services/furnace-repair-billings', svc({ lead: null, words: 12, body: `${strip}<p>${'We repair furnaces in Billings every day of the week for families. '.repeat(3)}</p>` })), 'direct_answers');
      expect(c.status).toBe('warning');
      expect(c.pages).toHaveLength(1);
      expect(c.pages[0].url).toBe(`${O}/services/furnace-repair-billings`);
      expect(c.pages[0].note).toMatch(/^The first real paragraph starts [\d,]+ characters after the main heading$/);
      expect(c.summary).toBe('1 of 3 key pages (the home page, 1 service page and 1 location page) has no clear paragraph within 1,200 characters of the main heading. The site menu is not counted.');
    });
    it('business facts as text: the name and a phone number on the home page', () => {
      const html = good()['/'].replace('<a href="tel:+14065550134">(406) 555-0134</a> Platinum HVAC LLC,', '<a href="tel:+14065550134"><img src="/phone.png" alt="Call"></a>');
      expect(get(withPage('/', html), 'plain_facts')).toMatchObject({ status: 'warning', summary: 'The home page does not state a phone number as text.' });
      expect(get(withPage('/', html.replaceAll('Platinum HVAC', 'We')), 'plain_facts')).toMatchObject({ status: 'error', summary: 'The home page does not state the business name or a phone number as text.' });
    });
    it('trust signals: About, contact, reviews, licence', () => {
      const pages = good();
      delete pages['/about'];
      const c = get(runChecks(data({ pages: facts({ ...pages, '/': pages['/'].replace('Rated 5 stars in 212 reviews. Licensed and insured.', '').replace(/About[^<]*/g, 'x') }) })), 'trust');
      expect(c.status).toBe('warning');
      expect(c.summary).toContain('an About page');
    });
  });

  describe('reading a page', () => {
    it('addresses: fragments and tracking parameters go, files and searches are not pages', () => {
      expect(normalizeUrl('/a?utm_source=x&gclid=1#top', `${O}/`)).toBe(`${O}/a`);
      expect(normalizeUrl('mailto:a@b.c', O)).toBeNull();
      expect(normalizeUrl('tel:123', O)).toBeNull();
      expect(crawlable(`${O}/file.pdf`)).toBe(false);
      expect(crawlable(`${O}/shop?color=red`)).toBe(false);
      expect(crawlable(`${O}/wp-admin/`)).toBe(false);
      expect(crawlable(`${O}/services/`)).toBe(true);
      expect(pageKey(`http://www.${HOST}/about/`)).toBe(pageKey(`${O}/about`));
    });
    it('phones, links, images and schema are read from the HTML', () => {
      expect(phonesIn('Call (406) 555-0134 or +1 406.555.0199 today')).toEqual(['4065550134', '4065550199']);
      const f = extractPage(good()['/'], `${O}/`, HOST);
      expect(f.tel).toEqual(['4065550134']);
      expect(f.links.map(l => new URL(l).pathname)).toEqual(NAV);
      expect(f.outLinks).toEqual(['https://maps.app.goo.gl/abc']);
      expect(f).toMatchObject({ imgs: 1, imgsNoAlt: 0, mapEmbed: true, gbpLink: true, viewport: true, noindex: false, canonical: `${O}/` });
      expect(f.localBusiness).toEqual({ type: 'HVACBusiness', name: true, address: true, telephone: true, hours: true });
      expect(f.firstAnswerAt).not.toBeNull();
    });
    it('robots.txt: a named crawler uses its own group; the longest rule wins', () => {
      const r = parseRobotsFile('User-agent: *\nDisallow: /private\nAllow: /private/open\nCrawl-delay: 2\n\nUser-agent: GPTBot\nDisallow: /\n\nSitemap: https://x.test/sitemap.xml');
      expect(r.sitemaps).toEqual(['https://x.test/sitemap.xml']);
      const all = rulesFor(r, 'LivesovBot');
      expect(all.crawlDelay).toBe(2);
      expect(robotsAllow(all, '/private/x')).toBe(false);
      expect(robotsAllow(all, '/private/open/a')).toBe(true);
      expect(robotsAllow(all, '/')).toBe(true);
      expect(robotsAllow(rulesFor(r, 'GPTBot'), '/')).toBe(false);
    });
  });
});
