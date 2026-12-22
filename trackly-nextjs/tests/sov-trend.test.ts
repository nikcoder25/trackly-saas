import { describe, it, expect } from 'vitest';
import { buildTrendPoints, latestChange, pointsFor, shortDay, labelIndexes, engineChange } from '@/lib/sov-trend';

const day = (d: string) => `${d}T15:00:00.000Z`;
function run(id: string, time: string, found: number, answered: number, failed = 0, extra: Record<string, unknown> = {}) {
  const allResults = [
    ...Array.from({ length: answered }, (_, i) => ({ platform: 'ChatGPT', mentioned: i < found })),
    ...Array.from({ length: failed }, () => ({ platform: 'Perplexity', error: true, errorMessage: 'HTTP 402' })),
  ];
  return { id, time, allResults, ...extra };
}

describe('Trend points', () => {
  it('starts at the first real scan, adding archived scans older than the stored ones', () => {
    const runs = [run('r3', day('2026-12-03'), 3, 10), run('r4', day('2026-12-06'), 4, 10)];
    const archived = [
      { id: 'a1', t: Date.parse(day('2026-11-25')), found: 2, answered: 10, failed: 0 },
      { id: 'r3', t: Date.parse(day('2026-12-03')), found: 3, answered: 10, failed: 0 },
      { id: 'a0', t: Date.parse(day('2026-11-28')), found: 0, answered: 0, failed: 10 },
    ];
    const pts = buildTrendPoints(runs, archived);
    expect(pts.map(p => p.id)).toEqual(['a1', 'r3', 'r4']);
    expect(pts.map(p => p.sov)).toEqual([20, 30, 40]);
    expect(shortDay(pts[0].t)).toBe('Nov 25');
  });

  it('scores each point with the shared rule: failed answers out', () => {
    const pts = buildTrendPoints([run('r1', day('2026-12-01'), 5, 10, 10)]);
    expect(pts[0]).toMatchObject({ sov: 50, answered: 10, failed: 10 });
  });

  it('leaves watchdog and emergency stamps out', () => {
    const pts = buildTrendPoints([run('r1', day('2026-12-01'), 5, 10), run('r2', day('2026-12-02'), 0, 2, 0, { watchdogReap: true })]);
    expect(pts.map(p => p.id)).toEqual(['r1']);
  });

  it('change vs the previous scan matches the Overview rule', () => {
    expect(latestChange([run('a', day('2026-12-01'), 3, 10), run('b', day('2026-12-04'), 5, 10)])).toMatchObject({ sov: 50, delta: 20, hasPrev: true });
    expect(latestChange([run('a', day('2026-12-01'), 0, 0, 5), run('b', day('2026-12-04'), 5, 10)])).toMatchObject({ sov: 50, delta: 0 });
    expect(latestChange([run('b', day('2026-12-04'), 5, 10)])).toMatchObject({ sov: 50, delta: 0, hasPrev: false });
    expect(latestChange([])).toMatchObject({ sov: null });
  });

  it('filters 7/30/90 day ranges and keeps the latest point when the range is empty', () => {
    const now = Date.parse(day('2026-12-22'));
    const pts = [Date.parse(day('2026-09-01')), Date.parse(day('2026-12-01')), Date.parse(day('2026-12-20'))].map(t => ({ t }));
    expect(pointsFor(pts, 7, now)).toHaveLength(1);
    expect(pointsFor(pts, 30, now)).toHaveLength(2);
    expect(pointsFor(pts, 90, now)).toHaveLength(2);
    expect(pointsFor([pts[0]], 7, now)).toEqual([pts[0]]);
  });

  it('shows few labels, always first and last', () => {
    expect(labelIndexes(30, 5)).toEqual([0, 7, 15, 22, 29]);
    expect(labelIndexes(2, 5)).toEqual([0, 1]);
    expect(labelIndexes(1, 5)).toEqual([0]);
  });

  it('describes engine change in plain words', () => {
    expect(engineChange(95, 95).label).toBe('Steady');
    expect(engineChange(95, 95).text).toBe('95% in the last scan, same as the scan before.');
    expect(engineChange(60, 40).label).toBe('Up 20 points');
    expect(engineChange(30, null).dir).toBe('first');
    for (const c of [engineChange(1, 0), engineChange(0, 30)]) expect(c.text).not.toMatch(/\u2014/);
  });
});
