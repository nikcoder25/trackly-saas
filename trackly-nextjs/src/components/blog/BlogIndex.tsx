'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { BookOpen, Briefcase, ChartColumn, ChartLine, Compass, Globe, Search, type LucideIcon } from 'lucide-react';
import {
  INITIAL_VISIBLE, countLabel, fillClasses, formatPostDate, matchesQuery, type IndexPost,
} from '@/lib/blog-index';

/* Category look: the tint and ink each category already used on the old
   card art, plus one line icon. */
const CATS: Record<string, { tint: string; ink: string; Icon: LucideIcon }> = {
  GEO:       { tint: '#ECFCCB', ink: '#3F6212', Icon: Globe },
  Strategy:  { tint: '#EEF0FF', ink: '#312E81', Icon: Compass },
  Guide:     { tint: '#F1F1EC', ink: '#0B0C14', Icon: BookOpen },
  Analytics: { tint: '#EEF0FF', ink: '#312E81', Icon: ChartLine },
  Agency:    { tint: '#FFF4E8', ink: '#9A3412', Icon: Briefcase },
  Metrics:   { tint: '#F1F1EC', ink: '#0B0C14', Icon: ChartColumn },
};
const catFor = (tag: string) => CATS[tag] || CATS.Guide;

const CHIP_ORDER = ['Metrics', 'Strategy', 'Analytics', 'Guide', 'Agency', 'GEO'];

const FEATURED_BARS = [
  { n: 'ChatGPT', w: '92%', c: '#A3E635' },
  { n: 'Claude', w: '70%', c: '#818CF8' },
  { n: 'Gemini', w: '55%', c: '#6366F1' },
  { n: 'Perplexity', w: '42%', c: '#4F46E5' },
];

export function PostCard({ post, className = '', hidden = false }: { post: IndexPost; className?: string; hidden?: boolean }) {
  const c = catFor(post.tag);
  const Icon = c.Icon;
  return (
    <Link
      href={`/blog/${post.slug}`}
      className={`ls-bi-card ${className}`}
      hidden={hidden}
      data-post-card={post.slug}
      data-tag={post.tag}
      data-date={post.date}
    >
      <span className="ls-bi-strip" style={{ background: c.tint, color: c.ink }}>
        <span className="ls-bi-ic" aria-hidden="true"><Icon size={18} strokeWidth={1.75} /></span>
        <span className="ls-bi-cat">{post.tag}</span>
      </span>
      <span className="ls-bi-body">
        <span className="ls-bi-t">{post.title}</span>
        <span className="ls-bi-x">{post.description}</span>
        <span className="ls-bi-meta">{formatPostDate(post.date)} · {post.readTime}</span>
      </span>
    </Link>
  );
}

