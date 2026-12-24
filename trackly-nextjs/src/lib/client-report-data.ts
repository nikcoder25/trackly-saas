/**
 * Data for the v3 Reports page and the client PDF, for ONE brand.
 *
 * Every function takes the brand id the route already checked access to,
 * and every query filters on that id alone, so one client never sees or
 * changes another client's reports, prompts, quotes, fixes or schedule.
 */

import { reportSiteHealth } from './site-audit/store';
import { cleanStoredQuote, quoteFor } from './quote';
import { pool } from './db';
import { safeFetch } from './safe-fetch';
import { RUN_KEY_SQL } from './prompt-run-counts';
import { promptMentionRate } from './prompt-status';
import { nameList, promptKey } from './prompts-answers';
import { getBranding, logoSrc } from './rank-tracking/reports';
import { ensureReportSchema, getProgressStart, getSchedule, listHistory } from './report-builder';
import { buildProgress, scansFromRuns, type Progress, type ProgressScan, type Tally } from './progress-report';
import { engineName, realRuns } from '@/lib/mcp/summarize';
import { scoreRun } from './run-sov';
import { fixDoneAction } from './report/fix-done';
import { buildReportData, displaySite as siteHost, rivalLabeler, strongestPositive } from './report/ai-visibility-data';
import { heroComparison, reportTitle, type Comparison } from './client-report';

export type RangeDays = 7 | 30 | 90;
export function parseRange(v: unknown): RangeDays {
  const n = Number(v);
  return n === 7 || n === 90 ? n : 30;
}

/** The Prompts & answers key (trimmed, single spaces, lower case). */
export { promptKey };

/** The brand's own tracked prompts, deduped by promptKey, in their order. */
export function trackedPrompts(brand: Record<string, unknown>): string[] {
  const list = Array.isArray(brand.queries) ? brand.queries : [];
  const m = new Map<string, string>();
  for (const q of list) if (typeof q === 'string' && q.trim()) { const k = promptKey(q); if (!m.has(k)) m.set(k, q.trim()); }
  return [...m.values()];
}

export interface PromptRate { prompt: string; answered: number; named: number; rate: number | null }

/**
 * Win rate per tracked prompt over the last `days` days. The same count as
 * the Prompts tab of Prompts & answers: one engine answering one prompt in
 * one scan counts once (RUN_KEY_SQL), failed answers are not answered, and
 * rate = named / answered (promptMentionRate). Null when nothing answered.
 */
export async function promptRates(brandId: string, prompts: string[], days: RangeDays): Promise<PromptRate[]> {
  if (!prompts.length) return [];
  const r = await pool.query(
    `SELECT lower(regexp_replace(btrim(prompt), '\\s+', ' ', 'g')) AS k,
            COUNT(DISTINCT CASE WHEN success THEN ${RUN_KEY_SQL} END)::int AS answered,
            COUNT(DISTINCT CASE WHEN success AND mentioned THEN ${RUN_KEY_SQL} END)::int AS named
       FROM prompt_runs
      WHERE brand_id = $1 AND created_at >= NOW() - make_interval(days => $2::int)
      GROUP BY 1`,
    [brandId, days],
  );
  const by = new Map<string, { answered: number; named: number }>();
  for (const row of r.rows as Array<{ k: string; answered: number; named: number }>) by.set(row.k, row);
  return prompts.map(p => {
    const w = by.get(promptKey(p)) || { answered: 0, named: 0 };
    return { prompt: p, answered: w.answered, named: w.named, rate: w.answered > 0 ? promptMentionRate(w.named, w.answered) : null };
  });
}

export interface SavedQuote { id: string; engine: string; prompt: string; quote: string; at: string | null }

/**
 * Quotes saved for this brand with "Add to report" (report_items, kind
 * mention). Newer items store `quote`; older ones the answer text.
 *
 * Every saved quote passes through lib/quote at read time, so the panel, the
 * PDF and the scheduled report all show a whole sentence: quotes saved before
 * the sentence fix were cut at "(5." and could repeat the client's name, and
 * an old item's full answer becomes the sentence that names the client.
 * Stored rows are not rewritten.
 */
export async function savedQuotes(brandId: string): Promise<SavedQuote[]> {
  await ensureReportSchema();
  const [r, b] = await Promise.all([
    pool.query(
      `SELECT id, payload, created_at FROM report_items WHERE brand_id = $1 AND kind = 'mention' ORDER BY position ASC, created_at ASC`,
      [brandId],
    ),
    pool.query(`SELECT data->>'name' AS name, data->'aliases' AS aliases FROM brands WHERE id = $1`, [brandId])
      .catch(() => ({ rows: [] as Array<{ name: string | null; aliases: unknown }> })),
  ]);
  const brow = (b.rows[0] || {}) as { name?: string | null; aliases?: unknown };
  const names = nameList(String(brow.name || ''), Array.isArray(brow.aliases) ? (brow.aliases as unknown[]).filter((a): a is string => typeof a === 'string') : []);
  return (r.rows as Array<{ id: string; payload: Record<string, unknown>; created_at: Date }>).map(row => {
    const p = row.payload || {};
    const quote = p.quote
      ? cleanStoredQuote(p.quote, names, QUOTE_MAX)
      : (names.length && quoteFor(String(p.answer || ''), names, QUOTE_MAX)) || cleanStoredQuote(p.answer, names, QUOTE_MAX);
    const at = p.scanAt || p.date || row.created_at;
    return {
      id: String(row.id), engine: String(p.platform || ''), prompt: String(p.query || ''), quote,
      at: at ? new Date(String(at instanceof Date ? at.toISOString() : at)).toISOString() : null,
    };
  }).filter(q => q.quote);
}

