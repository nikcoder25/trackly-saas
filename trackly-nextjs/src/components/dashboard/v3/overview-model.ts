/**
 * Pure helpers behind the v3 Overview. No React, so they are unit tested
 * (tests/overview-v3-model.test.ts).
 */
import { plural } from '@/lib/plural';
import { friendlyCompetitorName } from '@/lib/parser';

export type Range = '7d' | '21d' | '90d';
export const RANGE_DAYS: Record<Range, number> = { '7d': 7, '21d': 21, '90d': 90 };

export interface HistoryPoint { t: number; sov: number }

/** Points inside the range; the latest point alone when none are. */
export function pointsInRange(history: HistoryPoint[], range: Range, now = Date.now()): { pts: HistoryPoint[]; empty: boolean } {
  const cutoff = now - RANGE_DAYS[range] * 86400_000;
  const inRange = history.filter(h => h.t >= cutoff);
  return { pts: inRange.length > 0 ? inRange : history.slice(-1), empty: inRange.length === 0 };
}

export function fmtDay(t: number): string {
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/**
 * Which points get a date under the chart. One label every `every` points
 * plus the latest, as before, but a date is never printed twice: when two
 * scans share a day the later label is dropped (or the earlier one, when the
 * later is the latest point, which always keeps its label). Every point
 * stays on the line; only the labels are deduped.
 */
export function xTickIndexes(times: number[], every: number): number[] {
  const n = times.length;
  const step = Math.max(1, Math.floor(every) || 1);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const wanted = (i % step === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= step);
    if (!wanted) continue;
    const prev = out[out.length - 1];
    if (prev !== undefined && fmtDay(times[prev]) === fmtDay(times[i])) {
      if (i === n - 1 && out.length > 1) out[out.length - 1] = i;
      continue;
    }
    out.push(i);
  }
  return out;
}

/**
 * "Up 9 points since 13 Dec (24% to 33%)" from the first scan in the range
 * to the latest one. Null with fewer than two scans in the range.
 */
export function sinceLine(pts: HistoryPoint[]): { dir: 'up' | 'down' | 'flat'; text: string } | null {
  if (pts.length < 2) return null;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const d = last.sov - first.sov;
  const day = fmtDay(first.t);
  const p = (n: number) => plural(n, 'point');
  if (d > 0) return { dir: 'up', text: `Up ${p(d)} since ${day} (${first.sov}% to ${last.sov}%)` };
  if (d < 0) return { dir: 'down', text: `Down ${p(-d)} since ${day} (${first.sov}% to ${last.sov}%)` };
  return { dir: 'flat', text: `Same as on ${day} (${last.sov}%)` };
}

/** Scans in a row (newest backwards) where the score held or rose. */
export function streakOf(history: { sov: number }[]): number {
  let n = 0;
  for (let i = history.length - 1; i > 0; i--) {
    if (history[i].sov >= history[i - 1].sov) n++;
    else break;
  }
  return n;
}

/** Y axis for the share-of-voice chart: 0/25/50/75, plus 100 when needed. */
export function yAxis(peak: number): { max: number; ticks: number[] } {
  return peak <= 75 ? { max: 80, ticks: [0, 25, 50, 75] } : { max: 105, ticks: [0, 25, 50, 75, 100] };
}

/** "platinumhvacllc.com", "aireserv.com/billings" from a URL or bare domain. */
export function cleanDomain(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(s.replace(/^https?:\/\//i, '').replace(/^www\./i, ''))) return '';
  return s.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
}

const LOCALE_SEG = /^(?:[a-z]{2}(?:[-_][a-z]{2})?|home|index|en-us|en-gb)$/i;

/**
 * Display name and domain for a configured rival. Domains get a readable
 * name ("Aire Serv"), and a location path keeps two entries for the same
 * company apart ("Aire Serv (Billings)"). Locale paths like /en/us are not
 * a location.
 */
export function rivalLabel(raw: string, fallbackName: string): { name: string; domain: string } {
  const domain = cleanDomain(raw);
  if (!domain) return { name: fallbackName || raw, domain: '' };
  const host = domain.split('/')[0];
  const label = host.replace(/\.[a-z.]+$/i, '');
  // The parser's word splitter can drop letters ("bryant.com" -> "Ryan");
  // only trust it when its words spell out (nearly all of) the host.
  const split = friendlyCompetitorName(host);
  const letters = split.toLowerCase().replace(/[^a-z0-9]/g, '');
  const flat = label.toLowerCase().replace(/[^a-z0-9]/g, '');
  const base = letters && flat.startsWith(letters) && letters.length / flat.length >= 0.8
    ? split
    : label.split(/[-_.]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || fallbackName;
  const segs = domain.split('/').slice(1).filter(Boolean);
  const place = segs.length > 0 && segs.every(s => !LOCALE_SEG.test(s)) ? segs[segs.length - 1] : '';
  const nice = place && /^[a-z][a-z-]{2,}$/i.test(place)
    ? place.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
    : '';
  return { name: nice ? `${base} (${nice})` : base, domain };
}

/**
 * A rival on the "Your rank" card: `name` is what the data gives (the saved
 * business name, else the plain domain). The domain is a second line only
 * when a name is saved, so a domain is never printed twice or turned into
 * a guessed name.
 */
export function rankLabel(raw: string, name: string): { name: string; domain: string } {
  const domain = cleanDomain(raw);
  const shown = String(name || '').trim() || domain || raw;
  return { name: shown, domain: domain && domain !== shown.toLowerCase() ? domain : '' };
}

/** `displayTitle` is the client wording from the shared fix builder (lib/fix-list). */
export interface MoveRec { id: string; title: string; displayTitle?: string; severity: string; status: string; created_at?: string; updated_at?: string }

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

function sameLocalDay(iso: string | undefined, now: Date): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  return !isNaN(d.getTime()) && d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

/**
 * Today's three moves: fixes marked done today keep their slot (so a ticked
 * move stays on the list and counts toward "1 of 3 done", even one ticked on
 * the fixes page), the rest are the most severe open fixes.
 */
export function todaysMoves(open: MoveRec[], done: MoveRec[], now = new Date()): MoveRec[] {
  const order = (a: MoveRec, b: MoveRec) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9)
    || String(b.created_at || '').localeCompare(String(a.created_at || ''))
    || a.id.localeCompare(b.id);
  const doneToday = done.filter(r => r.status === 'done' && sameLocalDay(r.updated_at, now)).sort(order).slice(0, 3);
  const seen = new Set(doneToday.map(r => r.id));
  const rest = open.filter(r => r.status === 'open' && !seen.has(r.id)).sort(order).slice(0, 3 - doneToday.length);
  return [...doneToday, ...rest].sort(order);
}

/**
 * Engines with failed answers, the worst first (ties by name): the same
 * order as the Answers page, so the engine that failed most is never the
 * one hidden behind "and 1 more".
 */
export function failedEngineOrder(engines: { name: string; failed: number }[]): string[] {
  return engines.filter(e => e.failed > 0)
    .sort((a, b) => b.failed - a.failed || a.name.localeCompare(b.name))
    .map(e => e.name);
}

/** The words a move is shown with: the same as its card on the Fixes page. */
export function moveTitle(m: { title: string; displayTitle?: string }): string {
  return m.displayTitle || m.title;
}

/** "Perplexity and Grok", "A, B and 2 more". */
export function listShort(names: string[], max = 3): string {
  if (names.length <= 1) return names.join('');
  if (names.length <= max) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}
