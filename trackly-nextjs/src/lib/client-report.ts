/**
 * Reports page (v3) and the client PDF: the small pure rules both share.
 *
 * No React, no database. The page, the PDF route, the scheduler and the
 * unit tests all use these, so the on-page preview and the PDF can never
 * disagree on a section, a date, a title or a score.
 */

import { scoreAnswers, type ScanScore, type SovResult } from './run-sov';

/* ─────────────────────────── sections ─────────────────────────── */

export type SectionKey = 'score' | 'progress' | 'engines' | 'prompts' | 'quotes' | 'rivals' | 'fixes' | 'site';

/**
 * The toggles under "What goes in the report", in PDF order. Each one maps
 * to real stored data:
 *   score   - the scan's answers (run.allResults), scored by scoreAnswers
 *   progress - every stored scan since the baseline date (lib/progress-report)
 *   engines - the same answers per engine
 *   prompts - tracked prompts (brand.queries) and their answers
 *   quotes  - quotes saved with "Add to report" (report_items, kind mention)
 *   rivals  - rivals named in the answers (competitor summary)
 *   fixes   - fixes marked done, printed as the action taken (lib/report/fix-done), never the stored title
 *   site    - the latest finished site audit (Audits > Site audit): its score and top fixes. Left out when there is none.
 */
export const REPORT_SECTIONS: ReadonlyArray<{ key: SectionKey; label: string }> = [
  { key: 'score', label: 'Score and trend' },
  { key: 'progress', label: 'Progress since the start' },
  { key: 'engines', label: 'By engine' },
  { key: 'prompts', label: 'Top prompts' },
  { key: 'quotes', label: 'Proof quotes' },
  { key: 'rivals', label: 'Rivals' },
  { key: 'fixes', label: 'Fixes done' },
  { key: 'site', label: 'Site health' },
];

const SECTION_KEYS = new Set<SectionKey>(REPORT_SECTIONS.map(s => s.key));

/** Every section: what the v3 page starts with. */
export const ALL_SECTIONS: SectionKey[] = REPORT_SECTIONS.map(s => s.key);

/**
 * The PDF as it was before sections existed. A request without `sections`
 * (the classic page, the Overview button, the scheduler of old rows) gets
 * exactly these pages, so its output does not change.
 */
export const DEFAULT_SECTIONS: SectionKey[] = ['score', 'engines', 'prompts', 'rivals'];

/**
 * Sections from a query value or a JSON list. Unknown keys are dropped,
 * order is the PDF order. `null`/`undefined` (not sent) gives the default;
 * an empty value gives none (the PDF keeps only its cover and plan).
 */
export function parseSections(v: unknown): SectionKey[] {
  if (v == null) return [...DEFAULT_SECTIONS];
  const raw = Array.isArray(v) ? v.map(String) : String(v).split(',');
  const want = new Set(raw.map(s => s.trim().toLowerCase()).filter((s): s is SectionKey => SECTION_KEYS.has(s as SectionKey)));
  return ALL_SECTIONS.filter(k => want.has(k));
}

/**
 * Sections as saved on a schedule. "Progress since the start" is on by
 * default, also for schedules saved before it existed (their rows are not
 * rewritten), so turning it off is stored as its own token.
 */
export const NO_PROGRESS = '-progress';

/** What to store for the sections picked on the page. */
export function sectionsToStore(sections: ReadonlyArray<SectionKey>): string[] {
  return sections.includes('progress') ? [...sections] : [...sections, NO_PROGRESS];
}

/** The sections a saved schedule holds: progress is in unless it was turned off. */
export function storedSections(stored: unknown): SectionKey[] {
  const raw = Array.isArray(stored) ? stored.map(String) : [];
  const picked = parseSections(raw);
  if (raw.includes(NO_PROGRESS) || picked.includes('progress')) return picked;
  return ALL_SECTIONS.filter(k => k === 'progress' || picked.includes(k));
}

/**
 * What the person reads when the PDF could not be made, in plain words.
 * The real error is in the server log.
 */
export function pdfFailureMessage(reason: 'launch' | 'timeout' | 'render' | 'data' | string): string {
  if (reason === 'launch') return 'The report could not be made: the PDF maker did not start on our server. Your data is fine. Try again in a minute.';
  if (reason === 'timeout') return 'The report took too long to make and was stopped. Your data is fine. Try again in a minute.';
  if (reason === 'render') return 'The report could not be made: the PDF maker stopped while drawing the pages. Your data is fine. Try again in a minute.';
  return 'The report could not be made: we could not read this client\'s scan data. Try again in a minute.';
}

