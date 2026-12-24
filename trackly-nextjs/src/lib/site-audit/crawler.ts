/**
 * The site audit crawler.
 *
 * Reads one website from its home page and its sitemap: same host only,
 * robots.txt obeyed, one request at a time with a pause between requests,
 * and a hard page cap. It never runs a page's scripts and never sends a
 * form: plain GET requests of public pages, like a search engine.
 *
 * The crawl is a state machine. `startCrawl` opens the site; `crawlStep`
 * reads pages until the queue is empty, the cap is hit, the site stops
 * answering, or the caller's time is up. The state is plain JSON, so a
 * crawl that is cut off (a deploy, a crash) carries on from where it was.
 *
 * Network access is injected (`CrawlDeps`), so the tests drive the whole
 * crawler against local fixture servers and nothing here can reach a real
 * site from a test.
 */
import { parseRobotsFile, rulesFor, robotsAllow, type RobotsGroup } from './robots';
import { crawlable, emptyFacts, extractPage, normalizeUrl, pageKey, siteHost, type PageFacts } from './html';
import { scorePage, type PageCheckReport } from '@/lib/page-check';
import {
  SITE_AUDIT_DELAY_MS, SITE_AUDIT_FETCH_TIMEOUT_MS, SITE_AUDIT_MAX_CRAWL_MINUTES, SITE_AUDIT_MAX_DELAY_MS,
  SITE_AUDIT_MAX_PAGE_BYTES, SITE_AUDIT_MAX_SITEMAPS, SITE_AUDIT_MAX_SITEMAP_URLS, SITE_AUDIT_PAGE_CAP,
  SITE_AUDIT_ROBOTS_NAME,
} from './constants';

export interface FetchOptions { method: 'GET' | 'HEAD'; timeoutMs: number; maxBytes: number; follow?: boolean }
/** A fetch that does not follow redirects unless `follow` is set. Throws on a network failure. */
export type Fetcher = (url: string, o: FetchOptions) => Promise<Response>;

export interface CrawlDeps {
  fetcher: Fetcher;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Overrides for tests. */
  pageCap?: number;
  delayMs?: number;
  timeoutMs?: number;
  maxCrawlMs?: number;
}

export interface RedirectInfo {
  /** Every address on the way, the first one included. */
  chain: string[];
  loop: boolean;
  /** Final address, when it stayed on the site. */
  to: string | null;
  /** The other host, when the redirect left the site. */
  leaves: string | null;
  status: number;
}

export interface CrawlState {
  origin: string;
  /** Host without www. */
  host: string;
  home: string;
  robotsStatus: number;
  robotsText: string;
  sitemap: { found: boolean; listedInRobots: boolean; count: number; sources: string[] };
  /** Page keys of the sitemap's addresses. */
  sitemapKeys: string[];
  linkQueue: [string, number | null][];
  sitemapQueue: string[];
  seen: string[];
  redirects: Record<string, RedirectInfo>;
  /** Addresses robots.txt told us not to read. */
  robotsBlocked: string[];
  /** Requests made for pages so far. */
  fetched: number;
  crawlMs: number;
  delayMs: number;
  blockedRun: number;
  failRun: number;
  httpToHttps: boolean | null;
  llms: boolean | null;
  /** Set when the crawl was cut short; the audit then ends as partial. */
  stop: string | null;
  done: boolean;
}

export interface Fetched {
  status: number;
  error?: 'timeout' | 'dns' | 'network' | 'too_large' | 'refused';
  location: string | null;
  contentType: string;
  robotsTag: string;
  contentLength: number | null;
  body: string;
  ms: number;
  bytes: number;
}

