/**
 * Pages in the shape of real client sites, for the site audit tests.
 *
 * Taken from pages read on platinumhvacllc.com and easypump.co.uk
 * (WordPress with the Elementor page builder), cut down to their structure:
 * a site header with a long menu, then a hero with the H1 and a paragraph,
 * all inside nested page builder wrappers. The words are the pages' own
 * opening lines. No test requests these sites: the HTML is in this file.
 */

const wrap = (inner: string, n = 3): string => (n ? `<div class="elementor-element e-con e-child"><div class="elementor-widget-container">${wrap(inner, n - 1)}</div></div>` : inner);

/** The header of the real site: logo, a menu of every service and city page, a call box. About 1,900 characters of text. */
export const REAL_MENU = ['Home', 'Heating', 'Furnace Repair', 'Furnace Installation', 'Heat Pump Repair', 'Heat Pump Installation', 'Heat Pump Service', 'Boiler Service', 'Ductless Heating',
  'Cooling', 'AC Repair', 'AC Installation', 'AC Maintenance', 'Central Air Systems', 'Mini Split Systems', 'Seasonal AC Tune Ups', 'Ductwork and Air Quality', 'Air Duct Cleaning', 'Duct Repair',
  'Duct Installation', 'Air Purifiers', 'Humidifiers and Dehumidifiers', 'More Services', 'Emergency HVAC Service', 'HVAC Retrofit Services', 'System Diagnostics', 'AC Maintenance Plan',
  'Areas We Serve', 'Laurel, MT', 'Lockwood, MT', 'Huntley, MT', 'Shepherd, MT', 'Park City, MT', 'Columbus, MT', 'Joliet, MT', 'Red Lodge, MT', 'Roundup, MT', 'Hardin, MT', 'Bridger, MT',
  'Worden, MT', 'Absarokee, MT', 'Roberts, MT', 'Livingston, MT', 'Bozeman, MT', 'Special Offers', 'Financing', 'Blog', 'About Us', 'Contact Us'];

const header = () => `<header data-elementor-type="header" class="elementor elementor-location-header">${wrap(`<a href="/"><img src="/wp-content/uploads/logo.webp" alt="platinum hvac logo"></a>`)}
<nav class="elementor-nav-menu--main"><ul class="elementor-nav-menu">${REAL_MENU.map(m => `<li class="menu-item"><a class="elementor-item" href="/${m.toLowerCase().replace(/[^a-z0-9]+/g, '-')}/">${m}</a></li>`).join('')}</ul></nav>
<nav class="elementor-nav-menu--dropdown"><ul>${REAL_MENU.map(m => `<li class="menu-item"><a href="/${m.toLowerCase().replace(/[^a-z0-9]+/g, '-')}/">${m}</a></li>`).join('')}</ul></nav>
${wrap('<p>CALL US TODAY</p><p><a href="tel:+14066718446">(406) 671-8446</a></p>')}</header>`;

const footer = '<footer data-elementor-type="footer"><p>Platinum HVAC LLC, 1478 S 30th St, Billings, MT 59101. <a href="tel:+14066718446">(406) 671-8446</a></p></footer>';

export interface RealPage { bodyClass: string; title: string; h1: string; afterH1: string; head?: string }

export function realPage(o: RealPage): string {
  return `<!doctype html><html lang="en-US"><head><meta charset="UTF-8"><title>${o.title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="${o.title}">
<meta property="og:type" content="article">${o.head ?? ''}</head>
<body class="${o.bodyClass}">${header()}
<div data-elementor-type="wp-page" class="elementor">${wrap(`<h1 class="elementor-heading-title elementor-size-default">${o.h1}</h1>`)}${o.afterH1}</div>
${footer}</body></html>`;
}

const PAGE = 'wp-singular page-template-default page page-id-2205 wp-custom-logo wp-embed-responsive wp-theme-hello-elementor elementor-default elementor-kit-6 elementor-page';
const POST = 'wp-singular post-template-default single single-post postid-539 single-format-standard wp-custom-logo wp-theme-hello-elementor elementor-default elementor-kit-6';

/** Home page: hero heading, then the paragraph, then a button and a slider. */
export const realHome = () => realPage({
  bodyClass: `home ${PAGE}`, title: 'HVAC Company in Billings, MT | Platinum HVAC', h1: 'HVAC Company in Billings, MT',
  afterH1: wrap('<p>Heating or cooling down? Platinum HVAC is a family-run HVAC company in Billings, MT with 24/7 emergency HVAC service and EPA-certified technicians. Homes and businesses across South Central Montana count on us for honest work and lasting comfort.</p>')
    + wrap('<a class="elementor-button" href="/contact-us/"><span class="elementor-button-text">Schedule Now</span></a>')
    + wrap('<img decoding="async" class="swiper-slide-image lzl" src="data:image/png;base64,iVBORw0KGgo=" data-lzl-src="https://platinumhvac.test/wp-content/uploads/2025/08/Angelo-5.webp" alt="technician">'),
});

/** Service page: the same shape, one service. */
export const realService = () => realPage({
  bodyClass: PAGE, title: '24/7 Furnace Repair in Billings, MT | Platinum HVAC', h1: 'Furnace Repair in Billings, MT',
  afterH1: wrap('<p>No heat on a cold Montana night? Our EPA-certified technicians repair every furnace brand in Billings, with 24/7 emergency visits, upfront prices and parts on the truck for most same day fixes.</p>'),
});

/** City page: "service + city + state" in the address. */
export const realCity = () => realPage({
  bodyClass: PAGE, title: 'Reliable HVAC Contractor in Laurel, MT | Platinum HVAC', h1: 'Trusted HVAC Contractor in Laurel, MT',
  afterH1: wrap('<p>Platinum HVAC serves Laurel, MT homes and businesses with heating and cooling repair, installation and maintenance, from a family-run team fifteen minutes away in Billings.</p>'),
});

