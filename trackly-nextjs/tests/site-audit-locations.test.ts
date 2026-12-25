/**
 * Location pages are found from the site's own signals, with no saved city.
 * The fixtures are in the shape of two real client sites (see
 * ./site-audit/location-shapes). No test requests a real site.
 */
import { describe, expect, it } from 'vitest';
import { runChecks, pageKinds, type CheckResult, type SiteData } from '@/lib/site-audit/checks';
import { classifyPage, classifySite } from '@/lib/site-audit/classify';
import { scanSchema, type PageFacts } from '@/lib/site-audit/html';
import type { CrawlState } from '@/lib/site-audit/crawler';
import { page } from './site-audit/fixture-site';
import {
  UK_ORIGIN, UK_OTHER, UK_PLACES, UK_POSTS, UK_SERVICES, UK_UNLINKED, ukSite,
  US_CITY_STATE, US_ORIGIN, US_OTHER, US_SERVICE_CITY, US_SERVICES, usSite, shapeFacts, type ShapePage,
} from './site-audit/location-shapes';

const kindsOf = (origin: string, pages: ShapePage[], cities: string[] = [], main = '') => {
  const m = classifySite(shapeFacts(origin, pages), `${origin}/`, cities, main);
  return (path: string) => m.get(`${origin}${path}`)!;
};
const tally = (origin: string, pages: ShapePage[], cities: string[] = [], main = '') => {
  const t: Record<string, number> = {};
  for (const k of classifySite(shapeFacts(origin, pages), `${origin}/`, cities, main).values()) t[k.kind] = (t[k.kind] || 0) + 1;
  return t;
};
const state = (origin: string): CrawlState => ({
  origin, host: new URL(origin).host, home: `${origin}/`, robotsStatus: 200, robotsText: `User-agent: *\nSitemap: ${origin}/sitemap.xml\n`,
  sitemap: { found: true, listedInRobots: true, count: 5, sources: [`${origin}/sitemap.xml`] }, sitemapKeys: [], linkQueue: [], sitemapQueue: [], seen: [],
  redirects: {}, robotsBlocked: [], fetched: 5, crawlMs: 0, delayMs: 0, blockedRun: 0, failRun: 0, httpToHttps: true, llms: true, stop: null, done: true,
});
const data = (origin: string, pages: PageFacts[], ctx: SiteData['ctx']): SiteData => ({ ctx, state: state(origin), pages, outbound: {}, images: {}, cwv: null });
const get = (d: SiteData, id: string): CheckResult => runChecks(d).find(c => c.id === id)!;
const NO_CITY = { name: 'Pumpco', city: '', areas: [], nap: null };

