import { blogPosts } from '@/data/blog-posts';
import { Breadcrumbs } from '@/components/seo/SeoLayout';
import SiteShell from '@/components/site/SiteShell';
import BlogIndex from '@/components/blog/BlogIndex';
import { sortPostsNewestFirst, pickFeatured, type IndexPost } from '@/lib/blog-index';
import '@/styles/blog-index.css';

/* Server component: the full post list (every link) is in the HTML. Only the
   fields the cards need go to the client, never the post bodies. */
export default function BlogPage() {
  const posts: IndexPost[] = sortPostsNewestFirst(
    blogPosts.map(({ slug, title, description, tag, date, readTime, ...rest }) => {
      const flags = rest as { featured?: boolean; pinned?: boolean };
      return { slug, title, description, tag, date, readTime, featured: flags.featured, pinned: flags.pinned };
    }),
  );
  const featured = pickFeatured(posts);
  const featuredAuthor = blogPosts.find((p) => p.slug === featured?.slug)?.author.name || '';

  const itemList = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: 'Livesov Blog',
    itemListOrder: 'https://schema.org/ItemListOrderDescending',
    numberOfItems: posts.length,
    itemListElement: posts.map((p, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      url: `https://livesov.com/blog/${p.slug}`,
      name: p.title,
    })),
  };

  return (
    <SiteShell>
      <Breadcrumbs items={[{ name: 'Blog', url: '/blog' }]} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(itemList) }} />

      {/* ── Hero ── */}
      <section className="ls-wrap ls-stack ls-gap-20 ls-bi-hero">
        <span className="ls-eyebrow">Blog</span>
        <h1 className="ls-h1" style={{ maxWidth: 900 }}>Notes on <span className="ls-em">AI search visibility.</span></h1>
        <p className="ls-lead" style={{ maxWidth: 620 }}>
          Guides on LLM SEO, GEO strategy and AI share of voice for agencies who want clients named in AI answers.
        </p>
      </section>

      <BlogIndex posts={posts} featuredSlug={featured?.slug || ''} featuredAuthor={featuredAuthor} />
    </SiteShell>
  );
}
