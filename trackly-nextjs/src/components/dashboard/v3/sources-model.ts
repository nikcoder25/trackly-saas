/**
 * Pure helpers behind the v3 "Sources AI cites" page: filter, sort, fold
 * one-cite rows and page. No React (tests/sources-v3-model.test.ts).
 */
import type { SourceType } from '@/lib/source-type';

export interface SourceRowIn { site: string; merged: string[]; type: SourceType; cites: number; share: number }

export type TypeFilter = 'all' | SourceType;
export type SortKey = 'most' | 'fewest' | 'az';
export const PAGE_SIZE = 25;

export const TYPE_CHIPS: { key: TypeFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'you', label: 'You' },
  { key: 'rival', label: 'Rivals' },
  { key: 'directory', label: 'Directories' },
  { key: 'other', label: 'Other' },
];
export const TYPE_LABEL: Record<SourceType, string> = { you: 'You', rival: 'Rival', directory: 'Directory', other: 'Other' };
export const SORT_LABEL: Record<SortKey, string> = { most: 'Most cites', fewest: 'Fewest cites', az: 'A to Z' };

export function typeCounts(rows: SourceRowIn[]): Record<TypeFilter, number> {
  const c: Record<TypeFilter, number> = { all: rows.length, you: 0, rival: 0, directory: 0, other: 0 };
  for (const r of rows) c[r.type]++;
  return c;
}

export interface ViewIn {
  rows: SourceRowIn[];
  query: string;
  type: TypeFilter;
  sort: SortKey;
  /** Only these sites (the mix-up filter); null for no limit. */
  only: string[] | null;
  showOnce: boolean;
  page: number;
}

export interface ViewOut {
  /** Rows on this page. */
  page: SourceRowIn[];
  pageIndex: number;
  pages: number;
  /** Rows that match the filters, folded rows included. */
  matching: number;
  /** One-cite rows hidden behind "Show sources cited once". */
  folded: number;
  /** One-cite rows that exist for these filters (shown or not). */
  onceTotal: number;
}

/**
 * Rows for the table. One-cite rows fold away unless the user opens them,
 * or a search is typed, or the view would be empty without them.
 */
export function viewRows(v: ViewIn): ViewOut {
  const q = v.query.trim().toLowerCase();
  const only = v.only ? new Set(v.only) : null;
  let list = v.rows.filter(r => (v.type === 'all' || r.type === v.type)
    && (!only || only.has(r.site))
    && (!q || r.site.includes(q) || r.merged.some(h => h.includes(q))));
  const cmp = v.sort === 'az'
    ? (a: SourceRowIn, b: SourceRowIn) => a.site.localeCompare(b.site)
    : v.sort === 'fewest'
      ? (a: SourceRowIn, b: SourceRowIn) => a.cites - b.cites || a.site.localeCompare(b.site)
      : (a: SourceRowIn, b: SourceRowIn) => b.cites - a.cites || a.site.localeCompare(b.site);
  list = [...list].sort(cmp);
  const matching = list.length;
  const once = list.filter(r => r.cites === 1);
  const many = list.filter(r => r.cites > 1);
  const fold = !v.showOnce && !q && !only && many.length > 0;
  const shown = fold ? many : list;
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const pageIndex = Math.min(Math.max(0, v.page), pages - 1);
  return {
    page: shown.slice(pageIndex * PAGE_SIZE, pageIndex * PAGE_SIZE + PAGE_SIZE),
    pageIndex,
    pages,
    matching,
    folded: fold ? once.length : 0,
    onceTotal: once.length,
  };
}

/** "Dec 22" */
export function shortDay(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function localDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The answer in Prompts & answers > Results: that prompt, engine and day. */
export function answerHref(a: { prompt: string; engine: string; at: string }): string {
  const day = localDate(a.at);
  const p = new URLSearchParams();
  if (a.prompt) p.set('prompt', a.prompt);
  if (a.engine) p.set('model', a.engine);
  if (day) { p.set('from', day); p.set('to', day); }
  return `/dashboard/results?${p.toString()}`;
}

export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? word : many}`;
}
