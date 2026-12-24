/**
 * Progress report: baseline against month 1, 2, 3... for ONE client.
 *
 * Pure rules shared by the Reports page card ("Progress since you
 * started"), the PDF section ("Progress since the start") and scheduled
 * reports, so the three can never disagree. Unit tested in
 * tests/progress-report.test.ts.
 *
 * Definitions:
 *   Baseline date  the client's first stored scan, or the start date the
 *                  user set for this client. Counted from 00:00 UTC of
 *                  that day.
 *   Baseline       the average score of the scans in the first 7 days
 *                  from the baseline date.
 *   Month N        the average score of the scans in the N-th 30-day
 *                  window from the baseline date (Month 1 is days 1 to 30
 *                  and holds the baseline week). The window today falls in
 *                  is "Month N so far".
 *   Change         a period's score minus the baseline, in points, both
 *                  rounded first, so the numbers on screen always add up.
 *
 * A scan's score is the shared rule (run-sov): answers that named the
 * client / answers that came back. Failed answers are out, and a scan with
 * no answers has no score and is not counted. A period with no scans is
 * "No scans": never filled in, never guessed.
 */

import { plural, points as pts } from './plural';
import { ENGINES, engineName } from '@/lib/mcp/summarize';
import { isWinningPrompt } from './prompt-status';
import { isFailedAnswer, scoreRun } from './run-sov';

export const DAY_MS = 86_400_000;
export const BASELINE_DAYS = 7;
export const PERIOD_DAYS = 30;
/** Periods shown before "Show all" (the baseline and the newest months). */
export const MAX_PERIODS_SHOWN = 12;
/** An engine "moved" when it is this many points or more from its baseline. */
export const ENGINE_MOVE_POINTS = 5;
/**
 * An engine is only compared when it gave this many answers in the baseline
 * week AND in the latest month. Under that, one answer moves the score by
 * more than 10 points and "down 73 points" is noise.
 */
export const MIN_ENGINE_ANSWERS = 10;

export interface Tally { named: number; answered: number }

/** One scored scan with what the period extras need, when stored. */
export interface ProgressScan {
  id: string;
  /** When the scan ran (ms). */
  t: number;
  /** The scan's score, 0 to 100. */
  sov: number;
  /** Answers that named the client. */
  found: number;
  /** Per engine (canonical name). Absent when the scan kept no such detail. */
  engines?: Record<string, Tally>;
  /** Per tracked prompt (prompt key). Absent when not stored. */
  prompts?: Record<string, Tally>;
  /** Times rivals were named in the scan. Null or absent when not stored. */
  rivalMentions?: number | null;
}

export interface ProgressPeriod {
  /** 'baseline', 'm1', 'm2'... */
  key: string;
  kind: 'baseline' | 'month';
  /** 0 for the baseline, N for Month N. */
  n: number;
  /** 'Baseline', 'Month 3', 'Month 4 so far'. */
  label: string;
  /** First instant of the period (ms). */
  start: number;
  /** First instant after the period (ms). */
  end: number;
  /** True while the period is not over yet. */
  open: boolean;
  /** 'Sep 20 to Sep 26'. An open period ends on today's date. */
  dates: string;
  scans: number;
  /** Average score of the period's scans, rounded. Null: no scans. */
  sov: number | null;
  /** Points against the baseline. Null for the baseline itself, or when either side has no scans. */
  change: number | null;
  /** Average score per engine over the period's scans that kept it. */
  /** Per engine: its score in the period and the answers that came back (failed answers out). */
  engines: Array<{ engine: string; sov: number; answered: number }>;
  /** Prompts named in at least 30% of their answers in the period. Null: not stored. */
  promptsWon: { won: number; of: number } | null;
  /** Rivals' share of all brand mentions in the period. Null: not stored. */
  rivalShare: number | null;
}

export interface EngineMove {
  engine: string; from: number; to: number; delta: number;
  /** The period `to` is from, in running text: "month 8 so far". */
  period: string;
  text: string;
}

export type ProgressState =
  /** No scored scan on or after the baseline date. */
  | 'none'
  /** The first 7 days are not over: no comparison yet. */
  | 'pending'
  /** The first 7 days hold no scan (a start date the user set). */
  | 'no_baseline'
  | 'ready';

