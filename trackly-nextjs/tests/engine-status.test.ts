import { describe, it, expect } from 'vitest';
import {
  summarizeEngines, pickFailureMessage, classifyFailure, applyEngineAccess, trackedEngines,
  bestEngine, weakestEngine, engineStateLabel, canonicalEngine,
} from '@/lib/engine-status';
import { findEngineOutages } from '@/lib/engine-outage';

// Shaped like Platinum HVAC LLC's scan on 22 Dec 2026: 20 questions x 7
// engines, Perplexity and Grok failing every answer because their provider
// accounts ran out of credits.
const QUESTIONS = Array.from({ length: 20 }, (_, i) => `question ${i + 1}`);
const PPLX_401 = "Perplexity account can't serve requests (HTTP 401): You exceeded your current quota, add credits at https://console.perplexity.ai/project/billing.. Top up credits or replace the API key.";
const GROK_403 = "Grok account can't serve requests (HTTP 403): Your team has either used all available credits or reached its monthly spending limit.. Top up credits or replace the API key.";
const named: Record<string, number> = { 'Google AI Overview': 19, 'Google AI Mode': 16, Gemini: 6, Claude: 3, ChatGPT: 2 };

function scan(): { allResults: Record<string, unknown>[] } {
  const allResults: Record<string, unknown>[] = [];
  for (const [engine, hits] of Object.entries(named)) {
    QUESTIONS.forEach((q, i) => allResults.push({ query: q, platform: engine, mentioned: i < hits, sentiment: i < hits ? 'positive' : 'neutral' }));
  }
  for (const [engine, msg] of [['Perplexity', PPLX_401], ['Grok', GROK_403]] as const) {
    QUESTIONS.forEach((q, i) => allResults.push({
      query: q, platform: engine, mentioned: false, sentiment: 'neutral', error: true,
      // After 5 real failures the scanner skips the engine with a stamp that says nothing.
      errorMessage: i < 5 ? msg : `Skipped - ${engine} had 5 consecutive failures`,
    }));
  }
  return { allResults };
}

describe('summarizeEngines', () => {
  const engines = summarizeEngines(scan(), scan(), [scan(), scan()]);

  it('lists every engine in the score, Google AI Overview and AI Mode included', () => {
    expect(engines.map(e => e.name)).toEqual(['Google AI Overview', 'Google AI Mode', 'Gemini', 'Claude', 'ChatGPT', 'Perplexity', 'Grok']);
    expect(engines.reduce((s, e) => s + e.total, 0)).toBe(140);
    expect(engines.reduce((s, e) => s + e.mentions, 0)).toBe(46);
  });

  it('scores each engine out of all its answers', () => {
    expect(engines[0]).toMatchObject({ name: 'Google AI Overview', sov: 95, state: 'ok', hasPrev: true, delta: 0 });
    expect(engines.find(e => e.name === 'ChatGPT')?.sov).toBe(10);
  });

  it('marks engines with zero answers as no-answers with the real provider reason', () => {
    const pplx = engines.find(e => e.name === 'Perplexity')!;
    expect(pplx.state).toBe('no-answers');
    expect(pplx.failed).toBe(20);
    expect(pplx.failure?.kind).toBe('credits');
    expect(pplx.failure?.detail).toContain('exceeded your current quota');
    expect(pplx.failure?.text).not.toMatch(/0%|weak/i);
    expect(engines.find(e => e.name === 'Grok')?.failure?.kind).toBe('credits');
    expect(engineStateLabel('no-answers')).toBe('No answers in last scan');
  });

  it('never calls a no-answer engine the best or the weakest', () => {
    expect(bestEngine(engines)?.name).toBe('Google AI Overview');
    expect(weakestEngine(engines)?.name).toBe('ChatGPT');
    const onlyFailing = engines.filter(e => e.state !== 'ok' || e.name === 'Gemini');
    expect(weakestEngine(onlyFailing)).toBeNull();
    expect(bestEngine(onlyFailing)).toBeNull();
  });

  it('reads older runs that only stored a platform map', () => {
    const old = { platforms: { ChatGPT: { sov: 40, total: 10, errors: 0 }, 'Google AI Mode': { sov: 70, total: 10, errors: 0 } } };
    const list = summarizeEngines(old, null, [old]);
    expect(list.map(e => [e.name, e.sov])).toEqual([['Google AI Mode', 70], ['ChatGPT', 40]]);
  });
});

describe('failure reasons', () => {
  it('prefers the provider error over the "Skipped" stamp', () => {
    expect(pickFailureMessage(['Skipped - Grok had 5 consecutive failures', 'Skipped - Grok had 5 consecutive failures', GROK_403])).toBe(GROK_403);
    expect(pickFailureMessage(['Skipped - Grok had 5 consecutive failures'])).toContain('Skipped');
    expect(pickFailureMessage([])).toBe('');
  });
  it('classifies the common provider errors', () => {
    expect(classifyFailure('X', 'Invalid API key provided (401)').kind).toBe('auth');
    expect(classifyFailure('X', 'Rate limited (429) - retries exhausted').kind).toBe('rate-limit');
    expect(classifyFailure('X', 'platform timeout').kind).toBe('timeout');
    expect(classifyFailure('X', 'HTTP 503 Service Unavailable').kind).toBe('outage');
    expect(classifyFailure('X', '').kind).toBe('unknown');
  });
  it('the outage notification names the provider error, not the skip stamp', () => {
    const outages = findEngineOutages(scan().allResults as never);
    expect(outages.map(o => o.platform).sort()).toEqual(['Grok', 'Perplexity']);
    expect(outages.find(o => o.platform === 'Perplexity')?.reason).toContain('exceeded your current quota');
  });
});

describe('plan and selection', () => {
  it('an engine dropped from the plan says so instead of "no answers"', () => {
    const list = summarizeEngines(scan(), null);
    const starter = applyEngineAccess(list, trackedEngines(['ChatGPT', 'Claude'], 'starter'));
    expect(starter.find(e => e.name === 'Perplexity')?.state).toBe('not-in-plan');
    const owner = applyEngineAccess(list, trackedEngines(['ChatGPT', 'Claude', 'Gemini', 'Grok'], 'owner'));
    expect(owner.find(e => e.name === 'Perplexity')?.state).toBe('not-tracked');
    expect(owner.find(e => e.name === 'Grok')?.state).toBe('no-answers');
    expect(engineStateLabel('not-in-plan')).toBe('Not in your plan');
    expect(engineStateLabel('not-tracked')).toBe('Not tracked');
  });
  it('a brand with no saved selection tracks the plan default (all seven on owner)', () => {
    expect([...trackedEngines([], 'owner').tracked]).toHaveLength(7);
  });
  it('maps stored platform labels to engines', () => {
    expect(canonicalEngine('google ai overview')).toBe('Google AI Overview');
    expect(canonicalEngine('Google AI Mode')).toBe('Google AI Mode');
    expect(canonicalEngine('perplexity')).toBe('Perplexity');
    expect(canonicalEngine('nonsense')).toBeNull();
  });
});
