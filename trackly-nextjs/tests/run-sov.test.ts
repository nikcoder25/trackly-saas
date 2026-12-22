/**
 * Tests for src/lib/run-sov.ts - the share-of-voice formula.
 *
 * Contract:
 *   computeSovFromResults(results) = round(named / every answer * 100).
 *   Failed answers count as "not named"; they are never dropped from the
 *   total. Dropping them inflated the score whenever an engine failed:
 *   a 20-question, 7-engine scan with Perplexity and Grok down showed
 *   43 of 100 (43%) instead of 43 of 140 (31%).
 *
 *   computeOverviewSov(run) rebuilds the score from the run's answers,
 *   else from its stored totalM / totalQ, else returns the stored sov,
 *   so runs saved under the old formula render the corrected number.
 */
import { describe, it, expect } from 'vitest';
import { computeOverviewSov, computeSovFromResults, normalizeRunScores, sovFromCounts } from '@/lib/run-sov';

describe('computeSovFromResults', () => {
  it('returns 0 for null/undefined/empty input', () => {
    expect(computeSovFromResults(null)).toBe(0);
    expect(computeSovFromResults(undefined)).toBe(0);
    expect(computeSovFromResults([])).toBe(0);
  });

  it('returns 0 when every result errored', () => {
    expect(computeSovFromResults([
      { error: true, mentioned: false },
      { error: true, mentioned: false },
    ])).toBe(0);
  });

  it('counts failed answers in the total: round(named / all * 100)', () => {
    // 10 named of 18 answers (1 failed) → 55.6 → 56
    const results = Array.from({ length: 18 }, (_, i) => ({
      mentioned: i < 10,
      error: i === 17,
    }));
    expect(computeSovFromResults(results)).toBe(56);
  });

  it('Platinum case: 43 named, 140 answers, 40 failed → 31%, not 43%', () => {
    const results = [
      ...Array.from({ length: 43 }, () => ({ mentioned: true, error: false })),
      ...Array.from({ length: 57 }, () => ({ mentioned: false, error: false })),
      ...Array.from({ length: 40 }, () => ({ mentioned: false, error: true })),
    ];
    expect(computeSovFromResults(results)).toBe(31);
  });

  it('a failed row flagged mentioned is still not a hit', () => {
    expect(computeSovFromResults([
      { mentioned: true, error: false },
      { mentioned: true, error: true },
    ])).toBe(50);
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

  it('rebuilds an old inflated stored value from the answers', () => {
    const allResults = Array.from({ length: 18 }, (_, i) => ({
      mentioned: i < 15,
      error: i === 17,
    }));
    // Old formula stored 88 (15/17); all-answers is 15/18 = 83.
    expect(computeOverviewSov({ sov: 88, allResults })).toBe(83);
    expect(computeOverviewSov({ sov: 0, allResults })).toBe(83);
  });

  it('rebuilds from totalM / totalQ when the answers were trimmed', () => {
    expect(computeOverviewSov({ sov: 43, totalQ: 140, totalM: 43 } as never)).toBe(31);
  });

  it('legitimately-zero run still renders 0%', () => {
    const allResults = Array.from({ length: 18 }, () => ({ mentioned: false, error: false }));
    expect(computeOverviewSov({ sov: 0, allResults })).toBe(0);
  });

  it('reaper entry with sov 0 renders the truthful 83%', () => {
    const allResults = [
      ...Array.from({ length: 15 }, () => ({ mentioned: true, error: false })),
      ...Array.from({ length: 3 }, () => ({ mentioned: false, error: false })),
    ];
    expect(computeOverviewSov({ sov: 0, totalQ: 18, totalM: 15, allResults } as never)).toBe(83);
  });
});

describe('normalizeRunScores', () => {
  it('rewrites run and per-engine scores saved under the old formula', () => {
    const run = {
      sov: 43, totalQ: 140, totalM: 43,
      platforms: {
        Perplexity: { queries: 20, mentions: 0, errors: 20, sov: 0 },
        ChatGPT: { queries: 20, mentions: 2, errors: 1, sov: 11 },
      },
    };
    normalizeRunScores(run);
    expect(run.sov).toBe(31);
    expect(run.platforms.ChatGPT.sov).toBe(10);
    expect(run.platforms.Perplexity.sov).toBe(0);
  });

  it('prefers the answers over stored counts when both exist', () => {
    const run = {
      sov: 100, totalQ: 2, totalM: 2,
      allResults: [
        { platform: 'Grok', mentioned: true, error: false },
        { platform: 'Grok', mentioned: false, error: true },
      ],
      platforms: { Grok: { queries: 2, mentions: 1, errors: 1, sov: 100 } },
    };
    normalizeRunScores(run);
    expect(run.sov).toBe(50);
    expect(run.platforms.Grok.sov).toBe(50);
  });

  it('sovFromCounts guards a zero total', () => {
    expect(sovFromCounts(5, 0)).toBe(0);
  });
});
