/**
 * Per-engine standing on Facts AI gets wrong.
 *
 * The old page turned an engine with no checked claims into 100% (`total 0
 * -> 100`) and called the last engine of a sorted list "Worst" even when every
 * engine was equal. An engine that failed every answer in the last scan
 * (Perplexity and Grok out of provider credits) therefore read as 100% right
 * and could be the worst. Here:
 *   - an engine whose every answer failed in the last scan is "Not answering",
 *     never a percent and never ranked;
 *   - an engine with no checked claims says so instead of 100%;
 *   - there is no "worst" label at all.
 */
import { canonicalEngine, ALL_ENGINES } from '../engine-status';
import { isFailedAnswer } from '../run-sov';

export type FactEngineState = 'not-answering' | 'wrong' | 'correct' | 'not-checked';

export interface FactEngine {
  name: string;
  state: FactEngineState;
  /** Open wrong claims from this engine. */
  wrong: number;
  /** Claims checked for this engine in the last fact check. */
  checked: number;
  accurate: number;
  label: string;
}

type Row = { platform?: unknown; error?: unknown; errorMessage?: unknown };

/** The engines this client tracks (its own pick, else every engine), in app order. */
export function trackedFactEngines(brandPlatforms: unknown): string[] {
  const picked = Array.isArray(brandPlatforms)
    ? new Set((brandPlatforms as unknown[]).map(canonicalEngine).filter((e): e is string => !!e))
    : new Set<string>();
  return picked.size > 0 ? ALL_ENGINES.filter(e => picked.has(e)) : [...ALL_ENGINES];
}

/** Engines asked in the last scan whose every answer failed. */
export function enginesNotAnswering(lastScanRows: Row[] | null | undefined): Set<string> {
  const asked = new Map<string, { n: number; ok: number }>();
  for (const r of lastScanRows || []) {
    const e = canonicalEngine(r.platform);
    if (!e) continue;
    const s = asked.get(e) || { n: 0, ok: 0 };
    s.n++;
    if (!isFailedAnswer(r as never)) s.ok++;
    asked.set(e, s);
  }
  return new Set([...asked.entries()].filter(([, s]) => s.n > 0 && s.ok === 0).map(([e]) => e));
}

export function factEngines(input: {
  engines: string[];
  notAnswering: Set<string>;
  platformStats: Record<string, { total?: number; accurate?: number }> | null | undefined;
  openIssues: { platform?: unknown }[];
}): FactEngine[] {
  const stats = new Map<string, { total: number; accurate: number }>();
  for (const [k, v] of Object.entries(input.platformStats || {})) {
    const e = canonicalEngine(k);
    if (!e || !v) continue;
    const s = stats.get(e) || { total: 0, accurate: 0 };
    s.total += Number(v.total) || 0;
    s.accurate += Number(v.accurate) || 0;
    stats.set(e, s);
  }
  const wrongBy = new Map<string, number>();
  for (const i of input.openIssues) {
    const e = canonicalEngine(i.platform);
    if (e) wrongBy.set(e, (wrongBy.get(e) || 0) + 1);
  }
  return input.engines.map(name => {
    const s = stats.get(name) || { total: 0, accurate: 0 };
    const wrong = wrongBy.get(name) || 0;
    let state: FactEngineState;
    let label: string;
    if (input.notAnswering.has(name)) { state = 'not-answering'; label = 'Not answering'; }
    else if (wrong > 0) { state = 'wrong'; label = `${wrong} wrong`; }
    else if (s.total > 0) { state = 'correct'; label = 'All correct'; }
    else { state = 'not-checked'; label = 'No claims checked'; }
    return { name, state, wrong, checked: s.total, accurate: s.accurate, label };
  });
}

/** "Checked on 5 of 7 engines": engines with checked claims, out of every tracked engine. */
export function checkedLine(list: FactEngine[]): string {
  const n = list.filter(e => e.checked > 0).length;
  return `Facts checked on ${n} of ${list.length} engine${list.length === 1 ? '' : 's'}`;
}

export interface AccuracyPoint { at: string; rate: number }

/**
 * Points for the "Facts right" trend: one per fact check, the same number
 * the card shows. The old chart plotted the share of answers that named the
 * brand per day (from prompt_runs), not accuracy, which is why it read
 * 23/37/50% beside a 100% card.
 */
export function accuracyTrend(history: unknown): AccuracyPoint[] {
  if (!Array.isArray(history)) return [];
  return history
    .filter((h): h is AccuracyPoint => !!h && typeof h === 'object' && typeof (h as AccuracyPoint).rate === 'number' && !isNaN(new Date(String((h as AccuracyPoint).at)).getTime()))
    .map(h => ({ at: String(h.at), rate: Math.max(0, Math.min(100, Math.round(h.rate))) }))
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

/** Append one check to the stored history (newest last, at most `max`). */
export function appendAccuracy(history: unknown, point: AccuracyPoint, max = 30): AccuracyPoint[] {
  return [...accuracyTrend(history), point].slice(-max);
}
