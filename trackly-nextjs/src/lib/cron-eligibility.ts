/**
 * Cron-scheduler eligibility helpers (PR-C-2).
 *
 * Extracted from src/app/api/cron/route.ts so the lastRunTime
 * resolution can be unit-tested without standing up a Postgres pool
 * + a half-day's worth of mocked AI infrastructure.
 *
 * Why this exists at all: when the watchdog reaper finalizes a stuck
 * `active_runs` row it appends a `watchdogReap: true` entry to
 * `brand.data.runs` with `time: nowIso` (the reap moment). The
 * scheduler's `interval_not_elapsed` gate uses
 * `brand.data.runs[last].time` as a fallback when there's no
 * `status='done'` row in `active_runs` to consult - and the naive
 * "take the latest entry" walk treats the reap stamp as "this brand
 * just ran successfully", blocking the brand for the full
 * `effectiveSchedule` window (typically 24-48 hours).
 *
 * The fix: walk backwards skipping reap/emergency-save entries, so
 * either an older legitimate successful run is used (its real
 * timestamp ungate-able when older than effectiveSchedule), or no
 * fallback timestamp is found at all (brand treated as "never run"
 * → eligible immediately). Brands with a recent `status='done'` row
 * in `active_runs` are unaffected - the primary path still wins.
 */

export interface RunStampSource {
  time?: string | number | Date;
  date?: string | number | Date;
  // Reaper-stamped entries carry these flags. Walking past them is
  // the entire point of this helper.
  watchdogReap?: boolean;
  emergencySave?: boolean;
  // Set on a scan when "Retry failed" re-asked its failed answers. The
  // retry is merged into this scan; it is not a scan of its own.
  retriedAt?: string | number | Date;
}

// A retry's active_runs row completes moments after `retriedAt` is stamped
// on the scan it fixes. Within this window the two are the same event.
const RETRY_MATCH_WINDOW_MS = 10 * 60 * 1000;

export interface ResolvedLastRun {
  lastRunTime: number | null;
  lastRunSource: 'active_runs' | 'brand_data' | 'retried_scan' | null;
}

/**
 * Resolve the "last run timestamp" the scheduler should compare
 * against `effectiveSchedule` for a brand.
 *
 * @param primaryFromActiveRuns ms epoch from
 *   `MAX(COALESCE(completed_at, started_at)) FROM active_runs WHERE status='done'`
 *   for this brand, or null if no `done` row exists.
 * @param brandRuns The `brand.data.runs` JSONB array (or undefined).
 *   Walked from newest entry backwards; `watchdogReap` /
 *   `emergencySave` flagged entries are skipped.
 *
 * @returns `{ lastRunTime, lastRunSource }`. `lastRunTime: null`
 *   means "no usable history" - caller should treat the brand as
 *   eligible (no interval gate to check).
 */
export function resolveLastRunTime(
  primaryFromActiveRuns: number | null | undefined,
  brandRuns: RunStampSource[] | undefined | null,
): ResolvedLastRun {
  // Primary path - trust active_runs. The scheduler's source of
  // truth for successful runs; never override even if brand_data
  // disagrees.
  if (primaryFromActiveRuns) {
    // A "Retry failed" writes a 'done' row in active_runs but only patches
    // an earlier scan. Counting it as a scan pushed the next automatic scan
    // a full interval past the retry, while the dashboard (which times from
    // the scan itself) showed "Overdue". Time from the scan it fixed.
    const retried = retriedScanTime(primaryFromActiveRuns, brandRuns);
    if (retried !== null) return { lastRunTime: retried, lastRunSource: 'retried_scan' };
    return { lastRunTime: primaryFromActiveRuns, lastRunSource: 'active_runs' };
  }
  if (!Array.isArray(brandRuns) || brandRuns.length === 0) {
    return { lastRunTime: null, lastRunSource: null };
  }
  // Fallback path - walk from newest entry backwards looking for a
  // non-reap entry. Pre-PR-C-2 this just took the last element which
  // could be a reaper-stamped entry, poisoning the interval gate.
  for (let i = brandRuns.length - 1; i >= 0; i--) {
    const r = brandRuns[i];
    if (!r) continue;
    if (r.watchdogReap === true || r.emergencySave === true) continue;
    const stamp = r.time ?? r.date;
    if (stamp === undefined || stamp === null) continue;
    const ms = new Date(stamp as string | number | Date).getTime();
    if (!Number.isFinite(ms)) continue;
    return { lastRunTime: ms, lastRunSource: 'brand_data' };
  }
  // Every entry was a reap (or had no usable timestamp). Returning
  // null means the gate is bypassed in the caller - correct
  // behavior because we have no evidence the brand has actually
  // run successfully recently.
  return { lastRunTime: null, lastRunSource: null };
}

function toMs(v: string | number | Date | undefined | null): number | null {
  if (v === undefined || v === null) return null;
  const ms = new Date(v).getTime();
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/**
 * When the newest 'done' row in active_runs is a retry, returns the time of
 * the newest real scan instead; otherwise null. The row is a retry when a
 * scan carries a `retriedAt` stamp at the same moment. A full scan that ran
 * after the retried one always wins: it is newer than the retry stamp.
 */
function retriedScanTime(
  primary: number,
  brandRuns: RunStampSource[] | undefined | null,
): number | null {
  if (!Array.isArray(brandRuns)) return null;
  let newestScan: number | null = null;
  let isRetry = false;
  for (const r of brandRuns) {
    if (!r || r.watchdogReap === true || r.emergencySave === true) continue;
    const t = toMs(r.time ?? r.date);
    if (t !== null && (newestScan === null || t > newestScan)) newestScan = t;
    const retried = toMs(r.retriedAt);
    if (retried !== null && Math.abs(primary - retried) <= RETRY_MATCH_WINDOW_MS) isRetry = true;
  }
  if (!isRetry || newestScan === null || newestScan >= primary) return null;
  return newestScan;
}

/**
 * The moment a scan's interval is counted from: when it STARTED.
 *
 * It used to be counted from when the scan finished. The scheduler ticks
 * once an hour, and a scan finishes several minutes after the tick that
 * started it (launch stagger plus the scan itself), which is longer than the
 * tick tolerance. So at the same tick next day the brand was "not due yet"
 * by a minute or two and waited a whole extra hour: a daily scan ran every
 * 25 hours and slid one hour later each day.
 */
export function scheduleAnchorMs(run: {
  startedAt?: string | number | Date | null;
  completedAt?: string | number | Date | null;
}): number | null {
  return toMs(run.startedAt) ?? toMs(run.completedAt);
}

/** Slack for tick jitter. The daily floor tick is a wider second chance. */
export const TICK_TOLERANCE_HOURS = { hourly: 5 / 60, dailyFloor: 1 } as const;

export function isScanDue(input: {
  anchorMs: number | null;
  scheduleHours: number;
  nowMs: number;
  dailyFloor?: boolean;
}): boolean {
  if (input.anchorMs === null) return true;
  const hoursSince = (input.nowMs - input.anchorMs) / 3600_000;
  const tolerance = input.dailyFloor ? TICK_TOLERANCE_HOURS.dailyFloor : TICK_TOLERANCE_HOURS.hourly;
  return hoursSince >= input.scheduleHours - tolerance;
}
