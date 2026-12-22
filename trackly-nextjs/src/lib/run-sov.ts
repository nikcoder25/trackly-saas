/**
 * SOV (Share-of-Voice) helpers shared between the dashboard render
 * path and the watchdog reaper.
 *
 * Why a shared module: both call sites need the same formula -
 * "fraction of all answers (failed included) that named the brand". The
 * Mentions page recomputes this on every render. The Overview page
 * reads a stored `.sov` field that is written either by the worker
 * on terminal success or by the reaper when a run is wedged. Before
 * this PR those two writers used different formulas (worker:
 * `totalM/totalQ`, reaper: hardcoded `0`); both now flow through
 * `computeSovFromResults` so the dashboard can't render a number
 * that disagrees with itself.
 */

export interface SovResult {
  error?: boolean;
  mentioned?: boolean;
}

export interface RunSovCandidate {
  sov?: number | null;
  allResults?: SovResult[] | null;
}

/**
 * Compute SOV % from a results array:
 *   round(found / total * 100)
 *   total = every answer the scan asked for (questions x engines),
 *           failed answers included
 *   found = answers that named the brand
 *
 * Failed answers count as "not named". Dropping them from the total made
 * the score look higher than it was: with Perplexity and Grok failing on
 * a 20-question, 7-engine scan, 43 hits were shown as 43 of 100 (43%)
 * instead of 43 of 140 (31%). The score is quoted in client proposals, so
 * it must never be inflated by an engine outage.
 */
export function computeSovFromResults(results: SovResult[] | null | undefined): number {
  if (!Array.isArray(results) || results.length === 0) return 0;
  const found = results.filter(r => r.mentioned && !r.error).length;
  return Math.round((found / results.length) * 100);
}

/** Percent of `total` answers that named the brand; 0 when total is 0. */
export function sovFromCounts(mentions: number, total: number): number {
  const t = Number(total) || 0;
  return t > 0 ? Math.round(((Number(mentions) || 0) / t) * 100) : 0;
}

type StoredPlatform = { queries?: number; mentions?: number; errors?: number; sov?: number };
type StoredRun = Record<string, unknown> & {
  sov?: unknown; totalQ?: unknown; totalM?: unknown;
  allResults?: Array<SovResult & { platform?: string }> | null;
  platforms?: Record<string, StoredPlatform> | null;
};

/**
 * Rewrite a stored run's `sov` and per-engine `platforms[*].sov` with the
 * all-answers formula. Runs saved before the fix carry scores that left
 * failed answers out of the total; their counts (totalM / totalQ, and
 * mentions / queries per engine) are still right, so the score is rebuilt
 * from them on read. Mutates and returns the run.
 */
export function normalizeRunScores<T extends StoredRun>(run: T): T {
  if (!run || typeof run !== 'object') return run;
  const all = Array.isArray(run.allResults) ? run.allResults : null;
  if (all && all.length > 0) {
    run.sov = computeSovFromResults(all);
  } else if (Number(run.totalQ) > 0 && run.totalM != null) {
    run.sov = sovFromCounts(Number(run.totalM), Number(run.totalQ));
  }
  if (run.platforms && typeof run.platforms === 'object') {
    for (const [name, p] of Object.entries(run.platforms)) {
      if (!p || typeof p !== 'object') continue;
      const rows = all ? all.filter(r => r.platform === name) : [];
      if (rows.length > 0) p.sov = computeSovFromResults(rows);
      else if (Number(p.queries) > 0 && p.mentions != null) p.sov = sovFromCounts(Number(p.mentions), Number(p.queries));
    }
  }
  return run;
}

/** normalizeRunScores over a brand's `runs` array. Mutates and returns the brand. */
export function normalizeBrandRunScores<T extends Record<string, unknown>>(brand: T): T {
  if (brand && Array.isArray(brand.runs)) {
    for (const r of brand.runs as StoredRun[]) normalizeRunScores(r);
  }
  return brand;
}

/**
 * Resolve the SOV % to render on the Overview dashboard for a given
 * historical run entry.
 *
 * Recomputed from the run's answers (or its stored totalM / totalQ
 * counts) with the all-answers formula, so runs saved before the fix
 * don't show a score inflated by failed answers. The stored `.sov` is
 * only used when the run has neither.
 */
export function computeOverviewSov(run: RunSovCandidate | null | undefined): number {
  if (!run) return 0;
  // Rebuild from the run's own answers/counts first (all-answers formula);
  // only a run with neither falls back to its stored value.
  const r = run as RunSovCandidate & { totalQ?: unknown; totalM?: unknown };
  if (Array.isArray(r.allResults) && r.allResults.length > 0) return computeSovFromResults(r.allResults);
  if (Number(r.totalQ) > 0 && r.totalM != null) return sovFromCounts(Number(r.totalM), Number(r.totalQ));
  return typeof r.sov === 'number' ? r.sov : 0;
}

/**
 * Turn raw mention counts into shares of voice that sum to exactly 100.
 *
 * Share of voice is "of all the brand mentions AI answers made, how many
 * were each brand's", so the denominator is the total mentions across every
 * brand in the set (your brand plus the tracked competitors), not the number
 * of queries. Dividing by queries gives a mention rate instead, and mention
 * rates do not add up to anything: the Competitors page once showed "share"
 * slices summing to 61%.
 *
 * Rounded with the largest-remainder method so the whole-number shares
 * still total 100. When nobody was mentioned, every share is 0.
 */
export function computeShareOfVoice(mentions: Record<string, number>): Record<string, number> {
  const keys = Object.keys(mentions);
  const counts = keys.map(k => Math.max(0, Number(mentions[k]) || 0));
  const total = counts.reduce((a, b) => a + b, 0);
  const out: Record<string, number> = {};
  if (total === 0) {
    for (const k of keys) out[k] = 0;
    return out;
  }
  const exact = counts.map(c => (c / total) * 100);
  const floors = exact.map(Math.floor);
  let remaining = 100 - floors.reduce((a, b) => a + b, 0);
  // Hand the leftover points to the largest fractional parts; ties go to the
  // larger count, then to input order, so the result is deterministic.
  const order = keys
    .map((_, i) => i)
    .sort((a, b) => (exact[b] - floors[b]) - (exact[a] - floors[a]) || counts[b] - counts[a] || a - b);
  for (const i of order) {
    if (remaining <= 0) break;
    floors[i]++;
    remaining--;
  }
  keys.forEach((k, i) => { out[k] = floors[i]; });
  return out;
}

/**
 * "16 (5%)": a mention count and the rate it represents out of `total`
 * answers. The count and percent used to be rendered side by side with no
 * separator, which read as one number ("165%").
 */
export function formatCountWithRate(count: number, total: number): string {
  const c = Math.max(0, Math.round(Number(count) || 0));
  const t = Math.max(0, Number(total) || 0);
  const pct = t > 0 ? Math.round((c / t) * 100) : 0;
  return `${c.toLocaleString('en-US')} (${pct}%)`;
}
