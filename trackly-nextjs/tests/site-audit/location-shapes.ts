/**
 * Two fixture sites in the shape of real client sites, for the location page
 * rules. Nothing here is fetched: the pages are built in memory.
 *
 * UK_SITE follows a real concrete pump site: an "areas we cover" hub that
 * links the county pages, county pages that link their towns, two town pages
 * nothing links to, and titles and headings that are NOT one template (the
 * real pages use several).
 *
 * US_SITE follows a real HVAC site: a "service areas" hub, city-state
 * addresses (/billings-mt/) and service-city addresses (/hvac-billings/).
 */
import { emptyFacts, extractPage, type PageFacts } from '@/lib/site-audit/html';
import { page } from './fixture-site';

export interface ShapePage { path: string; html: string }
const words = (slug: string) => slug.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
const post = (title: string) => `<meta property="article:published_time" content="2026-03-02T09:00:00+00:00">`.concat(`<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'BlogPosting', headline: title })}</script>`);

/* ── UK: concrete pump hire ── */
export const UK_ORIGIN = 'https://pumpco.test';
export const UK_COUNTIES: Record<string, string[]> = {
  bedfordshire: ['bedford', 'biggleswade', 'dunstable', 'leighton-buzzard'],
  hertfordshire: ['berkhamsted', 'borehamwood', 'harpenden', 'hatfield', 'hemel-hempstead', 'hertford', 'hitchin', 'st-albans', 'stevenage', 'watford', 'welwyn'],
  essex: ['basildon', 'braintree', 'brentwood', 'chelmsford', 'chigwell', 'harlow', 'romford'],
  northamptonshire: ['corby', 'daventry', 'kettering', 'market-harborough', 'northampton', 'wellingborough'],
  buckinghamshire: ['amersham', 'aylesbury', 'chesham', 'high-wycombe', 'milton-keynes'],
  london: [],
};
/** Town pages no hub or county page links to. They are only in the sitemap. */
export const UK_UNLINKED = ['luton', 'royston'];
export const UK_PLACES = [...Object.keys(UK_COUNTIES), ...Object.values(UK_COUNTIES).flat(), ...UK_UNLINKED];
export const UK_SERVICES = ['concrete-boom-pumps', 'concrete-line-pumps', 'static-concrete-pump'];
/** Pages that must never become location pages. */
export const UK_OTHER = ['contact', 'about', 'faqs', 'sitemap', 'concrete-suppliers', 'areas-we-cover'];
export const UK_POSTS = ['how-much-does-concrete-pump-hire-cost', 'boom-pump-vs-line-pump', 'concrete-pumping-in-winter'];
// The real menu and footer: on every page. One county page is in it.
const UK_NAV = ['/', '/areas-we-cover/', '/bedfordshire/', '/concrete-boom-pumps/', '/concrete-line-pumps/', '/concrete-suppliers/', '/contact/', '/faqs/', '/static-concrete-pump/', '/about/', '/sitemap/', '/privacy-policy/', '/blog/'];
// The real pages do not share one title or one heading.
const UK_TITLES = [
  (p: string) => `Ready Mix Concrete &amp; Concrete Pump Hire ${p} | Call Now!`,
  (p: string) => `Trusted Concrete Pump Hire ${p} | Get a Quote Today!`,
  (p: string) => `Top Quality Ready Mix Concrete Pump Hire ${p} In 2026`,
  (p: string) => `Top Concrete Pumping Solutions ${p} | Call Now!`,
  (p: string) => `Expert Concrete Pumping Service In ${p} | Book Today!`,
];
const UK_H1S = [
  (p: string) => `${p}'s Most Reliable Concrete Solutions`,
  (p: string) => `${p}'s Professional Concrete Services`,
  (p: string) => `${p.toUpperCase()}'s LEADING CONCRETE SUPPLIER`,
  (p: string) => `CONCRETE PUMPING ACROSS ${p.toUpperCase()}`,
  (p: string) => `${p.toUpperCase()}'s #1 Concrete pumping Solutions`,
];
const ukPlace = (slug: string, i: number, links: string[]) => {
  const name = words(slug).replace(/^St /, 'St ');
  // Luton and Royston use the title of one linked page and the heading of another, as the real ones do.
  const t = slug === 'royston' ? 0 : slug === 'luton' ? 2 : i % UK_TITLES.length;
  const h = slug === 'royston' ? 1 : slug === 'luton' ? 0 : (i * 3) % UK_H1S.length;
  return page({ title: UK_TITLES[t](name), h1: UK_H1S[h](name), description: `Concrete pump hire in ${name}.`, links: [...UK_NAV, ...links, `/${slug}/`], seed: slug,
    lead: `Pumpco supplies ready mix concrete and concrete pump hire in ${name} and the nearby towns, with same day delivery, fair prices and trained operators you can call today.` });
};

