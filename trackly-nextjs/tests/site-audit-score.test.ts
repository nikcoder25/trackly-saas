/**
 * The site health scoring rule, spelled out (lib/site-audit/score.ts):
 * pass = full weight, warning = half, error = nothing, not measured = left out.
 */
import { describe, expect, it } from 'vitest';
import { fixFirst, lostPoints, pageIssueCounts, scoreOf, summarize, SUB_SCORES } from '@/lib/site-audit/score';
import { CHECKS, GROUPS, type CheckResult, type CheckStatus } from '@/lib/site-audit/checks';
import { parsePageSpeed, measureCwv, CWV_NO_KEY } from '@/lib/site-audit/cwv';

const check = (id: string, status: CheckStatus, weight = 1, pages = 0, group: CheckResult['group'] = 'crawl'): CheckResult =>
  ({ id, group, label: id, weight, status, summary: '', why: '', fix: '', pages: Array.from({ length: pages }, (_, i) => ({ url: `https://x.test/${id}/${i}` })) });
const all = (status: CheckStatus): CheckResult[] => CHECKS.map(c => ({ ...c, status, summary: '', pages: [] }));

describe('site health score', () => {
  it('pass earns the weight, warning half, error nothing', () => {
    expect(scoreOf([check('a', 'pass', 3)])).toBe(100);
    expect(scoreOf([check('a', 'warning', 3)])).toBe(50);
    expect(scoreOf([check('a', 'error', 3)])).toBe(0);
    // 3 + 1 + 0 earned of 3 + 2 + 1 possible = 4 / 6 = 67.
    expect(scoreOf([check('a', 'pass', 3), check('b', 'warning', 2), check('c', 'error', 1)])).toBe(67);
  });
  it('a heavier check moves the score more', () => {
    expect(scoreOf([check('a', 'error', 3), check('b', 'pass', 1)])).toBe(25);
    expect(scoreOf([check('a', 'pass', 3), check('b', 'error', 1)])).toBe(75);
  });
  it('not measured is left out: it neither helps nor hurts, and nothing measured is no score', () => {
    expect(scoreOf([check('a', 'pass', 3), check('b', 'not_measured', 3)])).toBe(100);
    expect(scoreOf([check('a', 'error', 1), check('b', 'not_measured', 3)])).toBe(0);
    expect(scoreOf([check('a', 'not_measured', 3)])).toBeNull();
    expect(scoreOf([])).toBeNull();
  });
  it('the whole list: all pass is 100, all warnings 50, all errors 0', () => {
    expect(summarize(all('pass')).score).toBe(100);
    expect(summarize(all('warning')).score).toBe(50);
    expect(summarize(all('error')).score).toBe(0);
    expect(summarize(all('not_measured')).score).toBeNull();
  });
  it('counts, the 8 group scores and the 4 sub-scores', () => {
    const checks = all('pass').map(c => (c.group === 'local' ? { ...c, status: 'error' as const } : c.id === 'title' ? { ...c, status: 'warning' as const } : c));
    const s = summarize(checks);
    expect(s.counts).toEqual({ errors: 4, warnings: 1, passed: 32, notMeasured: 0 });
    expect(s.groups.map(g => g.id)).toEqual(GROUPS.map(g => g.id));
    expect(s.groups.find(g => g.id === 'local')!.score).toBe(0);
    // On-page weights 3+2+2+2+2+3 = 14; the title (3) earns half: 12.5 / 14 = 89.
    expect(s.groups.find(g => g.id === 'onpage')!.score).toBe(89);
    expect(s.subScores.map(x => x.label)).toEqual(['Technical SEO', 'On-page', 'Local SEO', 'AI readiness']);
    expect(s.subScores.map(x => x.score)).toEqual([100, 89, 0, 100]);
    // Every group belongs to exactly one sub-score.
    expect(SUB_SCORES.flatMap(x => x.groups).sort()).toEqual(GROUPS.map(g => g.id).sort());
    // Site health: 77 possible, 9 lost on Local SEO and 1.5 on the title.
    expect(CHECKS.reduce((n, c) => n + c.weight, 0)).toBe(77);
    expect(s.score).toBe(Math.round(((77 - 9 - 1.5) / 77) * 100));
  });
  it('fix these first: the check that costs the most points first, then the one on more pages', () => {
    const list = [check('small_warn', 'warning', 1, 9), check('big_err', 'error', 3, 1), check('mid_err', 'error', 2, 1), check('big_warn', 'warning', 3, 5), check('ok', 'pass', 3), check('big_warn_more', 'warning', 3, 8), check('nm', 'not_measured', 3)];
    expect(fixFirst(list).map(c => c.id)).toEqual(['big_err', 'mid_err', 'big_warn_more', 'big_warn', 'small_warn']);
    expect(lostPoints(list[1])).toBe(3);
    expect(lostPoints(list[3])).toBe(1.5);
  });
  it('errors and warnings per page', () => {
    const a = check('a', 'error', 3); a.pages = [{ url: 'u1' }, { url: 'u2' }];
    const b = check('b', 'warning', 1); b.pages = [{ url: 'u1' }];
    const c = check('c', 'pass', 1); c.pages = [{ url: 'u1' }];
    expect([...pageIssueCounts([a, b, c])]).toEqual([['u1', { errors: 1, warnings: 1 }], ['u2', { errors: 1, warnings: 0 }]]);
  });
});