/* ─────────────────────────── dates ─────────────────────────── */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function toDate(value: unknown): Date | null {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return isNaN(d.getTime()) ? null : d;
}

function parts(d: Date, timeZone?: string): { y: number; m: number; day: number } {
  if (!timeZone) return { y: d.getFullYear(), m: d.getMonth(), day: d.getDate() };
  const p = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d);
  const get = (t: string) => Number(p.find(x => x.type === t)?.value || 0);
  return { y: get('year'), m: get('month') - 1, day: get('day') };
}

/**
 * "Dec 22". The year is added when it is not the current year ("May 30,
 * 2025"), or always with `year: true` (the PDF, read later). Never ISO.
 * Empty string for a missing date. `timeZone` defaults to the viewer's own.
 */
export function shortDate(value: unknown, opts: { now?: Date; year?: boolean; timeZone?: string } = {}): string {
  const d = toDate(value);
  if (!d) return '';
  const p = parts(d, opts.timeZone);
  const n = parts(opts.now || new Date(), opts.timeZone);
  const base = `${MONTHS[p.m]} ${p.day}`;
  return opts.year || p.y !== n.y ? `${base}, ${p.y}` : base;
}

/** "today", "yesterday", "3 days ago", "2 weeks ago", "7 months ago", "2 years ago". */
export function agoText(value: unknown, now: Date = new Date()): string {
  const d = toDate(value);
  if (!d) return '';
  const days = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 30) return `${Math.floor(days / 7)} weeks ago`;
  const months = Math.floor(days / 30.44);
  if (months < 12) return months <= 1 ? '1 month ago' : `${months} months ago`;
  const years = Math.floor(days / 365.25);
  return years <= 1 ? '1 year ago' : `${years} years ago`;
}

/** "Last report was 7 months ago." from the newest report's date, or ''. */
export function lastReportNudge(history: ReadonlyArray<{ createdAt: string }>, now: Date = new Date()): string {
  let newest: Date | null = null;
  for (const h of history) {
    const d = toDate(h.createdAt);
    if (d && (!newest || d > newest)) newest = d;
  }
  return newest ? `Last report was ${agoText(newest, now)}.` : '';
}

/* ─────────────────────────── titles ─────────────────────────── */

/** Swap em and en dashes used as separators for a comma, and drop stray ones. */
export function noDashes(s: string): string {
  return String(s || '')
    .replace(/\s*[\u2014\u2013]\s*/g, ', ')
    .replace(/^,\s*|,\s*$/g, '')
    .trim();
}

/**
 * Title shown in Past reports and written on new PDFs. Stored rows keep
 * whatever they were saved with ("Acme - AI Visibility Report", or an em
 * dash on very old rows); the page shows a clean title instead, and no
 * stored row is changed.
 */
export function reportTitle(kind: 'standard' | 'custom', brandName: string, stored?: string | null): string {
  const name = String(brandName || '').trim() || 'Client';
  const t = String(stored || '').trim();
  if (kind === 'standard' || !t) return kind === 'custom' ? `${name} custom report` : `${name} AI visibility report`;
  // Old default titles of the custom report: "<Brand> - Custom Report".
  if (/^(.*?)\s*[-\u2014\u2013]\s*custom report$/i.test(t)) return `${name} custom report`;
  return noDashes(t);
}

/** `<Brand>_AI_Visibility_Report_<YYYY-MM-DD>.pdf` or `..._Custom_Report_...`. */
export function pdfFilename(brandName: unknown, kind: 'standard' | 'custom', date = new Date()): string {
  const safe = String(brandName || 'report').replace(/[^a-zA-Z0-9_\- ]/g, '').replace(/\s+/g, '_') || 'report';
  return `${safe}_${kind === 'custom' ? 'Custom' : 'AI_Visibility'}_Report_${date.toISOString().slice(0, 10)}.pdf`;
}

/* ─────────────────────────── the hero score ─────────────────────────── */

export interface ScorePoint extends ScanScore {
  /** When the scan ran (ISO). */
  at: string;
  runId: string | null;
}

export interface Comparison {
  /** The newest scan with stored answers. */
  now: ScorePoint | null;
  /**
   * The scan the last report was built from, when its answers are still
   * stored and something came back. Null otherwise: then only `now` shows.
   */
  then: ScorePoint | null;
}

