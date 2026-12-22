/**
 * Pure helpers for the v3 Audits area (Page check, By city, Listings).
 *
 * No React, no DB: the API routes and the pages share these so the
 * read-time client link rule, the Listings stats and the date wording are
 * one rule each, and unit tests can assert them directly.
 */

/* ─────────────────────────── client link rule ─────────────────────────── */

/** Host of a URL or bare domain, lower case, without a leading "www.". '' when unreadable. */
export function hostKey(input: string | null | undefined): string {
  const raw = String(input ?? '').trim();
  if (!raw) return '';
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  } catch {
    return '';
  }
}

export interface LinkableBrand {
  id: string;
  website?: string | null;
}

/**
 * Read-time link for an audit that was saved with no client: the audit's
 * domain must equal (after dropping "www.") the website domain of exactly
 * one client on the same account. No match, or two or more clients on the
 * same domain, returns null and the audit stays "Not linked to a client".
 * Nothing is written: the stored row keeps brand_id NULL.
 */
export function linkByDomain(auditUrlOrHost: string | null | undefined, brands: LinkableBrand[]): string | null {
  const host = hostKey(auditUrlOrHost);
  if (!host) return null;
  const hits = brands.filter((b) => hostKey(b.website) === host);
  return hits.length === 1 ? hits[0].id : null;
}

/** Where a stored audit shows: the client it belongs to, or 'unlinked'. */
export function auditOwner(
  stored: { brandId: string | null; url: string | null | undefined },
  brands: LinkableBrand[],
): string | 'unlinked' {
  if (stored.brandId) return stored.brandId;
  return linkByDomain(stored.url, brands) ?? 'unlinked';
}

/**
 * Whether the selected client may see (and act on) a stored audit.
 * Own rows and rows linked to it by domain: yes. Rows linked to another
 * client: no. Rows linked to no client: read-only, so `forWrite` is false.
 */
export function visibleToClient(
  stored: { brandId: string | null; url: string | null | undefined },
  clientId: string,
  brands: LinkableBrand[],
  forWrite = false,
): boolean {
  const owner = auditOwner(stored, brands);
  if (owner === clientId) return true;
  return !forWrite && owner === 'unlinked';
}

/* ─────────────────────────── dates ─────────────────────────── */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Oct 4"; "Oct 4, 2025" when the year is not the current one. '' when unreadable. */
export function shortDate(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const base = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base}, ${d.getFullYear()}`;
}

/** Whole days between two instants, by calendar day in local time. */
export function daysAgo(iso: string | null | undefined, now: Date = new Date()): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const a = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** "Last checked today" / "yesterday" / "N days ago". */
export function lastCheckedText(iso: string | null | undefined, now: Date = new Date()): string {
  const n = daysAgo(iso, now);
  if (n == null) return '';
  if (n === 0) return 'Last checked today';
  if (n === 1) return 'Last checked yesterday';
  return `Last checked ${n} days ago`;
}

/* ─────────────────────────── Listings ─────────────────────────── */

export interface NapSummaryLike {
  total: number;
  clean: number;
  withIssues: number;
  deadLinks: number;
  blocked?: number;
}

export interface ListingStats {
  correct: number;
  wrong: number;
  blocked: number;
  dead: number;
}

/**
 * The four plain Listings stats from a stored NAP run summary.
 * deadLinks in the summary counts every page we could not open, blocked
 * ones included; Dead links here is only the ones that are really gone, so
 * the four add up to the number of listings checked.
 */
export function listingStats(summary: NapSummaryLike | null | undefined): ListingStats | null {
  if (!summary || typeof summary !== 'object') return null;
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
  const blocked = n(summary.blocked);
  return {
    correct: n(summary.clean),
    wrong: n(summary.withIssues),
    blocked,
    dead: Math.max(0, n(summary.deadLinks) - blocked),
  };
}

export interface NapResultLike {
  url: string;
  reachable: boolean;
  tags: string[];
  matchScore: number;
}

export interface FixFirstRow {
  site: string;
  wrong: string;
  url: string;
}

/** Plain words for a mismatch tag ("wrong phone" -> "Wrong phone"). */
function sentence(tags: string[]): string {
  const t = tags.filter((x) => x && x !== 'blocked').join(', ');
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

/**
 * "Fix these first": listings we could read whose details differ, worst
 * match first. Listings marked correct by hand are left out. Empty when
 * the stored run holds no per-site rows.
 */
export function fixFirst(results: NapResultLike[] | null | undefined, overrides: Record<string, boolean> = {}, limit = 5): FixFirstRow[] {
  if (!Array.isArray(results)) return [];
  return results
    .filter((r) => r && r.reachable && Array.isArray(r.tags) && r.tags.length > 0 && !overrides[r.url])
    .map((r) => ({ r, wrong: sentence(r.tags) }))
    .filter((x) => x.wrong)
    .sort((a, b) => (a.r.matchScore ?? 0) - (b.r.matchScore ?? 0))
    .slice(0, limit)
    .map(({ r, wrong }) => ({ site: hostKey(r.url) || r.url, wrong, url: r.url }));
}

/* ─────────────────────────── Page check ─────────────────────────── */

export interface QuickPick {
  label: string;
  url: string;
}

/**
 * Quick picks for the Page check box, only from pages the app knows:
 * the client's home page always (when it has a website), and a service or
 * contact page only when one was seen on the client's own site.
 */
export function quickPicks(website: string | null | undefined, knownPages: string[]): QuickPick[] {
  const host = hostKey(website);
  if (!host) return [];
  const home = /^https?:\/\//i.test(String(website).trim()) ? String(website).trim() : `https://${String(website).trim()}`;
  const picks: QuickPick[] = [{ label: 'Home page', url: home }];
  const own = knownPages.filter((u) => hostKey(u) === host);
  const path = (u: string) => { try { return new URL(u).pathname.toLowerCase(); } catch { return ''; } };
  const service = own.find((u) => /\/services?(\/|-|$)/.test(path(u)));
  const contact = own.find((u) => /\/contact(-us)?(\/|$)/.test(path(u)));
  if (service) picks.push({ label: 'Service page', url: service });
  if (contact) picks.push({ label: 'Contact page', url: contact });
  return picks;
}

/** Monthly page-check allowance as shown under the button. */
export interface PageCheckQuota {
  limit: number;
  used: number;
  left: number;
  unlimited: boolean;
}

export function pageCheckQuota(limit: number, used: number): PageCheckQuota {
  const unlimited = limit >= 99999;
  const u = Math.max(0, Math.floor(used || 0));
  return { limit, used: u, left: unlimited ? limit : Math.max(0, limit - u), unlimited };
}
