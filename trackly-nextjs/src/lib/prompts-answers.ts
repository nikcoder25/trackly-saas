/**
 * Prompts & answers (v3): the four tabs, the old URLs they replace, and the
 * small pure rules the tabs and their APIs share.
 *
 * Pure helpers only: no React, no DOM, no database. The redirect helper runs
 * in the Edge middleware, so nothing here may import node modules.
 */

export type PaTabId = 'prompts' | 'answers' | 'proof' | 'hidden';

export interface PaTab {
  id: PaTabId;
  href: string;
  label: string;
  /** One line under the title. */
  blurb: string;
}

/** The four tabs, in order. Each keeps an existing route. */
export const PA_TABS: PaTab[] = [
  { id: 'prompts', href: '/dashboard/prompts', label: 'Prompts', blurb: "The buyer questions you track for this client, and how often AI engines name the client in the answers." },
  { id: 'answers', href: '/dashboard/mentions', label: 'Answers', blurb: "Every answer the AI engines gave for this client's prompts. Open one to read the exact words." },
  { id: 'proof', href: '/dashboard/proof', label: 'Proof', blurb: 'Saved quotes you can show a client.' },
  { id: 'hidden', href: '/dashboard/fanout', label: 'Hidden searches', blurb: 'The follow-up searches AI engines ran behind the scenes to answer your prompts. These are the searches you are really competing in.' },
];

/**
 * Old v3 tab URLs and the tab that replaced them. Query Tracker and Tracked
 * Prompts became Prompts; Mentions and Results became Answers.
 */
export const PA_LEGACY_REDIRECTS: Record<string, string> = {
  '/dashboard/query-tracker': '/dashboard/prompts',
  '/dashboard/results': '/dashboard/mentions',
  // Older bookmark that pointed at Query Tracker: go straight to Prompts.
  '/dashboard/query-performance': '/dashboard/prompts',
};

const CLASSIC_VALUES = new Set(['classic', 'old', 'off', 'v2']);

/**
 * Where an old tab URL should go in v3, with its query string kept (so
 * `?brand=` survives). Null when no redirect applies: not an old URL, or the
 * user is on the classic design (cookie or `?ui=`), which keeps every page.
 */
export function paLegacyRedirect(pathname: string, search: string, uiCookie: string | null | undefined): string | null {
  const target = PA_LEGACY_REDIRECTS[pathname.replace(/\/+$/, '') || pathname];
  if (!target) return null;
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const uiParam = (params.get('ui') || '').trim().toLowerCase();
  if (uiParam) {
    if (CLASSIC_VALUES.has(uiParam)) return null;
  } else if (CLASSIC_VALUES.has((uiCookie || '').trim().toLowerCase())) {
    return null;
  }
  const qs = params.toString();
  return qs ? `${target}?${qs}` : target;
}

/* ─────────────────────────── answers ─────────────────────────── */

export type AnswerState = 'failed' | 'recommended' | 'named' | 'not_named';

export interface AnswerLike {
  mentioned?: boolean | null;
  recommended?: boolean | null;
  error?: unknown;
  errorMessage?: unknown;
  status?: unknown;
}

/**
 * One answer's result. A failed answer is never "Not named": the engine did
 * not answer, so we do not know. Same failure test as the score
 * (lib/run-sov isFailedAnswer), plus the explicit `status: 'failed'` newer
 * runs store.
 */
export function answerState(r: AnswerLike | null | undefined): AnswerState {
  if (!r) return 'failed';
  if (r.status === 'failed' || r.status === 'error' || r.status === 'skipped') return 'failed';
  if (r.error) return 'failed';
  if (typeof r.errorMessage === 'string' && r.errorMessage.trim() !== '') return 'failed';
  if (r.mentioned && r.recommended) return 'recommended';
  if (r.mentioned) return 'named';
  return 'not_named';
}

export const ANSWER_STATE_LABEL: Record<AnswerState, string> = {
  failed: 'Failed',
  recommended: 'Named + Recommended',
  named: 'Named',
  not_named: 'Not named',
};

export type Tone = 'positive' | 'neutral' | 'negative';

/** Tone of an answer that named the brand; null otherwise. */
export function answerTone(r: AnswerLike & { sentiment?: unknown }): Tone | null {
  const s = answerState(r);
  if (s !== 'named' && s !== 'recommended') return null;
  const v = String(r.sentiment || '').toLowerCase();
  if (v === 'positive' || v === 'negative') return v;
  return 'neutral';
}

/** Tone counts over answered answers that named the brand. */
export function toneCounts(rows: Array<AnswerLike & { sentiment?: unknown }>): Record<Tone, number> {
  const out: Record<Tone, number> = { positive: 0, neutral: 0, negative: 0 };
  for (const r of rows) {
    const t = answerTone(r);
    if (t) out[t]++;
  }
  return out;
}