describe('Core Web Vitals (optional PageSpeed key)', () => {
  it('without the key nothing is requested and nothing is made up', async () => {
    const before = process.env.PAGESPEED_API_KEY;
    delete process.env.PAGESPEED_API_KEY;
    let called = 0;
    const r = await measureCwv('https://x.test/', (async () => { called++; return new Response('{}'); }) as unknown as typeof fetch);
    expect(r).toEqual({ cwv: null, note: CWV_NO_KEY });
    expect(called).toBe(0);
    if (before) process.env.PAGESPEED_API_KEY = before;
  });
  it('real-visitor data is used when Google has it, the lab test otherwise', () => {
    expect(parsePageSpeed({ loadingExperience: { metrics: { LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2300 }, INTERACTION_TO_NEXT_PAINT: { percentile: 180 }, CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 7 } } } }))
      .toEqual({ lcpMs: 2300, inpMs: 180, cls: 0.07, source: 'field' });
    expect(parsePageSpeed({ lighthouseResult: { audits: { 'largest-contentful-paint': { numericValue: 3100.4 }, 'cumulative-layout-shift': { numericValue: 0.12 } } } }))
      .toEqual({ lcpMs: 3100.4, inpMs: null, cls: 0.12, source: 'lab' });
    expect(parsePageSpeed({})).toBeNull();
  });
  it('with a key: one request, and an error from Google is "not measured"', async () => {
    const before = process.env.PAGESPEED_API_KEY;
    process.env.PAGESPEED_API_KEY = 'test-key';
    const urls: string[] = [];
    const ok = await measureCwv('https://x.test/', (async (u: string) => { urls.push(u); return Response.json({ lighthouseResult: { audits: { 'largest-contentful-paint': { numericValue: 2000 } } } }); }) as unknown as typeof fetch);
    expect(ok.cwv).toEqual({ lcpMs: 2000, inpMs: null, cls: null, source: 'lab' });
    expect(urls.length).toBe(1);
    expect(urls[0]).toContain('strategy=mobile');
    const bad = await measureCwv('https://x.test/', (async () => new Response('no', { status: 429 })) as unknown as typeof fetch);
    expect(bad).toEqual({ cwv: null, note: 'Not measured: Google PageSpeed answered with an error (HTTP 429).' });
    if (before) process.env.PAGESPEED_API_KEY = before; else delete process.env.PAGESPEED_API_KEY;
  });
});
