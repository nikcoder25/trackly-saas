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
import { crawlable, emptyFacts, extractPage, looksLikeChallenge, normalizeUrl, pageKey, siteHost, type PageFacts } from './html';
import { scorePage, type PageCheckReport } from '@/lib/page-check';
import {
  SITE_AUDIT_DELAY_MS, SITE_AUDIT_FETCH_TIMEOUT_MS, SITE_AUDIT_MAX_CRAWL_MINUTES, SITE_AUDIT_MAX_DELAY_MS,
  SITE_AUDIT_MAX_PAGE_BYTES, SITE_AUDIT_MAX_SITEMAPS, SITE_AUDIT_MAX_SITEMAP_URLS, SITE_AUDIT_PAGE_CAP,
  SITE_AUDIT_ROBOTS_NAME, SITE_AUDIT_UA, SITE_AUDIT_UA_LONG,
} from './constants';

export interface FetchOptions { method: 'GET' | 'HEAD'; timeoutMs: number; maxBytes: number; follow?: boolean; /** The checker name to send. Defaults to SITE_AUDIT_UA. */ ua?: string }
/** A fetch that does not follow redirects unless `follow` is set. Throws on a network failure. */
export type Fetcher = (url: string, o: FetchOptions) => Promise<Response>;

export interface CrawlDeps {
  fetcher: Fetcher;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** The checker name this audit settled on (see startCrawl). */
  ua?: string;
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
  /** Why the llms.txt address does not count as an llms.txt file. */
  llmsNote?: string;
  /** The checker name the site answered to. Kept for the whole audit. */
  ua?: string;
  /** Set when the crawl was cut short; the audit then ends as partial. */
  stop: string | null;
  done: boolean;
}

export interface Fetched {
  status: number;
  error?: 'timeout' | 'dns' | 'network' | 'too_large' | 'refused';
  /** The raw error code behind `error` (ECONNRESET, ENOTFOUND, CERT_HAS_EXPIRED ...), when there is one. */
  code?: string;
  location: string | null;
  contentType: string;
  robotsTag: string;
  contentLength: number | null;
  body: string;
  ms: number;
  bytes: number;
}

