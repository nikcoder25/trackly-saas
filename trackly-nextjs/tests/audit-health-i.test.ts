/**
 * PR I: the Site audit line of the Audit health card, one wording for "no
 * result", and our own stop text never shown as the provider's words.
 * Pure functions: no audit, no scan, no database.
 */
import { describe, it, expect } from 'vitest';
import { siteHealthLine, shortReason, NOT_RUN, type SiteHealthData } from '@/components/dashboard/v3/audits/site-health';
import { classifyFailure } from '@/lib/engine-status';
import { isOwnNote, breakerMessage } from '@/lib/engine-failure';

const day = (iso: string) => `Dec ${Number(iso.slice(8, 10))}`;
const row = (o: Partial<SiteHealthData['latest'] & object> = {}) => ({ id: 'a1', status: 'done', score: 80, pagesDone: 110, createdAt: '2026-12-24T05:00:00Z', finishedAt: '2026-12-24T05:09:00Z', ...o });
const data = (o: Partial<SiteHealthData>): SiteHealthData => ({ brandId: 'b', active: null, latest: null, lastFailed: null, ...o });

describe('I1: Site audit line of the Audit health card', () => {
  it('score: 80 of 100, the date and the pages read', () => {
    expect(siteHealthLine(data({ latest: row() }), day)).toEqual({ state: 'score', value: 80, extra: '80 of 100', label: 'Dec 24 · 110 pages', link: 'What to fix' });
    expect(siteHealthLine(data({ latest: row({ pagesDone: 1 }) }), day).label).toBe('Dec 24 · 1 page');
  });
  it('running wins over an older score', () => {
    const l = siteHealthLine(data({ active: row({ status: 'running', score: null }), latest: row() }), day);
    expect([l.state, l.value, l.label]).toEqual(['running', null, 'Running now']);
  });
  it('failed: the short stored reason, and the older score when there is one', () => {
    const failed = row({ id: 'a2', status: 'failed', score: null, reason: 'The site did not answer in time', finishedAt: '2026-12-25T05:00:00Z' });
    const alone = siteHealthLine(data({ lastFailed: failed }), day);
    expect([alone.state, alone.value, alone.label]).toEqual(['failed', null, 'Failed on Dec 25: The site did not answer in time.']);
    const withOld = siteHealthLine(data({ lastFailed: failed, latest: row() }), day);
    expect([withOld.value, withOld.extra, withOld.label]).toEqual([80, '80 of 100', 'Failed on Dec 25: The site did not answer in time. The score is from Dec 24.']);
    expect(siteHealthLine(data({ lastFailed: { ...failed, reason: null } }), day).label).toBe('Failed on Dec 25: The audit stopped.');
  });
  it('a long reason is cut to one short line at a word', () => {
    const long = 'The site blocked our reader on every page we asked for, so no page could be read and nothing could be scored for this website at all today';
    const s = shortReason(long);
    expect(s.length).toBeLessThanOrEqual(113);
    expect(s.endsWith('...')).toBe(true);
    expect(long.startsWith(s.slice(0, -3))).toBe(true);
    expect(shortReason('Short.')).toBe('Short.');
  });
  it('I2: not run yet, in the one shared wording', () => {
    expect(NOT_RUN).toBe('Not run yet');
    expect(siteHealthLine(data({}), day)).toEqual({ state: 'none', value: null, label: 'Not run yet', link: 'Open Site audit' });
    expect(siteHealthLine(null, day).label).toBe(NOT_RUN);
    // A stored audit with no score (nothing could be read) is not a score.
    expect(siteHealthLine(data({ latest: row({ score: null }) }), day).state).toBe('none');
  });
});

describe('I4: our own stop text is "Our note", the provider words are "Provider said"', () => {
  it('our scanner text is marked as ours', () => {
    for (const m of [
      'Circuit breaker open for API key - too many auth failures',
      'Skipped - Grok had 5 consecutive failures',
      'Google AI Overview timed out after 180004ms',
      'platform timeout',
      'Rate limited (429) - retries exhausted',
      'Google AI is temporarily unavailable for this question. It will be retried on the next scan.',
      'Perplexity: platform rate-limit circuit open (cooling 40s)',
    ]) {
      expect([m, isOwnNote(m)]).toEqual([m, true]);
      expect([m, classifyFailure('X', m).ours]).toEqual([m, true]);
    }
  });
  it('the provider words are not', () => {
    for (const m of [
      "Perplexity account can't serve requests (HTTP 401): You exceeded your current quota.. Top up credits or replace the API key.",
      'Incorrect API key provided',
      'The model `sonar-old` does not exist',
      breakerMessage('Incorrect API key provided (HTTP 401)'),
    ]) {
      expect([m, isOwnNote(m)]).toEqual([m, false]);
    }
    expect(classifyFailure('Grok', 'Incorrect API key provided').ours).toBeUndefined();
    expect(classifyFailure('Grok', '').ours).toBeUndefined();
  });
});
