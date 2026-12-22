/**
 * Tests for src/lib/run-sov.ts - the one shared score rule.
 *
 * Contract:
 *   score = round(answers that named the brand / answers that came back * 100).
 *   Failed, skipped and errored answers are not in the total, and are
 *   reported separately ("40 answers failed and are not counted").
 *   A scan where every answer failed has no score ("No answers in this
 *   scan"), never 0%.
 *
 *   Platinum HVAC LLC: 46 named, 140 asked, 40 failed → 46 of 100 = 46%.
 *
 *   Past scans are scored the same way from their stored rows: the answers
 *   when kept, else totalM / totalQ minus the stored failed count
 *   (errorCount, or the per-engine errors), else the stored sov.
 */
import { describe, it, expect } from 'vitest';
import {
  computeOverviewSov, computeSovFromResults, normalizeRunScores, normalizeBrandRunScores, sovFromCounts,
  scoreAnswers, scoreFromCounts, scoreRun, scoreEngine, isFailedAnswer, failedAnswersNote, formatScore,
} from '@/lib/run-sov';

const rows = (n: number, r: Record<string, unknown>) => Array.from({ length: n }, () => ({ ...r }));

/** The Platinum HVAC LLC latest scan: 7 engines x 20 questions, Perplexity and Grok out of credits. */
const platinum = () => [
  ...rows(46, { platform: 'ChatGPT', mentioned: true, error: false }),
  ...rows(54, { platform: 'Claude', mentioned: false, error: false }),
  ...rows(20, { platform: 'Perplexity', mentioned: false, error: true, errorMessage: 'insufficient credits' }),
  ...rows(20, { platform: 'Grok', mentioned: false, error: true, errorMessage: 'insufficient credits' }),
];

describe('scoreAnswers (the shared rule)', () => {
  it('Platinum HVAC LLC latest scan: 46 of 100 answered = 46%, 40 failed', () => {
    const s = scoreAnswers(platinum());
    expect(s).toEqual({ found: 46, answered: 100, failed: 40, asked: 140, sov: 46 });
    expect(formatScore(s)).toBe('46%');
    expect(failedAnswersNote(s)).toBe('40 answers failed and are not counted');
  });

  it('none failed: every answer counts', () => {
    const s = scoreAnswers([...rows(3, { mentioned: true }), ...rows(5, { mentioned: false })]);
    expect(s).toEqual({ found: 3, answered: 8, failed: 0, asked: 8, sov: 38 });
    expect(failedAnswersNote(s)).toBe('');
  });

  it('all failed: no score, never 0%', () => {
    const s = scoreAnswers(rows(7, { mentioned: false, error: true }));
    expect(s.sov).toBeNull();
    expect(s.answered).toBe(0);
    expect(s.failed).toBe(7);
    expect(formatScore(s)).toBe('No answers in this scan');
    expect(failedAnswersNote(s)).toBe('7 answers failed and are not counted');
  });

  it('empty input: nothing asked, no score', () => {
    expect(scoreAnswers([])).toEqual({ found: 0, answered: 0, failed: 0, asked: 0, sov: null });
    expect(scoreAnswers(null)).toEqual({ found: 0, answered: 0, failed: 0, asked: 0, sov: null });
  });

  it('a failed row flagged mentioned is not a hit and not in the total', () => {
    expect(scoreAnswers([
      { mentioned: true, error: false },
      { mentioned: true, error: true },
    ])).toMatchObject({ found: 1, answered: 1, failed: 1, sov: 100 });
  });

  it('skipped rows (circuit breaker) and rows with only an errorMessage count as failed', () => {
    expect(isFailedAnswer({ error: true, errorMessage: 'Skipped - Grok had 5 consecutive failures' })).toBe(true);
    expect(isFailedAnswer({ errorMessage: 'timeout' })).toBe(true);
    expect(isFailedAnswer({ mentioned: false })).toBe(false);
    expect(isFailedAnswer({ errorMessage: '' })).toBe(false);
  });

  it('singular note', () => {
    expect(failedAnswersNote({ failed: 1 })).toBe('1 answer failed and is not counted');
  });
});

