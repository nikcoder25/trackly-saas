/**
 * The one shared rank calculation (stats.ts), the "not checked since" state,
 * location name cleaning and the per-client scoping helpers.
 */
import { describe, expect, it } from 'vitest';
import { isStale, keywordChange, rankStats, staleAfterMs, type KeywordFacts } from '@/lib/rank-tracking/stats';
import { cleanLocationName } from '@/lib/rank-tracking/location-name';
import { brandForDomain, clientLoginInScope, filterSites, siteInScope, type BrandScope } from '@/lib/rank-tracking/brand-scope';
import { keywordTags } from '@/components/rank-tracking/v3/tags';

const NOW = new Date('2026-12-22T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86400_000).toISOString();
const kw = (rank: number | null, prev: number | null, checkedDaysAgo = 1, extra: Partial<KeywordFacts> = {}): KeywordFacts => ({
  rank, prev_rank: prev, has_prev: true, checked_at: daysAgo(checkedDaysAgo), frequency: 'weekly', depth: 30, ...extra,
});

describe('isStale', () => {
  it('a weekly keyword is stale after its period plus a day', () => {
    expect(staleAfterMs('weekly')).toBe(8 * 86400_000);
    expect(isStale({ checked_at: daysAgo(7.5), frequency: 'weekly' }, NOW)).toBe(false);
    expect(isStale({ checked_at: daysAgo(9), frequency: 'weekly' }, NOW)).toBe(true);
  });
  it('a daily keyword is stale after two days', () => {
    expect(isStale({ checked_at: daysAgo(1.5), frequency: 'daily' }, NOW)).toBe(false);
    expect(isStale({ checked_at: daysAgo(2.5), frequency: 'daily' }, NOW)).toBe(true);
  });
  it('a keyword never checked is not stale (it is waiting for its first check)', () => {
    expect(isStale({ checked_at: null, frequency: 'weekly' }, NOW)).toBe(false);
  });
});

describe('keywordChange', () => {
  it('counts positions gained and lost', () => {
    expect(keywordChange(kw(3, 8), NOW)).toBe(5);
    expect(keywordChange(kw(12, 9), NOW)).toBe(-3);
  });
  it('treats not ranking as depth + 1', () => {
    expect(keywordChange(kw(null, 25), NOW)).toBe(-6);
    expect(keywordChange(kw(10, null), NOW)).toBe(21);
  });
  it('a keyword not rechecked (Dec 2 case) shows no change, never a drop', () => {
    // Last stored check 20 days ago said #3 after #2 before: still no drop.
    expect(keywordChange(kw(3, 2, 20), NOW)).toBe(0);
    expect(keywordChange(kw(null, 3, 20), NOW)).toBe(0);
  });
  it('no previous check means no change', () => {
    expect(keywordChange(kw(5, null, 1, { has_prev: false }), NOW)).toBe(0);
  });
});

describe('rankStats', () => {
  const rows = [
    kw(1, 1), kw(2, 5), kw(9, 7), kw(15, 30), kw(null, 20), kw(null, null, 1, { has_prev: false }),
    kw(3, 2, 20), // stale: keeps rank 3, no change
    kw(4, 4, 1, { checked_at: null, has_prev: false, rank: null }), // never checked
  ];
  const s = rankStats(rows, NOW);
  it('counts every keyword once, from the same rows', () => {
    expect(s.total).toBe(8);
    expect(s.ranking).toBe(5);
    expect(s.top3).toBe(3);
    expect(s.top10).toBe(4);
    expect(s.stale).toBe(1);
    expect(s.unchecked).toBe(1);
    expect(s.notRanking).toBe(2);
  });
  it('up and down match the list rule (keywordChange) exactly', () => {
    const up = rows.filter((r) => keywordChange(r, NOW) > 0).length;
    const down = rows.filter((r) => keywordChange(r, NOW) < 0).length;
    expect([s.up, s.down]).toEqual([up, down]);
    expect([s.up, s.down]).toEqual([2, 2]);
    expect(s.up + s.down + s.unchanged).toBe(s.total);
  });
  it('high, low and average come from ranking keywords', () => {
    expect(s.high).toBe(1);
    expect(s.low).toBe(15);
    expect(s.avg).toBe(6);
  });
});

describe('cleanLocationName', () => {
  it('collapses the doubled town', () => {
    expect(cleanLocationName('Chesham,Chesham,England,United Kingdom')).toBe('Chesham,England,United Kingdom');
    expect(cleanLocationName('Chesham, Chesham, England')).toBe('Chesham,England');
    expect(cleanLocationName('St Albans,st albans,England,United Kingdom')).toBe('St Albans,England,United Kingdom');
  });
  it('leaves normal names alone', () => {
    expect(cleanLocationName('Denver,Colorado,United States')).toBe('Denver,Colorado,United States');
    expect(cleanLocationName('New York,New York,United States')).toBe('New York,United States');
    expect(cleanLocationName('')).toBe('');
  });
});

describe('brand scoping', () => {
  const brands = [
    { id: 'a', domain: 'easypump.co.uk' },
    { id: 'b', domain: 'miniml.ai' },
    { id: 'c', domain: '' },
  ];
  it('links a site only on an exact domain match with one brand', () => {
    expect(brandForDomain(brands, 'https://www.EasyPump.co.uk/')?.id).toBe('a');
    expect(brandForDomain(brands, 'igmetallrechner.de')).toBeNull();
    expect(brandForDomain([...brands, { id: 'd', domain: 'miniml.ai' }], 'miniml.ai')).toBeNull();
    expect(brandForDomain(brands, '')).toBeNull();
  });
  const A: BrandScope = { brandId: 'a', name: 'A', domain: 'a.com', websiteIds: ['wa'] };
  const sites = [{ id: 'wa', domain: 'a.com' }, { id: 'wb', domain: 'b.com' }];
  const rows = [{ website_id: 'wa', k: 1 }, { website_id: 'wb', k: 2 }];
  it('client A never sees client B rows', () => {
    const f = filterSites(sites, rows, { websiteIds: A.websiteIds }, () => true);
    expect(f.sites.map((s) => s.id)).toEqual(['wa']);
    expect(f.rows.map((r) => r.k)).toEqual([1]);
    expect(siteInScope(A, 'wb')).toBe(false);
    expect(siteInScope(A, 'wa')).toBe(true);
    expect(siteInScope(undefined, 'wb')).toBe(true);
  });
  it('a client with no site sees nothing', () => {
    const f = filterSites(sites, rows, { websiteIds: [] }, () => true);
    expect(f.sites).toEqual([]);
    expect(f.rows).toEqual([]);
  });
  it('a login is in scope only when everything it reaches is the client\'s', () => {
    const groups = new Map([['ga', 'wa'], ['gb', 'wb']]);
    expect(clientLoginInScope(A, { scope: 'websites', website_ids: ['wa'], group_ids: [] }, groups)).toBe(true);
    expect(clientLoginInScope(A, { scope: 'websites', website_ids: ['wa', 'wb'], group_ids: [] }, groups)).toBe(false);
    expect(clientLoginInScope(A, { scope: 'groups', website_ids: [], group_ids: ['ga'] }, groups)).toBe(true);
    expect(clientLoginInScope(A, { scope: 'groups', website_ids: [], group_ids: ['gb'] }, groups)).toBe(false);
  });
});

describe('keyword tags only when true', () => {
  const base = { hasPrev: true, stale: false, bestBefore: null as number | null };
  it('Held #1, Entered top 3, Big jump, New best', () => {
    expect(keywordTags({ ...base, rank: 1, prevRank: 1, change: 0, bestBefore: 1 })).toEqual(['Held #1']);
    expect(keywordTags({ ...base, rank: 2, prevRank: 14, change: 12, bestBefore: 5 })).toEqual(['Entered top 3', 'Big jump']);
    expect(keywordTags({ ...base, rank: 8, prevRank: 21, change: 13, bestBefore: 20 })).toEqual(['Big jump', 'New best']);
  });
  it('nothing for stale, unranked or first checks', () => {
    expect(keywordTags({ ...base, rank: 1, prevRank: 1, change: 0, stale: true })).toEqual([]);
    expect(keywordTags({ ...base, rank: null, prevRank: 3, change: -28 })).toEqual([]);
    expect(keywordTags({ ...base, rank: 2, prevRank: null, change: 0, hasPrev: false })).toEqual([]);
  });
});

describe('New best on the first time a keyword ranks', () => {
  it('ranks for the first time after unranked checks', () => {
    expect(keywordTags({ hasPrev: true, stale: false, bestBefore: null, rank: 18, prevRank: null, change: 13 })).toEqual(['Big jump', 'New best']);
  });
});
