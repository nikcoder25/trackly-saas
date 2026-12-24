/**
 * The site health score. Pure, documented and tested (tests/site-audit-score.test.ts).
 *
 * THE RULE
 * Every check has a weight: 3 (matters most), 2 or 1.
 *   pass     earns the full weight
 *   warning  earns half the weight
 *   error    earns nothing
 *   not measured is left out: it neither helps nor hurts.
 * Score = points earned / points possible x 100, rounded.
 *
 * Site health uses every measured check. A group score uses that group's
 * checks. The four sub-scores are groups put together:
 *   Technical SEO = Crawl and indexing + Links + Speed and mobile + Schema + Images
 *   On-page       = On-page
 *   Local SEO     = Local SEO
 *   AI readiness  = AI readiness
 * A score with nothing measured is null ("no score"), never 0.
 *
 * "Fix these first" lists the checks that did not pass, the ones that cost
 * the most points first (weight for an error, half the weight for a
 * warning); ties go to the check that affects more pages.
 */
import { GROUPS, type CheckResult, type GroupId } from './checks';

export const SUB_SCORES: { id: 'technical' | 'onpage' | 'local' | 'ai'; label: string; groups: GroupId[] }[] = [
  { id: 'technical', label: 'Technical SEO', groups: ['crawl', 'links', 'speed', 'schema', 'images'] },
  { id: 'onpage', label: 'On-page', groups: ['onpage'] },
  { id: 'local', label: 'Local SEO', groups: ['local'] },
  { id: 'ai', label: 'AI readiness', groups: ['ai'] },
];

const earned = (c: CheckResult) => (c.status === 'pass' ? c.weight : c.status === 'warning' ? c.weight / 2 : 0);

/** Score of a set of checks, or null when none of them was measured. */
export function scoreOf(checks: CheckResult[]): number | null {
  const measured = checks.filter(c => c.status !== 'not_measured');
  const possible = measured.reduce((s, c) => s + c.weight, 0);
  if (!possible) return null;
  return Math.round((measured.reduce((s, c) => s + earned(c), 0) / possible) * 100);
}

/** Points a check costs: the weight for an error, half for a warning. */
export const lostPoints = (c: CheckResult) => (c.status === 'error' ? c.weight : c.status === 'warning' ? c.weight / 2 : 0);

/** The checks that did not pass, the costliest first. */
export function fixFirst(checks: CheckResult[]): CheckResult[] {
  return checks.filter(c => c.status === 'error' || c.status === 'warning')
    .map((c, i) => ({ c, i }))
    .sort((a, b) => lostPoints(b.c) - lostPoints(a.c) || b.c.pages.length - a.c.pages.length || a.i - b.i)
    .map(x => x.c);
}

export interface AuditSummary {
  score: number | null;
  counts: { errors: number; warnings: number; passed: number; notMeasured: number };
  subScores: { id: string; label: string; score: number | null }[];
  groups: { id: GroupId; title: string; question: string; score: number | null }[];
}

export function summarize(checks: CheckResult[]): AuditSummary {
  const n = (s: CheckResult['status']) => checks.filter(c => c.status === s).length;
  return {
    score: scoreOf(checks),
    counts: { errors: n('error'), warnings: n('warning'), passed: n('pass'), notMeasured: n('not_measured') },
    subScores: SUB_SCORES.map(s => ({ id: s.id, label: s.label, score: scoreOf(checks.filter(c => s.groups.includes(c.group))) })),
    groups: GROUPS.map(g => ({ ...g, score: scoreOf(checks.filter(c => c.group === g.id)) })),
  };
}

/** Errors and warnings per page address, from the checks that list the page. */
export function pageIssueCounts(checks: CheckResult[]): Map<string, { errors: number; warnings: number }> {
  const out = new Map<string, { errors: number; warnings: number }>();
  for (const c of checks) {
    if (c.status !== 'error' && c.status !== 'warning') continue;
    for (const p of c.pages) {
      const cur = out.get(p.url) || { errors: 0, warnings: 0 };
      if (c.status === 'error') cur.errors++; else cur.warnings++;
      out.set(p.url, cur);
    }
  }
  return out;
}