describe('scoreFromCounts', () => {
  it('takes failed out of the total', () => {
    expect(scoreFromCounts(46, 140, 40)).toMatchObject({ answered: 100, sov: 46 });
    expect(scoreFromCounts(46, 140)).toMatchObject({ answered: 140, sov: 33 });
    expect(scoreFromCounts(0, 10, 10).sov).toBeNull();
  });
});

describe('computeSovFromResults', () => {
  it('returns 0 for null/undefined/empty input', () => {
    expect(computeSovFromResults(null)).toBe(0);
    expect(computeSovFromResults(undefined)).toBe(0);
    expect(computeSovFromResults([])).toBe(0);
  });

  it('returns 0 (stored value only) when every result errored', () => {
    expect(computeSovFromResults(rows(2, { error: true, mentioned: false }))).toBe(0);
  });

  it('leaves failed answers out of the total: round(named / answered * 100)', () => {
    // 10 named of 17 answered (1 failed) → 58.8 → 59
    const results = Array.from({ length: 18 }, (_, i) => ({ mentioned: i < 10, error: i === 17 }));
    expect(computeSovFromResults(results)).toBe(59);
  });

  it('Platinum case → 46', () => {
    expect(computeSovFromResults(platinum())).toBe(46);
  });
});

describe('scoreRun (past scans, from stored rows)', () => {
  it('scores from the answers when kept', () => {
    expect(scoreRun({ sov: 33, allResults: platinum() })).toMatchObject({ sov: 46, failed: 40, answered: 100 });
  });

  it('falls back to totalM / totalQ minus errorCount', () => {
    expect(scoreRun({ sov: 33, totalQ: 140, totalM: 46, errorCount: 40 } as never)).toMatchObject({ sov: 46, failed: 40 });
  });

  it('falls back to totalM / totalQ minus the per-engine errors', () => {
    const run = {
      sov: 33, totalQ: 140, totalM: 46,
      platforms: {
        ChatGPT: { queries: 20, mentions: 20, errors: 0 },
        Perplexity: { queries: 20, mentions: 0, errors: 20 },
        Grok: { queries: 20, mentions: 0, errors: 20 },
      },
    };
    expect(scoreRun(run as never)).toMatchObject({ sov: 46, failed: 40 });
  });

  it('uses the stored sov when nothing else is stored', () => {
    expect(scoreRun({ sov: 73 })).toMatchObject({ sov: 73, asked: 0 });
  });

  it('all failed past scan: no score', () => {
    expect(scoreRun({ sov: 0, allResults: rows(5, { error: true }) }).sov).toBeNull();
  });
});

describe('scoreEngine (per-engine, same rule)', () => {
  it('from the answers', () => {
    const run = { allResults: platinum() };
    expect(scoreEngine(run, 'ChatGPT')).toMatchObject({ sov: 100, answered: 46 });
    expect(scoreEngine(run, 'Claude')).toMatchObject({ sov: 0, answered: 54 });
    expect(scoreEngine(run, 'Perplexity')).toMatchObject({ sov: null, failed: 20, answered: 0 });
  });

  it('from the platform map', () => {
    const run = { platforms: { ChatGPT: { queries: 20, mentions: 2, errors: 1, sov: 10 } } };
    expect(scoreEngine(run as never, 'ChatGPT')).toMatchObject({ sov: 11, answered: 19, failed: 1 });
  });
});