function classify(e: unknown): Fetched['error'] {
  const err = e as { name?: string; code?: string; message?: string; cause?: { code?: string } } | null;
  const code = err?.code || err?.cause?.code || '';
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError' || /timed? ?out|aborted/i.test(err?.message || '')) return 'timeout';
  if (code === 'DNS_FAILED' || code === 'DNS_EMPTY' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns';
  if (code === 'TOO_LARGE') return 'too_large';
  if (code === 'HOST_BLOCKED' || code === 'IP_BLOCKED' || code === 'PROTOCOL_BLOCKED' || code === 'INVALID_URL') return 'refused';
  return 'network';
}

/** One request. Never throws: a failure comes back as status 0 with `error`. */
export async function fetchOnce(url: string, deps: CrawlDeps, o: Partial<FetchOptions> & { wantBody?: boolean } = {}): Promise<Fetched> {
  const timeoutMs = o.timeoutMs ?? deps.timeoutMs ?? SITE_AUDIT_FETCH_TIMEOUT_MS;
  const started = deps.now();
  const base: Fetched = { status: 0, location: null, contentType: '', robotsTag: '', contentLength: null, body: '', ms: 0, bytes: 0 };
  try {
    const res = await deps.fetcher(url, { method: o.method ?? 'GET', timeoutMs, maxBytes: o.maxBytes ?? SITE_AUDIT_MAX_PAGE_BYTES, follow: o.follow });
    const cl = Number(res.headers.get('content-length'));
    const out: Fetched = {
      ...base,
      status: res.status,
      location: res.headers.get('location'),
      contentType: (res.headers.get('content-type') || '').toLowerCase(),
      robotsTag: (res.headers.get('x-robots-tag') || '').toLowerCase(),
      contentLength: Number.isFinite(cl) && res.headers.get('content-length') != null ? cl : null,
    };
    const readable = (o.method ?? 'GET') === 'GET' && o.wantBody !== false && res.status === 200;
    if (readable) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), timeoutMs); });
      try { out.body = await Promise.race([res.text(), late]); } finally { if (timer) clearTimeout(timer); }
      out.bytes = Buffer.byteLength(out.body);
    } else {
      try { await res.body?.cancel(); } catch { /* nothing to release */ }
    }
    out.ms = deps.now() - started;
    return out;
  } catch (e) {
    return { ...base, error: classify(e), ms: deps.now() - started };
  }
}

interface PageFetch { requested: string; final: string; chain: string[]; loop: boolean; leaves: string | null; res: Fetched }

/** Fetch an address and walk its redirects by hand (up to 5 hops), staying on the site. */
async function fetchPage(url: string, host: string, deps: CrawlDeps): Promise<PageFetch> {
  const chain = [url];
  let cur = url;
  let res = await fetchOnce(cur, deps);
  for (let hop = 0; hop < 6; hop++) {
    if (res.status < 300 || res.status >= 400 || !res.location) break;
    const next = normalizeUrl(res.location, cur);
    if (!next) break;
    if (chain.includes(next) || hop === 5) return { requested: url, final: cur, chain: [...chain, next], loop: true, leaves: null, res };
    chain.push(next);
    if (siteHost(new URL(next).host) !== host) return { requested: url, final: cur, chain, loop: false, leaves: siteHost(new URL(next).host), res };
    cur = next;
    res = await fetchOnce(cur, deps);
  }
  return { requested: url, final: cur, chain, loop: false, leaves: null, res };
}

export interface PageResult { facts: PageFacts; report: PageCheckReport | null }

function toPage(url: string, res: Fetched, depth: number | null, inSitemap: boolean, host: string): PageResult {
  const common = { depth, inSitemap, ms: res.ms, bytes: res.bytes };
  if (res.error) return { facts: emptyFacts(url, 0, { ...common, error: res.error }), report: null };
  if (res.status !== 200 || !/html/.test(res.contentType || 'text/html') || !res.body) {
    return { facts: emptyFacts(url, res.status, common), report: null };
  }
  const report = scorePage(res.body, url, res.ms);
  const parsed = extractPage(res.body, url, host);
  const facts: PageFacts = {
    ...emptyFacts(url, 200), ...parsed, ...common, status: 200,
    noindex: parsed.noindex || /\bnoindex\b|\bnone\b/.test(res.robotsTag),
    score: report.overallScore,
  };
  return { facts, report };
}