describe('G1: a UK site with county and town pages', () => {
  it('before: the address alone calls every town page "other", except a saved city', () => {
    const one = (path: string) => classifyPage({ url: `${UK_ORIGIN}${path}` }, `${UK_ORIGIN}/`, ['Hatfield'], 'Hatfield');
    expect(one('/hatfield/')).toBe('location');
    expect(UK_PLACES.filter(p => p !== 'hatfield').map(p => one(`/${p}/`))).toEqual(UK_PLACES.filter(p => p !== 'hatfield').map(() => 'other'));
  });
  it('every county and town page is a location page, with no city saved', () => {
    const k = kindsOf(UK_ORIGIN, ukSite());
    for (const p of UK_PLACES) expect(k(`/${p}/`).kind, p).toBe('location');
    expect(UK_PLACES).toHaveLength(41);
    expect(k('/hemel-hempstead/').place).toBe('Hemel Hempstead');
    expect(k('/st-albans/').place).toBe('St Albans');
    expect(k('/buckinghamshire/').place).toBe('Buckinghamshire');
  });
  it('contact, about, FAQs, the sitemap page, a trade page and the hub itself stay "other"', () => {
    const k = kindsOf(UK_ORIGIN, ukSite());
    for (const p of UK_OTHER) expect(k(`/${p}/`).kind, p).toBe('other');
  });
  it('the rest keeps its class: home, service, blog, legal', () => {
    const k = kindsOf(UK_ORIGIN, ukSite());
    expect(k('/').kind).toBe('home');
    for (const p of UK_SERVICES) expect(k(`/${p}/`).kind, p).toBe('service');
    for (const p of UK_POSTS) expect(k(`/${p}/`).kind, p).toBe('blog');
    expect(k('/blog/').kind).toBe('blog');
    expect(k('/privacy-policy/').kind).toBe('legal');
    expect(tally(UK_ORIGIN, ukSite())).toEqual({ home: 1, location: 41, service: 3, other: 6, blog: 4, legal: 1 });
  });
  it('the class is the same with the saved city and without it', () => {
    expect(tally(UK_ORIGIN, ukSite(), ['Hatfield'], 'Hatfield')).toEqual(tally(UK_ORIGIN, ukSite()));
  });
  it('a town page no area page links to counts when it is built like one that is', () => {
    const k = kindsOf(UK_ORIGIN, ukSite());
    for (const p of UK_UNLINKED) expect(k(`/${p}/`).kind, p).toBe('location');
    // Built differently from every linked page, and linked from nowhere: there is no proof, so it stays "other".
    const odd = [...ukSite(), { path: '/screed/', html: page({ title: 'Screed Suppliers You Can Trust', h1: 'Screed', links: ['/'], seed: 'screed' }) }];
    expect(kindsOf(UK_ORIGIN, odd)('/screed/').kind).toBe('other');
  });
  it('a page that does not name its place in the title and the H1 is not a location page, even when the hub links to it', () => {
    const pages = ukSite().map(p => (p.path === '/essex/' ? { path: p.path, html: page({ title: 'Concrete Pump Hire | Pumpco', h1: 'Concrete Pump Hire', links: ['/basildon/'], seed: 'essex' }) } : p));
    expect(kindsOf(UK_ORIGIN, pages)('/essex/').kind).toBe('other');
  });
  it('with no hub at all, sibling pages from one template that speak of the place still count; product pages from one template do not', () => {
    const tpl = (place: string) => page({ title: `Boiler Repair in ${place} | Acme Heating`, h1: `Boiler Repair in ${place}`, links: ['/'], seed: place, lead: `Acme Heating repairs boilers in ${place} and nearby, with same day visits and fair prices from engineers you can call today for help.` });
    const product = (name: string) => page({ title: `${name} Suppliers | Acme Heating`, h1: `${name} Suppliers`, links: ['/'], seed: name, lead: `Acme Heating supplies ${name.toLowerCase()} for trade and home use, with same day delivery and fair prices from a team you can call today for help.` });
    const pages: ShapePage[] = [
      { path: '/', html: page({ title: 'Acme Heating', h1: 'Boiler Repair', links: ['/leeds/', '/bradford/', '/wakefield/', '/radiators/', '/thermostats/', '/cylinders/'], seed: 'home' }) },
      ...['Leeds', 'Bradford', 'Wakefield'].map(c => ({ path: `/${c.toLowerCase()}/`, html: tpl(c) })),
      ...['Radiators', 'Thermostats', 'Cylinders'].map(c => ({ path: `/${c.toLowerCase()}/`, html: product(c) })),
    ];
    const k = kindsOf('https://acme.test', pages);
    for (const c of ['leeds', 'bradford', 'wakefield']) expect(k(`/${c}/`).kind, c).toBe('location');
    for (const c of ['radiators', 'thermostats', 'cylinders']) expect(k(`/${c}/`).kind, c).toBe('other');
    // Two siblings are not a group.
    expect(kindsOf('https://acme.test', pages.filter(p => p.path !== '/wakefield/'))('/leeds/').kind).toBe('other');
  });
});

