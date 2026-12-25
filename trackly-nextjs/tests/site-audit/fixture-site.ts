/**
 * A tiny website on 127.0.0.1 for the site audit tests. The crawler tests
 * read only these servers: no test ever requests a real site.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CrawlDeps, Fetcher } from '@/lib/site-audit/crawler';

export type Handler = (req: http.IncomingMessage, res: http.ServerResponse, origin: string) => void | Promise<void>;
export interface Site { origin: string; host: string; hits: string[]; close: () => Promise<void> }

/** Start a server. `routes` maps a path to a body (200 text/html), a status, or a handler. */
export async function startSite(routes: Record<string, string | number | Handler>, fallback?: Handler): Promise<Site> {
  const hits: string[] = [];
  let origin = '';
  const server = http.createServer(async (req, res) => {
    const path = (req.url || '/').split('#')[0];
    hits.push(`${req.method} ${path}`);
    const r = routes[path];
    try {
      if (typeof r === 'function') return void await r(req, res, origin);
      if (typeof r === 'number') { res.writeHead(r, { 'content-type': 'text/html' }); return void res.end(`<html><body>HTTP ${r}</body></html>`); }
      if (typeof r === 'string') {
        const type = path.endsWith('.xml') ? 'application/xml' : path.endsWith('.txt') ? 'text/plain' : 'text/html; charset=utf-8';
        res.writeHead(200, { 'content-type': type });
        return void res.end(req.method === 'HEAD' ? undefined : r.replaceAll('{ORIGIN}', origin));
      }
      if (fallback) return void await fallback(req, res, origin);
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('<html><body>Not found</body></html>');
    } catch { try { res.destroy(); } catch { /* closed */ } }
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  origin = `http://127.0.0.1:${port}`;
  return {
    origin, host: `127.0.0.1:${port}`, hits,
    close: () => new Promise<void>(r => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

/** A fetcher that can only reach 127.0.0.1. Anything else throws, so a test cannot leave the machine. */
export const localFetcher: Fetcher = async (url, o) => {
  const u = new URL(url);
  if (u.hostname !== '127.0.0.1') throw Object.assign(new Error(`test fetcher refused ${u.hostname}`), { code: 'ENOTFOUND' });
  return fetch(url, { method: o.method, redirect: o.follow ? 'follow' : 'manual', signal: AbortSignal.timeout(o.timeoutMs), headers: { 'user-agent': o.ua || 'LivesovBot-test' } });
};

export const testDeps = (over: Partial<CrawlDeps> = {}): CrawlDeps => ({
  fetcher: localFetcher,
  sleep: async () => {},
  now: () => Date.now(),
  delayMs: 0,
  timeoutMs: 1500,
  ...over,
});

const words = (n: number, seed = 'heating') => Array.from({ length: n }, (_, i) => `${seed}${i % 37}`).join(' ');

/** One well-made page. Every part can be switched off to make a check fail. */
export function page(o: {
  title?: string; description?: string | null; h1?: string | string[]; body?: string; links?: string[]; canonical?: string | null;
  head?: string; noViewport?: boolean; words?: number; lead?: string | null; seed?: string;
} = {}): string {
  const h1 = o.h1 === undefined ? ['Furnace Repair in Billings'] : Array.isArray(o.h1) ? o.h1 : [o.h1];
  const lead = o.lead === undefined ? 'Platinum HVAC LLC repairs furnaces and air conditioners in Billings and nearby towns, with same day visits, fair prices and licensed technicians you can call today.' : o.lead;
  return `<!doctype html><html lang="en"><head>
<title>${o.title ?? 'Furnace Repair in Billings MT | Platinum HVAC'}</title>
${o.description === null ? '' : `<meta name="description" content="${o.description ?? 'Fast furnace repair in Billings from licensed technicians. Call today.'}">`}
${o.noViewport ? '' : '<meta name="viewport" content="width=device-width, initial-scale=1">'}
${o.canonical === null ? '' : `<link rel="canonical" href="${o.canonical ?? ''}">`}
${o.head ?? ''}
</head><body>
<nav>${(o.links ?? []).map(l => `<a href="${l}">${l}</a>`).join(' ')}</nav>
${h1.map(h => `<h1>${h}</h1>`).join('')}
${lead ? `<p>${lead}</p>` : ''}
<p>${words(o.words ?? 260, o.seed)}</p>
${o.body ?? ''}
<footer><a href="tel:+14065550134">(406) 555-0134</a> Platinum HVAC LLC, 120 Main Street, Billings, MT 59101</footer>
</body></html>`;
}