const locs = (xml: string) => [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map(m => m[1].trim().replace(/&amp;/g, '&'));

async function readSitemaps(origin: string, host: string, robotsSitemaps: string[], deps: CrawlDeps): Promise<{ found: boolean; listedInRobots: boolean; sources: string[]; urls: string[] }> {
  const sameSite = (u: string) => { try { return siteHost(new URL(u).host) === host; } catch { return false; } };
  const listed = robotsSitemaps.map(u => normalizeUrl(u, origin)).filter((u): u is string => !!u && sameSite(u));
  const guesses = ['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml'].map(p => origin + p);
  const queue = listed.length ? [...listed] : guesses;
  const sources: string[] = [];
  const urls = new Set<string>();
  const done = new Set<string>();
  let read = 0;
  while (queue.length && read < SITE_AUDIT_MAX_SITEMAPS && urls.size < SITE_AUDIT_MAX_SITEMAP_URLS) {
    const sm = queue.shift()!;
    if (done.has(sm)) continue;
    done.add(sm);
    if (/\.gz$/i.test(sm)) continue;
    const r = await fetchOnce(sm, deps, { follow: true });
    read++;
    if (r.status !== 200 || !/<(urlset|sitemapindex)\b/i.test(r.body)) continue;
    sources.push(sm);
    if (/<sitemapindex\b/i.test(r.body)) {
      for (const child of locs(r.body)) { const n = normalizeUrl(child, sm); if (n && sameSite(n)) queue.push(n); }
    } else {
      for (const u of locs(r.body)) {
        const n = normalizeUrl(u, sm);
        if (n && sameSite(n)) urls.add(n);
        if (urls.size >= SITE_AUDIT_MAX_SITEMAP_URLS) break;
      }
    }
    // A guessed address that worked: stop guessing.
    if (!listed.length && sources.length) { for (const g of guesses) done.add(g); }
    await deps.sleep(deps.delayMs ?? SITE_AUDIT_DELAY_MS);
  }
  return { found: sources.length > 0, listedInRobots: listed.length > 0 && sources.some(s => listed.includes(s)), sources, urls: [...urls] };
}

export type StartResult =
  | { ok: true; state: CrawlState; home: PageResult }
  | { ok: false; reason: string };

/** Plain words for a home page that could not be opened. */
function homeFailure(host: string, f: PageFetch, timeoutMs: number): string | null {
  const r = f.res;
  if (f.leaves) return `${host} sends visitors to ${f.leaves}. If the business moved to that address, change the website in Settings and run the audit again.`;
  if (f.loop) return `${host} redirects in a loop, so the home page never opens.`;
  if (r.error === 'dns') return `We could not find ${host}. Check that the website address is right.`;
  if (r.error === 'timeout') return `${host} took longer than ${Math.round(timeoutMs / 1000)} seconds to answer. The site may be down or very slow.`;
  if (r.error === 'refused') return `${host} is not a public website address.`;
  if (r.error) return `We could not reach ${host}. The site may be down.`;
  if ([401, 403, 406, 429].includes(r.status) || r.status === 503) return `${host} blocked our checker (HTTP ${r.status}). Ask the site's host or firewall to allow LivesovBot, then run the audit again.`;
  if (r.status >= 400) return `The home page of ${host} answered with an error (HTTP ${r.status}).`;
  if (r.status !== 200) return `The home page of ${host} did not open (HTTP ${r.status}).`;
  if (!/html/.test(r.contentType || 'text/html') || !r.body.trim()) return `The home page of ${host} is not a web page we can read.`;
  return null;
}

/**
 * Open the site: home page, robots.txt, sitemap, the http to https check and
 * llms.txt. `website` is the saved address ("example.com" or a full URL).
 */
export async function startCrawl(website: string, deps: CrawlDeps): Promise<StartResult> {
  const raw = String(website || '').trim();
  const hasScheme = /^https?:\/\//i.test(raw);
  const bare = raw.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!bare || !/[.:]/.test(bare)) return { ok: false, reason: 'This website address is not valid. Check it in Settings.' };
  const candidates = hasScheme ? [normalizeUrl(raw.replace(/^(https?:\/\/[^/]+).*$/i, '$1/'))] : [`https://${bare}/`, `http://${bare}/`];
  const host = siteHost(bare);
  const timeoutMs = deps.timeoutMs ?? SITE_AUDIT_FETCH_TIMEOUT_MS;

  let first: PageFetch | null = null;
  let failure: string | null = null;
  for (const c of candidates) {
    if (!c) continue;
    const f = await fetchPage(c, host, deps);
    const why = homeFailure(host, f, timeoutMs);
    if (!why) { first = f; failure = null; break; }
    failure = failure ?? why;
    // Only a site that did not answer at all over https gets a second try over http.
    if (!f.res.error || f.res.error === 'dns') break;
  }
  if (!first) return { ok: false, reason: failure || `We could not reach ${host}.` };

  const origin = new URL(first.final).origin;
  const delayBase = deps.delayMs ?? SITE_AUDIT_DELAY_MS;

  const robotsRes = await fetchOnce(`${origin}/robots.txt`, deps, { follow: true, maxBytes: 512 * 1024 });
  const robotsOk = robotsRes.status === 200 && !/^\s*<(!doctype|html)/i.test(robotsRes.body);
  const robotsText = robotsOk ? robotsRes.body.slice(0, 200_000) : '';
  const robots = parseRobotsFile(robotsText);
  const mine = rulesFor(robots, SITE_AUDIT_ROBOTS_NAME);
  if (!robotsAllow(mine, '/')) {
    return { ok: false, reason: `The robots.txt file of ${host} tells crawlers not to read the site, so the audit stopped. If that is not wanted, remove the "Disallow: /" line.` };
  }
  const delayMs = Math.min(Math.max(delayBase, (mine.crawlDelay ?? 0) * 1000), Math.max(delayBase, SITE_AUDIT_MAX_DELAY_MS));
  await deps.sleep(delayBase);

  const sm = await readSitemaps(origin, host, robots.sitemaps, deps);

  let httpToHttps: boolean | null = null;
  if (origin.startsWith('https://')) {
    const plain = await fetchOnce(`http://${new URL(origin).host}/`, deps, { wantBody: false });
    if (plain.status >= 300 && plain.status < 400 && plain.location) httpToHttps = /^https:\/\//i.test(new URL(plain.location, origin).toString());
    else if (plain.status === 200) httpToHttps = false;
  }
  const llmsRes = await fetchOnce(`${origin}/llms.txt`, deps, { follow: true, maxBytes: 512 * 1024 });
  const llms = llmsRes.error ? null : llmsRes.status === 200 && llmsRes.body.trim().length > 0 && !/^\s*<(!doctype|html)/i.test(llmsRes.body);

  const sitemapKeys = [...new Set(sm.urls.map(pageKey))];
  const homeKey = pageKey(first.final);
  const home = toPage(first.final, first.res, 0, sitemapKeys.includes(homeKey), host);
  const state: CrawlState = {
    origin, host, home: first.final,
    robotsStatus: robotsOk ? 200 : (robotsRes.status === 200 ? 404 : robotsRes.status),
    robotsText,
    sitemap: { found: sm.found, listedInRobots: sm.listedInRobots, count: sm.urls.length, sources: sm.sources },
    sitemapKeys,
    linkQueue: [],
    sitemapQueue: sm.urls.filter(crawlable),
    seen: [homeKey],
    redirects: {},
    robotsBlocked: [],
    fetched: 1,
    crawlMs: 0,
    delayMs,
    blockedRun: 0,
    failRun: 0,
    httpToHttps,
    llms,
    stop: null,
    done: false,
  };
  if (first.chain.length > 1) state.redirects[first.requested] = { chain: first.chain, loop: false, to: first.final, leaves: null, status: 200 };
  enqueueLinks(state, home.facts);
  return { ok: true, state, home };
}

