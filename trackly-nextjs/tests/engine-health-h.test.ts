/**
 * Engine health, shaped like C Brooks Paving's scan on 24 Dec 2026 (the
 * real stored rows): Google AI Overview answered 9 of 20 (9 timed out at
 * 180 s, 2 skipped), Google AI Mode 16 of 20 (4 timed out), Perplexity and
 * Grok 0 of 20 with only "Circuit breaker open" and "Skipped" stored.
 * Pure functions only: no scan, no provider call, no database.
 */
import { describe, it, expect } from 'vitest';
import {
  summarizeEngines, classifyFailure, notShownNote, sortEngines, PARTIAL_FAILURE_SHARE,
} from '@/lib/engine-status';
import { pickFailureMessage, breakerMessage, isBreakerMessage } from '@/lib/engine-failure';
import { scoreAnswers } from '@/lib/run-sov';
import { recordApiKeyFailure, apiKeyFailureReason, circuitBreakerCheck, resetApiKeyFailures } from '@/lib/ai-platforms';

const Q = Array.from({ length: 20 }, (_, i) => `question ${i + 1}`);
const BREAKER = 'Circuit breaker open for API key - too many auth failures';
const skip = (e: string) => `Skipped - ${e} had 5 consecutive failures`;
type Row = Record<string, unknown>;

function scan(opts: { aioNotShown?: number; breakerSaid?: string } = {}): { allResults: Row[] } {
  const rows: Row[] = [];
  for (const e of ['ChatGPT', 'Claude', 'Gemini']) Q.forEach((q, i) => rows.push({ query: q, platform: e, mentioned: e === 'Gemini' && i < 11 }));
  Q.forEach((q, i) => {
    if (i < 9) rows.push({ query: q, platform: 'Google AI Overview', mentioned: i < 3, noAnswer: i >= 9 - (opts.aioNotShown || 0) ? true : undefined });
    else rows.push({ query: q, platform: 'Google AI Overview', mentioned: false, error: true, errorMessage: i < 18 ? `Google AI Overview timed out after 18000${i % 7}ms` : skip('Google AI Overview') });
  });
  Q.forEach((q, i) => {
    if (i < 16) rows.push({ query: q, platform: 'Google AI Mode', mentioned: i < 5 });
    else rows.push({ query: q, platform: 'Google AI Mode', mentioned: false, error: true, errorMessage: 'Google AI Mode timed out after 180002ms' });
  });
  for (const e of ['Perplexity', 'Grok']) {
    Q.forEach((q, i) => rows.push({ query: q, platform: e, mentioned: false, error: true, errorMessage: i < 5 ? (opts.breakerSaid ? breakerMessage(opts.breakerSaid) : BREAKER) : skip(e) }));
  }
  return { allResults: rows };
}
const by = (list: ReturnType<typeof summarizeEngines>, name: string) => list.find(e => e.name === name)!;

describe('H1: Google timeouts are true failures, "no AI answer shown" is its own count', () => {
  const engines = summarizeEngines(scan(), null, [scan()]);

  it('the 11 Google AI Overview failures are timeouts and skips, and stay failed', () => {
    const aio = by(engines, 'Google AI Overview');
    expect([aio.total, aio.answered, aio.failed]).toEqual([20, 9, 11]);
    expect(aio.failure?.kind).toBe('timeout');
    expect(aio.failure?.text).toBe('Google AI Overview took too long to answer 11 of 20 questions in the scan.');
    expect(aio.failure?.detail).toMatch(/timed out after 18000\dms/);
    expect(aio.notShown).toBe(0);
    expect(notShownNote(aio)).toBe('');
  });

  it('an answer with no AI Overview is counted as answered, never as failed', () => {
    const list = summarizeEngines(scan({ aioNotShown: 2 }), null, []);
    const aio = by(list, 'Google AI Overview');
    expect([aio.answered, aio.failed, aio.notShown]).toEqual([9, 11, 2]);
    expect(notShownNote(aio)).toBe('No AI Overview shown for 2 of 20 questions');
    expect(notShownNote({ name: 'Google AI Mode', notShown: 1, total: 1 })).toBe('No Google AI Mode answer shown for 1 of 1 question');
  });

  it('the flag changes no score: share of voice is the same with and without it', () => {
    const plain = summarizeEngines(scan(), null, []);
    const flagged = summarizeEngines(scan({ aioNotShown: 2 }), null, []);
    expect(by(flagged, 'Google AI Overview').sov).toBe(by(plain, 'Google AI Overview').sov);
    expect(scoreAnswers(scan({ aioNotShown: 2 }).allResults as never)).toEqual(scoreAnswers(scan().allResults as never));
  });
});

describe('H2: an engine with more than a quarter of its calls failed is "Partly answering"', () => {
  const engines = summarizeEngines(scan(), null, []);

  it('11 of 20 failed is partial, 4 of 20 is not', () => {
    expect(PARTIAL_FAILURE_SHARE).toBe(0.25);
    const aio = by(engines, 'Google AI Overview');
    expect([aio.state, aio.partial]).toEqual(['ok', true]);
    const mode = by(engines, 'Google AI Mode');
    expect([mode.state, mode.partial, mode.failed, mode.failure]).toEqual(['ok', false, 4, null]);
    expect(by(engines, 'ChatGPT').partial).toBe(false);
  });

  it('exactly a quarter is still Working, one more is partial', () => {
    const mk = (failed: number) => ({ allResults: Q.map((q, i) => (i < failed
      ? { query: q, platform: 'Claude', error: true, errorMessage: 'HTTP 503 Service Unavailable' }
      : { query: q, platform: 'Claude', mentioned: false })) });
    expect(summarizeEngines(mk(5), null)[0].partial).toBe(false);
    const six = summarizeEngines(mk(6), null)[0];
    expect(six.partial).toBe(true);
    expect(six.failure?.text).toBe('Claude was down or overloaded during the scan, so 6 of 20 answers did not come back.');
  });

  it('a partial engine keeps its score and its place among the engines that answered', () => {
    const aio = by(engines, 'Google AI Overview');
    expect(aio.sov).toBe(33);
    const order = sortEngines(engines).map(e => e.name);
    expect(order.indexOf('Google AI Overview')).toBeLessThan(order.indexOf('Perplexity'));
  });
});