export interface Progress {
  state: ProgressState;
  /** Baseline date, 00:00 UTC (ms). Null when there is no scan and no start date. */
  start: number | null;
  /** 'YYYY-MM-DD' of the baseline date. */
  startDate: string | null;
  /** Who set it. */
  startSource: 'first_scan' | 'custom';
  /** The first stored scan's day, 'YYYY-MM-DD'. */
  firstScanDate: string | null;
  /** When the baseline week is over and the baseline is set (ms). */
  comparisonReadyAt: number | null;
  /** When month 1 (the first 30 days) is over (ms). */
  monthOneReadyAt: number | null;
  baseline: ProgressPeriod | null;
  /** The baseline, then Month 1 to the current month, oldest first. */
  periods: ProgressPeriod[];
  /** The newest month that has scans: the "now" of the headline. */
  latest: ProgressPeriod | null;
  direction: 'up' | 'down' | 'same' | null;
  /** latest.sov minus baseline.sov. */
  delta: number | null;
  /** The big line, or the calm line of the state. Plain text. */
  headline: string;
  /** One line under it that says which periods are compared. '' when none. */
  detail: string;
  /** Engines that moved 5 points or more from their baseline: gains first, then losses, biggest first in each. */
  engineMoves: EngineMove[];
  /** Engines with a move that is not shown: fewer than 10 answers in the baseline week or the latest month. */
  engineMovesLeftOut: string[];
  /**
   * One plain line when the baseline week and the latest month were not
   * measured alike (far fewer or more prompts or engines then, or a
   * baseline of 3 scans or fewer). '' when they compare fairly. No stored
   * number changes: the line only says how to read the change.
   */
  likeForLike: string;
  /** Scored scans on or after the baseline date. */
  totalScans: number;
}

export const HERO_WIN = 'Send your client a win';
export const HERO_NEUTRAL = 'Send your client this month\u2019s report';

/**
 * The Reports page heading. "A win" only with a real gain: up against the
 * baseline once it is set, else up since the scan before. Down, flat, one
 * scan or no scan reads the neutral heading. `lastChange` is the last
 * scan's score minus the one before (null: nothing to compare).
 */
export function heroHeading(p: Pick<Progress, 'state' | 'delta'> | null | undefined, lastChange?: number | null): string {
  const gain = p && p.state === 'ready' && p.delta != null ? p.delta > 0 : lastChange != null && lastChange > 0;
  return gain ? HERO_WIN : HERO_NEUTRAL;
}

/** A baseline of this many scans or fewer is said to be thin. */
export const THIN_BASELINE_SCANS = 3;
/** Prompts or engines count as changed a lot under this ratio of the larger side. */
export const LIKE_RATIO = 0.7;

type Measured = Pick<ProgressPeriod, 'scans' | 'engines' | 'promptsWon'>;

/** The line for `Progress.likeForLike`. */
export function likeForLikeLine(baseline: Measured | null, latest: Measured | null): string {
  if (!baseline || !latest || !baseline.scans || !latest.scans) return '';
  const far = (a: number, b: number) => a > 0 && b > 0 && Math.min(a, b) / Math.max(a, b) < LIKE_RATIO;
  const parts: string[] = [];
  const bp = baseline.promptsWon?.of ?? 0;
  const lp = latest.promptsWon?.of ?? 0;
  if (far(bp, lp)) parts.push(`${plural(bp, 'prompt')} then, ${lp} now`);
  const be = baseline.engines.length;
  const le = latest.engines.length;
  if (far(be, le)) parts.push(`${plural(be, 'engine')} then, ${le} now`);
  const thin = baseline.scans <= THIN_BASELINE_SCANS;
  if (!parts.length && !thin) return '';
  const scans = thin ? `the baseline week had only ${plural(baseline.scans, 'scan')}` : '';
  const what = parts.length
    ? `The baseline week and the latest month were not measured alike (${parts.join('; ')})${scans ? `, and ${scans}` : ''}`
    : `${scans.charAt(0).toUpperCase()}${scans.slice(1)}`;
  return `${what}, so the change is not like for like. Read it as a rough guide.`;
}

/* ─────────────────────────── dates ─────────────────────────── */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 00:00 UTC of the day `t` falls on. */
export function utcDay(t: number): number {
  return Math.floor(t / DAY_MS) * DAY_MS;
}

