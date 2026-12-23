/**
 * The headline score (share of voice) and every per-engine score.
 *
 * ONE rule, used everywhere the score shows (Overview, answers pages,
 * competitors, reports and exports, alerts, emails, API/MCP):
 *
 *   score = answers that named the brand / answers that actually came back
 *
 * Failed, skipped and errored answers are not in the total. They are
 * counted separately (`failed`) so every place can say, in plain words, how
 * many answers failed and were not counted. When nothing came back the
 * score is `null` ("No answers in this scan"), never 0%.
 *
 * Stored scans are never rewritten: scores are rebuilt from each scan's own
 * answers (or its stored counts) when read.
 */

export interface SovResult {
  error?: unknown;
  errorMessage?: unknown;
  mentioned?: boolean;
}

export interface RunSovCandidate {
  sov?: number | null;
  allResults?: SovResult[] | null;
}

export interface ScanScore {
  /** Answers that named the brand. */
  found: number;
  /** Answers that came back (the total the score divides by). */
  answered: number;
  /** Failed, skipped or errored answers: not counted. */
  failed: number;
  /** answered + failed: every answer the scan asked for. */
  asked: number;
  /** Rounded percent, or null when no answer came back. */
  sov: number | null;
}

/** A failed, skipped or errored answer: it did not come back. */
export function isFailedAnswer(r: SovResult | null | undefined): boolean {
  if (!r) return true;
  if (r.error) return true;
  return typeof r.errorMessage === 'string' && r.errorMessage.trim() !== '';
}

function mk(found: number, answered: number, failed: number): ScanScore {
  const a = Math.max(0, Math.round(answered) || 0);
  const f = Math.max(0, Math.round(failed) || 0);
  const n = Math.min(Math.max(0, Math.round(found) || 0), a);
  return { found: n, answered: a, failed: f, asked: a + f, sov: a > 0 ? Math.round((n / a) * 100) : null };
}

/** Score a list of answers (one scan, one engine, a filtered set...). */
export function scoreAnswers(results: SovResult[] | null | undefined): ScanScore {
  if (!Array.isArray(results)) return mk(0, 0, 0);
  let found = 0, answered = 0, failed = 0;
  for (const r of results) {
    if (isFailedAnswer(r)) { failed++; continue; }
    answered++;
    if (r.mentioned) found++;
  }
  return mk(found, answered, failed);
}

/**
 * Score from stored counts. `asked` is every answer the scan asked for
 * (failed included, as runs store `totalQ`), `failed` how many failed.
 */
export function scoreFromCounts(found: number, asked: number, failed = 0): ScanScore {
  const f = Math.max(0, Number(failed) || 0);
  return mk(Number(found) || 0, Math.max(0, (Number(asked) || 0) - f), f);
}

type StoredPlatform = { queries?: number; total?: number; mentions?: number; errors?: number; sov?: number; answered?: number; failed?: number; noAnswers?: boolean };
type StoredRun = Record<string, unknown> & {
  sov?: unknown; totalQ?: unknown; totalM?: unknown; errorCount?: unknown;
  allResults?: Array<SovResult & { platform?: string }> | null;
  platforms?: Record<string, StoredPlatform | number> | null;
};

function platformErrors(run: StoredRun): number | null {
  if (!run.platforms || typeof run.platforms !== 'object') return null;
  let n = 0, seen = false;
  for (const p of Object.values(run.platforms)) {
    if (p && typeof p === 'object' && p.errors != null) { n += Number(p.errors) || 0; seen = true; }
  }
  return seen ? n : null;
}

/**
 * Score one stored scan: from its answers when it has them, else from its
 * stored counts (totalQ / totalM / errorCount, or per-engine errors), else
 * its stored score (very old scans with nothing else; failures unknown).
 */
export function scoreRun(run: StoredRun | RunSovCandidate | null | undefined): ScanScore {
  if (!run) return mk(0, 0, 0);
  const r = run as StoredRun;
  if (Array.isArray(r.allResults) && r.allResults.length > 0) return scoreAnswers(r.allResults);
  if (Number(r.totalQ) > 0 && r.totalM != null) {
    const failed = r.errorCount != null ? Number(r.errorCount) || 0 : platformErrors(r) ?? 0;
    return scoreFromCounts(Number(r.totalM), Number(r.totalQ), failed);
  }
  if (typeof r.sov === 'number') return { found: 0, answered: 0, failed: 0, asked: 0, sov: Math.round(r.sov) };
  return mk(0, 0, 0);
}