export default function BlogIndex({ posts, featuredSlug, featuredAuthor }: { posts: IndexPost[]; featuredSlug: string; featuredAuthor: string }) {
  const [activeTag, setActiveTag] = useState('All');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);

  const featured = posts.find((p) => p.slug === featuredSlug);
  const tags = useMemo(() => {
    const present = new Set(posts.map((p) => p.tag));
    return [...CHIP_ORDER.filter((t) => present.has(t)), ...[...present].filter((t) => !CHIP_ORDER.includes(t))];
  }, [posts]);

  const filtering = activeTag !== 'All' || query.trim() !== '';

  /* Which slugs show. Unfiltered: everything but the featured post, the
     first INITIAL_VISIBLE until "Show more". Filtered: every match, featured
     post included, across the whole list. */
  const { shown, total } = useMemo(() => {
    if (!filtering) {
      const rest = posts.filter((p) => p.slug !== featuredSlug);
      return { shown: expanded ? rest : rest.slice(0, INITIAL_VISIBLE), total: rest.length };
    }
    const hits = posts.filter((p) => (activeTag === 'All' || p.tag === activeTag) && matchesQuery(p, query));
    return { shown: hits, total: hits.length };
  }, [posts, featuredSlug, filtering, expanded, activeTag, query]);

  const order = new Map(shown.map((p, i) => [p.slug, i]));
  const moreLeft = !filtering && shown.length < total;
  const countText = filtering ? countLabel(total, activeTag) : countLabel(posts.length, 'All');

  const showMore = () => {
    const firstNew = shown.length;
    setExpanded(true);
    // Move focus to the first card that just appeared.
    requestAnimationFrame(() => {
      const cards = gridRef.current?.querySelectorAll<HTMLAnchorElement>('a[data-post-card]:not([hidden])');
      cards?.[firstNew]?.focus();
    });
  };

  const clear = () => { setActiveTag('All'); setQuery(''); };

  return (
    <>
      {/* ── Featured ── */}
      {featured && (
        <section className="ls-wrap ls-bi-feat-wrap" hidden={filtering}>
          <Link href={`/blog/${featured.slug}`} className="ls-featured ls-bi-feat" data-featured-post={featured.slug}>
            <div className="ls-featured-art ls-bi-feat-art" aria-hidden="true">
              <div className="ls-stack ls-gap-12" style={{ width: '100%', maxWidth: 360 }}>
                {FEATURED_BARS.map((b) => (
                  <div key={b.n} className="ls-art-row"><span>{b.n}</span><i style={{ width: b.w, background: b.c }} /></div>
                ))}
              </div>
            </div>
            <div className="ls-featured-body ls-bi-feat-body">
              <span className="ls-mono" style={{ fontSize: 12, color: 'var(--ls-lime)', textTransform: 'uppercase' }}>Featured · {featured.tag}</span>
              <h2 className="ls-h2 sm" style={{ fontSize: 'clamp(28px, 3.4vw, 40px)', lineHeight: 1.08 }}>{featured.title}</h2>
              <p style={{ fontSize: 16, lineHeight: 1.6, color: 'var(--ls-on-dark-2)' }}>{featured.description}</p>
              <span className="ls-mono" style={{ fontSize: 13, color: 'var(--ls-on-dark-3)' }}>
                {featuredAuthor ? `${featuredAuthor} · ` : ''}{formatPostDate(featured.date)} · {featured.readTime}
              </span>
            </div>
          </Link>
        </section>
      )}

      {/* ── Filter, search, grid ── */}
      <section className="ls-wrap ls-bi-list" aria-label="All posts">
        <div className="ls-bi-tools">
          <div className="ls-chips" role="group" aria-label="Filter posts">
            {['All', ...tags].map((tag) => (
              <button key={tag} type="button" aria-pressed={activeTag === tag} onClick={() => setActiveTag(tag)}>{tag}</button>
            ))}
          </div>
          <div className="ls-bi-search">
            <Search size={16} strokeWidth={1.75} aria-hidden="true" className="ls-bi-search-ic" />
            <label htmlFor="blog-search" className="ls-sr">Search posts</label>
            <input
              id="blog-search"
              type="search"
              className="ls-input"
              placeholder="Search posts"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        <p className="ls-bi-count" role="status" aria-live="polite" data-post-count>{countText}</p>

        <div className="ls-bi-grid" ref={gridRef} id="blog-posts">
          {posts.map((p) => {
            const i = order.get(p.slug);
            const visible = i !== undefined;
            return (
              <PostCard
                key={p.slug}
                post={p}
                hidden={!visible}
                className={visible ? fillClasses(i, shown.length) : ''}
              />
            );
          })}
        </div>

        {filtering && total === 0 && (
          <div className="ls-bi-empty" data-empty-state>
            <p className="ls-bi-empty-t">No posts match</p>
            <p className="ls-small">Try another word or category.</p>
            <button type="button" className="ls-btn ls-btn-out" onClick={clear}>Clear filters</button>
          </div>
        )}

        {moreLeft && (
          <div className="ls-bi-more">
            <button type="button" className="ls-btn ls-btn-out" onClick={showMore} aria-controls="blog-posts" data-show-more>
              Show more posts
            </button>
          </div>
        )}
      </section>
    </>
  );
}
