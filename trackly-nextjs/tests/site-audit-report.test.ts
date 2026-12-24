/**
 * Site health in the client report PDF: an optional section, printed only
 * when a finished site audit exists. Plus the "fix done" line of a site
 * audit finding, and the rule that every check's wording is client safe.
 */
import { describe, expect, it } from 'vitest';
import { buildReportData } from '@/lib/report/ai-visibility-data';
import { renderReportHtml } from '@/lib/report/ai-visibility-render';
import { fixDoneAction } from '@/lib/report/fix-done';
import { ALL_SECTIONS, DEFAULT_SECTIONS, REPORT_SECTIONS, parseSections, storedSections, type SectionKey } from '@/lib/client-report';
import { CHECKS } from '@/lib/site-audit/checks';
import type { ReportSiteHealth } from '@/lib/site-audit/store';
import { nestadu } from '../scripts/report-fixtures/fixtures';

const health: ReportSiteHealth = {
  domain: 'nestadu.com', score: 62, checkedAt: '2026-12-20T10:00:00Z', pagesRead: 24, partial: false, previousScore: 58,
  counts: { errors: 4, warnings: 7, passed: 22 },
  fixes: [
    { title: '6 of 24 pages have no title.', why: 'The title is the first thing Google and AI read about a page.', todo: 'Write one clear title for each page.', pages: 6 },
    { title: 'No XML sitemap was found.', why: 'A sitemap tells Google which pages exist.', todo: 'Add a sitemap and list it in robots.txt.', pages: 0 },
  ],
};
const titles = (html: string) => [...html.matchAll(/<h2>([\s\S]*?)<\/h2>/g)].map(m => m[1]);
const render = (sections: SectionKey[] | undefined, siteHealth: ReportSiteHealth | null) =>
  renderReportHtml(buildReportData(nestadu(), { sections, siteHealth }));

describe('client report PDF: Site health', () => {
  it('is a toggle of its own, and not part of the old default PDF', () => {
    expect(REPORT_SECTIONS.find(s => s.key === 'site')).toEqual({ key: 'site', label: 'Site health' });
    expect(ALL_SECTIONS).toContain('site');
    expect(DEFAULT_SECTIONS).not.toContain('site');
    expect(parseSections('score,site')).toEqual(['score', 'site']);
    // A schedule saved before the section existed does not get it.
    expect(storedSections(['score', 'engines', 'prompts', 'rivals'])).not.toContain('site');
  });

  it('prints the score, the pages checked, the change and the top fixes', () => {
    const html = render(['score', 'site'], health);
    expect(titles(html)).toContain('Site health');
    const sec = html.slice(html.indexOf('data-sec="site"'), html.indexOf('data-sec="plan"'));
    expect(sec).toContain('62 of 100');
    expect(sec).toContain('nestadu.com: 24 pages checked on Dec 20, 2026.');
    expect(sec).toContain('Up 4 points since the audit before.');
    expect(sec).toContain('4 errors, 7 warnings, 22 passed.');
    expect(sec).toContain('6 of 24 pages have no title.');
    expect(sec).toContain('<b>Do this:</b> Add a sitemap and list it in robots.txt.');
    expect(sec).toContain('The score of the whole website, and the 2 fixes that help most.');
    expect(sec).not.toMatch(/[\u2014\u2013]/);
  });

  it('is left out when there is no audit, or when the toggle is off', () => {
    expect(titles(render(['score', 'site'], null))).not.toContain('Site health');
    expect(render(['score', 'site'], null)).not.toContain('data-sec="site"');
    expect(titles(render(['score', 'engines'], health))).not.toContain('Site health');
    expect(titles(render(undefined, health))).not.toContain('Site health');
  });

  it('first audit and a part audit read honestly', () => {
    const html = render(['site'], { ...health, previousScore: null, partial: true, fixes: [] });
    expect(html).toContain('24 pages checked on Dec 20, 2026 (part of the site).');
    expect(html).not.toContain('since the audit before');
    expect(html).toContain('Nothing to fix right now.');
  });
});

describe('a site audit finding marked done', () => {
  it('prints the check\'s own "done" line in Fixes done', () => {
    const def = CHECKS.find(c => c.id === 'sitemap')!;
    expect(fixDoneAction({ type: 'site_audit', prompt: 'sitemap', payload: { done: def.done } }, { brand: 'Nestadu' })).toBe(def.done);
    expect(fixDoneAction({ type: 'site_audit', prompt: 'sitemap', payload: {} }, { brand: 'Nestadu' })).toBe('');
  });
  it('every check has a "done" line that says what was done, with no number and no dash', () => {
    for (const c of CHECKS) {
      expect(c.done.length, c.id).toBeGreaterThan(8);
      expect(c.done, c.id).not.toMatch(/\d+\s*%|[\u2014\u2013]/);
      expect(fixDoneAction({ type: 'site_audit', prompt: c.id, payload: { done: c.done } }, { brand: 'Nestadu' }), c.id).toBe(c.done);
    }
  });
});
