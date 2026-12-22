/**
 * Data behind "Sources AI cites" (/dashboard/citations, v3).
 *
 * Reads one client's cites in a time range and builds the page: one row per
 * site (split hosts merged at read time), its type, the client's own rank,
 * the top directories with any real NAP audit result, and sites that may be
 * mixed up with the client. Every query is filtered by the one brand id the
 * caller already checked access to; nothing is written.
 *
 * Source of truth is the `citations` table (one row per cited URL per
 * answer, written by persistCitations). Brands whose answers predate that
 * table fall back to the answers stored on the brand (brand.data.runs).
 */
import { pool } from '@/lib/db';
import { isRedirectCitationHost } from '@/lib/citation-hosts';
import {
  buildSourceContext, hostOf, isMixupSite, mainNameWord, mergeHosts, siteOf, sourceType,
  type SourceType,
} from '@/lib/source-type';

export const RANGE_DAYS = [7, 30, 90] as const;
export type RangeDays = typeof RANGE_DAYS[number];
export const DEFAULT_DAYS: RangeDays = 30;
export const TOP_DIRECTORIES = 4;

export function parseDays(raw: string | null | undefined): RangeDays {
  const n = Number(raw);
  return (RANGE_DAYS as readonly number[]).includes(n) ? (n as RangeDays) : DEFAULT_DAYS;
}

export interface CiteRecord {
  /** Answer id (prompt_runs.id, or run id + index for stored runs). */
  answerId: string;
  host: string;
  url: string;
  prompt: string;
  engine: string;
  at: string;
}

interface BrandLike {
  id: string;
  name?: unknown; website?: unknown; competitors?: unknown; industry?: unknown;
}

/** True when the brand has rows in the citations table at all. */
async function hasCiteTable(brandId: string): Promise<boolean> {
  const r = await pool.query('SELECT 1 FROM citations WHERE brand_id = $1 LIMIT 1', [brandId]);
  return r.rows.length > 0;
}

/**
 * Every cite of this brand in the last `days` days. `sites` narrows to
 * cites of those sites (after merging), for the opened row.
 */