function enqueueLinks(state: CrawlState, page: PageFacts): void {
  if (!page.html) return;
  const seen = new Set(state.seen);
  const queued = new Set(state.linkQueue.map(q => pageKey(q[0])));
  for (const link of page.links) {
    if (!crawlable(link)) continue;
    const k = pageKey(link);
    if (seen.has(k) || queued.has(k)) continue;
    queued.add(k);
    state.linkQueue.push([link, page.depth == null ? null : page.depth + 1]);
  }
}

const pagesWord = (n: number) => `${n} ${n === 1 ? 'page' : 'pages'}`;

/** Pages left to read, as far as the crawler knows now. */
export function pagesKnown(state: CrawlState, cap = SITE_AUDIT_PAGE_CAP): number {
  const seen = new Set(state.seen);
  const waiting = new Set<string>();
  for (const [u] of state.linkQueue) { const k = pageKey(u); if (!seen.has(k)) waiting.add(k); }
  for (const u of state.sitemapQueue) { const k = pageKey(u); if (!seen.has(k)) waiting.add(k); }
  return Math.min(cap, state.fetched + waiting.size);
}

/**
 * Read pages until the crawl is done or `outOfTime()` says stop. Each page
 * goes to `sink` as soon as it is read, so nothing is lost when the process
 * dies. Returns true when the crawl is finished (see `state.stop`).
 */
