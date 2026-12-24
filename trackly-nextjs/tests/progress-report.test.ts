import { describe, expect, it } from 'vitest';
import {
  BASELINE_DAYS, DAY_MS, MAX_PERIODS_SHOWN, PERIOD_DAYS, buildProgress, changeText, parseStartDate, scansFromRuns,
  shownPeriods, validateStartDate, type ProgressScan,
} from '@/lib/progress-report';
import { NO_PROGRESS, REPORT_SECTIONS, pdfFailureMessage, sectionsToStore, storedSections } from '@/lib/client-report';
// The same scans the e2e seed stores for "Summit Ridge Dental".
import seed from './e2e-v3/seed-reports.cjs';

/**
 * The progress report definitions (lib/progress-report), checked against
 * the seeded example: first scan Sep 20 at 29%, calendar months averaging
 * 28, 29, 33 and 38, latest scan 46%.
 */

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0); // Dec 23, 2026
const at = (m: number, d: number, h = 15) => Date.UTC(2026, m, d, h, 0, 0);
const scan = (t: number, sov: number, extra: Partial<ProgressScan> = {}): ProgressScan => ({ id: `s${t}`, t, sov, ...extra });
const SEEDED: ProgressScan[] = (seed.PROGRESS_SCANS as number[][]).map(([m, d, sov]) => scan(at(m, d), sov));

describe('the seeded example', () => {
  it('the seed really is the owner\'s example: calendar months 28, 29, 33, 38', () => {
    const byMonth = new Map<number, number[]>();
    for (const [m, , sov] of seed.PROGRESS_SCANS as number[][]) byMonth.set(m, [...(byMonth.get(m) || []), sov]);
    const avg = [...byMonth.values()].map(v => Math.round(v.reduce((a, b) => a + b, 0) / v.length));
    expect(avg).toEqual([28, 29, 33, 38]);
    expect(SEEDED[0].sov).toBe(29);
    expect(SEEDED[SEEDED.length - 1].sov).toBe(46);
  });

  it('baseline = average of the first 7 days; Month N = average of the N-th 30-day window', () => {
    const p = buildProgress(SEEDED, { now: NOW });
    expect(p.state).toBe('ready');
    expect(p.startDate).toBe('2026-09-20');
    expect(p.startSource).toBe('first_scan');
    // Sep 20 (29), Sep 23 (27), Sep 26 (28) -> 28
    expect(p.baseline).toMatchObject({ label: 'Baseline', sov: 28, scans: 3, dates: 'Sep 20 to Sep 26', change: null });
    expect(p.periods.map(x => [x.label, x.sov, x.scans, x.change])).toEqual([
      ['Baseline', 28, 3, null],
      ['Month 1', 28, 7, 0],       // Sep 20 to Oct 19: 197 / 7 = 28.1
      ['Month 2', 31, 4, 3],       // Oct 20 to Nov 18: 123 / 4 = 30.75
      ['Month 3', 35, 5, 7],       // Nov 19 to Dec 18: 175 / 5 = 35
      ['Month 4 so far', 46, 1, 18], // Dec 19 on: the Dec 22 scan
    ]);
    expect(p.periods.map(x => x.dates)).toEqual(['Sep 20 to Sep 26', 'Sep 20 to Oct 19', 'Oct 20 to Nov 18', 'Nov 19 to Dec 18', 'Dec 19 to Dec 23']);
    expect(p.headline).toBe('Named in 46% of answers, up 18 points from the 28% baseline');
    expect(p.direction).toBe('up');
    expect(p.delta).toBe(18);
    expect(p.totalScans).toBe(17);
  });

  it('windows are exactly 7 and 30 days from 00:00 UTC of the baseline date', () => {
    const p = buildProgress(SEEDED, { now: NOW });
    const start = Date.UTC(2026, 8, 20);
    expect(p.start).toBe(start);
    expect(p.baseline!.end - p.baseline!.start).toBe(BASELINE_DAYS * DAY_MS);
    p.periods.slice(1).forEach((m, i) => {
      expect(m.start).toBe(start + i * PERIOD_DAYS * DAY_MS);
      expect(m.end - m.start).toBe(PERIOD_DAYS * DAY_MS);
    });
  });
});

