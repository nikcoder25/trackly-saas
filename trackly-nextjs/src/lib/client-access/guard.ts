/**
 * What a client login may reach. Default deny.
 *
 * A client login (an agency's customer, invited for ONE client) holds a
 * session whose token names that one client (`cb`). This file is the whole
 * rule: a short list of read routes, each tied to that client's id. Every
 * other API route, every write, every other client id and every account
 * route is refused with 403.
 *
 * Pure and dependency free: the edge middleware runs it on every request,
 * and the auth library runs it again inside every route handler, so a route
 * the middleware does not see is still covered.
 */

/** Request header the middleware sets (and always strips first) for a verified client login. */
export const CLIENT_BRAND_HEADER = 'x-livesov-client-brand';

/** Claims a client login's access token carries next to `id` (the owning account). */
export interface ClientClaims {
  /** client_access_users.id */
  ca: string;
  /** The one client (brand) this login may read. */
  cb: string;
}

export function clientClaims(payload: unknown): ClientClaims | null {
  const p = payload as { ca?: unknown; cb?: unknown } | null | undefined;
  if (!p || typeof p !== 'object') return null;
  // A token that names a client login but no client is refused everywhere.
  if (p.ca == null && p.cb == null) return null;
  return { ca: typeof p.ca === 'string' ? p.ca : '', cb: typeof p.cb === 'string' ? p.cb : '' };
}

/** The one client a client login is tied to, or null for an account's own session. */
export function clientBrandOf(user: unknown): string | null {
  const c = clientClaims(user);
  return c ? c.cb : null;
}

/** GET /api/brands/<own id>/<one of these>. */
export const CLIENT_BRAND_READS: readonly string[] = [
  '', 'answers', 'competitor-analysis', 'competitor-stats', 'citation-analysis', 'engine-health', 'fanout',
  'prompt-stats', 'prompt-runs', 'prompt-map', 'recommendations', 'rivals', 'sources', 'sov-trend',
  'accuracy', 'facts', 'tracked-prompts', 'run-status', 'report/page', 'report/progress', 'report/history',
];
/** GET /api/brands/<own id>/<prefix>/<one id>. */
const CLIENT_BRAND_READS_BY_ID: readonly string[] = ['run-status', 'report/history'];
/** The one write: building the report PDF to download it. */
const CLIENT_BRAND_POSTS: readonly string[] = ['report/pdf'];
/** GET report/pdf downloads the standard report. */
const CLIENT_BRAND_DOWNLOADS: readonly string[] = ['report/pdf'];

/** GET routes that take the client as `?brandId=`. `true`: also with one id after it. */
const CLIENT_BRANDID_READS: Readonly<Record<string, boolean>> = {
  '/api/page-audits': true, '/api/geo-audits': true, '/api/nap-audits': true,
  // Site audit results: read only. Starting an audit (POST) is refused.
  '/api/site-audits': true,
};
/** GET routes that take the client as `?brand=` (rank tracking). */
const CLIENT_RANK_READS: readonly RegExp[] = [
  /^\/api\/rank\/sites$/,
  /^\/api\/rank\/sites\/[^/]+\/keywords$/,
  /^\/api\/rank\/keywords\/[^/]+\/history$/,
  /^\/api\/rank-tracking\/websites$/,
  /^\/api\/rank-tracking\/websites\/[^/]+$/,
  /^\/api\/rank-tracking\/overview$/,
  /^\/api\/rank-tracking\/keywords\/[^/]+\/history$/,
];
/** Session routes, by method. */
const CLIENT_SESSION: Readonly<Record<string, string>> = {
  '/api/auth/me': 'GET', '/api/auth/logout': 'POST', '/api/auth/refresh': 'POST', '/api/auth/resume': 'GET',
};
/** Public reads that carry no account data. */
const CLIENT_PUBLIC_READS: readonly RegExp[] = [/^\/api\/rank-tracking\/logo\/[^/]+$/, /^\/api\/health$/];

const clean = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
const one = (q: URLSearchParams, k: string) => { const all = q.getAll(k); return all.length === 1 ? all[0] : null; };

