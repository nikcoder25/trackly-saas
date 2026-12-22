/** Keyword row tags for the v3 Websites tab. Pure, so it is unit tested. */
import type { KeywordDto } from '@/lib/rank-tracking/types';

/** Tags that are true for this keyword's latest check, from stored ranks only. */
export function keywordTags(k: Pick<KeywordDto, 'rank' | 'prevRank' | 'hasPrev' | 'change' | 'bestBefore' | 'stale'>): string[] {
  if (k.stale || !k.hasPrev || k.rank == null) return [];
  const tags: string[] = [];
  if (k.rank === 1 && k.prevRank === 1) tags.push('Held #1');
  else if (k.rank <= 3 && (k.prevRank == null || k.prevRank > 3)) tags.push('Entered top 3');
  if (k.change >= 10) tags.push('Big jump');
  // New best: better than every earlier check (or the first time it ranks at all).
  if (k.bestBefore != null ? k.rank < k.bestBefore : k.prevRank == null) tags.push('New best');
  return tags.slice(0, 2);
}