export function ukSite(): ShapePage[] {
  const out: ShapePage[] = [];
  const add = (path: string, html: string) => out.push({ path, html });
  add('/', page({ title: 'Concrete Pump Hire Herts, Beds, Bucks, Northants, London', h1: 'Concrete Pump Hire', links: [...UK_NAV, ...Object.keys(UK_COUNTIES).map(c => `/${c}/`)], seed: 'home' }));
  add('/areas-we-cover/', page({ title: 'The Areas We Cover For Concrete Pumping Service in 2026', h1: 'Areas We Cover', links: [...UK_NAV, ...Object.keys(UK_COUNTIES).map(c => `/${c}/`), '/st-albans/'], seed: 'areas' }));
  let i = 0;
  for (const [county, towns] of Object.entries(UK_COUNTIES)) {
    add(`/${county}/`, ukPlace(county, i++, towns.map(t => `/${t}/`)));
    for (const t of towns) add(`/${t}/`, ukPlace(t, i++, []));
  }
  for (const t of UK_UNLINKED) add(`/${t}/`, ukPlace(t, i++, []));
  add('/concrete-boom-pumps/', page({ title: 'Concrete Boom Pump Hire | Pumpco', h1: 'Concrete Boom Pumps', links: UK_NAV, seed: 'boom' }));
  add('/concrete-line-pumps/', page({ title: 'Concrete Line Pump Hire | Pumpco', h1: 'Concrete Line Pumps', links: UK_NAV, seed: 'line' }));
  add('/static-concrete-pump/', page({ title: 'Static Concrete Pump Hire | Pumpco', h1: 'Static Concrete Pump', links: UK_NAV, seed: 'static' }));
  // The real page: a trade page that names a county in its title. It is not a location page.
  add('/concrete-suppliers/', page({ title: 'Trusted Concrete Suppliers In Hertfordshire | Contact Us Now', h1: 'Concrete Suppliers', links: UK_NAV, seed: 'suppliers' }));
  add('/contact/', page({ title: 'Contact Pumpco | Concrete Pump Hire', h1: 'Contact Us', links: UK_NAV, seed: 'contact' }));
  add('/about/', page({ title: 'About Pumpco | Concrete Pump Hire', h1: 'About Us', links: UK_NAV, seed: 'about' }));
  add('/faqs/', page({ title: 'FAQs | Concrete Pump Hire Questions', h1: 'FAQs', links: UK_NAV, seed: 'faqs' }));
  add('/sitemap/', page({ title: 'Sitemap | Pumpco Concrete Pump Hire', h1: 'Sitemap', links: [...UK_NAV, ...UK_PLACES.map(p => `/${p}/`)], seed: 'sitemap' }));
  add('/privacy-policy/', page({ title: 'Privacy Policy | Pumpco', h1: 'Privacy Policy', links: UK_NAV, seed: 'privacy' }));
  add('/blog/', page({ title: 'Concrete Pumping Blog | Pumpco', h1: 'Blog', links: [...UK_NAV, ...UK_POSTS.map(p => `/${p}/`)], seed: 'blog' }));
  for (const p of UK_POSTS) add(`/${p}/`, page({ title: `${words(p)} | Pumpco`, h1: words(p), links: UK_NAV, seed: p, head: post(words(p)) }));
  return out;
}

/* ── US: heating and cooling ── */
export const US_ORIGIN = 'https://summithvac.test';
export const US_CITY_STATE = ['billings-mt', 'laurel-mt', 'red-lodge-mt'];
export const US_SERVICE_CITY = ['hvac-billings', 'hvac-laurel', 'hvac-lockwood'];
export const US_SERVICES = ['furnace-repair', 'ac-repair', 'duct-sealing', 'heat-pump-installation'];
/** Pages that must never become location pages, although the hub links to all of them through the menu. */
export const US_OTHER = ['contact', 'about', 'faqs', 'financing', 'reviews', 'pricing', 'sign-in', 'check-in', 'service-areas'];
const US_NAV = ['/', '/service-areas/', ...US_SERVICES.map(s => `/${s}/`), '/contact/', '/about/', '/faqs/', '/financing/', '/reviews/', '/pricing/', '/sign-in/', '/check-in/', '/privacy-policy/'];

