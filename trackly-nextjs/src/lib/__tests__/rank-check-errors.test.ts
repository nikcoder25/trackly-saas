import { describe, it, expect } from 'vitest';
import { PUBLIC_CHECK_ERROR, publicCheckError, isOutOfCredits, errorProvider, failureReasons } from '../rank-tracking/errors';

describe('rank check errors', () => {
  it('never shows a customer the raw provider error', () => {
    const raw = 'serper: HTTP 400 (Not enough credits)';
    const shown = publicCheckError(raw);
    expect(shown).toBe(PUBLIC_CHECK_ERROR);
    expect(shown).not.toMatch(/serper|litescrape|dataforseo|credits|HTTP/i);
    expect(publicCheckError('dataforseo task 40501: Invalid Field')).toBe(PUBLIC_CHECK_ERROR);
  });

  it('shows nothing when the check did not fail', () => {
    expect(publicCheckError(null)).toBeNull();
    expect(publicCheckError('')).toBeNull();
    expect(publicCheckError(undefined)).toBeNull();
  });

  it('spots a provider that ran out of money', () => {
    expect(isOutOfCredits('serper: HTTP 400 (Not enough credits)')).toBe(true);
    expect(isOutOfCredits('DataForSEO out of balance (HTTP 402)')).toBe(true);
    expect(isOutOfCredits('litescrape: HTTP 402')).toBe(true);
    expect(isOutOfCredits('litescrape: HTTP 503')).toBe(false);
    expect(isOutOfCredits('serper: empty results')).toBe(false);
    expect(isOutOfCredits(null)).toBe(false);
  });

  it('names the provider of a raw error', () => {
    expect(errorProvider('serper: HTTP 400 (Not enough credits)')).toBe('serper');
    expect(errorProvider('DataForSEO out of balance (HTTP 402)')).toBe('dataforseo');
    expect(errorProvider('no synchronous SERP provider configured')).toBeNull();
  });

  it('labels the failure counts for the admin page', () => {
    const out = failureReasons([
      { reason: 'serper: HTTP 400 (Not enough credits)', keywords: 317 },
      { reason: 'litescrape: HTTP 503', keywords: 2 },
      { reason: null, keywords: 9 },
    ]);
    expect(out).toEqual([
      { reason: 'serper: HTTP 400 (Not enough credits)', keywords: 317, provider: 'serper', outOfCredits: true },
      { reason: 'litescrape: HTTP 503', keywords: 2, provider: 'litescrape', outOfCredits: false },
    ]);
  });
});
