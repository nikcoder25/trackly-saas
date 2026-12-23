import { describe, it, expect } from 'vitest';
import { blogPosts } from '@/data/blog-posts';
import {
  sortPostsNewestFirst, pickFeatured, matchesQuery, countLabel, fillClasses, formatPostDate, postTime,
} from '@/lib/blog-index';

const p = (slug: string, date: string, extra: Record<string, unknown> = {}) => ({ slug, date, ...extra });

describe('sortPostsNewestFirst', () => {
  it('orders real post date strings newest first, not by file order or string', () => {
    const input = [
      p('aug-18', '2026-08-18'), p('jul-17', '2026-07-17'), p('sep-10', '2026-09-10'),
      p('apr-10', '2026-04-10'), p('sep-02', '2026-09-02'), p('jul-04', '2026-07-04'),
    ];
    expect(sortPostsNewestFirst(input).map((x) => x.slug)).toEqual(['sep-10', 'sep-02', 'aug-18', 'jul-17', 'jul-04', 'apr-10']);
  });

  it('keeps file order for posts on the same day and does not mutate the input', () => {
    const input = [p('a', '2026-07-17'), p('b', '2026-09-10'), p('c', '2026-07-17'), p('d', '2026-07-17')];
    const copy = input.map((x) => x.slug);
    expect(sortPostsNewestFirst(input).map((x) => x.slug)).toEqual(['b', 'a', 'c', 'd']);
    expect(input.map((x) => x.slug)).toEqual(copy);
  });

  it('puts an unparseable date last', () => {
    expect(postTime('not a date')).toBe(-Infinity);
    expect(sortPostsNewestFirst([p('bad', 'soon'), p('ok', '2026-01-01')]).map((x) => x.slug)).toEqual(['ok', 'bad']);
  });

  it('sorts the real blog data so every date is >= the next', () => {
    const sorted = sortPostsNewestFirst(blogPosts);
    expect(sorted).toHaveLength(blogPosts.length);
    for (let i = 1; i < sorted.length; i++) {
      expect(Date.parse(sorted[i - 1].date)).toBeGreaterThanOrEqual(Date.parse(sorted[i].date));
    }
    expect(sorted[0].slug).toBe('how-to-track-ai-share-of-voice-in-ai-overviews');
    expect(sorted[0].date).toBe('2026-09-10');
  });
});

describe('pickFeatured', () => {
  it('is the newest post when nothing is flagged', () => {
    expect(pickFeatured([p('old', '2026-08-18'), p('new', '2026-09-10')])?.slug).toBe('new');
    expect(pickFeatured(blogPosts)?.slug).toBe('how-to-track-ai-share-of-voice-in-ai-overviews');
  });
  it('prefers a post flagged featured or pinned', () => {
    expect(pickFeatured([p('new', '2026-09-10'), p('pin', '2026-04-01', { pinned: true })])?.slug).toBe('pin');
    expect(pickFeatured([p('new', '2026-09-10'), p('f', '2026-05-01', { featured: true })])?.slug).toBe('f');
  });
  it('handles an empty list', () => {
    expect(pickFeatured([])).toBeUndefined();
  });
});

describe('helpers', () => {
  it('matches every word across title, excerpt and tag', () => {
    const post = { title: 'What Is a NAP Check?', description: 'Name, address, phone.', tag: 'Guide' };
    expect(matchesQuery(post, 'nap')).toBe(true);
    expect(matchesQuery(post, 'NAP guide')).toBe(true);
    expect(matchesQuery(post, 'nap grok')).toBe(false);
    expect(matchesQuery(post, '   ')).toBe(true);
  });
  it('labels counts', () => {
    expect(countLabel(13, 'Guide')).toBe('13 guides');
    expect(countLabel(1, 'Guide')).toBe('1 guide');
    expect(countLabel(29, 'All')).toBe('29 posts');
    expect(countLabel(1, 'GEO')).toBe('1 GEO post');
  });
  it('marks the cards that fill the last row', () => {
    const marks = (n: number) => Array.from({ length: n }, (_, i) => fillClasses(i, n));
    expect(marks(9).every((m) => m === '')).toBe(false); // 9 is odd at 2-up
    expect(marks(9).slice(0, 8).every((m) => m === '')).toBe(true);
    expect(marks(9)[8]).toBe('f2-1');
    expect(marks(28)[27]).toBe('f3-1');
    expect(marks(13)[12]).toBe('f3-1 f2-1');
    expect(marks(8).slice(6)).toEqual(['f3-2', 'f3-2']);
  });
  it('formats dates in UTC so the day never shifts', () => {
    expect(formatPostDate('2026-09-10')).toBe('September 10, 2026');
  });
});
