/**
 * Like for like: may a rival number of one scan be compared with the same
 * number of the scan before?
 *
 * A rival is only counted when the scan knows how to find it: it is on the
 * tracked list, and it is matched by its web address and by the business
 * name the owner saved. When a name is saved (or a rival is added) between
 * two scans, the rival becomes countable. Its mentions then jump from 0 and
 * the client's share of all brand mentions falls, with nothing having
 * changed in what AI said. That is not a change to show anyone.
 *
 * Every scan now stores the rules it counted rivals with (`rivalRules`).
 * Two scans compare when those are the same. Older scans have no record:
 * they compare only when both counted exactly the same rivals.
 *
 * Pure functions. Nothing is written here; stored scans are never rewritten.
 */

/** Raise when the way a rival is matched in an answer changes. */
export const RIVAL_MATCH_VERSION = 1;

/** The one calm line shown in place of a change that is not like for like. */
export const RIVALS_CHANGED = 'Rivals changed since the last scan, so there is no like for like change to show.';

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** The rules a scan counts rivals with: the tracked list and each saved name. */
export function rivalRulesKey(brand: { competitors?: unknown; competitorNames?: unknown } | null | undefined): string {
  const list = Array.isArray(brand?.competitors) ? (brand!.competitors as unknown[]).filter((c): c is string => typeof c === 'string' && !!c.trim()) : [];
  const names = brand?.competitorNames && typeof brand.competitorNames === 'object' && !Array.isArray(brand.competitorNames)
    ? brand.competitorNames as Record<string, unknown> : {};
  const byKey = new Map(Object.entries(names).map(([k, v]) => [norm(k), typeof v === 'string' ? norm(v) : '']));
  const parts = [...new Set(list.map(c => `${norm(c)}=${byKey.get(norm(c)) || ''}`))].sort();
  return `v${RIVAL_MATCH_VERSION}|${parts.join('|')}`;
}

type RunLike = { rivalRules?: unknown; competitors?: unknown } | null | undefined;

const counted = (run: RunLike): string[] => {
  const m = run?.competitors;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return [];
  return Object.entries(m as Record<string, unknown>).filter(([, v]) => Number(v) > 0).map(([k]) => norm(k)).sort();
};

/** True when the two scans counted rivals the same way, so a change between them is real. */
export function sameRivalRules(prev: RunLike, last: RunLike): boolean {
  if (!prev || !last) return false;
  const a = prev.rivalRules, b = last.rivalRules;
  if (typeof a === 'string' && a && typeof b === 'string' && b) return a === b;
  // No record on one of them: only the same counted rivals is proof enough.
  const x = counted(prev), y = counted(last);
  return x.length === y.length && x.every((k, i) => k === y[i]);
}