describe('computeOverviewSov', () => {
  it('returns 0 for null, undefined and an empty object', () => {
    expect(computeOverviewSov(null)).toBe(0);
    expect(computeOverviewSov(undefined)).toBe(0);
    expect(computeOverviewSov({})).toBe(0);
  });

  it('returns the stored sov when the run has no answers and no counts', () => {
    expect(computeOverviewSov({ sov: 73 })).toBe(73);
    expect(computeOverviewSov({ sov: 0, allResults: [] })).toBe(0);
    expect(computeOverviewSov({ sov: 0, allResults: null })).toBe(0);
  });

  it('rebuilds a stored all-answers value from the answers', () => {
    const allResults = Array.from({ length: 18 }, (_, i) => ({ mentioned: i < 15, error: i === 17 }));
    // Stored 83 (15/18); the shared rule is 15/17 = 88.
    expect(computeOverviewSov({ sov: 83, allResults })).toBe(88);
    expect(computeOverviewSov({ sov: 0, allResults })).toBe(88);
  });

  it('legitimately-zero run still renders 0%', () => {
    expect(computeOverviewSov({ sov: 0, allResults: rows(18, { mentioned: false, error: false }) })).toBe(0);
  });

  it('reaper entry with sov 0 renders the truthful 83%', () => {
    const allResults = [...rows(15, { mentioned: true, error: false }), ...rows(3, { mentioned: false, error: false })];
    expect(computeOverviewSov({ sov: 0, totalQ: 18, totalM: 15, allResults } as never)).toBe(83);
  });
});

describe('normalizeRunScores (read time only)', () => {
  it('rewrites run and per-engine scores saved under the all-answers formula', () => {
    const run = {
      sov: 33, totalQ: 140, totalM: 46, errorCount: 40,
      platforms: {
        Perplexity: { queries: 20, mentions: 0, errors: 20, sov: 0 },
        ChatGPT: { queries: 20, mentions: 2, errors: 1, sov: 10 },
      },
    } as Record<string, any>;
    normalizeRunScores(run);
    expect(run.sov).toBe(46);
    expect(run.answeredQ).toBe(100);
    expect(run.failedQ).toBe(40);
    expect(run.platforms.ChatGPT.sov).toBe(11);
    expect(run.platforms.Perplexity.noAnswers).toBe(true);
  });

  it('prefers the answers over stored counts when both exist', () => {
    const run = {
      sov: 50, totalQ: 2, totalM: 1,
      allResults: [
        { platform: 'Grok', mentioned: true, error: false },
        { platform: 'Grok', mentioned: false, error: true },
      ],
      platforms: { Grok: { queries: 2, mentions: 1, errors: 1, sov: 50 } },
    };
    normalizeRunScores(run);
    expect(run.sov).toBe(100);
    expect(run.platforms.Grok.sov).toBe(100);
  });

  it('all-failed scan is marked noAnswers', () => {
    const run = { sov: 0, allResults: rows(4, { platform: 'Grok', error: true }) } as Record<string, any>;
    normalizeRunScores(run);
    expect(run.noAnswers).toBe(true);
  });

  it('sovFromCounts guards a zero total', () => {
    expect(sovFromCounts(5, 0)).toBe(0);
  });
});

describe('normalizeBrandRunScores (history)', () => {
  it('rebuilds each day of sovHistory from that day\'s last scan, without changing stored input shape', () => {
    const brand = {
      runs: [
        { date: '2026-12-01T10:00:00Z', sov: 33, allResults: platinum() },
        { date: '2026-12-02T10:00:00Z', sov: 0, allResults: rows(5, { platform: 'Grok', error: true }) },
      ],
      sovHistory: [
        { date: '2026-12-01', overall: 33, platforms: { ChatGPT: 100, Perplexity: 0 } },
        { date: '2026-12-02', overall: 0, platforms: { Grok: 0 } },
      ],
    } as Record<string, any>;
    normalizeBrandRunScores(brand);
    expect(brand.sovHistory[0].overall).toBe(46);
    expect(brand.sovHistory[0].platforms).toEqual({ ChatGPT: 100 });
    expect(brand.sovHistory[1].noAnswers).toBe(true);
    expect(brand.sovHistory[1].platforms).toEqual({});
  });
});