describe('wording is never spun', () => {
  const base = [scan(at(8, 1), 40), scan(at(8, 3), 40)];
  it('down', () => {
    const p = buildProgress([...base, scan(at(9, 5), 31)], { now: at(9, 20) });
    expect(p.headline).toBe('Named in 31% of answers, down 9 points from the 40% baseline');
    expect(p.direction).toBe('down');
  });
  it('no change', () => {
    const p = buildProgress([...base, scan(at(9, 5), 40)], { now: at(9, 20) });
    expect(p.headline).toBe('Named in 40% of answers, no change from the 40% baseline');
    expect(p.direction).toBe('same');
  });
  it('one point is singular', () => {
    const p = buildProgress([...base, scan(at(9, 5), 41)], { now: at(9, 20) });
    expect(p.headline).toBe('Named in 41% of answers, up 1 point from the 40% baseline');
  });
  it('changeText', () => {
    expect(changeText(5)).toBe('+5 points');
    expect(changeText(-1)).toBe('-1 point');
    expect(changeText(0)).toBe('No change');
    expect(changeText(null)).toBe('');
  });
});

describe('thin data', () => {
  it('no scans: a calm line, nothing invented', () => {
    const p = buildProgress([], { now: NOW });
    expect(p.state).toBe('none');
    expect(p.periods).toEqual([]);
    expect(p.headline).toBe('No scans yet. The baseline starts with the first scan.');
  });

  it('one scan, under 8 days: the baseline is being set, with the dates the baseline and month 1 are ready', () => {
    const p = buildProgress([scan(at(11, 23, 10), 22)], { now: NOW });
    expect(p.state).toBe('pending');
    expect(p.headline).toBe('Baseline is being set. The baseline is ready on Dec 30 and month 1 is ready on Jan 22, 2027.');
    expect(p.detail).toBe('So far: named in 22% of answers, from 1 scan.');
    expect(p.direction).toBeNull();
  });

  it('a period with no scans says so and is never filled in', () => {
    const p = buildProgress([scan(at(5, 1), 20), scan(at(8, 15), 30)], { now: at(8, 20) });
    const m2 = p.periods.find(x => x.label === 'Month 2')!;
    expect(m2).toMatchObject({ sov: null, scans: 0, change: null });
    const m3 = p.periods.find(x => x.label === 'Month 3')!;
    expect(m3.sov).toBeNull();
    expect(p.latest!.sov).toBe(30);
  });

  it('failed answers stay out: a scan with no answers has no score and is not a scan here', () => {
    const runs = [
      { id: 'a', time: new Date(at(8, 1)).toISOString(), allResults: [{ query: 'q', platform: 'ChatGPT', mentioned: true, response: 'x' }, { query: 'q', platform: 'Claude', error: true, mentioned: false }] },
      { id: 'b', time: new Date(at(8, 2)).toISOString(), allResults: [{ query: 'q', platform: 'ChatGPT', error: true, mentioned: false }] },
      null, 'junk',
    ];
    const scans = scansFromRuns(runs);
    expect(scans).toHaveLength(1);
    expect(scans[0]).toMatchObject({ sov: 100, found: 1 });
  });

  it('odd input never throws', () => {
    expect(() => buildProgress([null, { t: NaN, sov: 1 }, { t: 5, sov: NaN }] as unknown as ProgressScan[], { now: NOW })).not.toThrow();
    expect(scansFromRuns(undefined)).toEqual([]);
    expect(scansFromRuns({})).toEqual([]);
  });
});

describe('a start date the user set', () => {
  it('moves the baseline and every month', () => {
    const p = buildProgress(SEEDED, { start: '2026-10-20', now: NOW });
    expect(p.startSource).toBe('custom');
    expect(p.firstScanDate).toBe('2026-09-20');
    // Oct 24 (30) is the only scan in Oct 20 to Oct 26.
    expect(p.baseline).toMatchObject({ sov: 30, scans: 1, dates: 'Oct 20 to Oct 26' });
    expect(p.periods.map(x => x.label)).toEqual(['Baseline', 'Month 1', 'Month 2', 'Month 3 so far']);
    expect(p.totalScans).toBe(10);
  });

  it('a start week with no scans asks for another date instead of guessing', () => {
    const p = buildProgress(SEEDED, { start: '2026-08-01', now: NOW });
    expect(p.state).toBe('no_baseline');
    expect(p.headline).toBe('No scans in the baseline week, Aug 1 to Aug 7.');
    expect(p.direction).toBeNull();
  });

  it('validation', () => {
    expect(validateStartDate('2026-09-20', NOW)).toEqual({ ok: true, date: '2026-09-20' });
    expect(validateStartDate('2026-12-24', NOW).ok).toBe(false);
    expect(validateStartDate('2026-02-31', NOW).ok).toBe(false);
    expect(validateStartDate('yesterday', NOW).ok).toBe(false);
    expect(validateStartDate('2001-01-01', NOW).ok).toBe(false);
    expect(parseStartDate(null)).toBeNull();
  });
});

