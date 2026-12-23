/* Ordering and featured-post rules for the /blog index.
   The posts array in src/data/blog-posts.ts is in hand-edited file order,
   not date order, so the index sorts by the real post date here instead of
   relying on where a post was pasted into the file. */

export interface IndexPost {
  slug: string;
  title: string;
  description: string;
  tag: string;
  date: string;
  readTime: string;
  featured?: boolean;
  pinned?: boolean;
}

/** Milliseconds for an ISO date string (YYYY-MM-DD or full ISO); NaN sorts last. */
export function postTime(date: string): number {
  const t = Date.parse(date);
  return Number.isNaN(t) ? -Infinity : t;
}

/** Newest first by real date. Ties keep their file order (stable sort). */
export function sortPostsNewestFirst<T extends { date: string }>(posts: readonly T[]): T[] {
  return posts
    .map((p, i) => ({ p, i, t: postTime(p.date) }))
    .sort((a, b) => (b.t - a.t) || (a.i - b.i))
    .map((x) => x.p);
}

/** A post flagged featured or pinned in the data wins; otherwise the newest. */
export function pickFeatured<T extends { date: string; featured?: boolean; pinned?: boolean }>(posts: readonly T[]): T | undefined {
  const sorted = sortPostsNewestFirst(posts);
  return sorted.find((p) => p.featured || p.pinned) ?? sorted[0];
}

/** Case-insensitive match on title, excerpt and category; every word must hit. */
export function matchesQuery(post: Pick<IndexPost, 'title' | 'description' | 'tag'>, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${post.title} ${post.description} ${post.tag}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** "13 guides", "1 Metrics post", "29 posts". */
export function countLabel(n: number, tag: string): string {
  if (tag === 'Guide') return `${n} ${n === 1 ? 'guide' : 'guides'}`;
  const noun = n === 1 ? 'post' : 'posts';
  return tag === 'All' ? `${n} ${noun}` : `${n} ${tag} ${noun}`;
}

/** Number of cards shown under the featured post before "Show more posts". */
export const INITIAL_VISIBLE = 9;

/* Row fill: the grid has 6 tracks at 3-up (a card spans 2) and 2 tracks at
   2-up. These classes stretch the last cards so the final row is full
   instead of holding a lone card or a gap. */
export function fillClasses(index: number, count: number): string {
  const cls: string[] = [];
  const r3 = count % 3;
  if (r3 === 1 && index === count - 1) cls.push('f3-1');
  if (r3 === 2 && index >= count - 2) cls.push('f3-2');
  if (count % 2 === 1 && index === count - 1) cls.push('f2-1');
  return cls.join(' ');
}

/** "September 10, 2026". Fixed to UTC so server and browser print the same day. */
export function formatPostDate(date: string): string {
  const t = Date.parse(date);
  if (Number.isNaN(t)) return date;
  return new Date(t).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
