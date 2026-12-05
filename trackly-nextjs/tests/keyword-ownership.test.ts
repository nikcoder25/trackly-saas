import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMERCIAL_PAGES, type CommercialPage } from '@/data/seo-registry';
import { alternatives } from '@/data/alternatives';
import { vsComparisons } from '@/data/vs-comparisons';

// The mechanical anti-cannibalisation guard. See src/data/seo-registry.ts for
// the contract. If this file goes red, two competitor pages are fighting for
// the same query: fix the keyword, don't loosen the test.

/** A page's full comma-split keyword list, lower-cased and trimmed. */
function keywordsFor(page: CommercialPage): string[] {
  const alt = alternatives.find((a) => `/${a.slug}` === page.url);
  if (!alt) throw new Error(`no alternative data entry for ${page.url}`);
  return alt.keywords
    .split(',')
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
}

describe('keyword ownership registry', () => {
  it('registers every alternative page', () => {
    expect(COMMERCIAL_PAGES.length).toBe(alternatives.length);
  });

  it('has one page per competitor: no /vs/ route survives the merge', () => {
    expect(existsSync(join(process.cwd(), 'src/app/(public)/vs'))).toBe(false);
    expect(COMMERCIAL_PAGES.some((p) => p.url.startsWith('/vs/'))).toBe(false);
  });

  it('every merged vs entry points at a real alternative page and 301s to it', () => {
    const cfg = readFileSync(join(process.cwd(), 'next.config.ts'), 'utf8');
    const slugs = new Set(alternatives.map((a) => `/${a.slug}`));
    for (const v of vsComparisons) {
      expect(slugs, `${v.alternativeHref} is not a real alternative page`).toContain(v.alternativeHref);
      expect(cfg, `/vs/${v.slug} has no redirect`).toContain(`'${v.slug}'`);
    }
  });

  it('gives every page a non-empty primary keyword', () => {
    for (const page of COMMERCIAL_PAGES) {
      expect(page.primaryKeyword.trim().length, `${page.url} has no primary keyword`).toBeGreaterThan(0);
    }
  });

  it('every URL appears exactly once', () => {
    const urls = COMMERCIAL_PAGES.map((p) => p.url);
    expect(new Set(urls).size).toBe(urls.length);
  });
});

describe('no two pages own the same primary keyword', () => {
  it('primary keywords are globally unique', () => {
    const seen = new Map<string, string>();
    for (const page of COMMERCIAL_PAGES) {
      const key = page.primaryKeyword.toLowerCase();
      const prior = seen.get(key);
      expect(
        prior,
        `"${page.primaryKeyword}" is claimed by both ${prior} and ${page.url}`,
      ).toBeUndefined();
      seen.set(key, page.url);
    }
  });
});

/**
 * Word-boundary-aware substring test: does `haystack` contain `needle` as a
 * whole phrase? The boundaries stop false positives like "scrunch ai
 * alternatives" matching the primary "scrunch ai alternative" (trailing "s"),
 * while still catching "best scrunch ai alternative" containing it.
 */
function containsKeyword(haystack: string, needle: string): boolean {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`).test(haystack);
}

describe('no page borrows another page primary keyword', () => {
  // The load-bearing test. The registry contract (seo-registry.ts, rule 3) is
  // CONTAINMENT, not exact equality: a page's keyword list must not CONTAIN any
  // other registered page's primary term as a substring — not even inside a
  // longer secondary phrase. Exact-equality would have missed
  // "best profound alternative" swallowing the owned "profound alternative".
  // This is what caught the /vs/ pages carrying "profound alternative", etc.
  const primaries = COMMERCIAL_PAGES.map((p) => ({
    url: p.url,
    kw: p.primaryKeyword.toLowerCase(),
  }));

  for (const page of COMMERCIAL_PAGES) {
    it(`${page.url} contains no rival's primary keyword`, () => {
      const own = keywordsFor(page);
      for (const other of primaries) {
        if (other.url === page.url) continue;
        const offender = own.find((kw) => containsKeyword(kw, other.kw));
        expect(
          offender,
          `${page.url} lists "${offender}", which contains "${other.kw}" owned by ${other.url}`,
        ).toBeUndefined();
      }
    });
  }
});

describe('each page actually targets the keyword it claims to own', () => {
  // A page can only own a term it is on-page for. Assert the primary keyword
  // is present in the page's own keyword list, so ownership is real, not just
  // asserted in the registry.
  for (const page of COMMERCIAL_PAGES) {
    it(`${page.url} includes its own primary keyword in its keywords`, () => {
      const own = keywordsFor(page);
      expect(
        own,
        `${page.url} claims "${page.primaryKeyword}" but does not list it`,
      ).toContain(page.primaryKeyword.toLowerCase());
    });
  }
});