describe('details per period', () => {
  const tally = (named: number, answered: number) => ({ named, answered });
  const scans = [
    scan(at(8, 1), 20, { engines: { ChatGPT: tally(2, 10), Claude: tally(2, 10) }, prompts: { a: tally(4, 10), b: tally(0, 10) }, rivalMentions: 12, found: 4, answered: 20 }),
    scan(at(9, 5), 40, { engines: { ChatGPT: tally(6, 10), Claude: tally(2, 10) }, prompts: { a: tally(5, 10), b: tally(3, 10) }, rivalMentions: 8, found: 8, answered: 20 }),
  ];
  const p = buildProgress(scans, { now: at(9, 20) });

  it('per-engine %, prompts won at 30% or more, rivals\' share', () => {
    expect(p.baseline!.engines).toEqual([{ engine: 'ChatGPT', sov: 20, answered: 10 }, { engine: 'Claude', sov: 20, answered: 10 }]);
    expect(p.baseline!.promptsWon).toEqual({ won: 1, of: 2 });
    expect(p.baseline!.rivalShare).toBe(75); // 12 of 16 mentions
    expect(p.latest!.promptsWon).toEqual({ won: 2, of: 2 });
    expect(p.latest!.rivalShare).toBe(50);
  });

  it('one line per engine that moved 5 points or more, none for the rest', () => {
    expect(p.engineMoves.map(m => m.engine)).toEqual(['ChatGPT']);
    expect(p.engineMoves[0]).toMatchObject({ from: 20, to: 60, delta: 40 });
    expect(p.engineMoves[0].text).toBe('ChatGPT named the client in 60% of answers in month 2 so far, up 40 points from 20% in the baseline week.');
  });

  it('scans without stored detail give null, not zero', () => {
    const q = buildProgress([scan(at(8, 1), 20), scan(at(9, 5), 40)], { now: at(9, 20) });
    expect(q.baseline!.engines).toEqual([]);
    expect(q.baseline!.promptsWon).toBeNull();
    expect(q.baseline!.rivalShare).toBeNull();
  });
});

describe('at most 12 periods first', () => {
  it('keeps the baseline and the newest months, newest last', () => {
    const many = Array.from({ length: 20 }, (_, i) => scan(Date.UTC(2025, 0, 2) + i * 30 * DAY_MS, 20 + i));
    const p = buildProgress(many, { now: Date.UTC(2025, 0, 2) + 20 * 30 * DAY_MS - DAY_MS });
    expect(p.periods.length).toBe(21);
    const { shown, hidden } = shownPeriods(p.periods);
    expect(shown.length).toBe(MAX_PERIODS_SHOWN);
    expect(shown[0].label).toBe('Baseline');
    expect(shown[shown.length - 1].label).toBe('Month 20 so far');
    expect(hidden).toBe(9);
    expect(shownPeriods(p.periods, true)).toMatchObject({ hidden: 0 });
    expect(shownPeriods(p.periods, true).shown.length).toBe(21);
  });
});

describe('the section and its stored form', () => {
  it('is one of 8 sections, after the score', () => {
    expect(REPORT_SECTIONS.map(s => s.key)).toEqual(['score', 'progress', 'engines', 'prompts', 'quotes', 'rivals', 'fixes', 'site']);
    expect(REPORT_SECTIONS.find(s => s.key === 'progress')!.label).toBe('Progress since the start');
  });
  it('is on for schedules saved before it existed, without rewriting them', () => {
    expect(storedSections(['score', 'engines'])).toEqual(['score', 'progress', 'engines']);
    expect(storedSections([])).toEqual(['progress']);
  });
  it('stays off once turned off', () => {
    const stored = sectionsToStore(['score', 'engines']);
    expect(stored).toContain(NO_PROGRESS);
    expect(storedSections(stored)).toEqual(['score', 'engines']);
    expect(storedSections(sectionsToStore(['score', 'progress']))).toEqual(['score', 'progress']);
  });
  it('a failed PDF says what went wrong in plain words', () => {
    for (const r of ['launch', 'timeout', 'render', 'data']) {
      const m = pdfFailureMessage(r);
      expect(m).not.toBe('Failed to generate PDF report');
      expect(m).not.toMatch(/[\u2014\u2013]/);
      expect(m.length).toBeGreaterThan(40);
    }
    expect(pdfFailureMessage('launch')).toContain('did not start');
    expect(pdfFailureMessage('timeout')).toContain('too long');
  });
});