export async function crawlStep(
  state: CrawlState,
  deps: CrawlDeps,
  sink: (page: PageResult) => Promise<void>,
  outOfTime: () => boolean,
): Promise<boolean> {
  const cap = deps.pageCap ?? SITE_AUDIT_PAGE_CAP;
  const maxMs = deps.maxCrawlMs ?? SITE_AUDIT_MAX_CRAWL_MINUTES * 60_000;
  const robots: RobotsGroup = rulesFor(parseRobotsFile(state.robotsText), SITE_AUDIT_ROBOTS_NAME);
  const sitemap = new Set(state.sitemapKeys);
  const seen = new Set(state.seen);
  const finish = (stop: string | null) => { state.stop = stop; state.done = true; state.seen = [...seen]; return true; };

  while (true) {
    if (state.done) return true;
    let next: [string, number | null] | undefined = state.linkQueue.shift();
    if (!next) { const s = state.sitemapQueue.shift(); if (s) next = [s, null]; }
    if (!next) return finish(null);
    const [url, depth] = next;
    const key = pageKey(url);
    if (seen.has(key)) continue;

    const u = new URL(url);
    if (!robotsAllow(robots, u.pathname + u.search)) {
      seen.add(key);
      if (state.robotsBlocked.length < 50) state.robotsBlocked.push(url);
      continue;
    }
    if (state.fetched >= cap) {
      state.linkQueue.unshift(next);
      return finish(`This site has more than ${cap} pages. The first ${cap} were checked.`);
    }
    if (state.crawlMs >= maxMs) {
      state.linkQueue.unshift(next);
      return finish(`Reading the site took longer than ${Math.round(maxMs / 60_000)} minutes, so the audit stopped after ${pagesWord(state.fetched)}.`);
    }
    if (outOfTime()) { state.linkQueue.unshift(next); state.seen = [...seen]; return false; }

    const t0 = deps.now();
    await deps.sleep(state.delayMs);
    const f = await fetchPage(url, state.host, deps);
    state.fetched++;
    seen.add(key);

    if (f.chain.length > 1) {
      state.redirects[url] = { chain: f.chain, loop: f.loop, to: f.leaves || f.loop ? null : f.final, leaves: f.leaves, status: f.res.status };
    }
    if (!f.loop && !f.leaves) {
      const finalKey = pageKey(f.final);
      if (finalKey === key || !seen.has(finalKey)) {
        seen.add(finalKey);
        const page = toPage(f.final, f.res, depth, sitemap.has(key) || sitemap.has(finalKey), state.host);
        await sink(page);
        // enqueueLinks reads state.seen: keep it current.
        state.seen = [...seen];
        enqueueLinks(state, page.facts);
      }
    }

    const blocked = !f.res.error && [401, 403, 429].includes(f.res.status);
    state.blockedRun = blocked ? state.blockedRun + 1 : 0;
    state.failRun = f.res.error && f.res.error !== 'too_large' ? state.failRun + 1 : 0;
    if (f.res.status === 429) state.delayMs = Math.min(state.delayMs * 2, Math.max(state.delayMs, SITE_AUDIT_MAX_DELAY_MS));
    state.crawlMs += deps.now() - t0;
    if (state.blockedRun >= 5) return finish(`The site started blocking our checker after ${pagesWord(state.fetched - state.blockedRun)}, so the rest could not be read.`);
    if (state.failRun >= 6) return finish(`The site stopped answering after ${pagesWord(state.fetched - state.failRun)}, so the rest could not be read.`);
  }
}

export interface ImageInfo { bytes: number | null; type: string }

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const item = items[i++]; await work(item); }
  }));
}

/**
 * Is each outbound link alive? One light request per link. 404 and 410 mean
 * broken, -1 means the domain does not exist, 0 means we could not tell
 * (many sites refuse automated checks, and that is not a broken link).
 */
export async function checkOutbound(urls: string[], deps: CrawlDeps): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  await pool(urls, 4, async (url) => {
    let r = await fetchOnce(url, deps, { method: 'HEAD', follow: true, timeoutMs: 8_000 });
    if (!r.error && [400, 403, 405, 501].includes(r.status)) r = await fetchOnce(url, deps, { method: 'GET', follow: true, timeoutMs: 8_000, wantBody: false });
    out[url] = r.error === 'dns' ? -1 : r.error ? 0 : r.status;
  });
  return out;
}

/** Size and type of each image file, from a HEAD request. */
export async function checkImages(urls: string[], deps: CrawlDeps): Promise<Record<string, ImageInfo>> {
  const out: Record<string, ImageInfo> = {};
  await pool(urls, 4, async (url) => {
    const r = await fetchOnce(url, deps, { method: 'HEAD', follow: true, timeoutMs: 8_000 });
    if (r.error || r.status !== 200) return;
    out[url] = { bytes: r.contentLength, type: r.contentType.split(';')[0].trim() };
  });
  return out;
}
