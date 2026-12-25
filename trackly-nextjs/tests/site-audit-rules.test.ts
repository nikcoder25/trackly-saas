/**
 * The site audit rules that were fixed after reading 18 real stored audits.
 * Every fixture here is in the shape of a real client page (see
 * ./site-audit/real-shapes). No test requests a real site.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { runChecks, pageKinds, type CheckResult, type SiteData } from '@/lib/site-audit/checks';
import { classifyPage, looksLegal } from '@/lib/site-audit/classify';
import { emptyFacts, extractPage, firstAnswerPosition, looksLikeChallenge, looksNotFound, type PageFacts } from '@/lib/site-audit/html';
import { answersBotsDifferently, checkImages, checkOutbound, homeFailure, judgeLlmsTxt, startCrawl, type CrawlState, type Fetched } from '@/lib/site-audit/crawler';
import { LIMITS, SITE_AUDIT_RETRY_WAITS_MIN, SITE_AUDIT_UA, SITE_AUDIT_UA_LONG } from '@/lib/site-audit/constants';
import { retryPlan, retryableCause } from '@/lib/site-audit/auto';
import { worstFirst } from '@/lib/site-audit/store';
import { midPath } from '@/components/dashboard/v3/audits/SiteAudit';
import { page, startSite, testDeps, type Site } from './site-audit/fixture-site';
import {
  CHALLENGE_PAGE, REAL_CITY_PAGES, REAL_LEGAL_PAGES, REAL_LLMS_TXT, REAL_MENU, REAL_OTHER_PAGES, REAL_PAGES, REAL_POSTS,
  realCity, realHome, realLateAnswer, realNoAnswer, realNoParagraphTag, realPost, realService,
} from './site-audit/real-shapes';

const O = 'https://platinumhvac.test';
const HOST = 'platinumhvac.test';
const factsOf = (path: string, html: string): PageFacts => ({ ...emptyFacts(`${O}${path}`, 200), ...extractPage(html, `${O}${path}`, HOST), status: 200, depth: path === '/' ? 0 : 1, inSitemap: true, ms: 100, bytes: html.length, score: 80 });
const state = (over: Partial<CrawlState> = {}): CrawlState => ({
  origin: O, host: HOST, home: `${O}/`, robotsStatus: 200, robotsText: `User-agent: *\nSitemap: ${O}/sitemap.xml\n`,
  sitemap: { found: true, listedInRobots: true, count: 5, sources: [`${O}/sitemap.xml`] }, sitemapKeys: [], linkQueue: [], sitemapQueue: [], seen: [],
  redirects: {}, robotsBlocked: [], fetched: 5, crawlMs: 0, delayMs: 0, blockedRun: 0, failRun: 0, httpToHttps: true, llms: true, stop: null, done: true, ...over,
});
const CTX = { name: 'Platinum HVAC LLC', city: 'Billings', areas: ['Laurel'], nap: null };
const data = (pages: PageFacts[], over: Partial<SiteData> = {}): SiteData => ({ ctx: CTX, state: state(), pages, outbound: {}, images: {}, cwv: null, ...over });
const get = (d: SiteData, id: string): CheckResult => runChecks(d).find(c => c.id === id)!;
const bodyOf = (html: string) => html.slice(html.search(/<body\b/i));

describe('F2: direct answers measure the page, not the site menu', () => {
  it('the real header and menu alone are longer than the limit, which is why every page failed', () => {
    const menuText = REAL_MENU.join(' ').length * 2;   // the menu is printed twice: desktop and phone
    expect(menuText).toBeGreaterThan(LIMITS.directAnswerChars);
    const h = extractPage(realHome(), `${O}/`, HOST);
    expect(h.h1).toEqual(['HVAC Company in Billings, MT']);
  });
  it('hero heading then a paragraph, inside page builder wrappers: passes', () => {
    for (const [name, html] of [['home', realHome()], ['service', realService()], ['city', realCity()]] as const) {
      const at = firstAnswerPosition(bodyOf(html));
      expect(at, name).not.toBeNull();
      expect(at!, name).toBeLessThan(100);   // straight after the heading
    }
  });
  it('a page builder text block with no <p> tag still counts as a paragraph', () => {
    expect(firstAnswerPosition(bodyOf(realNoParagraphTag()))).toBeLessThan(100);
  });
  it('a paragraph that really comes late, and a page with none, still fail', () => {
    expect(firstAnswerPosition(bodyOf(realLateAnswer()))!).toBeGreaterThan(LIMITS.directAnswerChars);
    expect(firstAnswerPosition(bodyOf(realNoAnswer()))).toBeNull();
  });
  it('a menu after the heading, a form and buttons are not paragraphs', () => {
    const nav = `<body><h1>Title</h1><nav><ul><li>${'menu link words '.repeat(40)}</li></ul></nav><form><label>${'field label words '.repeat(30)}</label></form><p>${'This is the real opening paragraph of the page. '.repeat(4)}</p></body>`;
    expect(firstAnswerPosition(nav)).toBeLessThan(20);
  });
  it('the check: all real-shape key pages pass; the late and the empty one are named with what was found', () => {
    const ok = data([factsOf('/', realHome()), factsOf('/furnace-repair/', realService()), factsOf('/hvac-contractor-laurel-mt/', realCity())]);
    expect(get(ok, 'direct_answers')).toMatchObject({ status: 'pass', summary: 'All 3 key pages (the home page, 1 service page and 1 location page) have a clear paragraph soon after the main heading.' });
    const bad = data([factsOf('/', realHome()), factsOf('/furnace-repair/', realService()), factsOf('/ac-repair/', realLateAnswer()), factsOf('/mini-split-systems/', realNoAnswer())]);
    const c = get(bad, 'direct_answers');
    expect(c.status).toBe('warning');
    expect(c.pages.map(p => new URL(p.url).pathname)).toEqual(['/ac-repair/', '/mini-split-systems/']);
    expect(c.pages[1].note).toBe('No paragraph of 20 words or more');
    expect(c.summary).toContain('2 of 4 key pages');
  });
  it('a blog post is not a key page: it is never listed, whatever its opening', () => {
    const d = data([factsOf('/', realHome()), factsOf('/furnace-repair/', realService()), factsOf('/furnace-blowing-cold-air-fixes/', realPost().replace(/<p>[\s\S]*?<\/p>/g, ''))]);
    expect(get(d, 'direct_answers')).toMatchObject({ status: 'pass' });
  });
});

describe('F3: pages are classed by what they are', () => {
  const H = `${O}/`;
  const cities = ['Billings', 'Laurel'];
  it('the page itself says it: a WordPress post is a blog post even with a service word in its address', () => {
    expect(extractPage(realPost(), `${O}/x/`, HOST)).toMatchObject({ wpKind: 'post', published: true });
    expect(extractPage(realService(), `${O}/x/`, HOST)).toMatchObject({ wpKind: 'page', published: false });
    // og:type is "article" on real service pages too, so it is not used.
    expect(realService()).toContain('og:type" content="article"');
    for (const p of REAL_POSTS) expect(classifyPage({ url: O + p, wpKind: 'post' }, H, cities, 'Billings'), p).toBe('blog');
  });
  it('a real site: 26 service pages, the city pages, the legal pages and the rest', () => {
    for (const p of REAL_PAGES) expect(classifyPage({ url: O + p, wpKind: 'page' }, H, cities, 'Billings'), p).toBe('service');
    for (const p of REAL_CITY_PAGES) expect(classifyPage({ url: O + p, wpKind: 'page' }, H, cities, 'Billings'), p).toBe('location');
    for (const p of REAL_OTHER_PAGES) expect(classifyPage({ url: O + p, wpKind: 'page' }, H, cities, 'Billings'), p).toBe('other');
    for (const p of REAL_LEGAL_PAGES) { expect(classifyPage({ url: O + p, wpKind: 'page' }, H, cities, 'Billings'), p).toBe('legal'); expect(looksLegal(O + p)).toBe(true); }
    expect(classifyPage({ url: H }, H)).toBe('home');
    expect(classifyPage({ url: `${O}/blog/`, wpKind: 'page' }, H)).toBe('blog');
  });
  it('a site that does not say what its pages are: schema, a publish date and the address decide', () => {
    expect(classifyPage({ url: `${O}/furnace-repair-costs`, schemaTypes: ['BlogPosting'] }, H)).toBe('blog');
    expect(classifyPage({ url: `${O}/furnace-repair-in-winter`, published: true }, H)).toBe('blog');
    expect(classifyPage({ url: `${O}/how-long-does-furnace-installation-take/` }, H)).toBe('blog');
    expect(classifyPage({ url: `${O}/blog/furnace-repair-tips` }, H)).toBe('blog');
    expect(classifyPage({ url: `${O}/furnace-repair` }, H)).toBe('service');
    expect(classifyPage({ url: `${O}/services/furnace-repair-billings` }, H, cities, 'Billings')).toBe('service');
    expect(classifyPage({ url: `${O}/furnace-repair-billings` }, H, cities, 'Billings')).toBe('service');   // the service page for the main city
    expect(classifyPage({ url: `${O}/laurel` }, H, cities, 'Billings')).toBe('location');
    expect(classifyPage({ url: `${O}/service-areas/laurel` }, H)).toBe('location');
    expect(classifyPage({ url: `${O}/about` }, H)).toBe('other');
  });
  it('"service plus city" judges service and location pages only, and says how many of each', () => {
    const post = factsOf('/why-retro-installs-are-a-smart-choice-for-older-homes/', realPost());   // no city in its title: must not be listed
    const d = data([factsOf('/', realHome()), factsOf('/furnace-repair/', realService()), factsOf('/hvac-contractor-laurel-mt/', realCity()), post,
      factsOf('/heat-pump-repair/', realService().replaceAll('Furnace Repair in Billings, MT', 'Heat Pump Repair'))]);
    const c = get(d, 'service_city');
    expect(c.pages.map(p => new URL(p.url).pathname)).toEqual(['/heat-pump-repair/']);
    expect(c.summary).toBe('1 of 3 pages (2 service pages and 1 location page) does not name a city in the title and the H1. Blog posts are not counted.');
    const kinds = pageKinds(d);
    expect(kinds.get(post.url)).toBe('blog');
    expect(kinds.get(`${O}/hvac-contractor-laurel-mt/`)).toBe('location');
  });
});

describe('F1: a failed audit says what really happened, and keeps the raw cause', () => {
  const f = (res: Partial<Fetched>, extra: { leaves?: string | null; loop?: boolean } = {}) => ({ leaves: extra.leaves ?? null, loop: !!extra.loop, res: { status: 0, location: null, contentType: 'text/html', robotsTag: '', contentLength: null, body: '', ms: 5, bytes: 0, ...res } as Fetched });
  it('each cause has its own plain words; "may be down" is only said for a site that did not answer in time', () => {
    const cases: [ReturnType<typeof f>, string, RegExp][] = [
      [f({ error: 'network', code: 'ECONNRESET' }), 'network:ECONNRESET', /closed the connection without answering our checker \(LivesovBot\)\. The site can still be up for visitors/],
      [f({ error: 'network', code: 'UND_ERR_SOCKET' }), 'network:UND_ERR_SOCKET', /closed the connection without answering/],
      [f({ error: 'network', code: 'ECONNREFUSED' }), 'network:ECONNREFUSED', /refused the connection/],
      [f({ error: 'network', code: 'CERT_HAS_EXPIRED' }), 'tls:CERT_HAS_EXPIRED', /security certificate/],
      [f({ error: 'dns', code: 'ENOTFOUND' }), 'dns:ENOTFOUND', /We could not find/],
      [f({ error: 'timeout', code: 'TimeoutError' }), 'timeout:TimeoutError', /took longer than 12 seconds to answer\. The site may be down or very slow\./],
      [f({ status: 403 }), 'http:403', /^easypump\.test refused our checker \(HTTP 403\)\. The site is up, but its host or firewall does not let LivesovBot in\. Ask/],
      [f({ status: 401 }), 'http:401', /asks for a login/],
      [f({ status: 429 }), 'http:429', /asking too often/],
      [f({ status: 503 }), 'http:503', /service unavailable/],
      [f({ status: 500 }), 'http:500', /answered with an error \(HTTP 500\)/],
      [f({ status: 200, body: CHALLENGE_PAGE }), 'challenge', /"checking your browser" page in place of the home page\. The site is up/],
      [f({ status: 301 }, { leaves: 'other.test' }), 'redirect:other.test', /sends visitors to other\.test/],
    ];
    for (const [input, cause, reason] of cases) {
      const r = homeFailure('easypump.test', input, 12_000)!;
      expect(r.cause).toBe(cause);
      expect(r.reason, cause).toMatch(reason);
      if (!cause.startsWith('timeout')) expect(r.reason, cause).not.toMatch(/may be down\.$|may be down or/);
    }
    expect(homeFailure('ok.test', f({ status: 200, body: page() }), 12_000)).toBeNull();
  });
  it('a firewall page is told from a real page', () => {
    expect(looksLikeChallenge(CHALLENGE_PAGE)).toBe(true);
    expect(looksLikeChallenge('<html><head><title>Just a moment...</title></head><body></body></html>')).toBe(true);
    for (const html of [realHome(), realService(), realPost(), page()]) expect(looksLikeChallenge(html)).toBe(false);
  });

  describe('the checker name', () => {
    const open: Site[] = [];
    afterEach(async () => { await Promise.all(open.splice(0).map(s => s.close())); });
    const siteThat = async (answers: (ua: string) => 'ok' | 'drop' | number) => {
      const seen: string[] = [];
      const s = await startSite({}, (req, res) => {
        const ua = String(req.headers['user-agent'] || '');
        seen.push(ua);
        const a = answers(ua);
        if (a === 'drop') return void req.socket.destroy();
        if (typeof a === 'number') { res.writeHead(a, { 'content-type': 'text/html' }); return void res.end('<html><body>no</body></html>'); }
        if (/\.(txt|xml)$/.test(req.url || '')) { res.writeHead(404); return void res.end(); }
        res.writeHead(200, { 'content-type': 'text/html' }); res.end(page());
      });
      open.push(s);
      return { s, seen };
    };
    it('is plain and honest: it names the bot and does not pose as a browser', () => {
      expect(SITE_AUDIT_UA).toBe('LivesovBot/1.0 (+https://livesov.com)');
      for (const ua of [SITE_AUDIT_UA, SITE_AUDIT_UA_LONG]) { expect(ua).toContain('LivesovBot'); expect(ua).not.toMatch(/Chrome|Safari|Firefox|Edg|AppleWebKit|Gecko|Windows|Macintosh|Googlebot|bingbot/i); }
    });
    it('the real case: a server that drops the long "Mozilla/5.0 (compatible; ...)" form answers the plain name, and the long form is never sent', async () => {
      const { s, seen } = await siteThat(ua => (ua.startsWith('Mozilla/5.0 (compatible;') ? 'drop' : 'ok'));
      const r = await startCrawl(s.origin, testDeps());
      expect(r.ok).toBe(true);
      expect(new Set(seen)).toEqual(new Set([SITE_AUDIT_UA]));
      expect((r as { state: CrawlState }).state.ua).toBe(SITE_AUDIT_UA);
    });
    it('a server that hangs up on the plain name is asked once more with the long form, and the audit keeps that name', async () => {
      const { s, seen } = await siteThat(ua => (ua === SITE_AUDIT_UA ? 'drop' : 'ok'));
      const deps = testDeps();
      const r = await startCrawl(s.origin, deps);
      expect(r.ok).toBe(true);
      expect((r as { state: CrawlState }).state.ua).toBe(SITE_AUDIT_UA_LONG);
      expect(seen[0]).toBe(SITE_AUDIT_UA);
      expect(seen.slice(1).every(u => u === SITE_AUDIT_UA_LONG)).toBe(true);
    });
    it('a refusal is never worked around: 403 to the plain name ends the audit, and no second name is tried', async () => {
      const { s, seen } = await siteThat(ua => (ua === SITE_AUDIT_UA ? 403 : 'ok'));
      const r = await startCrawl(s.origin, testDeps());
      expect(r).toMatchObject({ ok: false, cause: 'http:403' });
      expect(seen).toEqual([SITE_AUDIT_UA]);
    });
    it('a server that hangs up on both names fails with the hang-up as the cause', async () => {
      const { s, seen } = await siteThat(() => 'drop');
      const r = await startCrawl(s.origin, testDeps());
      expect(r.ok).toBe(false);
      expect((r as { cause: string }).cause).toMatch(/^network/);
      expect((r as { reason: string }).reason).not.toContain('may be down');
      expect(new Set(seen)).toEqual(new Set([SITE_AUDIT_UA, SITE_AUDIT_UA_LONG]));
    });
  });

  it('retries: a growing wait, a few times, and only for causes a retry can cure', () => {
    expect(SITE_AUDIT_RETRY_WAITS_MIN).toEqual([10, 60, 360]);
    const t0 = '2026-12-24T10:00:00.000Z';
    const fail = (cause: string | null, finishedAt = t0) => ({ cause, finishedAt });
    expect(retryPlan([])).toEqual({ tries: 0, left: 0, nextAt: null });
    expect(retryPlan([fail('network:ECONNRESET')])).toEqual({ tries: 1, left: 3, nextAt: '2026-12-24T10:10:00.000Z' });
    expect(retryPlan([fail('timeout'), fail('network')])).toEqual({ tries: 2, left: 2, nextAt: '2026-12-24T11:00:00.000Z' });
    expect(retryPlan([fail('http:503'), fail('timeout'), fail('network')])).toEqual({ tries: 3, left: 1, nextAt: '2026-12-24T16:00:00.000Z' });
    expect(retryPlan([fail('network'), fail('network'), fail('network'), fail('network')]).nextAt).toBeNull();   // 1 audit + 3 retries, then the monthly re-check
    // A failure from before the cause was kept is retried too.
    expect(retryPlan([fail(null)]).nextAt).toBe('2026-12-24T10:10:00.000Z');
    for (const c of ['http:403', 'http:401', 'http:404', 'robots_disallow', 'invalid_address', 'redirect:other.test', 'not_public:IP_BLOCKED', 'guard', 'not_html']) {
      expect(retryableCause(c), c).toBe(false);
      expect(retryPlan([fail(c)]).nextAt, c).toBeNull();
    }
    for (const c of ['network:ECONNRESET', 'timeout', 'dns:EAI_AGAIN', 'tls:CERT_HAS_EXPIRED', 'http:429', 'http:502', 'challenge', 'stopped']) expect(retryableCause(c), c).toBe(true);
  });
});

describe('second look at checks that were the same on all 18 sites', () => {
  it('llms.txt: a home page or a "not found" page at that address does not pass; a real file does', () => {
    expect(judgeLlmsTxt(200, 'text/plain', REAL_LLMS_TXT)).toEqual({ ok: true });
    expect(judgeLlmsTxt(200, 'text/markdown', '# Site\n')).toEqual({ ok: true });
    expect(judgeLlmsTxt(200, 'text/html; charset=utf-8', realHome())).toMatchObject({ ok: false, note: expect.stringContaining('shows a web page') });
    expect(judgeLlmsTxt(200, 'text/plain', '<!doctype html><html><body>Not found</body></html>')).toMatchObject({ ok: false });
    expect(judgeLlmsTxt(200, 'text/plain', 'Page not found')).toMatchObject({ ok: false, note: expect.stringContaining('not in the llms.txt format') });
    expect(judgeLlmsTxt(200, 'text/plain', '   ')).toMatchObject({ ok: false, note: expect.stringContaining('empty') });
    expect(judgeLlmsTxt(404, 'text/html', 'x')).toEqual({ ok: false, note: 'The site has no llms.txt file.' });
    const d = data([factsOf('/', realHome())], { state: state({ llms: false, llmsNote: 'The site has no llms.txt file: the llms.txt address shows a web page, not a text file.' }) });
    expect(get(d, 'llms_txt')).toMatchObject({ status: 'warning', summary: 'The site has no llms.txt file: the llms.txt address shows a web page, not a text file.' });
  });
  it('broken internal links: a "page not found" page that answers 200 counts, and a partial audit says what it did not test', () => {
    expect(looksNotFound('Page not found - Platinum HVAC', [])).toBe(true);
    expect(looksNotFound('Platinum HVAC', ['404 Error'])).toBe(true);
    expect(looksNotFound('Furnace Repair in Billings', ['Furnace Repair'])).toBe(false);
    const soft = factsOf('/old-offer/', realService().replace('24/7 Furnace Repair in Billings, MT | Platinum HVAC', 'Page not found | Platinum HVAC'));
    expect(soft.soft404).toBe(true);
    const home = factsOf('/', realHome());
    home.links = [`${O}/old-offer/`];
    const d = data([home, soft]);
    expect(get(d, 'broken_internal')).toMatchObject({ status: 'error', pages: [{ url: `${O}/`, note: 'Links to /old-offer/ (says "not found")' }] });
    expect(get(d, 'http_errors').pages).toEqual([{ url: `${O}/old-offer/`, note: 'Says "page not found" but answers as a normal page (soft 404)' }]);
    const clean = [factsOf('/', realHome()), factsOf('/furnace-repair/', realService())];
    expect(get(data(clean), 'broken_internal').summary).toBe('No page links to a dead page on this site. All 2 pages the site links to were opened.');
    expect(get(data(clean, { state: state({ stop: 'This site has more than 200 pages. The first 200 were checked.' }) }), 'broken_internal').summary).toBe('No dead link among the 2 pages the audit opened. Links to pages it did not reach were not tested.');
  });
  it('images not measured: the row says which of the two reasons it was', () => {
    const lazy = factsOf('/', realHome());
    expect(lazy.imgSrcs).toContain(`${O}/wp-content/uploads/2025/08/Angelo-5.webp`);   // the real address behind a lazy-load placeholder is read
    const noAddress = { ...lazy, imgSrcs: [] };
    expect(get(data([noAddress], { images: {} }), 'image_weight').summary).toBe('Not measured: the pages load their images with a script, so the audit found no image file address to check.');
    for (const id of ['image_weight', 'oversized_images']) expect(get(data([lazy], { images: {} }), id).summary).toMatch(/^Not measured: the server that holds the image files did not tell our checker their size\./);
  });
  it('NAP match with nothing saved: says why and where to add it', () => {
    expect(get(data([factsOf('/', realHome())]), 'nap_match')).toMatchObject({ status: 'not_measured', summary: 'Not measured: no address or phone is saved for this client, so there is nothing to compare the site with. Add them in Settings, or run a Listings check to save them.' });
  });
  it('viewport, click to call and HTTPS pass on the real shapes for a real reason', () => {
    const d = data([factsOf('/', realHome()), factsOf('/furnace-repair/', realService())]);
    for (const id of ['viewport', 'click_to_call', 'https', 'robots_txt', 'ai_crawlers']) expect(get(d, id).status, id).toBe('pass');
    const noTel = data([factsOf('/', realHome().replaceAll('href="tel:', 'data-x="'))]);
    expect(get(noTel, 'click_to_call').status).toBe('error');
  });
});

describe('image sizes', () => {
  const open: Site[] = [];
  afterEach(async () => { await Promise.all(open.splice(0).map(s => s.close())); });
  it('an image host that does not answer HEAD is asked once with GET, headers only', async () => {
    const s = await startSite({}, (req, res) => {
      if (req.method === 'HEAD') { res.writeHead(405); return void res.end(); }
      res.writeHead(200, { 'content-type': 'image/webp', 'content-length': '435676' }); res.end(Buffer.alloc(16));
    });
    open.push(s);
    const r = await checkImages([`${s.origin}/a.webp`], testDeps());
    expect(r[`${s.origin}/a.webp`]).toEqual({ bytes: 435676, type: 'image/webp' });
  });
});

describe('broken outbound links (a warning on 16 of 18 sites)', () => {
  const open: Site[] = [];
  afterEach(async () => { await Promise.all(open.splice(0).map(s => s.close())); });
  it('a link that answers "not found" to a light HEAD but opens with GET is not broken; one that is gone both ways is', async () => {
    const s = await startSite({}, (req, res) => {
      const gone = req.url === '/gone' || req.method === 'HEAD';
      res.writeHead(gone ? 404 : 200, { 'content-type': 'text/html' }); res.end(req.method === 'HEAD' ? undefined : page());
    });
    open.push(s);
    expect(await checkOutbound([`${s.origin}/profile`, `${s.origin}/gone`], testDeps())).toEqual({ [`${s.origin}/profile`]: 200, [`${s.origin}/gone`]: 404 });
    expect(s.hits).toEqual(expect.arrayContaining(['HEAD /profile', 'GET /profile', 'HEAD /gone', 'GET /gone']));
  });
  it('the social networks real sites link to answer bots differently from people, so their answer never makes a link "broken"', async () => {
    for (const u of ['https://www.facebook.com/platinumhvac', 'https://twitter.com/easypump', 'https://x.com/a', 'https://www.instagram.com/a/', 'https://www.linkedin.com/company/a', 'https://www.yelp.com/biz/a']) expect(answersBotsDifferently(u), u).toBe(true);
    for (const u of ['https://www.google.com/maps/place/x', 'https://contractorkingz.com/', 'https://notfacebook.com/', 'not a url']) expect(answersBotsDifferently(u), u).toBe(false);
    // A network that says 404 to the checker: recorded as "could not tell" (0), which the check does not count.
    const deps = testDeps({ fetcher: async () => new Response('', { status: 404 }) });
    expect(await checkOutbound(['https://www.facebook.com/platinumhvac', 'https://contractorkingz.com/old'], deps)).toEqual({ 'https://www.facebook.com/platinumhvac': 0, 'https://contractorkingz.com/old': 404 });
  });
});

describe('F4: the Pages list', () => {
  const p = (url: string, errors: number, warnings: number, score: number | null, kind: 'service' | 'legal' | 'blog' | null = null) => ({ url: O + url, errors, warnings, score, kind });
  it('worst first: errors, then warnings, then score; legal pages last', () => {
    const rows = [p('/terms-condition/', 0, 3, 41, 'legal'), p('/privacy-policy/', 0, 2, 38, 'legal'), p('/furnace-repair/', 2, 1, 77, 'service'), p('/ac-repair/', 2, 4, 80, 'service'), p('/blog-post/', 0, 5, 60, 'blog'), p('/duct-repair/', 0, 5, 55, 'service'), p('/gone/', 1, 0, null)];
    expect(rows.sort(worstFirst).map(r => new URL(r.url).pathname)).toEqual(['/ac-repair/', '/furnace-repair/', '/gone/', '/duct-repair/', '/blog-post/', '/terms-condition/', '/privacy-policy/']);
  });
  it('an audit from before pages had a class: legal pages are still last, by their address', () => {
    const rows = [p('/privacy-policy/', 0, 0, 30), p('/terms-condition/', 0, 0, 35), p('/furnace-repair/', 2, 0, 80)];
    expect(rows.sort(worstFirst).map(r => new URL(r.url).pathname)).toEqual(['/furnace-repair/', '/privacy-policy/', '/terms-condition/']);
  });
  it('a long address is cut in the middle, so the end stays readable', () => {
    const long = '/why-retro-installs-are-a-smart-choice-for-older-homes-in-billings-montana-and-nearby-towns/';
    const short = midPath(long, 64);
    expect(short.length).toBe(64);
    expect(midPath(long).length).toBe(84);
    expect(midPath(long).endsWith('older-homes-in-billings-montana-and-nearby-towns/')).toBe(true);
    expect(short).toContain('…');
    expect(short.endsWith('billings-montana-and-nearby-towns/')).toBe(true);
    expect(short.startsWith('/why-retro-installs')).toBe(true);
    expect(midPath('/furnace-repair/')).toBe('/furnace-repair/');
  });
});