export function usSite(): ShapePage[] {
  const out: ShapePage[] = [];
  const add = (path: string, html: string) => out.push({ path, html });
  add('/', page({ title: 'Heating and Cooling | Summit HVAC', h1: 'Heating and Cooling You Can Trust', links: US_NAV, seed: 'home' }));
  // The hub links the city pages. Nothing else does.
  add('/service-areas/', page({ title: 'Service Areas | Summit HVAC', h1: 'Service Areas', links: [...US_NAV, ...US_CITY_STATE.map(c => `/${c}/`), ...US_SERVICE_CITY.map(c => `/${c}/`)], seed: 'areas' }));
  for (const c of US_CITY_STATE) {
    const city = words(c.replace(/-mt$/, ''));
    add(`/${c}/`, page({ title: `Heating and Cooling in ${city}, MT | Summit HVAC`, h1: `Heating and Cooling in ${city}, MT`, links: US_NAV, seed: c,
      head: `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Service', name: 'Heating and cooling', areaServed: { '@type': 'City', name: city } })}</script>` }));
  }
  for (const c of US_SERVICE_CITY) {
    const city = words(c.replace(/^hvac-/, ''));
    add(`/${c}/`, page({ title: `HVAC Contractor in ${city} | Summit HVAC`, h1: `HVAC Contractor in ${city}`, links: US_NAV, seed: c }));
  }
  add('/furnace-repair/', page({ title: 'Furnace Repair | Summit HVAC', h1: 'Furnace Repair', links: US_NAV, seed: 'furnace' }));
  add('/ac-repair/', page({ title: 'AC Repair | Summit HVAC', h1: 'AC Repair', links: US_NAV, seed: 'ac' }));
  // A service page with a word that is no trade word of ours: it must stay a service page.
  add('/duct-sealing/', page({ title: 'Duct Sealing | Summit HVAC', h1: 'Duct Sealing', links: US_NAV, seed: 'duct' }));
  add('/heat-pump-installation/', page({ title: 'Heat Pump Installation | Summit HVAC', h1: 'Heat Pump Installation', links: US_NAV, seed: 'hp' }));
  add('/contact/', page({ title: 'Contact Summit HVAC', h1: 'Contact Us', links: US_NAV, seed: 'contact' }));
  add('/about/', page({ title: 'About Summit HVAC', h1: 'About Us', links: US_NAV, seed: 'about' }));
  add('/faqs/', page({ title: 'FAQs | Summit HVAC', h1: 'FAQs', links: US_NAV, seed: 'faqs' }));
  add('/financing/', page({ title: 'Financing | Summit HVAC', h1: 'Financing', links: US_NAV, seed: 'fin' }));
  add('/reviews/', page({ title: 'Reviews | Summit HVAC', h1: 'Reviews', links: US_NAV, seed: 'rev' }));
  add('/pricing/', page({ title: 'Pricing for HVAC Repair | Summit HVAC', h1: 'Pricing', links: US_NAV, seed: 'pricing' }));
  // "in" is a state code and a word. These are not Indiana.
  add('/sign-in/', page({ title: 'Sign In | Summit HVAC Service Plans', h1: 'Sign In', links: US_NAV, seed: 'signin' }));
  add('/check-in/', page({ title: 'Check In for Your HVAC Service Visit', h1: 'Check In', links: US_NAV, seed: 'checkin' }));
  add('/privacy-policy/', page({ title: 'Privacy Policy | Summit HVAC', h1: 'Privacy Policy', links: US_NAV, seed: 'privacy' }));
  add('/blog/when-to-replace-a-furnace/', page({ title: 'When to Replace a Furnace | Summit HVAC', h1: 'When to Replace a Furnace', links: US_NAV, seed: 'post', head: post('When to Replace a Furnace') }));
  return out;
}

/** Page facts for a fixture site, as the crawler would store them. */
export function shapeFacts(origin: string, pages: ShapePage[]): PageFacts[] {
  const host = new URL(origin).host;
  return pages.map(({ path, html }) => ({ ...emptyFacts(`${origin}${path}`, 200), ...extractPage(html, `${origin}${path}`, host), status: 200, depth: path === '/' ? 0 : 1, inSitemap: true, ms: 100, bytes: html.length, score: 80 }));
}