/** 'YYYY-MM-DD' (UTC) of a time. */
export function isoDay(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * A stored or typed start date ('YYYY-MM-DD', a Date, or an ISO time) as
 * 00:00 UTC of that day. Null when it is not a real date.
 */
export function parseStartDate(v: unknown): number | null {
  if (v == null || v === '') return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : utcDay(v.getTime());
  const s = String(v).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Reject dates that roll over, like Feb 31.
  return isoDay(t) === `${m[1]}-${m[2]}-${m[3]}` ? t : null;
}

/**
 * A start date the user may save: a real day, not in the future, not
 * before 2015. Returns 'YYYY-MM-DD' or an error in plain words.
 */
export function validateStartDate(v: unknown, now: number = Date.now()): { ok: true; date: string } | { ok: false; error: string } {
  const t = parseStartDate(v);
  if (t == null) return { ok: false, error: 'Pick a date like 2026-09-20.' };
  if (t > utcDay(now)) return { ok: false, error: 'The start date cannot be in the future.' };
  if (t < Date.UTC(2015, 0, 1)) return { ok: false, error: 'The start date is too far back.' };
  return { ok: true, date: isoDay(t) };
}

/** "Dec 23", with the year when it is not `now`'s year. UTC, like the windows. */
export function progressDay(t: number, now: number = Date.now()): string {
  const d = new Date(t);
  const base = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  return d.getUTCFullYear() === new Date(now).getUTCFullYear() ? base : `${base}, ${d.getUTCFullYear()}`;
}

function datesOf(start: number, end: number, open: boolean, now: number): string {
  const last = open ? Math.max(start, utcDay(now)) : end - DAY_MS;
  return last <= start ? progressDay(start, now) : `${progressDay(start, now)} to ${progressDay(last, now)}`;
}

/* ─────────────────────────── scans ─────────────────────────── */

type AnyRun = Record<string, unknown>;

const promptKeyOf = (q: unknown) => String(q ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

function runTime(r: AnyRun): number {
  const t = new Date(String(r.time || r.date || r.created_at || '')).getTime();
  return Number.isFinite(t) ? t : 0;
}

/**
 * Stored scans (the brand's `runs`) as progress scans, oldest first.
 * Watchdog and emergency stamps are partial and left out when a real scan
 * exists, like the Overview and the Trend tab. A scan with no answers has
 * no score and is left out.
 */
export function scansFromRuns(runs: unknown): ProgressScan[] {
  const all = (Array.isArray(runs) ? runs : []).filter((r): r is AnyRun => !!r && typeof r === 'object' && runTime(r as AnyRun) > 0);
  const real = all.filter(r => !r.watchdogReap && !r.emergencySave);
  const use = real.length ? real : all;
  const out: ProgressScan[] = [];
  for (const r of use) {
    const sc = scoreRun(r as never);
    if (sc.sov == null) continue;
    const t = runTime(r);
    const scan: ProgressScan = { id: String(r.id ?? t), t, sov: sc.sov, found: sc.found };
    const rows = Array.isArray(r.allResults) ? (r.allResults as unknown[]) : [];
    if (rows.length) {
      const engines: Record<string, Tally> = {};
      const prompts: Record<string, Tally> = {};
      for (const raw of rows) {
        if (!raw || typeof raw !== 'object') continue;
        const a = raw as { platform?: unknown; query?: unknown; mentioned?: unknown };
        if (isFailedAnswer(a as never)) continue;
        const e = engineName(a.platform);
        if (e) { const x = (engines[e] ||= { named: 0, answered: 0 }); x.answered++; if (a.mentioned) x.named++; }
        const k = typeof a.query === 'string' ? promptKeyOf(a.query) : '';
        if (k) { const x = (prompts[k] ||= { named: 0, answered: 0 }); x.answered++; if (a.mentioned) x.named++; }
      }
      if (Object.keys(engines).length) scan.engines = engines;
      if (Object.keys(prompts).length) scan.prompts = prompts;
    }
    if (r.competitors && typeof r.competitors === 'object' && !Array.isArray(r.competitors)) {
      scan.rivalMentions = Object.values(r.competitors as Record<string, unknown>).reduce<number>((s, v) => s + (Number(v) > 0 ? Number(v) : 0), 0);
    }
    out.push(scan);
  }
  return out.sort((a, b) => a.t - b.t);
}

/* ─────────────────────────── periods ─────────────────────────── */

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function summarize(scans: ProgressScan[]): Pick<ProgressPeriod, 'scans' | 'sov' | 'engines' | 'promptsWon' | 'rivalShare'> {
  if (!scans.length) return { scans: 0, sov: null, engines: [], promptsWon: null, rivalShare: null };
  // Per engine: the average of its score in each scan where it answered.
  const perEngine = new Map<string, number[]>();
  const perAnswered = new Map<string, number>();
  const perPrompt = new Map<string, Tally>();
  let rival = 0, mine = 0, rivalSeen = false, promptSeen = false;
  for (const s of scans) {
    for (const [e, v] of Object.entries(s.engines || {})) {
      if (!(v.answered > 0)) continue;
      perAnswered.set(e, (perAnswered.get(e) || 0) + v.answered);
      const list = perEngine.get(e) || [];
      list.push((Math.min(v.named, v.answered) / v.answered) * 100);
      perEngine.set(e, list);
    }
    if (s.prompts) {
      promptSeen = true;
      for (const [k, v] of Object.entries(s.prompts)) {
        const x = perPrompt.get(k) || { named: 0, answered: 0 };
        x.named += v.named; x.answered += v.answered;
        perPrompt.set(k, x);
      }
    }
    if (s.rivalMentions != null) { rivalSeen = true; rival += Math.max(0, s.rivalMentions); mine += Math.max(0, s.found); }
  }
  const order = (e: string) => { const i = (ENGINES as readonly string[]).indexOf(e); return i < 0 ? 99 : i; };
  const engines = [...perEngine.entries()].map(([engine, xs]) => ({ engine, sov: Math.round(mean(xs)), answered: perAnswered.get(engine) || 0 }))
    .sort((a, b) => order(a.engine) - order(b.engine) || a.engine.localeCompare(b.engine));
  const asked = [...perPrompt.values()].filter(v => v.answered > 0);
  return {
    scans: scans.length,
    sov: Math.round(mean(scans.map(s => s.sov))),
    engines,
    promptsWon: promptSeen && asked.length ? { won: asked.filter(v => isWinningPrompt(v.named, v.answered)).length, of: asked.length } : null,
    rivalShare: rivalSeen && rival + mine > 0 ? Math.round((rival / (rival + mine)) * 100) : null,
  };
}

const EMPTY: Omit<Progress, 'state' | 'headline'> = {
  start: null, startDate: null, startSource: 'first_scan', firstScanDate: null, comparisonReadyAt: null, monthOneReadyAt: null,
  baseline: null, periods: [], latest: null, direction: null, delta: null, detail: '', engineMoves: [], engineMovesLeftOut: [], likeForLike: '', totalScans: 0,
};

/**
 * The progress of one client.
 * @param scans  scored scans of this client (any order)
 * @param opts.start  the start date the user set, or null for the first scan
 * @param opts.now    "today" (ms), for the open period and the calm state
 */
export function buildProgress(scans: ReadonlyArray<ProgressScan>, opts: { start?: unknown; now?: number } = {}): Progress {
  const now = opts.now ?? Date.now();
  const sorted = scans.filter(s => s && Number.isFinite(s.t) && s.t > 0 && Number.isFinite(s.sov)).sort((a, b) => a.t - b.t);
  const firstScan = sorted.length ? utcDay(sorted[0].t) : null;
  const custom = parseStartDate(opts.start);
  const start = custom ?? firstScan;
  if (start == null) {
    return { ...EMPTY, state: 'none', headline: 'No scans yet. The baseline starts with the first scan.' };
  }
  const base = {
    start, startDate: isoDay(start), startSource: (custom != null ? 'custom' : 'first_scan') as Progress['startSource'],
    firstScanDate: firstScan != null ? isoDay(firstScan) : null, comparisonReadyAt: start + BASELINE_DAYS * DAY_MS,
    monthOneReadyAt: start + PERIOD_DAYS * DAY_MS,
  };
  const inRange = sorted.filter(s => s.t >= start && s.t <= Math.max(now, start));
  const within = (from: number, to: number) => inRange.filter(s => s.t >= from && s.t < to);

  // Baseline: the first 7 days.
  const bEnd = start + BASELINE_DAYS * DAY_MS;
  const bOpen = now < bEnd;
  const baseline: ProgressPeriod = {
    key: 'baseline', kind: 'baseline', n: 0, label: 'Baseline', start, end: bEnd, open: bOpen,
    dates: datesOf(start, bEnd, bOpen, now), change: null, ...summarize(within(start, bEnd)),
  };

  // Month 1 to the month today falls in.
  const current = Math.max(1, Math.floor((Math.max(now, start) - start) / (PERIOD_DAYS * DAY_MS)) + 1);
  const months: ProgressPeriod[] = [];
  for (let n = 1; n <= current; n++) {
    const from = start + (n - 1) * PERIOD_DAYS * DAY_MS;
    const to = from + PERIOD_DAYS * DAY_MS;
    const open = now < to;
    const s = summarize(within(from, to));
    months.push({
      key: `m${n}`, kind: 'month', n, label: open ? `Month ${n} so far` : `Month ${n}`, start: from, end: to, open,
      dates: datesOf(from, to, open, now),
      change: s.sov != null && baseline.sov != null ? s.sov - baseline.sov : null, ...s,
    });
  }
  const periods = [baseline, ...months];
  const shared = { ...EMPTY, ...base, baseline, periods, totalScans: inRange.length };

  if (!inRange.length) {
    return {
      ...shared, state: 'none',
      headline: custom != null ? `No scans since ${progressDay(start, now)}. The baseline starts with the first scan after that date.` : 'No scans yet. The baseline starts with the first scan.',
    };
  }
  if (bOpen) {
    const so = baseline.sov != null ? `So far: named in ${baseline.sov}% of answers, from ${baseline.scans} scan${baseline.scans === 1 ? '' : 's'}.` : 'No scan in the baseline week yet.';
    return {
      ...shared, state: 'pending',
      // Two real dates: the baseline is the first 7 days, month 1 the first 30.
      headline: `Baseline is being set. The baseline is ready on ${progressDay(bEnd, now)} and month 1 is ready on ${progressDay(start + PERIOD_DAYS * DAY_MS, now)}.`,
      detail: so,
    };
  }
  if (baseline.sov == null) {
    return {
      ...shared, state: 'no_baseline',
      headline: `No scans in the baseline week, ${baseline.dates}.`,
      detail: 'Pick a start date with a scan in its first 7 days to see the change.',
    };
  }
  const latest = [...months].reverse().find(m => m.sov != null) || null;
  if (!latest || latest.sov == null) {
    return { ...shared, state: 'no_baseline', headline: `No scans in the baseline week, ${baseline.dates}.` };
  }
  const delta = latest.sov - baseline.sov;
  const direction: Progress['direction'] = delta > 0 ? 'up' : delta < 0 ? 'down' : 'same';
  const move = direction === 'same' ? `no change from the ${baseline.sov}% baseline` : `${direction} ${pts(Math.abs(delta))} from the ${baseline.sov}% baseline`;
  const where = latest.label.charAt(0).toLowerCase() + latest.label.slice(1);
  const scanWord = (n: number) => `${n} scan${n === 1 ? '' : 's'}`;

  // Engines 5 points or more from their own baseline, biggest move first.
  const engineMoves: EngineMove[] = [];
  const engineMovesLeftOut: string[] = [];
  for (const e of latest.engines) {
    const b = baseline.engines.find(x => x.engine === e.engine);
    if (!b) continue;
    const d = e.sov - b.sov;
    if (Math.abs(d) < ENGINE_MOVE_POINTS) continue;
    // Too few answers on either side: said in one line, not printed as a move.
    if ((b.answered ?? 0) < MIN_ENGINE_ANSWERS || (e.answered ?? 0) < MIN_ENGINE_ANSWERS) { engineMovesLeftOut.push(e.engine); continue; }
    engineMoves.push({
      engine: e.engine, from: b.sov, to: e.sov, delta: d, period: where,
      text: `${e.engine} named the client in ${e.sov}% of answers in ${where}, ${d > 0 ? 'up' : 'down'} ${pts(Math.abs(d))} from ${b.sov}% in the baseline week.`,
    });
  }
  // Gains first, then losses; the biggest move first within each.
  engineMoves.sort((a, b) => Number(b.delta > 0) - Number(a.delta > 0) || Math.abs(b.delta) - Math.abs(a.delta) || a.engine.localeCompare(b.engine));

  return {
    ...shared, state: 'ready', latest, delta, direction,
    headline: `Named in ${latest.sov}% of answers, ${move}`,
    detail: `${latest.label} (${latest.dates}, ${scanWord(latest.scans)}) against the first 7 days (${baseline.dates}, ${scanWord(baseline.scans)}).`,
    engineMoves,
    engineMovesLeftOut,
    likeForLike: likeForLikeLine(baseline, latest),
  };
}

/**
 * The periods to show first: all of them up to 12, else the baseline and
 * the newest 11 months. `hidden` is how many "Show all" adds.
 */
export function shownPeriods<P extends { kind: string }>(periods: ReadonlyArray<P>, all = false): { shown: P[]; hidden: number } {
  if (all || periods.length <= MAX_PERIODS_SHOWN) return { shown: [...periods], hidden: 0 };
  const months = periods.filter(p => p.kind !== 'baseline');
  const baseline = periods.filter(p => p.kind === 'baseline');
  const keep = months.slice(-(MAX_PERIODS_SHOWN - baseline.length));
  return { shown: [...baseline, ...keep], hidden: periods.length - baseline.length - keep.length };
}

/** "+5 points", "-3 points", "No change", or '' when there is nothing to compare. */
export function changeText(change: number | null): string {
  if (change == null) return '';
  if (change === 0) return 'No change';
  return `${change > 0 ? '+' : '-'}${pts(Math.abs(change))}`;
}