describe('G1: a US site with city-state and service-city addresses', () => {
  it('/billings-mt/ and /hvac-billings/ are location pages, with no city saved', () => {
    const k = kindsOf(US_ORIGIN, usSite());
    for (const p of [...US_CITY_STATE, ...US_SERVICE_CITY]) expect(k(`/${p}/`).kind, p).toBe('location');
    expect(k('/billings-mt/').place).toBe('Billings');
    expect(k('/red-lodge-mt/').place).toBe('Red Lodge');
    expect(k('/hvac-lockwood/').place).toBe('Lockwood');
  });
  it('service pages stay service pages, and menu pages the hub links to stay "other"', () => {
    const k = kindsOf(US_ORIGIN, usSite());
    for (const p of US_SERVICES) expect(k(`/${p}/`).kind, p).toBe('service');
    for (const p of US_OTHER) expect(k(`/${p}/`).kind, p).toBe('other');
    expect(tally(US_ORIGIN, usSite())).toEqual({ home: 1, location: 6, service: 4, other: 9, legal: 1, blog: 1 });
  });
  it('a state code that is also a word needs the state written as a state in the title', () => {
    const indiana = [...usSite(), { path: '/columbus-in/', html: page({ title: 'Heating and Cooling in Columbus, IN | Summit HVAC', h1: 'Heating and Cooling in Columbus', links: ['/'], seed: 'col' }) }];
    const k = kindsOf(US_ORIGIN, indiana);
    expect(k('/columbus-in/')).toEqual({ kind: 'location', place: 'Columbus' });
    expect(k('/check-in/').kind).toBe('other');
    expect(k('/sign-in/').kind).toBe('other');
  });
  it('the city and state page counts without a hub: the address, the title and the H1 agree', () => {
    const noHub = usSite().filter(p => p.path !== '/service-areas/');
    const k = kindsOf(US_ORIGIN, noHub);
    for (const p of US_CITY_STATE) expect(k(`/${p}/`).kind, p).toBe('location');
    // "/hvac-billings/" with no hub and no city saved has no proof: it stays a service page (and is still judged as one).
    for (const p of US_SERVICE_CITY) expect(k(`/${p}/`).kind, p).toBe('service');
  });
  it('a saved main city keeps "service word plus main city" as the service page it is', () => {
    const k = kindsOf(US_ORIGIN, usSite(), ['Billings', 'Laurel'], 'Billings');
    expect(k('/hvac-billings/').kind).toBe('service');
    expect(k('/hvac-laurel/')).toEqual({ kind: 'location', place: 'Laurel' });
  });
  it('schema: areaServed and the address town are read as places', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({ '@type': 'Service', areaServed: [{ '@type': 'City', name: 'Laurel' }, 'Lockwood'], provider: { '@type': 'HVACBusiness', address: { '@type': 'PostalAddress', addressLocality: 'Billings' } } })}</script>`;
    expect(scanSchema(html).places.sort()).toEqual(['Billings', 'Laurel', 'Lockwood']);
    // The schema alone, with no hub and no state in the address.
    const pages: ShapePage[] = [
      { path: '/', html: page({ title: 'Summit HVAC', h1: 'Heating and Cooling', links: ['/laurel/'], seed: 'h' }) },
      { path: '/laurel/', html: page({ title: 'Heating and Cooling in Laurel | Summit HVAC', h1: 'Heating and Cooling in Laurel', links: ['/'], seed: 'l', head: html }) },
      { path: '/boilers/', html: page({ title: 'Boilers | Summit HVAC', h1: 'Boilers', links: ['/'], seed: 'b', head: html }) },
    ];
    const k = kindsOf(US_ORIGIN, pages);
    expect(k('/laurel/')).toEqual({ kind: 'location', place: 'Laurel' });
    expect(k('/boilers/').kind).not.toBe('location');
  });
});

describe('G2: the checks count the location pages and say how many of each class they judged', () => {
  const uk = () => data(UK_ORIGIN, shapeFacts(UK_ORIGIN, ukSite()), NO_CITY);
  it('service plus city: with no city saved the 41 location pages are judged, each by its own place', () => {
    expect(get(uk(), 'service_city')).toMatchObject({ status: 'pass', summary: 'All 41 location pages name a city in the title and the H1. The 3 service pages were not judged: no city is saved for this business. Add the city in Settings.' });
  });
  it('service plus city: with a city saved, service and location pages are both judged and counted', () => {
    const d = data(UK_ORIGIN, shapeFacts(UK_ORIGIN, ukSite()), { ...NO_CITY, city: 'Hatfield' });
    const c = get(d, 'service_city');
    expect(c.summary).toBe('3 of 44 pages (3 service pages and 41 location pages) do not name a city in the title and the H1. Blog posts are not counted.');
    expect(c.pages.map(p => new URL(p.url).pathname).sort()).toEqual(UK_SERVICES.map(s => `/${s}/`).sort());
  });
  it('clear paragraph: home, service and location pages, with the count of each', () => {
    expect(get(uk(), 'direct_answers')).toMatchObject({ status: 'pass', summary: 'All 45 key pages (the home page, 3 service pages and 41 location pages) have a clear paragraph soon after the main heading.' });
  });
  it('Service schema: location pages are judged with the service pages', () => {
    const c = get(uk(), 'service_schema');
    expect(c).toMatchObject({ status: 'warning', summary: '44 of 44 pages (3 service pages and 41 location pages) have no Service schema.' });
    const us = get(data(US_ORIGIN, shapeFacts(US_ORIGIN, usSite()), NO_CITY), 'service_schema');
    expect(us.summary).toBe('7 of 10 pages (4 service pages and 6 location pages) have no Service schema.');
    expect(us.pages.map(p => new URL(p.url).pathname)).not.toContain('/billings-mt/');
  });
  it('city pages: says how many location pages the site has; a saved city is matched to its page', () => {
    expect(get(uk(), 'city_pages')).toMatchObject({ status: 'pass' });
    expect(get(uk(), 'city_pages').summary).toMatch(/^The site has 41 location pages \(.+ and more\)\. No city is saved for this business/);
    const d = data(UK_ORIGIN, shapeFacts(UK_ORIGIN, ukSite()), { ...NO_CITY, city: 'Hatfield', areas: ['Luton', 'Cambridge'] });
    expect(get(d, 'city_pages')).toMatchObject({ status: 'warning' });
    expect(get(d, 'city_pages').summary).toMatch(/^No page was found for: Cambridge\. The site has 41 location pages/);
  });
  it('the class stored with the audit is the site-wide one', () => {
    const d = uk();
    const kinds = pageKinds(d);
    expect(kinds.get(`${UK_ORIGIN}/luton/`)).toBe('location');
    expect(kinds.get(`${UK_ORIGIN}/areas-we-cover/`)).toBe('other');
    expect([...kinds.values()].filter(k => k === 'location')).toHaveLength(41);
  });
});