describe('H3: "See why" gives the stored cause for Perplexity and Grok', () => {
  it('a bare breaker stamp says the key or account was rejected, and what to do', () => {
    const p = by(summarizeEngines(scan(), null, [scan()]), 'Perplexity');
    expect(p.state).toBe('no-answers');
    expect(p.failure?.kind).toBe('stopped');
    expect(p.failure?.text).toContain('rejected the key or account used for your scans several times in a row');
    expect(p.failure?.text).toContain('every question');
    expect(p.failure?.detail).toBe(BREAKER);
    expect(p.failure?.fix).toContain('Check the Perplexity account balance first, then its API key');
  });

  it('the breaker stamp wins over "Skipped", the provider words win over both', () => {
    expect(pickFailureMessage([skip('Grok'), skip('Grok'), skip('Grok'), BREAKER])).toBe(BREAKER);
    expect(pickFailureMessage([BREAKER, BREAKER, 'Invalid API key provided (401)'])).toBe('Invalid API key provided (401)');
    expect(isBreakerMessage(BREAKER)).toBe(true);
    expect(isBreakerMessage('platform rate-limit circuit open')).toBe(false);
  });

  it('from the next scan the breaker stamp carries the provider words', () => {
    const said = "Grok account can't serve requests (HTTP 403): Your team has either used all available credits or reached its monthly spending limit.. Top up credits or replace the API key.";
    expect(breakerMessage(said)).toBe(`${BREAKER}. Provider said: ${said}`);
    expect(breakerMessage('')).toBe(BREAKER);
    const g = by(summarizeEngines(scan({ breakerSaid: said }), null, []), 'Grok');
    expect(g.failure?.kind).toBe('credits');
    expect(g.failure?.detail).toBe(said);
    expect(g.failure?.fix).toBe('Top up the Grok account or raise its spending limit. The next scan picks it up.');
  });

  it('an older scan that stored the provider words explains a bare breaker stamp', () => {
    const old = scan();
    const quota = "Perplexity account can't serve requests (HTTP 401): You exceeded your current quota, add credits.. Top up credits or replace the API key.";
    for (const r of old.allResults) if (r.platform === 'Perplexity' && r.errorMessage === BREAKER) r.errorMessage = quota;
    const last = scan();
    const p = by(summarizeEngines(last, old, [old, last]), 'Perplexity');
    expect(p.failure?.kind).toBe('credits');
    expect(p.failure?.detail).toBe(quota);
    // An old timeout is a different kind of stop: it must not explain a key rejection.
    const oldTimeout = scan();
    for (const r of oldTimeout.allResults) if (r.platform === 'Grok') r.errorMessage = 'Grok timed out after 180000ms';
    expect(by(summarizeEngines(last, oldTimeout, [oldTimeout, last]), 'Grok').failure?.kind).toBe('stopped');
  });

  it('names out of credit, bad key and retired model in plain words', () => {
    expect(classifyFailure('Grok', 'Your team has used all available credits').text).toContain('out of credits or hit its spending limit');
    expect(classifyFailure('Perplexity', 'Invalid API key provided (HTTP 401)').text).toBe('Perplexity rejected the API key used for your scans, so it refused every question. This is not your plan or your brand.');
    for (const m of ['The model `sonar-old` does not exist or you do not have access to it.', 'model_not_found', 'The model grok-2 has been deprecated', 'Invalid model: llama-3.1-sonar']) {
      const f = classifyFailure('Perplexity', m);
      expect([m, f.kind]).toEqual([m, 'model']);
      expect(f.text).toBe('Perplexity has retired or renamed the model used for your scans, so it refused every question. This is not your plan or your brand.');
    }
    for (const f of [classifyFailure('X', BREAKER), classifyFailure('X', 'model_not_found'), classifyFailure('X', 'quota'), classifyFailure('X', 'timeout', { failed: 3, total: 9 })]) {
      expect(`${f.text} ${f.fix}`).not.toMatch(/\u2014/);
    }
  });

  it('the key breaker remembers the provider words of the failure that opened it', () => {
    const key = 'test-key-engine-health-h';
    resetApiKeyFailures(key);
    expect(apiKeyFailureReason(key)).toBe('');
    for (let i = 0; i < 5; i++) recordApiKeyFailure(key, 'Incorrect API key provided (HTTP 401)');
    recordApiKeyFailure(key);
    expect(circuitBreakerCheck(key)).toBe(true);
    expect(apiKeyFailureReason(key)).toBe('Incorrect API key provided (HTTP 401)');
    expect(classifyFailure('Grok', pickFailureMessage([breakerMessage(apiKeyFailureReason(key))])).kind).toBe('auth');
    resetApiKeyFailures(key);
    expect(apiKeyFailureReason(key)).toBe('');
  });
});