/** Blog post: WordPress marks it "single-post"; it has a publish date and Article schema. */
export const realPost = () => realPage({
  bodyClass: POST, title: 'Why Retro Installs Are a Smart Choice For Older Homes', h1: 'Why Retro Installs Are a Smart Choice for Older Homes',
  head: '<meta property="article:published_time" content="2025-09-02T10:00:00+00:00"><script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","headline":"Why Retro Installs Are a Smart Choice For Older Homes"}</script>',
  afterH1: wrap('<h2>TLDR</h2>') + wrap('<div class="elementor-toc__body"><ul><li><a href="#a">What a retro install is</a></li><li><a href="#b">Costs</a></li></ul></div>')
    + wrap('<p>If the problem goes past a quick homeowner check, Platinum HVAC LLC provides HVAC retrofit services for older homes in Billings, with a clear quote before any work starts.</p>'),
});

/** A page builder text block with no <p> at all: the text sits straight in the widget's <div>. */
export const realNoParagraphTag = () => realPage({
  bodyClass: PAGE, title: 'Concrete Pump Hire Herts, Beds, Bucks | Easypump', h1: 'Concrete Pump Hire',
  afterH1: wrap('<div class="elementor-widget-text-editor">If you need fast, reliable concrete pump hire, easypump delivers. From tight-access domestic pours to large commercial sites, our line and boom pumps place concrete exactly where you need it.</div>'),
});

/** A page that really opens late: heading, then a long strip of badges and buttons, and only then a paragraph. */
export const realLateAnswer = () => realPage({
  bodyClass: PAGE, title: 'AC Repair in Billings, MT | Platinum HVAC', h1: 'AC Repair in Billings, MT',
  afterH1: Array.from({ length: 90 }, (_, i) => wrap(`<span class="elementor-icon-list-text">Badge number ${i} for trust</span>`, 1)).join('')
    + wrap('<p>Our technicians repair central air, heat pumps and mini splits across Billings, with honest quotes, same day visits and a written guarantee on the work we do for you.</p>'),
});

/** A page with headings and buttons but no paragraph anywhere. */
export const realNoAnswer = () => realPage({
  bodyClass: PAGE, title: 'Mini Split Systems in Billings, MT | Platinum HVAC', h1: 'Mini Split Systems in Billings, MT',
  afterH1: wrap('<h2>Quiet comfort</h2>') + wrap('<a class="elementor-button" href="/contact-us/">Get a quote</a>') + wrap('<h3>Call today</h3>'),
});

/** What a firewall sends in place of the real page (seen on a real client site from a data centre address). */
export const CHALLENGE_PAGE = '<!DOCTYPE html><html lang="en"><head><meta charset="utf8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>One moment, please...</title></head><body><div id="outer-container"><div id="container"><div id="text">Please wait while your request is being verified...</div></div></div><script>/* challenge */</script></body></html>';

/** A real llms.txt opening (the format: a title, a summary, then links). */
export const REAL_LLMS_TXT = '# Platinum HVAC LLC\n\n> Family-owned HVAC contractor based in Billings, Montana, serving residential and commercial customers across Montana since March 2021.\n\n## Services\n\n- [Furnace Repair](https://platinumhvac.test/furnace-repair/): 24/7 furnace repair in Billings\n';

/** The real addresses of one client site, by where its sitemap lists them (page sitemap, post sitemap). */
export const REAL_PAGES = ['/furnace-repair/', '/air-duct-cleaning/', '/system-diagnostics/', '/humidifiers-dehumidifiers/', '/ductless-heating/', '/boiler-service/', '/seasonal-ac-tune-ups/', '/duct-repair/',
  '/duct-installation/', '/air-purifiers/', '/heat-pump-service/', '/heat-pump-repair/', '/ac-maintenance/', '/mini-split-systems/', '/heat-pump-installation/', '/furnace-installation/',
  '/emergency-hvac-service/', '/central-air-systems/', '/ac-repair/', '/ac-installation/', '/hvac-retrofit-services/', '/ac-maintenance-plan/', '/ductwork-air-quality-services/', '/services/',
  '/heating-services/', '/cooling-services/'];
export const REAL_CITY_PAGES = ['/hvac-contractor-roundup-mt/', '/hvac-contractor-laurel-mt/', '/hvac-contractor-joliet-mt/', '/hvac-contractor-huntley-mt/', '/hvac-contractor-hardin-mt/', '/hvac-contractor-park-city-mt/',
  '/hvac-contractor-red-lodge-mt/', '/hvac-contractor-bozeman-mt/'];
export const REAL_OTHER_PAGES = ['/areas-we-serve/', '/special-offers/', '/financing/', '/contact-us/', '/about-us/'];
export const REAL_LEGAL_PAGES = ['/privacy-policy/', '/terms-condition/'];
export const REAL_POSTS = ['/why-retro-installs-are-a-smart-choice-for-older-homes/', '/heat-pump-problems-cold-weather/', '/boiler-problems-troubleshooting/', '/common-furnace-problems-winter/',
  '/how-long-does-furnace-installation-take/', '/what-furnace-cleaning-billings-includes/', '/boiler-service-billings-mt-yearly-care/', '/smart-thermostat-installation-billings/',
  '/park-city-furnace-repair-maintenance/', '/heights-billings-furnace-repair/', '/fast-response-lockwood-hvac-repair/', '/emergency-ac-repair-what-qualifies/', '/furnace-blowing-cold-air-fixes/',
  '/hvac-diagnostics-how-we-find-the-root-cause/', '/ductless-ac-is-it-right-for-your-home/'];