export async function loadCites(brandId: string, days: RangeDays, sites?: string[]): Promise<CiteRecord[]> {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const want = sites && sites.length ? new Set(sites.map(siteOf)) : null;
  const keep = (host: string) => !!host && !isRedirectCitationHost(host) && (!want || want.has(siteOf(host)));

  if (await hasCiteTable(brandId)) {
    // Narrow in SQL by the hosts that can belong to the wanted sites.
    const params: unknown[] = [brandId, since];
    let extra = '';
    if (want) {
      params.push([...want]);
      extra = ` AND (lower(domain) = ANY($3) OR EXISTS (SELECT 1 FROM unnest($3::text[]) s WHERE lower(domain) LIKE '%.' || s))`;
    }
    const r = await pool.query(
      `SELECT prompt_run_id, domain, url, prompt, platform, created_at
         FROM citations
        WHERE brand_id = $1 AND created_at >= $2 AND domain IS NOT NULL${extra}
        ORDER BY created_at DESC`,
      params,
    );
    const out: CiteRecord[] = [];
    for (const row of r.rows) {
      const host = hostOf(String(row.domain || ''));
      if (!keep(host)) continue;
      out.push({
        answerId: String(row.prompt_run_id), host, url: String(row.url || ''),
        prompt: String(row.prompt || ''), engine: String(row.platform || ''),
        at: new Date(row.created_at).toISOString(),
      });
    }
    return out;
  }

  // Older brands: the answers stored on the brand itself.
  const r = await pool.query(`SELECT data->'runs' AS runs FROM brands WHERE id = $1`, [brandId]);
  const runs = Array.isArray(r.rows[0]?.runs) ? r.rows[0].runs : [];
  const out: CiteRecord[] = [];
  const cutoff = Date.parse(since);
  for (const run of runs) {
    const at = String(run?.time || run?.date || '');
    const t = Date.parse(at);
    if (!Number.isFinite(t) || t < cutoff) continue;
    const list = Array.isArray(run?.allResults) ? run.allResults : Array.isArray(run?.results) ? run.results : [];
    list.forEach((res: { query?: string; platform?: string; citations?: unknown; error?: unknown }, i: number) => {
      if (res?.error) return;
      const seen = new Set<string>();
      for (const c of Array.isArray(res?.citations) ? res.citations : []) {
        let host = '';
        try { host = hostOf(new URL(String(c)).hostname); } catch { continue; }
        if (!keep(host) || seen.has(String(c))) continue;
        seen.add(String(c));
        out.push({ answerId: `${run?.id ?? 'run'}-${i}`, host, url: String(c), prompt: String(res.query || ''), engine: String(res.platform || ''), at: new Date(t).toISOString() });
      }
    });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

export interface SourceRow {
  site: string;
  merged: string[];
  type: SourceType;
  cites: number;
  /** Percent of all cites in the range, one decimal. */
  share: number;
}

export type ListingState = 'not_checked' | 'matches' | 'issues' | 'unreadable';
export interface DirectoryRow {
  site: string;
  cites: number;
  listing: { state: ListingState; text: string; checkedAt?: string };
  inFixes: boolean;
}

export interface SourcesReport {
  brandId: string;
  brandName: string;
  days: RangeDays;
  from: string;
  to: string;
  totalCites: number;
  totalSources: number;
  ownSite: string;
  /** The client's own site among the sources; null when it was not cited. */
  own: { cites: number; share: number; rank: number } | null;
  sources: SourceRow[];
  directories: DirectoryRow[];
  mixups: { site: string; cites: number }[];
  nameWord: string;
  canAddFixes: boolean;
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);

/** Listing result per directory site from this brand's latest finished NAP audits. */
export async function listingResults(brandId: string): Promise<Map<string, DirectoryRow['listing']>> {
  const out = new Map<string, DirectoryRow['listing']>();
  let rows: { results: unknown; overrides: unknown; last_run_at: unknown }[] = [];
  try {
    const r = await pool.query(
      `SELECT results, overrides, last_run_at FROM nap_audits
        WHERE brand_id = $1 AND status = 'done' AND results IS NOT NULL
        ORDER BY last_run_at DESC NULLS LAST LIMIT 20`,
      [brandId],
    );
    rows = r.rows;
  } catch {
    return out; // No NAP audits table yet: nothing was checked.
  }
  for (const row of rows) {
    const results = Array.isArray(row.results) ? row.results : [];
    const overrides = (row.overrides && typeof row.overrides === 'object' ? row.overrides : {}) as Record<string, boolean>;
    const checkedAt = row.last_run_at ? new Date(String(row.last_run_at)).toISOString() : undefined;
    for (const res of results as { url?: string; reachable?: boolean; tags?: string[] }[]) {
      let site = '';
      try { site = siteOf(new URL(String(res.url)).hostname); } catch { continue; }
      if (!site || out.has(site)) continue; // newest audit wins
      const tags = Array.isArray(res.tags) ? res.tags : [];
      if (overrides[String(res.url)] || (res.reachable !== false && tags.length === 0)) {
        out.set(site, { state: 'matches', text: 'Listing matches', checkedAt });
      } else if (res.reachable === false) {
        out.set(site, { state: 'unreadable', text: 'Listing could not be read', checkedAt });
      } else {
        out.set(site, { state: 'issues', text: `Listing: ${tags.slice(0, 2).join(', ')}`, checkedAt });
      }
    }
  }
  return out;
}

/** Sites already in Fixes to make as a "get listed" item for this brand. */
export async function sitesInFixes(brandId: string): Promise<Set<string>> {
  const r = await pool.query(
    `SELECT prompt FROM recommendations WHERE brand_id = $1 AND type = 'get_listed'`,
    [brandId],
  );
  return new Set(r.rows.map((x: { prompt: string }) => siteOf(String(x.prompt || ''))));
}

/** Build the page model from cites. Pure apart from the inputs. */
export function buildReport(
  brand: BrandLike,
  cites: CiteRecord[],
  days: RangeDays,
  listing: Map<string, DirectoryRow['listing']>,
  inFixes: Set<string>,
  canAddFixes: boolean,
  now = Date.now(),
): SourcesReport {
  const ctx = buildSourceContext(brand);
  const nameWord = mainNameWord(String(brand.name || ''));
  const counts: Record<string, number> = {};
  for (const c of cites) counts[c.host] = (counts[c.host] || 0) + 1;
  const merged = mergeHosts(counts);
  const totalCites = cites.length;
  const sources: SourceRow[] = merged.map(m => ({
    site: m.site, merged: m.merged, cites: m.cites, share: pct(m.cites, totalCites), type: sourceType(m.site, ctx),
  }));
  const ownIdx = sources.findIndex(s => s.type === 'you');
  // Rank counts sites with more cites than the client's, so ties share a rank.
  const own = ownIdx >= 0
    ? { cites: sources[ownIdx].cites, share: sources[ownIdx].share, rank: 1 + sources.filter(s => s.cites > sources[ownIdx].cites).length }
    : null;
  const directories = sources.filter(s => s.type === 'directory').slice(0, TOP_DIRECTORIES).map(s => ({
    site: s.site,
    cites: s.cites,
    listing: listing.get(s.site) || { state: 'not_checked' as const, text: 'Listing not checked' },
    inFixes: inFixes.has(s.site),
  }));
  const mixups = sources.filter(s => isMixupSite(s.site, ctx, nameWord)).map(s => ({ site: s.site, cites: s.cites }));
  return {
    brandId: brand.id,
    brandName: String(brand.name || ''),
    days,
    from: new Date(now - days * 86400_000).toISOString(),
    to: new Date(now).toISOString(),
    totalCites,
    totalSources: sources.length,
    ownSite: ctx.ownSite,
    own,
    sources,
    directories,
    mixups,
    nameWord,
    canAddFixes,
  };
}

export interface AnswerRow { id: string; engine: string; prompt: string; at: string; sites: string[] }

/** One row per answer that cited any of the sites, newest first. */
export function answersFor(cites: CiteRecord[]): AnswerRow[] {
  const map = new Map<string, AnswerRow>();
  for (const c of cites) {
    const site = siteOf(c.host);
    const a = map.get(c.answerId);
    if (a) { if (!a.sites.includes(site)) a.sites.push(site); continue; }
    map.set(c.answerId, { id: c.answerId, engine: c.engine, prompt: c.prompt, at: c.at, sites: [site] });
  }
  return [...map.values()].sort((a, b) => b.at.localeCompare(a.at));
}
