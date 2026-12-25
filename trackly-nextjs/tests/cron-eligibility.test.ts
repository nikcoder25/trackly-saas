/**
 * Tests for src/lib/cron-eligibility.ts::resolveLastRunTime - the
 * fallback walker added in PR-C-2 to fix the production scheduler
 * skip on REIF Loans / Easypump Concrete after the 11:17/11:44 EST
 * 2026-04-28 deploy SIGTERMs.
 *
 * Bug recap: the cron's `interval_not_elapsed` gate uses a two-tier
 * resolution for the brand's last-run timestamp:
 *   1. MAX(completed_at) FROM active_runs WHERE status='done'
 *   2. brand.data.runs[last].time (fallback)
 * The reaper stamps a watchdog-reap entry into brand.data.runs with
 * `time: nowIso` (reap moment). Pre-PR-C-2, the fallback grabbed
 * that entry blindly and the gate read "this brand just ran",
 * blocking it for the full effectiveSchedule window every time a
 * stuck row was finalized.
 *
 * The fix walks brand.data.runs from newest backwards, skipping
 * reap-flagged entries. These tests pin the four cases the user
 * called out plus a couple of edge cases (malformed timestamps,
 * empty array) to keep the helper honest.
 */
import { describe, it, expect } from 'vitest';
import { isScanDue, scheduleAnchorMs, resolveLastRunTime } from '@/lib/cron-eligibility';

describe('resolveLastRunTime - primary path (active_runs status=done)', () => {
  it("returns active_runs timestamp + source='active_runs' when primary is set", () => {
    // Regression guard: when there's a status='done' row in active_runs,
    // the helper must use it and never consult brand.data.runs at all -
    // even if brand.data.runs[last] is a watchdog-reap entry that would
    // give a different (and wrong) answer. The active_runs success row
    // is the source of truth; the JSONB array is fallback only.
    const primary = Date.parse('2026-04-27T10:00:00Z');
    const reapMs = Date.now();
    const out = resolveLastRunTime(primary, [
      { time: '2026-04-26T08:00:00Z' },
      { time: new Date(reapMs).toISOString(), watchdogReap: true },
    ]);
    expect(out.lastRunTime).toBe(primary);
    expect(out.lastRunSource).toBe('active_runs');
  });

  it('treats null/0/undefined primary as missing and falls through to brand_data', () => {
    const stamp = '2026-04-27T10:00:00Z';
    expect(resolveLastRunTime(null, [{ time: stamp }]).lastRunSource).toBe('brand_data');
    expect(resolveLastRunTime(undefined, [{ time: stamp }]).lastRunSource).toBe('brand_data');
    expect(resolveLastRunTime(0, [{ time: stamp }]).lastRunSource).toBe('brand_data');
  });
});

describe('resolveLastRunTime - fallback skips reap entries', () => {
  it('walks past a watchdog-reap entry and uses an older legitimate success', () => {
    // The exact REIF/Easypump case: yesterday's successful run is in
    // history, today's stuck-and-reaped run is also there with
    // watchdogReap:true. The fallback must use yesterday's
    // timestamp, not the reap moment, so the interval gate measures
    // hours-since-success not hours-since-reap.
    const yesterday = '2026-04-27T10:00:00Z';
    const reapNow = new Date().toISOString();
    const out = resolveLastRunTime(null, [
      { time: '2026-04-26T08:00:00Z' },
      { time: yesterday },
      { time: reapNow, watchdogReap: true },
    ]);
    expect(out.lastRunTime).toBe(Date.parse(yesterday));
    expect(out.lastRunSource).toBe('brand_data');
  });

  it("returns null when EVERY brand.data.runs entry is a reap", () => {
    // Brand has been getting reaped every cycle and never completed
    // a run. The helper must NOT pick the latest reap stamp (which
    // would be NOW) - instead returns null so the cron treats the
    // brand as never-run and lets it through the gate. A reap-only
    // history is the strongest signal that the brand needs a fresh
    // attempt, not another 24h block.
    const reapA = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const reapB = new Date().toISOString();
    const out = resolveLastRunTime(null, [
      { time: reapA, watchdogReap: true },
      { time: reapB, emergencySave: true },
    ]);
    expect(out.lastRunTime).toBeNull();
    expect(out.lastRunSource).toBeNull();
  });

  it('also skips emergencySave-flagged entries (defense in depth)', () => {
    // emergencySave is set by the same code path as watchdogReap;
    // either flag should be treated as a reap entry. This test pins
    // that contract so a future refactor that drops one flag doesn't
    // silently re-introduce the bug.
    const yesterday = '2026-04-27T10:00:00Z';
    const reapNow = new Date().toISOString();
    const out = resolveLastRunTime(null, [
      { time: yesterday },
      // No watchdogReap, but emergencySave is set - same skip rule.
      { time: reapNow, emergencySave: true },
    ]);
    expect(out.lastRunTime).toBe(Date.parse(yesterday));
  });
});

