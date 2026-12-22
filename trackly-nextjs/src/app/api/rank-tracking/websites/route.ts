/**
 * GET  /api/rank-tracking/websites[?brand=] - the websites and groups (for pickers). With a brand: that
 *      client's websites, plus the account's websites linked to no client (so they can be linked, never hidden).
 * POST /api/rank-tracking/websites[?brand=] {domain} - add a website (with a brand: linked to it; the
 *      brand's own website when no domain is sent).
 */
import { pool } from '@/lib/db';
import { rankCaller, jsonBody, noStore, str, brandScope } from '@/lib/rank-tracking/http';
import { getOrCreateWebsite } from '@/lib/rank-tracking/keywords';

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
  const unlinked = scope
    ? (await pool.query(
      `SELECT w.id, w.domain, (SELECT COUNT(*)::int FROM rt_keywords k WHERE k.website_id = w.id) AS keywords
         FROM rt_websites w WHERE w.account_id = $1 AND w.brand_id IS NULL ORDER BY w.domain`, [c.accountId])).rows
    : undefined;
  return Response.json({ websites: w.rows, groups: g.rows, ...(unlinked ? { unlinked } : {}) }, noStore);
}

export async function POST(request: Request): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const scope = await brandScope(request, c);
  if (scope instanceof Response) return scope;
  const body = await jsonBody(request);
  const site = await getOrCreateWebsite(c.accountId, str(body?.domain, 255) || scope?.domain || '', scope?.brandId);
  if (!site) return Response.json({ error: 'Enter the website domain, like example.com.' }, { status: 400 });
  if (scope && site.brandId !== scope.brandId) return Response.json({ error: 'That website belongs to another client.' }, { status: 403 });
  return Response.json({ website: { id: site.id, domain: site.domain } });
}
