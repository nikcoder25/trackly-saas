import { describe, it, expect } from 'vitest';
import { serperGeo } from '../rank-tracking/providers/serper';

describe('serper geo targeting', () => {
  it('sends gl for a country-only location instead of a mismatched location', () => {
    expect(serperGeo('United Kingdom')).toEqual({ gl: 'gb' });
    expect(serperGeo('Germany')).toEqual({ gl: 'de' });
    expect(serperGeo('United States')).toEqual({ gl: 'us' });
  });

  it('matches gl to the country of a city location', () => {
    expect(serperGeo('Bristol,England,United Kingdom')).toEqual({ gl: 'gb', location: 'Bristol, England, United Kingdom' });
    expect(serperGeo('Austin,Texas,United States')).toEqual({ gl: 'us', location: 'Austin, Texas, United States' });
  });
});