type RunLike = { id?: unknown; time?: unknown; date?: unknown; created_at?: unknown; allResults?: unknown; watchdogReap?: unknown; emergencySave?: unknown };

function runAt(r: RunLike): number {
  const t = new Date(String(r?.time || r?.date || r?.created_at || '')).getTime();
  return isNaN(t) ? 0 : t;
}

function storedAnswers(r: RunLike): SovResult[] | null {
  return Array.isArray(r.allResults) && r.allResults.length > 0 ? (r.allResults as SovResult[]) : null;
}

function point(r: RunLike): ScorePoint {
  return { ...scoreAnswers(storedAnswers(r)), at: new Date(runAt(r)).toISOString(), runId: r.id != null ? String(r.id) : null };
}

/**
 * The hero line ("Named in 23% of answers on May 30, 46% on Dec 22").
 *
 * Both numbers come from stored answers through the one shared rule,
 * scoreAnswers (failed answers left out). Never a stored `sov` and never a
 * report's saved score, which may have been taken with the old rule.
 *   now:  the newest scan whose answers are stored.
 *   then: the newest scan at or before the last report's date whose
 *         answers are stored, if it is an older scan than `now` and some
 *         answers came back. Otherwise null: no comparison is shown.
 */
export function heroComparison(runs: unknown, lastReportAt: string | null | undefined): Comparison {
  const list = (Array.isArray(runs) ? (runs as RunLike[]) : [])
    .filter(r => r && !r.watchdogReap && !r.emergencySave && runAt(r) > 0 && storedAnswers(r))
    .sort((a, b) => runAt(a) - runAt(b));
  if (!list.length) return { now: null, then: null };
  const latest = list[list.length - 1];
  const now = point(latest);
  if (now.sov == null) return { now, then: null };
  const cut = lastReportAt ? new Date(lastReportAt).getTime() : NaN;
  if (!Number.isFinite(cut)) return { now, then: null };
  let base: RunLike | null = null;
  for (const r of list) if (runAt(r) <= cut) base = r;
  if (!base || base === latest) return { now, then: null };
  const then = point(base);
  return { now, then: then.sov == null ? null : then };
}

/** "up", "down" or "same" between two scored points. */
export function direction(c: Comparison): 'up' | 'down' | 'same' | null {
  if (!c.now || !c.then || c.now.sov == null || c.then.sov == null) return null;
  return c.now.sov > c.then.sov ? 'up' : c.now.sov < c.then.sov ? 'down' : 'same';
}

/**
 * Plain text of the hero line, e.g. "Named in 23% of answers on May 30,
 * 46% on Dec 22". Each number names its own date. With no comparison:
 * "Named in 46% of answers on Dec 22".
 */
export function heroLine(c: Comparison, opts: { now?: Date; year?: boolean; timeZone?: string } = {}): string {
  if (!c.now) return 'No scan yet.';
  const nowDay = shortDate(c.now.at, opts);
  if (c.now.sov == null) return `No answers came back in the ${nowDay} scan.`;
  if (!c.then || c.then.sov == null) return `Named in ${c.now.sov}% of answers on ${nowDay}`;
  return `Named in ${c.then.sov}% of answers on ${shortDate(c.then.at, opts)}, ${c.now.sov}% on ${nowDay}`;
}

/* ─────────────────────────── schedule ─────────────────────────── */

export type Frequency = 'off' | 'weekly' | 'monthly';

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
export const MAX_RECIPIENTS = 5;

/** Emails typed in "Send to" (comma, space or new line). Invalid ones are returned apart. */
export function parseRecipients(input: unknown): { ok: string[]; bad: string[] } {
  const raw = Array.isArray(input) ? input.map(String) : String(input ?? '').split(/[\s,;]+/);
  const ok: string[] = [];
  const bad: string[] = [];
  for (const r of raw) {
    const v = r.trim().toLowerCase();
    if (!v) continue;
    if (!EMAIL_RE.test(v) || v.length > 200) { bad.push(r.trim()); continue; }
    if (!ok.includes(v)) ok.push(v);
  }
  return { ok, bad };
}

/** "Every Monday" / "On the 1st of each month", for the schedule card. */
export function frequencyLine(f: Frequency): string {
  if (f === 'weekly') return 'Every Monday, we save the report to Past reports and email a download link.';
  if (f === 'monthly') return 'On the 1st of each month, we save the report to Past reports and email a download link.';
  return 'Off. Reports are only made when you download one.';
}
