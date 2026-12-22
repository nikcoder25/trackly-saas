import { describe, expect, it } from 'vitest';
import {
  hostKey, linkByDomain, auditOwner, visibleToClient, shortDate, daysAgo, lastCheckedText,
  listingStats, fixFirst, quickPicks, pageCheckQuota,
} from '@/lib/audits-model';

const brands = [
  { id: 'platinum', website: 'https://www.platinumhvacllc.com/' },
  { id: 'ridgeline', website: 'idahofallsheatingandcooling.com' },
  { id: 'dupe-1', website: 'https://shared.example' },
  { id: 'dupe-2', website: 'http://www.shared.example' },
  { id: 'nosite', website: null },
];

describe('read-time client link rule', () => {
  it('normalises hosts', () => {
    expect(hostKey('https://WWW.Example.com/a?b')).toBe('example.com');
    expect(hostKey('example.com')).toBe('example.com');
    expect(hostKey('')).toBe('');
    expect(hostKey('not a url at all ::')).toBe('');
  });

  it('links an audit with no client only when exactly one client has that domain', () => {
    expect(linkByDomain('https://platinumhvacllc.com/services', brands)).toBe('platinum');
    expect(linkByDomain('http://www.idahofallsheatingandcooling.com', brands)).toBe('ridgeline');
    expect(linkByDomain('https://livesov.com', brands)).toBeNull(); // no client
    expect(linkByDomain('https://shared.example/x', brands)).toBeNull(); // two clients
    expect(linkByDomain('https://sub.platinumhvacllc.com', brands)).toBeNull(); // exact host only
  });

  it('keeps a stored client over any domain match and never drops a row', () => {
    expect(auditOwner({ brandId: 'ridgeline', url: 'https://platinumhvacllc.com' }, brands)).toBe('ridgeline');
    expect(auditOwner({ brandId: null, url: 'https://livesov.com' }, brands)).toBe('unlinked');
  });

  it('shows the livesov.com check under no client, read-only', () => {
    const livesov = { brandId: null, url: 'https://livesov.com' };
    expect(visibleToClient(livesov, 'platinum', brands)).toBe(true); // listed under "Not linked"
    expect(visibleToClient(livesov, 'platinum', brands, true)).toBe(false); // cannot change it
    const other = { brandId: 'ridgeline', url: 'https://x.com' };
    expect(visibleToClient(other, 'platinum', brands)).toBe(false);
    expect(visibleToClient({ brandId: null, url: 'platinumhvacllc.com' }, 'platinum', brands, true)).toBe(true);
    expect(visibleToClient({ brandId: null, url: 'platinumhvacllc.com' }, 'ridgeline', brands)).toBe(false);
  });
});

describe('dates', () => {
  const now = new Date(2026, 9, 27, 15, 0, 0); // Oct 27 2026 local
  it('formats like "Oct 4" and adds the year only when it differs', () => {
    expect(shortDate(new Date(2026, 9, 4, 23, 30).toISOString(), now)).toBe('Oct 4');
    expect(shortDate(new Date(2025, 11, 31, 9).toISOString(), now)).toBe('Dec 31, 2025');
    expect(shortDate(null, now)).toBe('');
    expect(shortDate('garbage', now)).toBe('');
    expect(shortDate(new Date(2026, 0, 9).toISOString(), now)).not.toMatch(/\d+\/\d+\/\d+/);
  });
  it('counts calendar days for the Listings nudge', () => {
    expect(daysAgo(new Date(2026, 9, 27, 1).toISOString(), now)).toBe(0);
    expect(lastCheckedText(new Date(2026, 9, 27, 1).toISOString(), now)).toBe('Last checked today');
    expect(lastCheckedText(new Date(2026, 9, 26, 23).toISOString(), now)).toBe('Last checked yesterday');
    expect(lastCheckedText(new Date(2026, 9, 4, 12).toISOString(), now)).toBe('Last checked 23 days ago');
    expect(lastCheckedText(undefined, now)).toBe('');
  });
});

describe('Listings stats mapping', () => {
  it('maps the stored summary to four stats that add up to the listings checked', () => {
    const s = listingStats({ total: 20, clean: 9, withIssues: 6, deadLinks: 5, blocked: 3 })!;
    expect(s).toEqual({ correct: 9, wrong: 6, blocked: 3, dead: 2 });
    expect(s.correct + s.wrong + s.blocked + s.dead).toBe(20);
  });
  it('handles old summaries with no blocked count and bad input', () => {
    expect(listingStats({ total: 4, clean: 2, withIssues: 1, deadLinks: 1 })).toEqual({ correct: 2, wrong: 1, blocked: 0, dead: 1 });
    expect(listingStats(null)).toBeNull();
    expect(listingStats({ total: 1, clean: -2, withIssues: NaN, deadLinks: 0, blocked: 4 } as never)).toEqual({ correct: 0, wrong: 0, blocked: 4, dead: 0 });
  });
  it('builds "Fix these first" only from real per-site rows, worst first', () => {
    const rows = fixFirst([
      { url: 'https://www.yelp.com/biz/a', reachable: true, tags: ['wrong phone'], matchScore: 40 },
      { url: 'https://bbb.org/a', reachable: true, tags: ['wrong address', 'wrong phone'], matchScore: 20 },
      { url: 'https://ok.com/a', reachable: true, tags: [], matchScore: 100 },
      { url: 'https://blocked.com/a', reachable: false, tags: ['blocked'], matchScore: 0 },
      { url: 'https://fixed.com/a', reachable: true, tags: ['wrong name'], matchScore: 10 },
    ], { 'https://fixed.com/a': true });
    expect(rows).toEqual([
      { site: 'bbb.org', wrong: 'Wrong address, wrong phone', url: 'https://bbb.org/a' },
      { site: 'yelp.com', wrong: 'Wrong phone', url: 'https://www.yelp.com/biz/a' },
    ]);
    expect(fixFirst(undefined)).toEqual([]);
    expect(fixFirst([])).toEqual([]);
  });
});

describe('Page check quick picks and quota', () => {
  it('always offers the home page, and service/contact only when known on the same site', () => {
    expect(quickPicks('platinumhvacllc.com', [])).toEqual([{ label: 'Home page', url: 'https://platinumhvacllc.com' }]);
    const picks = quickPicks('https://platinumhvacllc.com', [
      'https://platinumhvacllc.com/blog/x',
      'https://platinumhvacllc.com/services/ac-repair',
      'https://other.com/contact',
      'https://www.platinumhvacllc.com/contact-us',
    ]);
    expect(picks.map((p) => p.label)).toEqual(['Home page', 'Service page', 'Contact page']);
    expect(picks[2].url).toBe('https://www.platinumhvacllc.com/contact-us');
    expect(quickPicks(null, ['https://a.com/contact'])).toEqual([]);
  });
  it('shows what is left this month', () => {
    expect(pageCheckQuota(10, 3)).toEqual({ limit: 10, used: 3, left: 7, unlimited: false });
    expect(pageCheckQuota(10, 14).left).toBe(0);
    expect(pageCheckQuota(99999, 3).unlimited).toBe(true);
  });
});