/** Whether any row has a list position, so the Position column can show. */
export function hasPositions(rows: Array<{ position?: unknown; listPosition?: unknown }>): boolean {
  return rows.some(r => {
    const p = Number(r.position ?? r.listPosition);
    return Number.isFinite(p) && p > 0;
  });
}

/** Failed answers per engine, most first: [['Perplexity', 20], ['Grok', 20]]. */
export function failedByEngine(rows: Array<AnswerLike & { platform?: string }>): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const r of rows) {
    if (answerState(r) !== 'failed') continue;
    const k = r.platform || 'Unknown';
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/* ─────────────────────────── dates ─────────────────────────── */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "Dec 22, 3:44 PM" in the viewer's local time. Never ISO. Empty string for
 * a missing or unreadable date. `timeZone` is for tests.
 */
export function formatShortDate(value: unknown, timeZone?: string): string {
  if (value == null || value === '') return '';
  const d = value instanceof Date ? value : new Date(String(value));
  if (isNaN(d.getTime())) return '';
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
      .formatToParts(d);
    const get = (t: string) => parts.find(p => p.type === t)?.value || '';
    return `${get('month')} ${get('day')}, ${get('hour')}:${get('minute')} ${get('dayPeriod').toUpperCase()}`;
  }
  const h = d.getHours();
  const hh = h % 12 === 0 ? 12 : h % 12;
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${hh}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
}

/* ─────────────────────────── prompts ─────────────────────────── */

export type PromptPeriod = 'day' | 'week' | 'month';
export const PERIOD_DAYS: Record<PromptPeriod, number> = { day: 1, week: 7, month: 30 };

export function parsePeriod(v: unknown): PromptPeriod {
  return v === 'day' || v === 'week' ? v : 'month';
}

/** "30 days", "7 days", "24 hours": the window label every number carries. */
export function periodLabel(p: PromptPeriod): string {
  return p === 'day' ? '24 hours' : `${PERIOD_DAYS[p]} days`;
}

/**
 * Change in win rate against the previous window of the same length, in
 * points. Null (hidden) when either window has no answers: a change from
 * nothing is not a change.
 */
export function periodDelta(cur: { named: number; answered: number }, prev: { named: number; answered: number } | null | undefined): number | null {
  if (!prev || !(prev.answered > 0) || !(cur.answered > 0)) return null;
  const a = Math.round((cur.named / cur.answered) * 100);
  const b = Math.round((prev.named / prev.answered) * 100);
  return a - b;
}

/** Normalised prompt text for comparing (case and spacing). */
export function promptKey(q: string): string {
  return q.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Clean, dedupe and validate prompts a user typed. */
export function cleanPrompts(input: unknown, existing: string[] = []): { add: string[]; skipped: string[] } {
  const seen = new Set(existing.map(promptKey));
  const add: string[] = [];
  const skipped: string[] = [];
  if (!Array.isArray(input)) return { add, skipped };
  for (const raw of input) {
    if (typeof raw !== 'string') continue;
    const q = raw.trim().replace(/\s+/g, ' ');
    if (!q) continue;
    if (q.length < 3 || q.length > 300) { skipped.push(q); continue; }
    const k = promptKey(q);
    if (seen.has(k)) { skipped.push(q); continue; }
    seen.add(k);
    add.push(q);
  }
  return { add, skipped };
}

/* ─────────────────────────── quotes ─────────────────────────── */

/** Answer text without Markdown marks or [n] citation markers. */
export function plainAnswer(text: string): string {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, '')
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|\*|_|`)/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([.,;:!?])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function escapeRe(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Names to look for, longest first so "Platinum HVAC LLC" wins over "Platinum". */
export function nameList(name: string, aliases: string[] = []): string[] {
  return [...new Set([name, ...aliases].map(s => String(s || '').trim()).filter(s => s.length >= 2))]
    .sort((a, b) => b.length - a.length);
}

/**
 * The sentence (or line) of an answer that names the brand: what a client
 * should see as the quote. Null when the answer never names it.
 */
export function quoteFor(text: string, names: string[], max = 420): string | null {
  const plain = plainAnswer(text);
  if (!plain || !names.length) return null;
  const re = new RegExp(names.map(escapeRe).join('|'), 'i');
  const pieces = plain.split(/\n+/).flatMap(line => line.match(/[^.!?]+(?:[.!?]+|$)/g) || [line]);
  const hit = pieces.find(p => re.test(p));
  if (!hit) return null;
  const q = hit.trim();
  return q.length > max ? q.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : q;
}

/** Split text into plain and brand-name parts for safe highlighting. */
export function highlightParts(text: string, names: string[]): Array<{ t: string; hit: boolean }> {
  if (!text) return [];
  if (!names.length) return [{ t: text, hit: false }];
  const re = new RegExp(`(${names.map(escapeRe).join('|')})`, 'gi');
  return text.split(re).filter(Boolean).map(t => ({ t, hit: names.some(n => n.toLowerCase() === t.toLowerCase()) }));
}
