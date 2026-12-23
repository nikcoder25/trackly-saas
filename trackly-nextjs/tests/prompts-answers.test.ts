import { describe, it, expect } from 'vitest';
import {
  paLegacyRedirect, periodDelta, answerState, ANSWER_STATE_LABEL, formatShortDate, failedByEngine, hasPositions,
  toneCounts, cleanPrompts, quoteFor, highlightParts, nameList, PA_TABS,
} from '@/lib/prompts-answers';
import { engineId } from '@/components/dashboard/v3/pa/EngineIcon';
import { scoreAnswers } from '@/lib/run-sov';

describe('old URLs redirect to the new tabs (v3 only)', () => {
  it('Query Tracker goes to Prompts and Results to Answers, keeping ?brand=', () => {
    expect(paLegacyRedirect('/dashboard/query-tracker', '?brand=b_1', undefined)).toBe('/dashboard/prompts?brand=b_1');
    expect(paLegacyRedirect('/dashboard/results', '?brand=b_1&x=2', 'v3')).toBe('/dashboard/mentions?brand=b_1&x=2');
    expect(paLegacyRedirect('/dashboard/results/', '', undefined)).toBe('/dashboard/mentions');
  });
  it('kept tabs do not redirect', () => {
    for (const t of PA_TABS) expect(paLegacyRedirect(t.href, '?brand=b', undefined)).toBeNull();
    expect(paLegacyRedirect('/dashboard/prompt-details', '', undefined)).toBeNull();
    expect(paLegacyRedirect('/dashboard/query-performance', '?brand=b', undefined)).toBe('/dashboard/prompts?brand=b');
  });
  it('classic keeps every old page', () => {
    expect(paLegacyRedirect('/dashboard/results', '', 'classic')).toBeNull();
    expect(paLegacyRedirect('/dashboard/query-tracker', '?ui=classic&brand=b', undefined)).toBeNull();
    // ?ui=v3 wins over a classic cookie
    expect(paLegacyRedirect('/dashboard/query-tracker', '?ui=v3&brand=b', 'classic')).toBe('/dashboard/prompts?ui=v3&brand=b');
  });
});

describe('win rate change against the previous window', () => {
  it('is the real difference in points', () => {
    expect(periodDelta({ named: 6, answered: 20 }, { named: 3, answered: 20 })).toBe(15);
    expect(periodDelta({ named: 2, answered: 20 }, { named: 5, answered: 20 })).toBe(-15);
    expect(periodDelta({ named: 5, answered: 20 }, { named: 10, answered: 40 })).toBe(0);
  });
  it('is hidden (null) when either window has no answers, never a fake 0%', () => {
    expect(periodDelta({ named: 5, answered: 20 }, { named: 0, answered: 0 })).toBeNull();
    expect(periodDelta({ named: 0, answered: 0 }, { named: 5, answered: 20 })).toBeNull();
    expect(periodDelta({ named: 5, answered: 20 }, null)).toBeNull();
  });
});

describe('failed answers', () => {
  it('show as Failed, never as Not named', () => {
    expect(answerState({ mentioned: false, error: true })).toBe('failed');
    expect(answerState({ mentioned: false, errorMessage: 'rate limited' })).toBe('failed');
    expect(answerState({ mentioned: false, status: 'failed' })).toBe('failed');
    expect(answerState({ mentioned: false, errorMessage: '  ' })).toBe('not_named');
    expect(ANSWER_STATE_LABEL[answerState({ error: true })]).toBe('Failed');
  });
  it('agree with the shared score: failed are left out of answered', () => {
    const rows = [
      { mentioned: true }, { mentioned: false }, { mentioned: false, error: true }, { mentioned: false, errorMessage: 'x' },
    ];
    const s = scoreAnswers(rows);
    expect(s.failed).toBe(rows.filter(r => answerState(r) === 'failed').length);
    expect(s.answered).toBe(rows.filter(r => answerState(r) !== 'failed').length);
  });
  it('are grouped per engine for the amber card', () => {
    expect(failedByEngine([
      { platform: 'Grok', error: true }, { platform: 'Perplexity', error: true }, { platform: 'Perplexity', error: true }, { platform: 'ChatGPT', mentioned: true },
    ])).toEqual([['Perplexity', 2], ['Grok', 1]]);
  });
  it('have no tone', () => {
    expect(toneCounts([{ error: true, sentiment: 'positive' } as never, { mentioned: true, sentiment: 'positive' }, { mentioned: true }]))
      .toEqual({ positive: 1, neutral: 1, negative: 0 });
  });
});

describe('dates and columns', () => {
  it('formats as "Dec 22, 3:44 PM", never ISO', () => {
    expect(formatShortDate('2026-12-22T15:44:00Z', 'UTC')).toBe('Dec 22, 3:44 PM');
    expect(formatShortDate('2026-01-05T00:07:00Z', 'UTC')).toBe('Jan 5, 12:07 AM');
    expect(formatShortDate('not a date')).toBe('');
    expect(formatShortDate(null)).toBe('');
    expect(formatShortDate('2026-12-22T15:44:00Z')).not.toMatch(/T\d|Z$|\d{4}-/);
  });
  it('drops the Position column when no row has one', () => {
    expect(hasPositions([{ position: null }, {}])).toBe(false);
    expect(hasPositions([{ position: 0 }])).toBe(false);
    expect(hasPositions([{ position: 2 }])).toBe(true);
  });
});

describe('engines', () => {
  it('maps all 7 engines to a real icon id, Google ones included', () => {
    expect(['ChatGPT', 'Claude', 'Gemini', 'Perplexity', 'Grok', 'Google AI Overview', 'Google AI Mode'].map(engineId))
      .toEqual(['chatgpt', 'claude', 'gemini', 'perplexity', 'grok', 'aio', 'aimode']);
  });
});

describe('prompts and quotes', () => {
  it('cleans typed prompts and skips ones already tracked', () => {
    expect(cleanPrompts(['  Best  HVAC near me ', 'ab', 'best hvac near me', 'furnace repair'], ['Furnace Repair']))
      .toEqual({ add: ['Best HVAC near me'], skipped: ['ab', 'best hvac near me', 'furnace repair'] });
  });
  it('quotes the sentence that names the client and highlights the name', () => {
    const names = nameList('Platinum HVAC LLC', ['Platinum HVAC']);
    const q = quoteFor('Many firms serve Billings. **Platinum HVAC** is known for fast furnace repair. Call around.', names);
    expect(q).toContain('Platinum HVAC is known for fast furnace repair.');
    expect(q).not.toContain('**');
    expect(highlightParts(q!, names).some(p => p.hit && p.t === 'Platinum HVAC')).toBe(true);
    expect(quoteFor('No brand here.', names)).toBeNull();
  });
});