/** The raw code of a failed request, for the stored cause. Letters, digits and _ only. */
function rawCode(e: unknown): string {
  const err = e as { name?: string; code?: unknown; cause?: { code?: unknown; name?: string } } | null;
  const c = err?.code ?? err?.cause?.code ?? err?.cause?.name ?? err?.name ?? '';
  return String(c).replace(/[^A-Za-z0-9_]/g, '').slice(0, 40);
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
    const res = await deps.fetcher(url, { method: o.method ?? 'GET', timeoutMs, maxBytes: o.maxBytes ?? SITE_AUDIT_MAX_PAGE_BYTES, follow: o.follow, ua: deps.ua });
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
    return { ...base, error: classify(e), code: rawCode(e), ms: deps.now() - started };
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
  /** `cause` is the raw reason, kept on the audit so a failure can be diagnosed later. */
  | { ok: false; reason: string; cause: string };

const ALLOW = 'Ask the site\'s host or firewall to allow LivesovBot, then run the audit again.';
/** The other side hung up: reset, closed socket, empty reply. */
const DROPPED_CODE = /^(ECONNRESET|EPIPE|ECONNABORTED|UND_ERR_SOCKET|UND_ERR_CLOSED|HPE_)/;
const TLS_CODE = /^(CERT_|ERR_TLS|ERR_SSL|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|EPROTO)/;

/**
 * Plain words for a home page that could not be opened, with the raw cause.
 * Each case says what really happened. "May be down" is only said when the
 * site did not answer in time, never for a refusal.
 */
export function homeFailure(host: string, f: { leaves: string | null; loop: boolean; res: Fetched }, timeoutMs: number): { reason: string; cause: string } | null {
  const r = f.res;
  const code = r.code ? `:${r.code}` : '';
  if (f.leaves) return { cause: `redirect:${f.leaves}`, reason: `${host} sends visitors to ${f.leaves}. If the business moved to that address, change the website in Settings and run the audit again.` };
  if (f.loop) return { cause: 'redirect_loop', reason: `${host} redirects in a loop, so the home page never opens.` };
  if (r.error === 'dns') return { cause: `dns${code}`, reason: `We could not find ${host}. Check that the website address is right.` };
  if (r.error === 'timeout') return { cause: `timeout${code}`, reason: `${host} took longer than ${Math.round(timeoutMs / 1000)} seconds to answer. The site may be down or very slow.` };
  if (r.error === 'refused') return { cause: `not_public${code}`, reason: `${host} is not a public website address.` };
  if (r.error === 'too_large') return { cause: 'too_large', reason: `The home page of ${host} is too large to read.` };
  if (r.error) {
    if (TLS_CODE.test(r.code || '')) return { cause: `tls${code}`, reason: `${host} has a problem with its security certificate, so a secure connection could not be made (${r.code}). Ask the site's host to fix or renew the certificate.` };
    if (r.code === 'ECONNREFUSED') return { cause: `network${code}`, reason: `${host} refused the connection. The web server may be down, or its firewall blocks our server.` };
    if (DROPPED_CODE.test(r.code || '')) return { cause: `network${code}`, reason: `${host} closed the connection without answering our checker (LivesovBot). The site can still be up for visitors: a firewall may drop bots it does not know. ${ALLOW}` };
    return { cause: `network${code}`, reason: `We could not connect to ${host}${r.code ? ` (${r.code})` : ''}. The site did not give our checker an answer, so we cannot say more than that.` };
  }
  if (r.status === 401) return { cause: 'http:401', reason: `${host} asks for a login before it shows the home page (HTTP 401), so our checker could not read it.` };
  if (r.status === 403 || r.status === 406) return { cause: `http:${r.status}`, reason: `${host} refused our checker (HTTP ${r.status}). The site is up, but its host or firewall does not let LivesovBot in. ${ALLOW}` };
  if (r.status === 429) return { cause: 'http:429', reason: `${host} told our checker it was asking too often (HTTP 429). It will be tried again later. If this keeps happening, ask the site's host to allow LivesovBot.` };
  if (r.status === 503) return { cause: 'http:503', reason: `${host} answered "service unavailable" (HTTP 503). The site may be down for a moment, or a firewall is holding bots back. ${ALLOW}` };
  if (r.status >= 400) return { cause: `http:${r.status}`, reason: `The home page of ${host} answered with an error (HTTP ${r.status}).` };
  if (r.status !== 200) return { cause: `http:${r.status}`, reason: `The home page of ${host} did not open (HTTP ${r.status}).` };
  if (!/html/.test(r.contentType || 'text/html') || !r.body.trim()) return { cause: 'not_html', reason: `The home page of ${host} is not a web page we can read.` };
  if (looksLikeChallenge(r.body)) return { cause: 'challenge', reason: `${host} showed our checker a "checking your browser" page in place of the home page. The site is up, but its firewall holds bots back. ${ALLOW}` };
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
  if (!bare || !/[.:]/.test(bare)) return { ok: false, reason: 'This website address is not valid. Check it in Settings.', cause: 'invalid_address' };
  const candidates = hasScheme ? [normalizeUrl(raw.replace(/^(https?:\/\/[^/]+).*$/i, '$1/'))] : [`https://${bare}/`, `http://${bare}/`];
  const host = siteHost(bare);
  const timeoutMs = deps.timeoutMs ?? SITE_AUDIT_FETCH_TIMEOUT_MS;

  let first: PageFetch | null = null;
  let failure: { reason: string; cause: string } | null = null;
  // The plain name first. The long form is tried once, and only when the site
  // gave no HTTP answer at all to the plain name. A refusal (403 and the like)
  // is an answer: it is reported, never worked around.
  const names = deps.ua ? [deps.ua] : [SITE_AUDIT_UA, SITE_AUDIT_UA_LONG];
  names: for (const name of names) {
    deps.ua = name;
    let dropped = false;
    for (const c of candidates) {
      if (!c) continue;
      const f = await fetchPage(c, host, deps);
      const why = homeFailure(host, f, timeoutMs);
      if (!why) { first = f; failure = null; break names; }
      failure = failure ?? why;
      // Only a site that did not answer at all over https gets a second try over http.
      if (!f.res.error || f.res.error === 'dns') break names;
      if (f.res.error === 'network') dropped = true;
    }
    if (!dropped) break;
  }
  if (!first) return { ok: false, reason: failure?.reason || `We could not reach ${host}.`, cause: failure?.cause || 'unknown' };

  const origin = new URL(first.final).origin;
  const delayBase = deps.delayMs ?? SITE_AUDIT_DELAY_MS;

  const robotsRes = await fetchOnce(`${origin}/robots.txt`, deps, { follow: true, maxBytes: 512 * 1024 });
  const robotsOk = robotsRes.status === 200 && !/^\s*<(!doctype|html)/i.test(robotsRes.body);
  const robotsText = robotsOk ? robotsRes.body.slice(0, 200_000) : '';
  const robots = parseRobotsFile(robotsText);
  const mine = rulesFor(robots, SITE_AUDIT_ROBOTS_NAME);
  if (!robotsAllow(mine, '/')) {
    return { ok: false, cause: 'robots_disallow', reason: `The robots.txt file of ${host} tells crawlers not to read the site, so the audit stopped. If that is not wanted, remove the "Disallow: /" line.` };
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
  const llmsVerdict = llmsRes.error ? null : judgeLlmsTxt(llmsRes.status, llmsRes.contentType, llmsRes.body);
  const llms = llmsVerdict ? llmsVerdict.ok : null;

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
    llmsNote: llmsVerdict && !llmsVerdict.ok ? llmsVerdict.note : undefined,
    ua: deps.ua,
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

    // A firewall's "checking your browser" page is a block too, even with status 200.
    const blocked = !f.res.error && ([401, 403, 429].includes(f.res.status) || (f.res.status === 200 && looksLikeChallenge(f.res.body)));
    state.blockedRun = blocked ? state.blockedRun + 1 : 0;
    state.failRun = f.res.error && f.res.error !== 'too_large' ? state.failRun + 1 : 0;
    if (f.res.status === 429) state.delayMs = Math.min(state.delayMs * 2, Math.max(state.delayMs, SITE_AUDIT_MAX_DELAY_MS));
    state.crawlMs += deps.now() - t0;
    if (state.blockedRun >= 5) return finish(`The site started blocking our checker after ${pagesWord(state.fetched - state.blockedRun)}, so the rest could not be read.`);
    if (state.failRun >= 6) return finish(`The site stopped answering after ${pagesWord(state.fetched - state.failRun)}, so the rest could not be read.`);
  }
}

/**
 * Is the answer at /llms.txt really an llms.txt file? A site with no such
 * file often answers 200 with its home page or a "not found" page, and that
 * must not pass. The file is plain text (markdown): it is not HTML, and it
 * has a "# Title" line or at least one markdown link.
 */
export function judgeLlmsTxt(status: number, contentType: string, body: string): { ok: true } | { ok: false; note: string } {
  if (status !== 200) return { ok: false, note: 'The site has no llms.txt file.' };
  const text = body.trim();
  if (!text) return { ok: false, note: 'The llms.txt address answers, but the file is empty.' };
  if (/html/i.test(contentType) || /^\s*<(!doctype|html|head|body)\b/i.test(text) || /<(html|body|div|script)\b/i.test(text.slice(0, 4000))) {
    return { ok: false, note: 'The site has no llms.txt file: the llms.txt address shows a web page, not a text file.' };
  }
  const hasTitle = /^#{1,2}\s+\S/m.test(text);
  const hasLink = /\[[^\]]+\]\(https?:\/\/[^)\s]+\)|^\s*[-*]\s+https?:\/\//m.test(text);
  if (!hasTitle && !hasLink) return { ok: false, note: 'The llms.txt address answers with text that is not in the llms.txt format (no "# Title" line and no links).' };
  return { ok: true };
}

