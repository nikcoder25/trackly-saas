import { describe, it, expect } from 'vitest';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import sitemap from '@/app/sitemap';
import { blogPosts } from '@/data/blog-posts';
import { getAllTermSlugs } from '@/data/glossary';
import { getAllCategorySlugs, getIndexableCategorySlugs, isOnTopicCategory } from '@/data/best-categories';
import { getAllCaseStudySlugs } from '@/data/case-studies';

// Every /tools/<slug> route directory that ships a page. Enumerated from the
// filesystem so a newly-added tool (like nap-verification, which was missing
// from the sitemap) can never silently drift out of coverage again.
const TOOLS_DIR = join(process.cwd(), 'src/app/(public)/tools');
const toolSlugs = readdirSync(TOOLS_DIR).filter((entry) => {
  const full = join(TOOLS_DIR, entry);
  return statSync(full).isDirectory();
});

// Regression test for sitemap coverage: the sitemap used to be a hardcoded
// list that silently fell out of sync as sections shipped (~45 live pages
// missing). Programmatic sections must be generated from the same data
// modules the pages render from.

const urls = new Set(sitemap().map((e) => new URL(e.url).pathname));

describe('sitemap.xml coverage', () => {
  it('contains every blog post', () => {
    for (const post of blogPosts) {
      expect(urls, `/blog/${post.slug} missing from sitemap`).toContain(`/blog/${post.slug}`);
    }
  });

  it('lists the glossary hub but not the noindexed term pages', () => {
    expect(urls).toContain('/glossary');
    for (const term of getAllTermSlugs()) {
      expect(urls, `/glossary/${term} is noindex and must stay out of the sitemap`).not.toContain(`/glossary/${term}`);
    }
  });

  it('lists the hub and the on-topic best-of categories, not the noindexed off-topic ones', () => {
    expect(urls).toContain('/best');
    for (const slug of getAllCategorySlugs()) {
      const path = `/best/${slug}-chatgpt-recommends`;
      if (isOnTopicCategory(slug)) {
        expect(urls, `${path} missing from sitemap`).toContain(path);
      } else {
        expect(urls, `${path} is noindex and must stay out of the sitemap`).not.toContain(path);
      }
    }
    expect(getIndexableCategorySlugs()).toEqual(['seo-tools', 'ai-visibility-tools']);
  });

  it('keeps the illustrative (noindex) case studies out', () => {
    expect(urls).not.toContain('/case-studies');
    for (const brand of getAllCaseStudySlugs()) {
      expect(urls, `/case-studies/${brand} is noindex and must stay out of the sitemap`).not.toContain(`/case-studies/${brand}`);
    }
  });

  it('drops the 301ed brand-tracking pages and lists the new BOFU pages', () => {
    for (const engine of ['chatgpt', 'perplexity', 'claude', 'gemini', 'grok']) {
      expect(urls).not.toContain(`/${engine}-brand-tracking`);
      expect(urls).toContain(`/${engine}-rank-tracker`);
    }
    for (const path of [
      '/uses',
      '/uses/ai-visibility-for-local-businesses',
      '/uses/rank-tracker-for-local-businesses',
      '/uses/ai-visibility-report-for-agencies',
    ]) {
      expect(urls, `${path} missing from sitemap`).toContain(path);
    }
  });

  it('drops every merged page (they 301, see next.config.ts)', () => {
    const merged = [
      '/use-cases',
      '/blog/generative-engine-optimization-guide-saas',
      '/blog/what-is-generative-engine-optimization-geo',
      ...['plumbers', 'roofers', 'hvac-companies', 'dentists'].flatMap((t) => [
        `/uses/rank-tracker-for-${t}`,
        `/uses/ai-visibility-for-${t}`,
      ]),
    ];
    for (const path of merged) {
      expect(urls, `${path} was merged and must not be in the sitemap`).not.toContain(path);
    }
    expect([...urls].some((u) => u.startsWith('/vs/'))).toBe(false);
  });

  it('contains the standalone pages that were previously missing', () => {
    for (const path of [
      '/docs',
      '/resources',
      '/resources/ai-visibility-report-template',
      '/integrations/api',
      '/integrations/slack',
      '/integrations/zapier',
      '/ai-search-statistics-2026',
    ]) {
      expect(urls, `${path} missing from sitemap`).toContain(path);
    }
  });

  it('contains every free tool plus the hub', () => {
    expect(urls).toContain('/tools');
    expect(toolSlugs.length).toBeGreaterThan(0);
    for (const slug of toolSlugs) {
      expect(urls, `/tools/${slug} missing from sitemap`).toContain(`/tools/${slug}`);
    }
  });

  it('has no duplicate URLs', () => {
    const all = sitemap().map((e) => e.url);
    expect(new Set(all).size).toBe(all.length);
  });
});