/** Score one engine in one stored scan, same rule. */
export function scoreEngine(run: StoredRun | null | undefined, engine: string): ScanScore {
  if (!run) return mk(0, 0, 0);
  const rows = Array.isArray(run.allResults) ? run.allResults.filter(r => !!r && (r as { platform?: string }).platform === engine) : [];
  if (rows.length > 0) return scoreAnswers(rows);
  const p = run.platforms && typeof run.platforms === 'object' ? run.platforms[engine] : undefined;
  if (p && typeof p === 'object') {
    const asked = Number(p.queries ?? p.total) || 0;
    if (asked > 0 && p.mentions != null) return scoreFromCounts(Number(p.mentions), asked, Number(p.errors) || 0);
    if (typeof p.sov === 'number') return { found: 0, answered: 0, failed: 0, asked: 0, sov: Math.round(p.sov) };
  }
  if (typeof p === 'number') return { found: 0, answered: 0, failed: 0, asked: 0, sov: Math.round(p) };
  return mk(0, 0, 0);
}

/** "40 answers failed and are not counted", or '' when none failed. */
export function failedAnswersNote(score: Pick<ScanScore, 'failed'> | null | undefined): string {
  const f = score?.failed || 0;
  if (f <= 0) return '';
  return `${f} answer${f === 1 ? '' : 's'} failed and ${f === 1 ? 'is' : 'are'} not counted`;
}

/** "46%", or "No answers in this scan" when nothing came back. */
export function formatScore(score: Pick<ScanScore, 'sov'> | null | undefined): string {
  return score && score.sov != null ? `${score.sov}%` : 'No answers in this scan';
}

/**
 * Numeric score for code that needs a number (storage, sorting, alert
 * thresholds): the shared rule, 0 when nothing came back. Display code
 * should use scoreAnswers / scoreRun and show "No answers in this scan".
 */
export function computeSovFromResults(results: SovResult[] | null | undefined): number {
  return scoreAnswers(results).sov ?? 0;
}

/** Percent of `total` answers that named the brand; 0 when total is 0. */
export function sovFromCounts(mentions: number, total: number): number {
  const t = Number(total) || 0;
  return t > 0 ? Math.round(((Number(mentions) || 0) / t) * 100) : 0;
}

/**
 * Rebuild a stored scan's `sov` and per-engine `platforms[*].sov` with the
 * shared rule, and add the counts every page shows next to the score:
 * `answeredQ`, `failedQ`, `noAnswers` on the scan, `answered`, `failed`,
 * `noAnswers` per engine. Read-time only: works on the object it is given
 * and never writes back to the database. Mutates and returns the run.
 */
export function normalizeRunScores<T extends StoredRun>(run: T): T {
  if (!run || typeof run !== 'object') return run;
  const sc = scoreRun(run);
  if (sc.asked > 0 || typeof run.sov !== 'number') run.sov = sc.sov ?? 0;
  (run as StoredRun).answeredQ = sc.answered;
  (run as StoredRun).failedQ = sc.failed;
  (run as StoredRun).noAnswers = sc.asked > 0 && sc.answered === 0;
  if (run.platforms && typeof run.platforms === 'object') {
    for (const name of Object.keys(run.platforms)) {
      const p = run.platforms[name];
      if (!p || typeof p !== 'object') continue;
      const es = scoreEngine(run, name);
      if (es.asked > 0) {
        p.sov = es.sov ?? 0;
        p.answered = es.answered;
        p.failed = es.failed;
        p.noAnswers = es.answered === 0;
      }
    }
  }
  return run;
}

type HistoryEntry = Record<string, unknown> & { date?: unknown; overall?: unknown; sov?: unknown; platforms?: Record<string, unknown> | null };

