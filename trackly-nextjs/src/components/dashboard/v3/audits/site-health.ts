/**
 * The Site audit line of the Audit health card (Page check, By city and
 * Listings tabs). Four states, from the stored audit rows only: a score,
 * running, failed (with the short stored reason), not run yet.
 */
export interface SiteHealthRow { id: string; status: string; score: number | null; reason?: string | null; pagesDone?: number; createdAt: string; finishedAt?: string | null }
export interface SiteHealthData { brandId: string; active: SiteHealthRow | null; latest: SiteHealthRow | null; lastFailed: SiteHealthRow | null }

export type SiteHealthState = 'score' | 'running' | 'failed' | 'none';
export interface SiteHealthLine { state: SiteHealthState; value: number | null; extra?: string; label: string; link: string }

/** One wording for a check that has no result, on every line of the card. */
export const NOT_RUN = 'Not run yet';

/** A stored reason, cut to one short line at a word. */
export function shortReason(reason: string | null | undefined, max = 110): string {
  const t = String(reason || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 30)).replace(/[\s.,;:]+$/, '') + '...';
}

export function siteHealthLine(d: SiteHealthData | null, day: (iso: string) => string): SiteHealthLine {
  const when = (a: SiteHealthRow) => day(a.finishedAt || a.createdAt);
  const scored = d?.latest && d.latest.score != null ? d.latest : null;
  if (d?.active) return { state: 'running', value: null, label: 'Running now', link: 'Open Site audit' };
  if (d?.lastFailed) {
    const why = shortReason(d.lastFailed.reason) || 'The audit stopped.';
    return {
      state: 'failed', value: scored ? scored.score : null, extra: scored ? `${scored.score} of 100` : undefined,
      label: `Failed on ${when(d.lastFailed)}: ${why}${/[.!?]$/.test(why) ? '' : '.'}${scored ? ` The score is from ${when(scored)}.` : ''}`,
      link: 'Open Site audit',
    };
  }
  if (scored) {
    const pages = scored.pagesDone ? ` · ${scored.pagesDone} ${scored.pagesDone === 1 ? 'page' : 'pages'}` : '';
    return { state: 'score', value: scored.score, extra: `${scored.score} of 100`, label: `${when(scored)}${pages}`, link: 'What to fix' };
  }
  return { state: 'none', value: null, label: NOT_RUN, link: 'Open Site audit' };
}