/** Longest quote the PDF prints; longer ones are cut at a sentence or word end. */
const QUOTE_MAX = 600;

/** A finished fix as the client reads it: the action taken, and the day. Never the stored problem title. */
export interface FixDone { action: string; at: string }

/** Fixes of this brand marked done in the last `days` days, newest first, as the action taken (lib/report/fix-done). */
export async function fixesDone(brandId: string, days: RangeDays): Promise<FixDone[]> {
  try {
    const [r, b] = await Promise.all([
      pool.query(
        `SELECT type, prompt, payload, COALESCE(updated_at, created_at) AS at FROM recommendations
          WHERE brand_id = $1 AND status = 'done' AND COALESCE(updated_at, created_at) >= NOW() - make_interval(days => $2::int)
          ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 20`,
        [brandId, days],
      ),
      pool.query(`SELECT data->>'name' AS name, data->>'website' AS website, data->'competitorNames' AS names FROM brands WHERE id = $1`, [brandId])
        .catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
    ]);
    const brow = (b.rows[0] || {}) as { name?: string | null; website?: string | null; names?: unknown };
    const ctx = { brand: String(brow.name || ''), site: siteHost(brow.website), rivalLabel: rivalLabeler({ competitorNames: brow.names }) };
    // The action taken, in plain words. A fix with none is left out; the stored title is never used.
    const seen = new Set<string>();
    return (r.rows as Array<{ type: unknown; prompt: unknown; payload: unknown; at: Date }>)
      .map(x => ({ action: fixDoneAction(x, ctx), at: new Date(x.at).toISOString() }))
      .filter(x => x.action && !seen.has(x.action) && !!seen.add(x.action));
  } catch {
    return []; // table may not exist on a fresh install
  }
}

export interface AgencyBranding { agencyName: string; logoSrc: string; logoUrl: string }

/** The agency branding set in Rank tracking (Client access), on the brand owner's account. */
export async function agencyBranding(ownerId: string): Promise<AgencyBranding> {
  try {
    const b = await getBranding(ownerId);
    return { agencyName: b.agencyName || '', logoUrl: b.logoUrl || '', logoSrc: logoSrc(ownerId, b.logoUrl) };
  } catch {
    return { agencyName: '', logoUrl: '', logoSrc: '' };
  }
}

const LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** The agency logo as a data URI for the PDF (SSRF-guarded, raster only, 1 MB). '' when unset or unreadable. */
export async function logoDataUri(logoUrl: string): Promise<string> {
  if (!logoUrl) return '';
  try {
    const res = await safeFetch(logoUrl, { timeoutMs: 8000, maxBytes: 1_000_000 });
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!res.ok || !LOGO_TYPES.has(type)) return '';
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
  } catch {
    return '';
  }
}

export interface PastReport {
  id: string; kind: 'standard' | 'custom'; title: string; createdAt: string;
  /** The score saved with the report, as stored. Null when none was saved. */
  storedSov: number | null;
}

export async function pastReports(brandId: string, brandName: string): Promise<PastReport[]> {
  await ensureReportSchema();
  const rows = await listHistory(brandId);
  return rows.map(h => {
    const s = h.meta?.sov;
    return {
      id: h.id, kind: h.kind, title: reportTitle(h.kind, brandName, h.title), createdAt: h.createdAt,
      storedSov: typeof s === 'number' && Number.isFinite(s) ? Math.round(s) : null,
    };
  });
}

/** The comparison shown in the hero and written on the PDF cover. */
export function comparisonFor(brand: Record<string, unknown>, history: ReadonlyArray<{ createdAt: string }>): Comparison {
  const last = history.reduce<string | null>((a, h) => (!a || h.createdAt > a ? h.createdAt : a), null);
  return heroComparison(brand.runs, last);
}

/* ─────────────────────────── progress ─────────────────────────── */

/**
 * Every scored scan of ONE brand for the progress report, oldest first.
 *
 * The brand blob keeps the last 30 scans with their answers. Older scans
 * are rebuilt from the answer rows (prompt_runs, one batch per scan) with
 * the same rule as the Trend tab: answers that named the brand / answers
 * that came back, failed answers out. Read only: nothing is written.
 */
