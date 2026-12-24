/**
 * GET  /api/rank-tracking/websites[?brand=|?site=] - the websites and groups (for pickers). With a brand: that
 *      client's websites, plus `unlinked`: websites with no client whose domain is this client's own (so they
 *      can be linked). Other websites with no client are the owner's own websites and are not listed here
 *      (GET /api/rank-tracking/own-sites).
 * POST /api/rank-tracking/websites[?brand=] {domain} - add a website (with a brand: linked to it; the
 *      brand's own website when no domain is sent).
 */
import { requestClientBrand } from '@/lib/client-access/request';
import { pool } from '@/lib/db';
import { rankCaller, jsonBody, noStore, str, brandScope } from '@/lib/rank-tracking/http';
import { getOrCreateWebsite } from '@/lib/rank-tracking/keywords';
import { linkableSites } from '@/lib/rank-tracking/brand-scope';

export async function GET(request: Request): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  const ids = scope ? scope.websiteIds : null;
  const w = await pool.query(
    `SELECT id, domain FROM rt_websites WHERE account_id = $1 AND ($2::text[] IS NULL OR id = ANY($2::text[])) ORDER BY domain`, [c.accountId, ids]);
  const g = await pool.query(
    `SELECT g.id, g.name, g.website_id AS "websiteId" FROM rt_groups g JOIN rt_websites w ON w.id = g.website_id
      WHERE w.account_id = $1 AND ($2::text[] IS NULL OR w.id = ANY($2::text[])) ORDER BY g.name`, [c.accountId, ids]);
  // Websites not linked to a client are the agency's to link, not a client login's to see.
  const unlinked = scope && !scope.own && !(await requestClientBrand()) ? await linkableSites(c.accountId, scope) : undefined;
  return Response.json({ websites: w.rows, groups: g.rows, ...(unlinked ? { unlinked } : {}) }, noStore);
}

export async function POST(request: Request): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  // An own website's view is that one website: nothing is added from it.
  if (scope?.own) return Response.json({ error: 'This view shows one website. Pick a client to add a website for them.' }, { status: 400 });
  const body = await jsonBody(request);
  const site = await getOrCreateWebsite(c.accountId, str(body?.domain, 255) || scope?.domain || '', scope?.brandId);
  if (!site) return Response.json({ error: 'Enter the website domain, like example.com.' }, { status: 400 });
  if (scope && !site.brandId) return Response.json({ error: 'That website is set as your own website. Change whose site it is in its settings.' }, { status: 403 });
  if (scope && site.brandId !== scope.brandId) return Response.json({ error: 'That website belongs to another client.' }, { status: 403 });
  return Response.json({ website: { id: site.id, domain: site.domain } });
}
