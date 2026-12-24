/**
 * The one place keyword movement is counted. Every endpoint and page that
 * shows "ranking", "top 10", "moved up" or "moved down" for a set of
 * keywords uses rankStats, so the summary tiles, the sites row, the
 * Overview and the keyword list can never disagree for the same rows.
 *
 * Not rechecked: a keyword whose latest stored check is older than its
 * schedule allows (one period plus a day of grace) has not been checked
 * again, usually because its checks kept failing. It keeps its last known
 * rank, shows "Not checked since <date>", and counts as no movement: an
 * old rank is never a drop.
 */

const DAY = 86_400_000;
const PERIOD_MS: Record<string, number> = { weekly: 7 * DAY, daily: DAY };

/** The facts about one keyword the counts need (a keywordRows row has them all). */
export interface KeywordFacts {
  rank: number | null;
  prev_rank: number | null;
  has_prev: boolean;
  checked_at: Date | string | null;
  frequency: string;
  depth: number;
}

const ms = (d: Date | string | null): number => (d ? new Date(d).getTime() : NaN);
const pos = (r: number | null, depth: number) => (r == null ? depth + 1 : r);
const round1 = (n: number) => Math.round(n * 10) / 10;

/** How long after a check the next one must have happened before the keyword counts as not rechecked. */
export function staleAfterMs(frequency: string): number {
  return (PERIOD_MS[frequency] || PERIOD_MS.weekly) + DAY;
}

/** True when the keyword has a check but no newer one in time (see the header). */
export function isStale(k: Pick<KeywordFacts, 'checked_at' | 'frequency'>, now: Date = new Date()): boolean {
  const at = ms(k.checked_at);
  return !isNaN(at) && now.getTime() - at > staleAfterMs(k.frequency);
}

/** Positions gained (positive) or lost (negative) since the comparison check; 0 without one or when not rechecked. */
export function keywordChange(k: KeywordFacts, now: Date = new Date()): number {
  if (!k.has_prev || !k.checked_at || isStale(k, now)) return 0;
  return pos(k.prev_rank, k.depth) - pos(k.rank, k.depth);
}

export interface RankStats {
  total: number;
  /** Has a stored check and its last known rank is in the depth checked. */
  ranking: number;
  /** Checked, but not in the depth checked. */
  notRanking: number;
  /** No check stored yet. */
  unchecked: number;
  /** Not rechecked in time: last known rank kept, no movement counted. */
  stale: number;
  top3: number;
  top10: number;
  up: number;
  down: number;
  unchanged: number;
  /** Average positions gained by the keywords that moved up, and lost by those that moved down. */
  upAvg: number;
  downAvg: number;
  /** Sum of every keyword's change. Not a figure to show: 30 keywords that each slip 2 read as "-60". */
  net: number;
  /** Keywords with a comparison: rechecked, and checked before. */
  compared: number;
  /** Average positions gained (positive) or lost per compared keyword, one decimal. 0 when none is compared. */
  avgChange: number;
  high: number | null;
  low: number | null;
  avg: number | null;
}

export function rankStats(rows: KeywordFacts[], now: Date = new Date()): RankStats {
  const checked = rows.filter((r) => r.checked_at);
  const ranks = checked.map((r) => r.rank).filter((r): r is number => r != null);
  const changes = rows.map((r) => keywordChange(r, now));
  const ups = changes.filter((c) => c > 0);
  const downs = changes.filter((c) => c < 0);
  const net = changes.reduce((s, x) => s + x, 0);
  const compared = rows.filter((r) => r.has_prev && r.checked_at && !isStale(r, now)).length;
  const mean = (xs: number[]) => (xs.length ? round1(xs.reduce((s, x) => s + x, 0) / xs.length) : 0);
  return {
    total: rows.length,
    ranking: ranks.length,
    notRanking: checked.length - ranks.length,
    unchecked: rows.length - checked.length,
    stale: rows.filter((r) => isStale(r, now)).length,
    top3: ranks.filter((r) => r <= 3).length,
    top10: ranks.filter((r) => r <= 10).length,
    up: ups.length,
    down: downs.length,
    unchanged: rows.length - ups.length - downs.length,
    upAvg: mean(ups),
    downAvg: mean(downs.map((c) => -c)),
    net,
    compared,
    avgChange: compared ? round1(net / compared) : 0,
    high: ranks.length ? Math.min(...ranks) : null,
    low: ranks.length ? Math.max(...ranks) : null,
    avg: ranks.length ? round1(ranks.reduce((s, x) => s + x, 0) / ranks.length) : null,
  };
}