/** Every API route a client login can reach, for the docs and the tests. */
export function clientRouteList(): string[] {
  return [
    'GET /api/brands (only its own client)',
    ...CLIENT_BRAND_READS.map(s => `GET /api/brands/:own${s ? '/' + s : ''}`),
    ...CLIENT_BRAND_READS_BY_ID.map(s => `GET /api/brands/:own/${s}/:id`),
    ...CLIENT_BRAND_DOWNLOADS.map(s => `GET /api/brands/:own/${s}`),
    ...CLIENT_BRAND_POSTS.map(s => `POST /api/brands/:own/${s}`),
    ...Object.keys(CLIENT_BRANDID_READS).flatMap(p => [`GET ${p}?brandId=:own`, `GET ${p}/:id?brandId=:own`]),
    'GET /api/nap-audits/:id/pdf?brandId=:own',
    'GET /api/site-audits/:id/pages/:id?brandId=:own',
    'GET /api/rank/sites?brand=:own', 'GET /api/rank/sites/:id/keywords?brand=:own', 'GET /api/rank/keywords/:id/history?brand=:own',
    'GET /api/rank-tracking/websites?brand=:own', 'GET /api/rank-tracking/websites/:id?brand=:own', 'GET /api/rank-tracking/overview?brand=:own',
    'GET /api/rank-tracking/keywords/:id/history?brand=:own',
    ...Object.entries(CLIENT_SESSION).map(([p, m]) => `${m} ${p}`),
    'GET /api/rank-tracking/logo/:accountId', 'GET /api/health',
  ];
}

/**
 * May this client login make this API request? `brandId` is the token's
 * `cb`. False means 403.
 */
export function clientApiAllowed(method: string, pathname: string, search: URLSearchParams, brandId: string): boolean {
  if (!brandId) return false;
  const m = method.toUpperCase();
  const path = clean(pathname);
  // No encoded slashes, dots or odd characters in the path: nothing to normalize around.
  if (/%|\.\.|\/\/|\\/.test(pathname)) return false;
  const read = m === 'GET' || m === 'HEAD';

  if (CLIENT_SESSION[path]) return CLIENT_SESSION[path] === m || (read && CLIENT_SESSION[path] === 'GET');
  if (!read && m !== 'POST') return false;

  if (path === '/api/brands') return read;
  if (path.startsWith('/api/brands/')) {
    const rest = path.slice('/api/brands/'.length);
    const cut = rest.indexOf('/');
    const id = cut === -1 ? rest : rest.slice(0, cut);
    const sub = cut === -1 ? '' : rest.slice(cut + 1);
    if (id !== brandId) return false;
    if (m === 'POST') return CLIENT_BRAND_POSTS.includes(sub);
    if (CLIENT_BRAND_READS.includes(sub) || CLIENT_BRAND_DOWNLOADS.includes(sub)) return true;
    return CLIENT_BRAND_READS_BY_ID.some(p => sub.startsWith(p + '/') && /^[^/]+$/.test(sub.slice(p.length + 1)));
  }
  if (!read) return false;

  for (const [base, byId] of Object.entries(CLIENT_BRANDID_READS)) {
    if (path === base || (byId && path.startsWith(base + '/') && /^[^/]+$/.test(path.slice(base.length + 1)))) {
      // Its own client and nothing wider: never the unlinked list.
      return one(search, 'brandId') === brandId && !search.has('unlinked') && !search.has('siteId');
    }
  }
  // One page of a site audit.
  if (/^\/api\/site-audits\/[^/]+\/pages\/[^/]+$/.test(path)) return one(search, 'brandId') === brandId && !search.has('siteId');
  // The listings audit as a PDF.
  if (/^\/api\/nap-audits\/[^/]+\/pdf$/.test(path)) return one(search, 'brandId') === brandId;
  if (CLIENT_RANK_READS.some(r => r.test(path))) {
    // Its own client's website: never an own website (`site=`) or another domain.
    return one(search, 'brand') === brandId && !search.has('site') && !search.has('domain');
  }
  return CLIENT_PUBLIC_READS.some(r => r.test(path));
}

/** Dashboard pages a client login may open. Anything else goes to the Overview. */
const CLIENT_PAGES: readonly RegExp[] = [
  /^\/dashboard$/,
  /^\/dashboard\/rank-tracking(\/overview)?$/,
  /^\/dashboard\/(prompts|mentions|proof|fanout)$/,
  /^\/dashboard\/competitors(\/(trend|engines))?$/,
  /^\/dashboard\/citations$/,
  /^\/dashboard\/(recommendations|accuracy)$/,
  /^\/dashboard\/reports$/,
  /^\/dashboard\/audits(\/(page|city|listings))?$/,
  // The two old list addresses only forward to the Audits tabs above.
  /^\/dashboard\/(geo-audits|nap-audits)(\/[^/]+)?$/,
  /^\/dashboard\/audits\/page\/[^/]+$/,
  // A past site audit and the report of one of its pages.
  /^\/dashboard\/audits\/site\/[^/]+(\/[^/]+)?$/,
];

/** True when a client login may open this page. Pages outside the app (marketing, login) are not its concern. */
export function clientPageAllowed(pathname: string): boolean {
  const path = clean(pathname);
  const app = path.startsWith('/dashboard') || path.startsWith('/onboarding') || path.startsWith('/admin-backend') || path.startsWith('/oauth');
  if (!app) return true;
  return CLIENT_PAGES.some(r => r.test(path));
}