export interface ImageInfo { bytes: number | null; type: string }

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const item = items[i++]; await work(item); }
  }));
}

const BOT_WALLED = /(^|\.)(facebook\.com|fb\.com|instagram\.com|twitter\.com|x\.com|linkedin\.com|tiktok\.com|pinterest\.com|yelp\.com|nextdoor\.com)$/i;
/** Sites that show a bot an error for a page a person can open. */
export function answersBotsDifferently(url: string): boolean {
  try { return BOT_WALLED.test(new URL(url).hostname); } catch { return false; }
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
    // A light HEAD can be answered differently from a real visit. Before a link counts as broken, ask once with GET.
    if (!r.error && [400, 403, 404, 405, 410, 501].includes(r.status)) r = await fetchOnce(url, deps, { method: 'GET', follow: true, timeoutMs: 8_000, wantBody: false });
    // The big social networks answer bots with "not found" for pages people can open. Their answer tells us nothing, so it is "could not tell", never "broken".
    if (!r.error && r.status >= 400 && answersBotsDifferently(url)) { out[url] = 0; return; }
    out[url] = r.error === 'dns' ? -1 : r.error ? 0 : r.status;
  });
  return out;
}

/** Size and type of each image file, from a HEAD request. */
export async function checkImages(urls: string[], deps: CrawlDeps): Promise<Record<string, ImageInfo>> {
  const out: Record<string, ImageInfo> = {};
  await pool(urls, 4, async (url) => {
    let r = await fetchOnce(url, deps, { method: 'HEAD', follow: true, timeoutMs: 8_000 });
    // Some image hosts do not answer HEAD, or leave the size out. Ask once more with GET and read only the headers.
    if (r.error || r.status !== 200 || r.contentLength == null) {
      const g = await fetchOnce(url, deps, { method: 'GET', follow: true, timeoutMs: 8_000, wantBody: false });
      if (!g.error && g.status === 200) r = g;
    }
    if (r.error || r.status !== 200) return;
    out[url] = { bytes: r.contentLength, type: r.contentType.split(';')[0].trim() };
  });
  return out;
}
