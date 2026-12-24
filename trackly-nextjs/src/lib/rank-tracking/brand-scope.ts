/**
 * Rank tracking per client (brand).
 *
 * Each rank tracking website belongs to at most one brand (rt_websites.brand_id).
 * The client picked in the sidebar sends ?brand=<id>; every route then reads
 * and acts on that brand's websites only.
 *
 * Linking: a website with no brand is linked to the brand of the same
 * account whose website has the same domain (protocol, www, path and case
 * ignored). Exactly one such brand, or the website stays unlinked. A link is
 * never changed or removed here, and an unlinked website keeps every keyword
 * and check: it is listed, never hidden or deleted.
 *
 * A website with no brand is one of the account owner's own websites. That
 * is decided when it is read (brand_id IS NULL), so no stored row changes.
 * It has its own view (?site=<website id>) and is never shown inside a
 * client's pages. owner_kind = 'own' records that the owner chose this in
 * the website settings: such a website is not linked by domain again.
 */
import { pool } from '@/lib/db';
import { logger } from '@/lib/logger';
import { normalizeDomain } from './domain';
import { autoAuditOwnSite } from '@/lib/site-audit/auto';

export interface BrandRef { id: string; name: string; website: string }

/** The account's brands with their normalised website domain. */
export async function accountBrands(accountId: string): Promise<(BrandRef & { domain: string })[]> {
  const r = await pool.query<{ id: string; name: string | null; website: string | null }>(
    `SELECT id, data->>'name' AS name, data->>'website' AS website FROM brands WHERE user_id = $1 ORDER BY created_at`, [accountId]);
  return r.rows.map((b) => ({ id: b.id, name: b.name || '', website: b.website || '', domain: normalizeDomain(b.website) }));
}