/**
 * normalizeRunScores over a brand's `runs`, then rebuild its daily
 * `sovHistory` from those runs (the last scan of each day), so trend charts
 * use the same rule. A day whose scan got no answers is marked
 * `noAnswers` instead of plotting 0. Mutates and returns the brand.
 */
export function normalizeBrandRunScores<T extends Record<string, unknown>>(brand: T): T {
  if (!brand || typeof brand !== 'object') return brand;
  const runs = Array.isArray(brand.runs) ? (brand.runs as StoredRun[]) : [];
  for (const r of runs) normalizeRunScores(r);
  if (Array.isArray(brand.sovHistory) && runs.length > 0) {
    const byDay = new Map<string, StoredRun>();
    for (const r of runs) {
      const t = String(r.time || r.date || '');
      if (t.length >= 10) byDay.set(t.slice(0, 10), r);
    }
    for (const h of brand.sovHistory as HistoryEntry[]) {
      if (!h || typeof h !== 'object') continue;
      const run = byDay.get(String(h.date || '').slice(0, 10));
      if (!run) continue;
      const sc = scoreRun(run);
      if (sc.asked === 0) continue;
      if ('overall' in h || !('sov' in h)) h.overall = sc.sov ?? 0;
      if ('sov' in h) h.sov = sc.sov ?? 0;
      h.noAnswers = sc.answered === 0;
      if (h.platforms && typeof h.platforms === 'object') {
        for (const name of Object.keys(h.platforms)) {
          const es = scoreEngine(run, name);
          // An engine with no answers that day has no point on the chart.
          if (es.asked > 0) {
            if (es.sov == null) delete h.platforms[name];
            else h.platforms[name] = es.sov;
          }
        }
      }
    }
  }
  return brand;
}

/**
 * The score to show for one stored scan (shared rule). 0 when nothing came
 * back; use scoreRun when the page must say "No answers in this scan".
 */
export function computeOverviewSov(run: RunSovCandidate | null | undefined): number {
  return scoreRun(run as StoredRun).sov ?? 0;
}

/**
 * Turn raw mention counts into shares of voice that sum to exactly 100.
 *
 * Share of voice is "of all the brand mentions AI answers made, how many
 * were each brand's", so the denominator is the total mentions across every
 * brand in the set (your brand plus the tracked competitors), not the number
 * of queries. Dividing by queries gives a mention rate instead, and mention
 * rates do not add up to anything: the Competitors page once showed "share"
 * slices summing to 61%.
 *
 * Rounded with the largest-remainder method so the whole-number shares
 * still total 100. When nobody was mentioned, every share is 0.
 */
export function computeShareOfVoice(mentions: Record<string, number>): Record<string, number> {
  const keys = Object.keys(mentions);
  const counts = keys.map(k => Math.max(0, Number(mentions[k]) || 0));
  const total = counts.reduce((a, b) => a + b, 0);
  const out: Record<string, number> = {};
  if (total === 0) {
    for (const k of keys) out[k] = 0;
    return out;
  }
  const exact = counts.map(c => (c / total) * 100);
  const floors = exact.map(Math.floor);
  let remaining = 100 - floors.reduce((a, b) => a + b, 0);
  // Hand the leftover points to the largest fractional parts; ties go to the
  // larger count, then to input order, so the result is deterministic.
  const order = keys
    .map((_, i) => i)
    .sort((a, b) => (exact[b] - floors[b]) - (exact[a] - floors[a]) || counts[b] - counts[a] || a - b);
  for (const i of order) {
    if (remaining <= 0) break;
    floors[i]++;
    remaining--;
  }
  keys.forEach((k, i) => { out[k] = floors[i]; });
  return out;
}

/**
 * "16 (5%)": a mention count and the rate it represents out of `total`
 * answers. The count and percent used to be rendered side by side with no
 * separator, which read as one number ("165%").
 */
export function formatCountWithRate(count: number, total: number): string {
  const c = Math.max(0, Math.round(Number(count) || 0));
  const t = Math.max(0, Number(total) || 0);
  const pct = t > 0 ? Math.round((c / t) * 100) : 0;
  return `${c.toLocaleString('en-US')} (${pct}%)`;
}
