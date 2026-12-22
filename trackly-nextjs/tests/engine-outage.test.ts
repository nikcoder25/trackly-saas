import { describe, it, expect } from 'vitest';
import { findEngineOutages } from '@/lib/engine-outage';
import { isBillingFailure, isTransientError } from '@/lib/ai-platforms';

describe('isBillingFailure', () => {
  it('catches xAI credit exhaustion sent as HTTP 429', () => {
    expect(isBillingFailure(429, '{"code":"Some resource has been exhausted","error":"Your team has either used all available credits or reached its monthly spending limit."}')).toBe(true);
  });
  it('catches insufficient_quota and HTTP 402', () => {
    expect(isBillingFailure(429, '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}')).toBe(true);
    expect(isBillingFailure(402, '')).toBe(true);
  });
  it('catches a revoked or invalid key', () => {
    expect(isBillingFailure(401, '{"error":{"message":"Invalid API key provided"}}')).toBe(true);
  });
  it('leaves ordinary rate limits retryable', () => {
    expect(isBillingFailure(429, '{"error":{"message":"Rate limit reached for requests. Please try again in 1.2s."}}')).toBe(false);
    // Gemini per-minute quota mentions billing but clears in seconds.
    expect(isBillingFailure(429, '{"error":{"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota, please check your plan and billing details."}}')).toBe(false);
  });
  it('a billing error is never transient, even with 429 in the text', () => {
    const e = Object.assign(new Error('Grok account can\'t serve requests (HTTP 429): credits'), { isBilling: true });
    expect(isTransientError(e)).toBe(false);
  });
});

describe('findEngineOutages', () => {
  it('flags only engines where every answer failed, with the commonest reason', () => {
    const rows = [
      ...Array.from({ length: 3 }, () => ({ platform: 'Grok', error: true, errorMessage: 'no credits' })),
      { platform: 'Grok', error: true, errorMessage: 'timeout' },
      { platform: 'ChatGPT', error: true, errorMessage: 'timeout' },
      { platform: 'ChatGPT', error: false },
    ];
    expect(findEngineOutages(rows)).toEqual([{ platform: 'Grok', failed: 4, reason: 'no credits' }]);
  });
  it('returns nothing for a healthy scan', () => {
    expect(findEngineOutages([{ platform: 'Claude', error: false }])).toEqual([]);
  });
});