/** The one brand whose website is this domain, or null (none, or more than one). */
export function brandForDomain<B extends { id: string; domain: string }>(brands: B[], domain: string): B | null {
  const d = normalizeDomain(domain);
  if (!d) return null;
  const hits = brands.filter((b) => b.domain && b.domain === d);
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Link the account's unlinked websites to brands by domain (see the header).
 * Returns how many were linked. Safe to run any number of times.
 */
export async function linkUnlinkedSites(accountId: string): Promise<number> {
  const sites = await pool.query<{ id: string; domain: string }>(
    `SELECT id, domain FROM rt_websites WHERE account_id = $1 AND brand_id IS NULL AND owner_kind IS DISTINCT FROM 'own'`, [accountId]);
  if (!sites.rows.length) return 0;
  const brands = await accountBrands(accountId);
  let n = 0;
  for (const s of sites.rows) {
    const b = brandForDomain(brands, s.domain);
    if (!b) continue;
    const u = await pool.query(`UPDATE rt_websites SET brand_id = $2 WHERE id = $1 AND brand_id IS NULL`, [s.id, b.id]);
    n += u.rowCount || 0;
  }
  return n;
}

/** Every account with an unlinked website: link what matches. Used by the one-off data fix. */
export async function linkAllUnlinkedSites(): Promise<number> {
  const a = await pool.query<{ account_id: string }>(`SELECT DISTINCT account_id FROM rt_websites WHERE brand_id IS NULL AND owner_kind IS DISTINCT FROM 'own'`);
  let n = 0;
  for (const row of a.rows) {
    try { n += await linkUnlinkedSites(row.account_id); } catch (e) { logger.warn('rank.link_sites_failed', { accountId: row.account_id, err: (e as Error).message }); }
  }
  return n;
}

export interface BrandScope {
  /** The client's brand id; '' in an own website's scope (see `own`). */
  brandId: string;
  /** True when the scope is one of the owner's own websites (no client). */
  own?: boolean;
  name: string;
  /** The brand's own website domain ('' when it has none set). */
  domain: string;
  /** Rank tracking websites linked to this brand. */
  websiteIds: string[];
}

/** The brand's scope, or null when the brand is not on this account. */
export async function loadBrandScope(accountId: string, brandId: string): Promise<BrandScope | null> {
  const b = await pool.query<{ id: string; name: string | null; website: string | null }>(
    `SELECT id, data->>'name' AS name, data->>'website' AS website FROM brands WHERE id = $1 AND user_id = $2`, [brandId, accountId]);
  if (!b.rows.length) return null;
  await linkUnlinkedSites(accountId);
  const w = await pool.query<{ id: string }>(`SELECT id FROM rt_websites WHERE account_id = $1 AND brand_id = $2 ORDER BY domain`, [accountId, brandId]);
  return { brandId, name: b.rows[0].name || '', domain: normalizeDomain(b.rows[0].website), websiteIds: w.rows.map((x) => x.id) };
}

export interface OwnSite { id: string; domain: string; keywords: number }

/** The account's own websites: tracked websites that belong to no client. */
export async function ownSites(accountId: string): Promise<OwnSite[]> {
  await linkUnlinkedSites(accountId);
  const r = await pool.query<OwnSite>(
    `SELECT w.id, w.domain, (SELECT COUNT(*)::int FROM rt_keywords k WHERE k.website_id = w.id) AS keywords
       FROM rt_websites w WHERE w.account_id = $1 AND w.brand_id IS NULL ORDER BY w.domain`, [accountId]);
  return r.rows;
}

/** The scope of one own website, or null when it is not on this account or belongs to a client. */
export async function loadSiteScope(accountId: string, websiteId: string): Promise<BrandScope | null> {
  await linkUnlinkedSites(accountId);
  const w = await pool.query<{ id: string; domain: string }>(
    `SELECT id, domain FROM rt_websites WHERE id = $1 AND account_id = $2 AND brand_id IS NULL`, [websiteId, accountId]);
  if (!w.rows.length) return null;
  return { brandId: '', own: true, name: w.rows[0].domain, domain: w.rows[0].domain, websiteIds: [w.rows[0].id] };
}

/**
 * Websites a client's page may offer to link: no client yet, not set as an
 * own website, and the same domain as the client's own website. Anything
 * else is none of this client's business and is not listed there.
 */
export async function linkableSites(accountId: string, scope: BrandScope): Promise<OwnSite[]> {
  if (scope.own || !scope.domain) return [];
  const r = await pool.query<OwnSite>(
    `SELECT w.id, w.domain, (SELECT COUNT(*)::int FROM rt_keywords k WHERE k.website_id = w.id) AS keywords
       FROM rt_websites w WHERE w.account_id = $1 AND w.brand_id IS NULL AND w.owner_kind IS DISTINCT FROM 'own' ORDER BY w.domain`, [accountId]);
  return r.rows.filter((s) => normalizeDomain(s.domain) === scope.domain);
}

export type SiteOwner = { kind: 'own' } | { kind: 'client'; brandId: string };

/**
 * "Whose site is this?" from the website settings. Only the link changes:
 * keywords, checks, alerts, reports and schedules stay on the website.
 * Returns false when the website or the client is not on this account.
 */
export async function setSiteOwner(accountId: string, websiteId: string, owner: SiteOwner): Promise<boolean> {
  if (owner.kind === 'client') {
    const b = await pool.query(`SELECT 1 FROM brands WHERE id = $1 AND user_id = $2`, [owner.brandId, accountId]);
    if (!b.rows.length) return false;
    const r = await pool.query(`UPDATE rt_websites SET brand_id = $3, owner_kind = NULL WHERE id = $1 AND account_id = $2`, [websiteId, accountId, owner.brandId]);
    return (r.rowCount || 0) > 0;
  }
  const r = await pool.query(`UPDATE rt_websites SET brand_id = NULL, owner_kind = 'own' WHERE id = $1 AND account_id = $2`, [websiteId, accountId]);
  // Now one of the owner's own websites: its first site audit starts by itself (only if it never had one).
  if ((r.rowCount || 0) > 0) await autoAuditOwnSite(accountId, websiteId, true);
  return (r.rowCount || 0) > 0;
}

/** True when the website is in scope (no scope = the whole account). */
export const siteInScope = (scope: BrandScope | undefined, websiteId: string | null | undefined): boolean =>
  !scope || (!!websiteId && scope.websiteIds.includes(websiteId));

/** The ids that belong to keywords of in-scope websites of the account. */
export async function keywordIdsInScope(accountId: string, scope: BrandScope | undefined, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const r = await pool.query<{ id: string }>(
    `SELECT k.id FROM rt_keywords k JOIN rt_websites w ON w.id = k.website_id
      WHERE w.account_id = $1 AND k.id = ANY($2::text[]) AND ($3::text[] IS NULL OR k.website_id = ANY($3::text[]))`,
    [accountId, ids, scope ? scope.websiteIds : null]);
  return r.rows.map((x) => x.id);
}

/** The site filter the read queries take: a brand's linked websites, a domain (classic ?domain=), or undefined for every website. */
export type SiteFilter = string | { websiteIds: string[] } | undefined;

/** Keep the websites (and their rows) the filter allows. An empty domain matches nothing. */
export function filterSites<S extends { id: string; domain: string }, R extends { website_id: string }>(sites: S[], rows: R[], f: SiteFilter, matches: (a: string, b: string) => boolean): { sites: S[]; rows: R[] } {
  if (f === undefined) return { sites, rows };
  const kept = typeof f === 'string' ? sites.filter((s) => !!f && matches(s.domain, f)) : sites.filter((s) => f.websiteIds.includes(s.id));
  const ids = new Set(kept.map((s) => s.id));
  return { sites: kept, rows: rows.filter((r) => ids.has(r.website_id)) };
}

/**
 * True when a client login only reaches the brand's websites: every listed
 * website (or every listed group's website) is one of the brand's. A login
 * that also reaches another client's website is not shown or changed from
 * this brand's view.
 */
export function clientLoginInScope(scope: BrandScope | undefined, row: { scope: string; website_ids: string[]; group_ids: string[] }, groupSite: Map<string, string>): boolean {
  if (!scope) return true;
  if (row.scope === 'groups') return row.group_ids.length > 0 && row.group_ids.every((g) => scope.websiteIds.includes(groupSite.get(g) || ''));
  return row.website_ids.length > 0 && row.website_ids.every((w) => scope.websiteIds.includes(w));
}
