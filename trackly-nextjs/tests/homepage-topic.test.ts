import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Topic rules for the homepage:
//   1. The demo shows a local SEO client, not a SaaS product.
//   2. No competitor is named in the page body.
//   3. The body links only core pages; the footer is the shared site footer,
//      the same one every other public page renders.
//   4. It alone targets "AI visibility tracker for agencies".

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');
const home = read('src/app/(public)/home/page.tsx');
const footer = read('src/components/site/SiteFooter.tsx');
const shell = read('src/components/site/SiteShell.tsx');

const COMPETITORS = /ahrefs|semrush|profound|peec|otterly|scrunch|rankscale|knowatoa|accuranker|serpfox|se ranking/i;

describe('homepage topic', () => {
  it('shows a local client in the hero demo', () => {
    expect(home).not.toMatch(/Acme PM|project tool/);
    expect(home).toMatch(/Acme Plumbing/);
    expect(home).toMatch(/plumber in Austin/);
  });

  it('names no competitor', () => {
    expect(home).not.toMatch(COMPETITORS);
  });

  it('renders the shared site footer, not a home-only one', () => {
    expect(home).toMatch(/<SiteShell[ >]/);
    expect(home).not.toMatch(/compactFooter/);
    expect(shell).toMatch(/<SiteFooter \/>/);
    expect(footer).not.toMatch(/compact/);
  });

  it('the shared footer links Free Tools (/tools) and the Blog (/blog)', () => {
    expect(footer).toMatch(/href="\/tools"/);
    expect(footer).toMatch(/href="\/blog"/);
  });

  it('the page body links only core pages', () => {
    const hrefs = [...home.matchAll(/href=["'`{]+(\/[a-z0-9\-/]*)/g)].map((m) => m[1]);
    expect(new Set(hrefs)).toEqual(new Set(['/geo-audit', '/pricing', '/features', '/signup']));
    // No alternative, vs or blog-post link from the homepage body.
    for (const h of hrefs) {
      expect(h).not.toMatch(/-alternative$|^\/vs\/|^\/blog\/.+|^\/best/);
    }
  });
});

describe('"AI visibility tracker for agencies" has one owner', () => {
  const TERM = /ai visibility (tracker|tool) for agencies/i;

  it('the homepage title targets it', () => {
    expect(read('src/app/(public)/home/layout.tsx')).toMatch(/title: \{ absolute: 'AI Visibility Tracker for Agencies/);
  });

  for (const rel of ['src/app/(public)/features/page.tsx', 'src/app/(public)/solutions/agencies/page.tsx']) {
    it(`${rel} no longer targets it`, () => {
      expect(read(rel)).not.toMatch(TERM);
    });
  }
});

describe('merged pages are gone and redirected', () => {
  const cfg = read('next.config.ts');
  const gone = [
    'src/app/(public)/use-cases',
    'src/app/(public)/vs',
    ...['plumbers', 'roofers', 'hvac-companies', 'dentists'].flatMap((t) => [
      `src/app/(public)/uses/rank-tracker-for-${t}`,
      `src/app/(public)/uses/ai-visibility-for-${t}`,
    ]),
  ];
  for (const rel of gone) {
    it(`${rel} has no route`, () => {
      expect(existsSync(join(process.cwd(), rel))).toBe(false);
    });
  }

  it('next.config.ts carries the redirects', () => {
    expect(cfg).toContain("source: '/use-cases'");
    expect(cfg).toContain('source: `/uses/rank-tracker-for-${trade}`');
    expect(cfg).toContain('source: `/uses/ai-visibility-for-${trade}`');
    expect(cfg).toContain('source: `/vs/${tool}`');
    expect(cfg).toContain("destination: '/geo-optimization'");
  });
});