describe('resolveLastRunTime - fallback unchanged when no reap entries present', () => {
  it("uses runs[last].time exactly like pre-PR-C-2 behaviour", () => {
    // Regression guard: a brand whose entire history is healthy
    // successes must still get its newest entry's timestamp. This is
    // the no-op case for the change - the new walker, when nothing
    // is reap-flagged, is functionally identical to the old
    // `runs[runs.length - 1]` lookup.
    const newest = '2026-04-28T10:00:00Z';
    const out = resolveLastRunTime(null, [
      { time: '2026-04-26T08:00:00Z' },
      { time: '2026-04-27T08:00:00Z' },
      { time: newest },
    ]);
    expect(out.lastRunTime).toBe(Date.parse(newest));
    expect(out.lastRunSource).toBe('brand_data');
  });

  it("falls back to runs[last].date when .time is missing (pre-PR-C-2 behaviour preserved)", () => {
    const out = resolveLastRunTime(null, [
      { date: '2026-04-27' },
    ]);
    expect(out.lastRunTime).toBe(Date.parse('2026-04-27'));
  });
});

describe('resolveLastRunTime - edge cases', () => {
  it('returns null when brandRuns is undefined / null / empty', () => {
    expect(resolveLastRunTime(null, undefined).lastRunTime).toBeNull();
    expect(resolveLastRunTime(null, null).lastRunTime).toBeNull();
    expect(resolveLastRunTime(null, []).lastRunTime).toBeNull();
  });

  it('skips entries with no usable timestamp without crashing', () => {
    const fallback = '2026-04-26T08:00:00Z';
    const out = resolveLastRunTime(null, [
      { time: fallback },
      // No time, no date - must not throw, must not poison the result.
      {},
    ]);
    expect(out.lastRunTime).toBe(Date.parse(fallback));
  });

  it('skips entries whose stamp parses to NaN', () => {
    const fallback = '2026-04-26T08:00:00Z';
    const out = resolveLastRunTime(null, [
      { time: fallback },
      { time: 'not-a-date' },
    ]);
    expect(out.lastRunTime).toBe(Date.parse(fallback));
  });
});

