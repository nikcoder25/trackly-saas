import { describe, expect, it } from 'vitest';
import { PAGE_SIZE, answerHref, shortDay, typeCounts, viewRows, type SourceRowIn } from '../src/components/dashboard/v3/sources-model';

const row = (site: string, cites: number, type: SourceRowIn['type'] = 'other', merged: string[] = []): SourceRowIn => ({ site, cites, type, merged, share: 0 });
const rows: SourceRowIn[] = [
  row('platinumhvacllc.com', 40, 'you'), row('bbb.org', 30, 'directory'), row('yelp.com', 20, 'directory', ['m.yelp.com']),
  row('whitehvac.com', 5, 'rival'),
  ...Array.from({ length: 30 }, (_, i) => row(`site${String(i).padStart(2, '0')}.com`, 2)),
  row('once-a.com', 1), row('once-b.com', 1, 'rival'),
];
const base = { rows, query: '', type: 'all' as const, sort: 'most' as const, only: null, showOnce: false, page: 0 };

describe('sources table view', () => {
  it('counts every type for the chips', () => {
    expect(typeCounts(rows)).toEqual({ all: 36, you: 1, rival: 2, directory: 2, other: 31 });
  });
  it('folds one-cite rows and pages 25 at a time', () => {
    const v = viewRows(base);
    expect(v.page).toHaveLength(PAGE_SIZE);
    expect(v.pages).toBe(2);
    expect(v.folded).toBe(2);
    expect(v.page[0].site).toBe('platinumhvacllc.com');
    const p2 = viewRows({ ...base, page: 1 });
    expect(p2.page).toHaveLength(9);
    expect(p2.page.some(r => r.cites === 1)).toBe(false);
  });
  it('shows folded rows on request, at the end', () => {
    const v = viewRows({ ...base, showOnce: true, page: 1 });
    expect(v.folded).toBe(0);
    expect(v.page.slice(-2).map(r => r.site)).toEqual(['once-a.com', 'once-b.com']);
  });
  it('search matches merged hosts and never hides one-cite matches', () => {
    expect(viewRows({ ...base, query: 'm.yelp' }).page.map(r => r.site)).toEqual(['yelp.com']);
    expect(viewRows({ ...base, query: 'once' }).page.map(r => r.site)).toEqual(['once-a.com', 'once-b.com']);
  });
  it('filters by type and by the mix-up list, and sorts', () => {
    expect(viewRows({ ...base, type: 'rival' }).page.map(r => r.site)).toEqual(['whitehvac.com']);
    expect(viewRows({ ...base, only: ['bbb.org', 'once-a.com'] }).page.map(r => r.site)).toEqual(['bbb.org', 'once-a.com']);
    expect(viewRows({ ...base, sort: 'az' }).page[0].site).toBe('bbb.org');
    expect(viewRows({ ...base, sort: 'fewest', showOnce: true }).page[0].cites).toBe(1);
  });
  it('clamps a page past the end', () => {
    expect(viewRows({ ...base, page: 9 }).pageIndex).toBe(1);
  });
});

describe('answer links and dates', () => {
  it('formats the day like "Dec 22"', () => {
    expect(shortDay('2026-12-22T12:00:00')).toBe('Dec 22');
  });
  it('links to that answer in Prompts & answers', () => {
    const href = answerHref({ prompt: 'best hvac in billings', engine: 'ChatGPT', at: '2026-12-22T12:00:00' });
    expect(href).toBe('/dashboard/results?prompt=best+hvac+in+billings&model=ChatGPT&from=2026-12-22&to=2026-12-22');
  });
});