export async function progressScans(brandId: string, runs: unknown): Promise<ProgressScan[]> {
  const stored = scansFromRuns(runs);
  const ids = new Set<string>();
  for (const r of Array.isArray(runs) ? (runs as Array<Record<string, unknown> | null>) : []) if (r && r.id != null) ids.add(String(r.id));
  const firstStored = stored.length ? stored[0].t : Infinity;
  let rows: Array<{ id: string; t: Date; platform: string | null; k: string | null; named: number; answered: number; rivals: number }> = [];
  try {
    const r = await pool.query(
      `SELECT COALESCE(batch_id, 'day:' || to_char(created_at, 'YYYY-MM-DD')) AS id,
              MIN(created_at) AS t, platform,
              lower(regexp_replace(btrim(prompt), '\\s+', ' ', 'g')) AS k,
              COUNT(*) FILTER (WHERE mentioned)::int AS named,
              COUNT(*)::int AS answered,
              COALESCE(SUM(CASE WHEN jsonb_typeof(competitor_mentions) = 'array' THEN jsonb_array_length(competitor_mentions) ELSE 0 END), 0)::int AS rivals
         FROM prompt_runs
        WHERE brand_id = $1 AND success
        GROUP BY 1, platform, 4`,
      [brandId],
    );
    rows = r.rows;
  } catch {
    rows = []; // table may not exist on a fresh install: the stored scans still show
  }
  const older = new Map<string, ProgressScan & { answered: number }>();
  for (const row of rows) {
    const id = String(row.id);
    const t = new Date(row.t).getTime();
    if (ids.has(id) || !(t > 0)) continue;
    const s = older.get(id) || { id, t, sov: 0, found: 0, answered: 0, engines: {} as Record<string, Tally>, prompts: {} as Record<string, Tally>, rivalMentions: 0 };
    s.t = Math.min(s.t, t);
    s.found += row.named; s.answered += row.answered;
    s.rivalMentions = (s.rivalMentions || 0) + row.rivals;
    const e = engineName(row.platform);
    if (e) { const x = (s.engines![e] ||= { named: 0, answered: 0 }); x.named += row.named; x.answered += row.answered; }
    if (row.k) { const x = (s.prompts![row.k] ||= { named: 0, answered: 0 }); x.named += row.named; x.answered += row.answered; }
    older.set(id, s);
  }
  const out: ProgressScan[] = [...stored];
  for (const s of older.values()) {
    // Same guard as the Trend tab: only scans older than the first stored one.
    if (s.answered <= 0 || s.t >= firstStored - 60_000) continue;
    const { answered, ...scan } = s;
    out.push({ ...scan, sov: Math.round((Math.min(s.found, answered) / answered) * 100) });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** The progress report of one brand: its scans, from its saved start date (or its first scan). */
export async function progressFor(brand: Record<string, unknown> & { id: string }, now: number = Date.now()): Promise<Progress> {
  await ensureReportSchema();
  const [scans, start] = await Promise.all([progressScans(brand.id, brand.runs), getProgressStart(brand.id)]);
  return buildProgress(scans, { start, now });
}

/** The strongest true positive of the last scan, or null. Never throws: the page works without it. */
function positiveOf(brand: Record<string, unknown> & { id: string }): string | null {
  try { return strongestPositive(buildReportData(brand as never, {})); } catch { return null; }
}

/** The last scan's score minus the scan before it. Null: fewer than two scans. */
function lastChangeOf(brand: Record<string, unknown>): number | null {
  try {
    const runs = realRuns(brand);
    if (runs.length < 2) return null;
    const now = scoreRun(runs[runs.length - 1]).sov;
    const before = scoreRun(runs[runs.length - 2]).sov;
    return now == null || before == null ? null : now - before;
  } catch { return null; }
}

/** Everything the v3 Reports page shows, for one brand. */
export async function reportPageData(brand: Record<string, unknown> & { id: string; userId: string; name?: string }, role: string, days: RangeDays) {
  const brandId = brand.id;
  const name = String(brand.name || '');
  const prompts = trackedPrompts(brand);
  const [history, schedule, quotes, rates, fixes, branding, progress, site] = await Promise.all([
    pastReports(brandId, name),
    (async () => { await ensureReportSchema(); return getSchedule(brandId); })(),
    savedQuotes(brandId),
    promptRates(brandId, prompts, days),
    fixesDone(brandId, days),
    agencyBranding(brand.userId),
    progressFor(brand),
    reportSiteHealth(brandId),
  ]);
  return {
    brandId,
    brandName: name,
    days,
    canEdit: role !== 'viewer',
    comparison: comparisonFor(brand, history),
    history,
    schedule: { frequency: schedule.frequency, recipients: schedule.recipients, sections: schedule.sections, lastRunAt: schedule.lastRunAt },
    prompts: rates,
    quotes,
    fixesDone: fixes,
    // The latest finished site audit, for the "Site health" toggle. Null: none yet.
    siteHealth: site ? { score: site.score, checkedAt: site.checkedAt } : null,
    branding: { agencyName: branding.agencyName, logoSrc: branding.logoSrc },
    progress,
    // Leads the page when progress since the baseline is down (see heroHeading).
    positive: positiveOf(brand),
    // 'A win' in the heading needs a real gain: see heroHeading.
    lastChange: lastChangeOf(brand),
  };
}
