/**
 * Keep the brand JSON blob small.
 *
 * Every scan appends a run to brands.data.runs, and each run carried the
 * full AI answer text (`raw`, `response`) for every prompt x engine row.
 * With 30 runs kept, one brand grew to 34 MB, and every scan, list read
 * and save had to parse and re-serialize all of it. On the 1 GB app pod
 * that ran the process out of memory, so scans failed and the site
 * returned 503s.
 *
 * The full answers are already stored per row in prompt_runs.response_raw,
 * so the blob only needs them for the most recent scans (the dashboard
 * falls back to context/snippet for older ones). Older runs keep every
 * other field, so history charts, SOV and per-prompt mention data are
 * unchanged.
 */

export const MAX_STORED_RUNS = 30;
export const FULL_TEXT_RUNS = 3;

const HEAVY_RESULT_FIELDS = ['raw', 'response'] as const;

type AnyRun = { allResults?: unknown } & Record<string, unknown>;

export function compactRuns<T>(runs: T[], maxRuns = MAX_STORED_RUNS, fullTextRuns = FULL_TEXT_RUNS): T[] {
  if (!Array.isArray(runs)) return runs;
  const kept = runs.length > maxRuns ? runs.slice(-maxRuns) : runs.slice();
  const cutoff = kept.length - fullTextRuns;
  for (let i = 0; i < cutoff; i++) {
    const run = kept[i] as unknown as AnyRun;
    if (!run || typeof run !== 'object' || !Array.isArray(run.allResults)) continue;
    let changed = false;
    const slim = (run.allResults as unknown[]).map((r) => {
      if (!r || typeof r !== 'object') return r;
      const row = r as Record<string, unknown>;
      if (!HEAVY_RESULT_FIELDS.some((f) => f in row)) return r;
      changed = true;
      const copy = { ...row };
      for (const f of HEAVY_RESULT_FIELDS) delete copy[f];
      return copy;
    });
    if (changed) kept[i] = { ...run, allResults: slim } as unknown as T;
  }
  return kept;
}
