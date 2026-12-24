/**
 * The crawler against local fixture sites (127.0.0.1 only): the home page
 * and sitemap are read, robots.txt is obeyed, the crawl stays on one host,
 * the page cap holds, and every way a site can misbehave ends with a plain
 * reason instead of hanging.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { crawlStep, startCrawl, checkOutbound, checkImages, pagesKnown, type PageResult } from '@/lib/site-audit/crawler';
import { page, startSite, testDeps, type Site } from './site-audit/fixture-site';

const open: Site[] = [];
const site = async (...a: Parameters<typeof startSite>) => { const s = await startSite(...a); open.push(s); return s; };
afterEach(async () => { await Promise.all(open.splice(0).map(s => s.close())); });

async function crawlAll(origin: string, deps = testDeps()) {
  const start = await startCrawl(origin, deps);
  if (!start.ok) return { start, pages: [] as PageResult[] };
  const pages: PageResult[] = [start.home];
  const done = await crawlStep(start.state, deps, async p => { pages.push(p); }, () => false);
  expect(done).toBe(true);
  return { start, pages, state: start.state };
}

describe('site audit crawler', () => {
  it('reads the home page, follows links, reads the sitemap and stays on the site', async () => {
    const other = await site({ '/': page() });
    const s = await site({
      '/': page({ links: ['/services/furnace-repair', '/about', `${other.origin}/elsewhere`, '/file.pdf', '/search?q=x', 'mailto:a@b.c', '#top'] }),
      '/services/furnace-repair': page({ links: ['/', '/deep'] }),
      '/about': page({ title: 'About Platinum HVAC in Billings Montana', h1: 'About us' }),
      '/deep': page(),
      '/only-in-sitemap': page(),
      '/robots.txt': 'User-agent: *\nDisallow: /private\nSitemap: {ORIGIN}/sitemap.xml\n',
      '/sitemap.xml': '<urlset><url><loc>{ORIGIN}/</loc></url><url><loc>{ORIGIN}/only-in-sitemap</loc></url><url><loc>{ORIGIN}/private/x</loc></url></urlset>',
      '/llms.txt': '# Platinum HVAC\n',
    });
    const { pages, state } = await crawlAll(s.origin);
    const urls = pages.map(p => new URL(p.facts.url).pathname).sort();
    expect(urls).toEqual(['/', '/about', '/deep', '/only-in-sitemap', '/services/furnace-repair']);
    expect(other.hits).toEqual([]);                                  // never left the site
    expect(s.hits.some(h => h.includes('/private'))).toBe(false);    // robots.txt obeyed
    expect(s.hits.some(h => h.includes('.pdf') || h.includes('/search'))).toBe(false);
    expect(state!.robotsBlocked.map(u => new URL(u).pathname)).toEqual(['/private/x']);
    expect(state!.sitemap).toMatchObject({ found: true, listedInRobots: true, count: 3 });
    expect(state!.llms).toBe(true);
    const by = (p: string) => pages.find(x => new URL(x.facts.url).pathname === p)!.facts;
    expect(by('/').depth).toBe(0);
    expect(by('/about').depth).toBe(1);
    expect(by('/deep').depth).toBe(2);
    expect(by('/only-in-sitemap')).toMatchObject({ depth: null, inSitemap: true });
    expect(by('/').outLinks).toEqual([`${other.origin}/elsewhere`]);
    // The page report is the Page check's own scoring.
    expect(pages[0].report!.categories.length).toBe(5);
    expect(by('/').score).toBe(pages[0].report!.overallScore);
    expect(state!.stop).toBeNull();
  });

  it('a site with no sitemap and no robots.txt is still crawled from its links', async () => {
    const s = await site({ '/': page({ links: ['/a'] }), '/a': page({ links: ['/b'] }), '/b': page() });
    const { pages, state } = await crawlAll(s.origin);
    expect(pages.length).toBe(3);
    expect(state!.sitemap.found).toBe(false);
    expect(state!.robotsStatus).toBe(404);
    expect(state!.llms).toBe(false);
  });

  it('thousands of pages: stops at the cap and says so', async () => {
    let n = 0;
    const s = await site({}, (req, res) => {
      if (/\.(txt|xml)$/.test(req.url!)) { res.writeHead(404); return void res.end(); }
      const i = ++n;
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(page({ links: [`/p${i}a`, `/p${i}b`, `/p${i}c`] }));
    });
    const deps = testDeps({ pageCap: 12 });
    const { pages, state } = await crawlAll(s.origin, deps);
    expect(pages.length).toBe(12);
    expect(state!.fetched).toBe(12);
    expect(state!.stop).toBe('This site has more than 12 pages. The first 12 were checked.');
    expect(pagesKnown(state!, 12)).toBe(12);
    expect(s.hits.filter(h => h.startsWith('GET /p')).length).toBe(11);
  });

  it('a site that is down fails at once with a plain reason', async () => {
    const s = await site({ '/': page() });
    await s.close();
    const r = await startCrawl(s.origin, testDeps());
    expect(r).toEqual({ ok: false, cause: 'network:ECONNREFUSED', reason: `${s.host} refused the connection. The web server may be down, or its firewall blocks our server.` });
  });

  it('a domain that does not exist fails with a plain reason', async () => {
    const r = await startCrawl('no-such-site.example', testDeps());
    expect(r).toEqual({ ok: false, cause: 'dns:ENOTFOUND', reason: 'We could not find no-such-site.example. Check that the website address is right.' });
  });

  it('a slow site times out instead of hanging', async () => {
    const s = await site({ '/': () => { /* never answers */ } });
    const t0 = Date.now();
    const r = await startCrawl(s.origin, testDeps({ timeoutMs: 300 }));
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toContain('took longer than 0 seconds to answer');
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it('a site that blocks bots fails with the status it gave', async () => {
    const s = await site({ '/': 403 });
    const r = await startCrawl(s.origin, testDeps());
    expect(r).toEqual({ ok: false, cause: 'http:403', reason: `${s.host} refused our checker (HTTP 403). The site is up, but its host or firewall does not let LivesovBot in. Ask the site's host or firewall to allow LivesovBot, then run the audit again.` });
  });

  it('a site that starts blocking part way ends the crawl early, with what was read', async () => {
    let n = 0;
    const s = await site({ '/': page({ links: Array.from({ length: 12 }, (_, i) => `/x${i}`) }) }, (req, res) => {
      if (!req.url!.startsWith('/x')) { res.writeHead(404); return void res.end(); }
      if (++n > 2) { res.writeHead(429); return void res.end(); }
      res.writeHead(200, { 'content-type': 'text/html' }); res.end(page());
    });
    const { pages, state } = await crawlAll(s.origin);
    expect(state!.stop).toBe('The site started blocking our checker after 3 pages, so the rest could not be read.');
    expect(pages.filter(p => p.facts.status === 200).length).toBe(3);
    expect(state!.fetched).toBe(8);   // 5 refusals in a row, then it gave up: not all 12
  });

  it('a site that redirects to another host fails and names that host', async () => {
    const target = await site({ '/': page() });
    const s = await site({ '/': (_q, res) => { res.writeHead(301, { location: `${target.origin}/` }); res.end(); } });
    const r = await startCrawl(s.origin, testDeps());
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toBe(`${s.host} sends visitors to ${target.host}. If the business moved to that address, change the website in Settings and run the audit again.`);
    expect(target.hits).toEqual([]);
  });

  it('a home page that redirects in a loop fails', async () => {
    const s = await site({ '/': (_q, res) => { res.writeHead(302, { location: '/b' }); res.end(); }, '/b': (_q, res) => { res.writeHead(302, { location: '/' }); res.end(); } });
    const r = await startCrawl(s.origin, testDeps());
    expect(r).toEqual({ ok: false, cause: 'redirect_loop', reason: `${s.host} redirects in a loop, so the home page never opens.` });
  });

  it('robots.txt that shuts everyone out is obeyed: the audit does not read the site', async () => {
    const s = await site({ '/': page({ links: ['/a'] }), '/a': page(), '/robots.txt': 'User-agent: *\nDisallow: /\n' });
    const r = await startCrawl(s.origin, testDeps());
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toContain('tells crawlers not to read the site');
    expect(s.hits.some(h => h === 'GET /a')).toBe(false);
  });

  it('records redirect chains, loops and dead pages inside the site', async () => {
    const hop = (to: string): import('./site-audit/fixture-site').Handler => (_q, res) => { res.writeHead(301, { location: to }); res.end(); };
    const s = await site({
      '/': page({ links: ['/old', '/loop1', '/gone', '/boom', '/one-hop'] }),
      '/old': hop('/older'), '/older': hop('/new'), '/new': page(),
      '/loop1': hop('/loop2'), '/loop2': hop('/loop1'),
      '/one-hop': hop('/new'),
      '/gone': 404, '/boom': 500,
    });
    const { pages, state } = await crawlAll(s.origin);
    const r = state!.redirects;
    expect(r[`${s.origin}/old`]).toMatchObject({ loop: false, to: `${s.origin}/new` });
    expect(r[`${s.origin}/old`].chain.length).toBe(3);
    expect(r[`${s.origin}/loop1`]).toMatchObject({ loop: true, to: null });
    expect(r[`${s.origin}/one-hop`].chain.length).toBe(2);
    const status = Object.fromEntries(pages.map(p => [new URL(p.facts.url).pathname, p.facts.status]));
    expect(status).toMatchObject({ '/': 200, '/new': 200, '/gone': 404, '/boom': 500 });
    expect(pages.filter(p => new URL(p.facts.url).pathname === '/new').length).toBe(1);   // stored once
  });

  it('stops when its time is up and carries on later from the saved state', async () => {
    const s = await site({ '/': page({ links: ['/a', '/b', '/c', '/d'] }), '/a': page(), '/b': page(), '/c': page(), '/d': page() });
    const deps = testDeps();
    const start = await startCrawl(s.origin, deps);
    if (!start.ok) throw new Error(start.reason);
    const got: string[] = [];
    let calls = 0;
    const first = await crawlStep(start.state, deps, async p => { got.push(p.facts.url); }, () => ++calls > 2);
    expect(first).toBe(false);
    expect(got.length).toBe(2);
    // The state is plain JSON: it goes to the database and comes back.
    const restored = JSON.parse(JSON.stringify(start.state));
    const second = await crawlStep(restored, deps, async p => { got.push(p.facts.url); }, () => false);
    expect(second).toBe(true);
    expect(got.map(u => new URL(u).pathname).sort()).toEqual(['/a', '/b', '/c', '/d']);
    expect(s.hits.filter(h => h === 'GET /a').length).toBe(1);   // nothing read twice
  });

  it('a site that stops answering part way ends early', async () => {
    let n = 0;
    const s = await site({ '/': page({ links: Array.from({ length: 12 }, (_, i) => `/x${i}`) }) }, (req, res) => {
      if (!req.url!.startsWith('/x')) { res.writeHead(404); return void res.end(); }
      if (++n > 1) return void req.socket.destroy();
      res.writeHead(200, { 'content-type': 'text/html' }); res.end(page());
    });
    const { state } = await crawlAll(s.origin);
    expect(state!.stop).toBe('The site stopped answering after 2 pages, so the rest could not be read.');
  });

  it('outbound links: 404 is broken, a refusal is not', async () => {
    const s = await site({ '/ok': page(), '/gone': 404, '/forbidden': 403, '/img.jpg': (_q, res) => { res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': '412000' }); res.end(); } });
    const out = await checkOutbound([`${s.origin}/ok`, `${s.origin}/gone`, `${s.origin}/forbidden`, 'https://no-such-site.example/'], testDeps());
    expect(out).toEqual({ [`${s.origin}/ok`]: 200, [`${s.origin}/gone`]: 404, [`${s.origin}/forbidden`]: 403, 'https://no-such-site.example/': -1 });
    const img = await checkImages([`${s.origin}/img.jpg`, `${s.origin}/gone`], testDeps());
    expect(img).toEqual({ [`${s.origin}/img.jpg`]: { bytes: 412000, type: 'image/jpeg' } });
  });
});
