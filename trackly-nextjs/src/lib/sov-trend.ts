/**
 * Scan-by-scan "Named in answers" for the v3 Trend tab. Pure, unit tested
 * in tests/sov-trend.test.ts.
 *
 * Why the old chart started on Dec 3 when scans go back to Nov 25: the
 * Trends page read `sovHistory` from the brand list endpoint, which keeps
 * only the last 20 entries (one per day), and the brand blob itself keeps
 * only the last 30 scans (MAX_STORED_RUNS). Every answer is also stored as
 * a prompt_runs row with its scan id (batch_id), so scans older than the
 * blob's window are rebuilt from those rows with the same rule: answers
 * that named the brand / answers that came back, failed answers out.
 */
import { scoreRun } from './run-sov';

export interface TrendPoint { id: string; t: number; sov: number; found: number; answered: number; failed: number; source: 'scan' | 'archive' }

export interface ArchivedScan { id: string; t: number; found: number; answered: number; failed: number }

type RunLite = Record<string, unknown> & { id?: unknown; time?: unknown; date?: unknown; created_at?: unknown; watchdogReap?: unknown; emergencySave?: unknown };

export function runTime(r: RunLite | null | undefined): number {
  if (!r) return NaN;
  return new Date(String(r.time || r.date || r.created_at || 0)).getTime();
}

/** Blob runs oldest first. */
export function sortRuns<T extends RunLite>(runs: T[]): T[] {
  return [...runs].sort((a, b) => (runTime(a) || 0) - (runTime(b) || 0));
}

/**
 * The latest score and its change since the scan before, the way the
 * Overview hero computes it: the last two stored scans; a previous scan with
 * no answers counts as no change.
 */
export function latestChange(runs: RunLite[]): { sov: number | null; delta: number; hasPrev: boolean; found: number; answered: number; failed: number } {
  const sorted = sortRuns(runs);
  const last = sorted[sorted.length - 1];
  if (!last) return { sov: null, delta: 0, hasPrev: false, found: 0, answered: 0, failed: 0 };
  const prev = sorted.length >= 2 ? sorted[sorted.length - 2] : null;
  const sc = scoreRun(last as never);
  const sov = sc.sov ?? 0;
  const prevSc = prev ? scoreRun(prev as never) : null;
  const prevSov = prevSc && prevSc.sov != null ? prevSc.sov : sov;
  return { sov: sc.sov, delta: prev ? sov - prevSov : 0, hasPrev: !!prev, found: sc.found, answered: sc.answered, failed: sc.failed };
}

/**
 * Every scan with answers, oldest first: the stored scans, plus archived
 * scans (rebuilt from answer rows) older than the first stored scan.
 * Watchdog and emergency stamps are partial and left out, like the Overview.
 */
export function buildTrendPoints(runs: RunLite[], archived: ArchivedScan[] = []): TrendPoint[] {
  const sorted = sortRuns(runs);
  const real = sorted.filter(r => !r.watchdogReap && !r.emergencySave);
  const use = real.length > 0 ? real : sorted;
  const pts: TrendPoint[] = [];
  const ids = new Set<string>();
  for (const r of use) {
    const t = runTime(r);
    const sc = scoreRun(r as never);
    if (r.id != null) ids.add(String(r.id));
    if (!(t > 0) || sc.sov == null) continue;
    pts.push({ id: String(r.id ?? t), t, sov: sc.sov, found: sc.found, answered: sc.answered, failed: sc.failed, source: 'scan' });
  }
  for (const r of sorted) if (r.id != null) ids.add(String(r.id));
  const firstStored = sorted.length > 0 ? runTime(sorted[0]) : Infinity;
  for (const a of archived) {
    if (ids.has(a.id) || !(a.t > 0) || a.t >= firstStored - 60_000 || a.answered <= 0) continue;
    pts.push({ id: a.id, t: a.t, sov: Math.round((Math.min(a.found, a.answered) / a.answered) * 100), found: a.found, answered: a.answered, failed: a.failed, source: 'archive' });
  }
  return pts.sort((a, b) => a.t - b.t);
}

export type TrendRange = 7 | 30 | 90;

/** Points inside the last `days` days; the latest point alone when none are. */
export function pointsFor<P extends { t: number }>(points: P[], days: TrendRange, now = Date.now()): P[] {
  const cutoff = now - days * 86400_000;
  const inRange = points.filter(p => p.t >= cutoff);
  return inRange.length > 0 ? inRange : points.slice(-1);
}

/** "Dec 3" */
export function shortDay(t: number): string {
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** At most `max` evenly spaced label indexes, always the first and the last. */
export function labelIndexes(n: number, max: number): number[] {
  if (n <= 0) return [];
  if (n === 1) return [0];
  const k = Math.max(2, Math.min(max, n));
  const out = new Set<number>();
  for (let i = 0; i < k; i++) out.add(Math.round((i * (n - 1)) / (k - 1)));
  return [...out].sort((a, b) => a - b);
}

/** Engine change between its last two scores: Steady within 5 points. */
export function engineChange(cur: number, prev: number | null): { label: string; text: string; dir: 'up' | 'down' | 'flat' | 'first' } {
  if (prev == null) return { label: 'First scan', text: `${cur}% in the last scan. No scan before it to compare.`, dir: 'first' };
  const d = cur - prev;
  const pts = (n: number) => `${n} point${n === 1 ? '' : 's'}`;
  if (d === 0) return { label: 'Steady', text: `${cur}% in the last scan, same as the scan before.`, dir: 'flat' };
  if (Math.abs(d) <= 5) return { label: 'Steady', text: `${cur}% in the last scan, ${d > 0 ? 'up' : 'down'} ${pts(Math.abs(d))} from the scan before.`, dir: 'flat' };
  return { label: d > 0 ? `Up ${pts(d)}` : `Down ${pts(-d)}`, text: `${cur}% in the last scan, ${prev}% in the scan before.`, dir: d > 0 ? 'up' : 'down' };
}