describe('resolveLastRunTime: a "Retry failed" is not a scan', () => {
  const scan = Date.parse('2026-12-24T07:04:52Z');
  const retry = Date.parse('2026-12-24T13:32:20Z');

  it('times the next scan from the scan the retry fixed, not from the retry', () => {
    const out = resolveLastRunTime(retry, [
      { time: '2026-12-23T07:06:08Z' },
      { time: '2026-12-24T07:04:52Z', retriedAt: '2026-12-24T13:32:18Z' },
    ]);
    expect(out).toEqual({ lastRunTime: scan, lastRunSource: 'retried_scan' });
  });

  it('a retry of an older scan still times from the newest scan', () => {
    const out = resolveLastRunTime(retry, [
      { time: '2026-12-23T07:06:08Z', retriedAt: '2026-12-24T13:32:18Z' },
      { time: '2026-12-24T07:04:52Z' },
    ]);
    expect(out.lastRunTime).toBe(scan);
  });

  it('a full scan with no retry stamp keeps the active_runs time', () => {
    const out = resolveLastRunTime(retry, [{ time: '2026-12-24T07:04:52Z' }, { time: '2026-12-24T13:32:20Z' }]);
    expect(out).toEqual({ lastRunTime: retry, lastRunSource: 'active_runs' });
  });

  it('a full scan after an earlier retry wins', () => {
    const later = Date.parse('2026-12-25T07:10:00Z');
    const out = resolveLastRunTime(later, [
      { time: '2026-12-24T07:04:52Z', retriedAt: '2026-12-24T13:32:18Z' },
      { time: '2026-12-25T07:09:58Z' },
    ]);
    expect(out).toEqual({ lastRunTime: later, lastRunSource: 'active_runs' });
  });

  it('ignores reaper entries and bad stamps', () => {
    const out = resolveLastRunTime(retry, [
      { time: '2026-12-24T07:04:52Z', retriedAt: '2026-12-24T13:32:18Z' },
      { time: '2026-12-24T13:40:00Z', watchdogReap: true },
      { time: 'not a date' },
    ]);
    expect(out.lastRunTime).toBe(scan);
    expect(resolveLastRunTime(retry, null).lastRunSource).toBe('active_runs');
  });
});

describe('a daily scan stays daily', () => {
  // Seen live: every brand slid one hour later per day (05:19, 06:19,
  // 07:19 ...). A scan finishes ~7 minutes after the hourly tick that
  // started it, more than the 5 minute tick tolerance.
  const tick = (day: number) => Date.parse('2026-12-23T06:10:05Z') + day * 86_400_000;

  it('counts from the start of the run, not from when it finished', () => {
    const run = { startedAt: '2026-12-23T06:10:20Z', completedAt: '2026-12-23T06:17:33Z' };
    expect(scheduleAnchorMs(run)).toBe(Date.parse('2026-12-23T06:10:20Z'));
    expect(scheduleAnchorMs({ completedAt: run.completedAt })).toBe(Date.parse(run.completedAt));
    expect(scheduleAnchorMs({})).toBeNull();
  });

  it('is due at the same hourly tick the next day, for 7 days in a row', () => {
    let anchor = scheduleAnchorMs({ startedAt: new Date(tick(0) + 15_000), completedAt: new Date(tick(0) + 7 * 60_000) });
    for (let day = 1; day <= 7; day++) {
      expect(isScanDue({ anchorMs: anchor, scheduleHours: 24, nowMs: tick(day) })).toBe(true);
      anchor = scheduleAnchorMs({ startedAt: new Date(tick(day) + 15_000), completedAt: new Date(tick(day) + 7 * 60_000) });
    }
  });

  it('counted from the finish, the same brand would miss its tick (the old bug)', () => {
    expect(isScanDue({ anchorMs: tick(0) + 7 * 60_000, scheduleHours: 24, nowMs: tick(1) })).toBe(false);
  });

  it('still refuses a scan that is hours early, and a never-run brand is due', () => {
    expect(isScanDue({ anchorMs: tick(0), scheduleHours: 24, nowMs: tick(0) + 20 * 3600_000 })).toBe(false);
    expect(isScanDue({ anchorMs: tick(0), scheduleHours: 48, nowMs: tick(1) })).toBe(false);
    expect(isScanDue({ anchorMs: tick(0), scheduleHours: 24, nowMs: tick(0) + 23.2 * 3600_000, dailyFloor: true })).toBe(true);
    expect(isScanDue({ anchorMs: null, scheduleHours: 24, nowMs: tick(0) })).toBe(true);
  });
});
