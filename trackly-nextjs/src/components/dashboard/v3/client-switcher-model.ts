/**
 * Pure helpers behind the v3 client switcher (top-left of the sidebar). No
 * React, so they are unit tested (tests/client-switcher-model.test.ts).
 *
 * The score column reads the scans the sidebar's client list already holds
 * (GET /api/brands keeps each client's last scans), so the switcher adds no
 * request of its own.
 */
import { scoreRun } from '@/lib/run-sov';
import { sortRuns } from '@/lib/sov-trend';

export interface SwitcherClient {
  id: string;
  name: string;
  city?: unknown;
  runs?: unknown;
  [key: string]: unknown;
}

/** The search box only earns its place once the list is long enough to scan. */
export const SEARCH_MIN_CLIENTS = 5;

export function clientLocation(c: Pick<SwitcherClient, 'city'> | null | undefined): string {
  return typeof c?.city === 'string' ? c.city.trim() : '';
}

export type ClientScore =
  | { kind: 'score'; sov: number }
  /** The latest scan asked, but no answer came back: no score, never 0%. */
  | { kind: 'no-answers' }
  | { kind: 'no-scan' };

/**
 * AI visibility from the client's latest scan, with the rule every page uses
 * (run-sov): answers that named the client / answers that came back. Failed
 * answers are not counted. Same scan the Overview hero reads: the last one
 * stored.
 */
export function latestClientScore(c: Pick<SwitcherClient, 'runs'> | null | undefined): ClientScore {
  const runs = Array.isArray(c?.runs) ? (c.runs as Record<string, unknown>[]).filter(r => r && typeof r === 'object') : [];
  const last = sortRuns(runs)[runs.length - 1];
  if (!last) return { kind: 'no-scan' };
  const sc = scoreRun(last as never);
  if (sc.sov != null) return { kind: 'score', sov: sc.sov };
  return sc.asked > 0 ? { kind: 'no-answers' } : { kind: 'no-scan' };
}

export function scoreLabel(s: ClientScore): string {
  if (s.kind === 'score') return `${s.sov}%`;
  return s.kind === 'no-answers' ? 'No answers' : 'No scan';
}

/** Current client first, the rest A to Z (case and accents ignored, "2" before "10"). */
export function sortClients<T extends SwitcherClient>(clients: T[], currentId: string | null | undefined): T[] {
  const az = (a: T, b: T) => String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base', numeric: true })
    || String(a.id).localeCompare(String(b.id));
  const current = clients.filter(c => c.id === currentId);
  return [...current, ...clients.filter(c => c.id !== currentId).sort(az)];
}

/** Clients whose name or location contains the query, case-insensitive. */
export function filterClients<T extends SwitcherClient>(clients: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return clients;
  return clients.filter(c => String(c.name || '').toLowerCase().includes(q) || clientLocation(c).toLowerCase().includes(q));
}

export function clientCountLabel(n: number): string {
  return `${n} client${n === 1 ? '' : 's'}`;
}

/** The small caps line over the list. */
export function listCaption(shown: number, total: number, query: string): string {
  return query.trim() ? `${shown} of ${clientCountLabel(total)}` : `Your clients · ${total}`;
}

/** Next active row for a key press; stays inside the list. */
export function moveActive(active: number, key: string, count: number): number {
  if (count <= 0) return 0;
  if (key === 'ArrowDown') return Math.min(count - 1, active + 1);
  if (key === 'ArrowUp') return Math.max(0, active - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return Math.min(Math.max(active, 0), count - 1);
}

/* ── My own websites: rank tracking websites that belong to no client ── */

export interface SwitcherSite { id: string; domain: string; keywords: number }

/** Own websites A to Z by domain. */
export function sortSites<T extends SwitcherSite>(sites: T[]): T[] {
  return [...sites].sort((a, b) => a.domain.localeCompare(b.domain, 'en', { sensitivity: 'base', numeric: true }) || a.id.localeCompare(b.id));
}

/** Own websites whose domain contains the query, case-insensitive. */
export function filterSites<T extends SwitcherSite>(sites: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  return q ? sites.filter(s => s.domain.toLowerCase().includes(q)) : sites;
}

export function keywordCountLabel(n: number): string {
  return `${n.toLocaleString('en-US')} keyword${n === 1 ? '' : 's'}`;
}

/** The line under the trigger's name while an own website is picked. */
export function siteMeta(keywords: number | null | undefined): string {
  return ['Your own website', keywords == null ? '' : keywordCountLabel(keywords)].filter(Boolean).join(' · ');
}

/** What the search box looks through: clients, plus own websites when there are any. */
export function searchLabel(clients: number, sites: number): string {
  return sites > 0 ? `Search ${clientCountLabel(clients)} and ${sites} website${sites === 1 ? '' : 's'}` : `Search ${clientCountLabel(clients)}`;
}
