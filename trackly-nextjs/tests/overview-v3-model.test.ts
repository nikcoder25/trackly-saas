import { describe, it, expect } from 'vitest';
import {
  sinceLine, pointsInRange, streakOf, yAxis, xTickIndexes, fmtDay, cleanDomain, rivalLabel, todaysMoves, listShort, type MoveRec,
} from '@/components/dashboard/v3/overview-model';
import { buildFromBrand } from '@/app/dashboard-v2/pages/overview';

const day = (iso: string) => new Date(iso).getTime();

describe('goal line and chart', () => {
  const history = [
    { t: day('2026-12-13T08:00:00Z'), sov: 24 }, { t: day('2026-12-16T08:00:00Z'), sov: 31 },
    { t: day('2026-12-21T08:00:00Z'), sov: 24 }, { t: day('2026-12-22T10:00:00Z'), sov: 33 },
  ];
  it('says the change since the first scan in the range', () => {
    const { pts } = pointsInRange(history, '21d', day('2026-12-22T12:00:00Z'));
    expect(sinceLine(pts)).toEqual({ dir: 'up', text: 'Up 9 points since 13 Dec (24% to 33%)' });
    expect(sinceLine([history[1], history[2]])?.text).toBe('Down 7 points since 16 Dec (31% to 24%)');
    expect(sinceLine([history[0]])).toBeNull();
  });
  it('falls back to the latest scan when the range is empty', () => {
    const r = pointsInRange(history, '7d', day('2027-03-01T00:00:00Z'));
    expect(r.empty).toBe(true);
    expect(r.pts).toHaveLength(1);
  });
  it('y axis is 0/25/50/75 and only adds 100 when needed', () => {
    expect(yAxis(70).ticks).toEqual([0, 25, 50, 75]);
    expect(yAxis(95).ticks).toEqual([0, 25, 50, 75, 100]);
  });
  it('counts scans without a drop', () => {
    expect(streakOf([{ sov: 30 }, { sov: 24 }, { sov: 31 }, { sov: 33 }, { sov: 33 }])).toBe(3);
  });
});

describe('rival names', () => {
  it('cleans names and keeps the domain', () => {
    expect(rivalLabel('bryant.com/en/us', 'Bryant')).toEqual({ name: 'Bryant', domain: 'bryant.com/en/us' });
    // Two entries for one company stay apart by their location path.
    expect(rivalLabel('aireserv.com/billings', 'x').name).toMatch(/^\S.* \(Billings\)$/);
    expect(rivalLabel('https://www.aireserv.com/', 'x').domain).toBe('aireserv.com');
    expect(rivalLabel('centralheatingandairmt.com', 'x').name).toBe('Central Heating And Air');
    expect(rivalLabel('Polar Air Pros', 'Polar Air Pros')).toEqual({ name: 'Polar Air Pros', domain: '' });
    expect(cleanDomain('https://platinumhvacllc.com/')).toBe('platinumhvacllc.com');
  });
});

describe("today's moves", () => {
  const now = new Date('2026-12-22T15:00:00');
  const rec = (id: string, severity: string, status = 'open', updated_at?: string): MoveRec => ({ id, title: id, severity, status, updated_at });
  it('takes the three most severe, and keeps a move ticked today', () => {
    const open = [rec('a', 'high'), rec('b', 'medium'), rec('c', 'low'), rec('d', 'medium')];
    const done = [rec('x', 'critical', 'done', '2026-12-22T09:00:00'), rec('old', 'critical', 'done', '2026-12-01T09:00:00')];
    expect(todaysMoves(open, done, now).map(m => m.id)).toEqual(['x', 'a', 'b']);
    expect(todaysMoves(open, [], now).map(m => m.id)).toEqual(['a', 'b', 'd']);
  });
  it('keeps a lower ranked move done today instead of dropping it', () => {
    const open = [rec('a', 'critical'), rec('b', 'high'), rec('c', 'high')];
    const done = [rec('low', 'low', 'done', '2026-12-22T09:00:00')];
    const moves = todaysMoves(open, done, now);
    expect(moves.map(m => m.id)).toEqual(['a', 'b', 'low']);
    expect(moves.filter(m => m.status === 'done')).toHaveLength(1);
  });
  it('lists engines briefly', () => {
    expect(listShort(['Perplexity', 'Grok'])).toBe('Perplexity and Grok');
    expect(listShort(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C and 2 more');
  });
});

describe('Overview data for a scan where two engines failed', () => {
  // 100 answered (28 positive), 40 failed: the failed rows are saved with
  // sentiment "neutral", which used to drag Positive tone from 28% to 20%.
  const allResults: Record<string, unknown>[] = [];
  const engines = ['ChatGPT', 'Claude', 'Gemini', 'Google AI Overview', 'Google AI Mode'];
  let pos = 0;
  for (const e of engines) for (let i = 0; i < 20; i++) {
    const positive = pos < 28 && i % 2 === 0;
    if (positive) pos++;
    allResults.push({ query: `q${i}`, platform: e, mentioned: i < 9, sentiment: positive ? 'positive' : 'neutral' });
  }
  for (const e of ['Perplexity', 'Grok']) for (let i = 0; i < 20; i++) {
    allResults.push({ query: `q${i}`, platform: e, mentioned: false, sentiment: 'neutral', error: true, errorMessage: 'HTTP 401 quota' });
  }
  const run = { id: 'r1', time: new Date().toISOString(), sov: 32, totalM: 45, totalQ: 140, allResults, platforms: {} };
  const data = buildFromBrand({ id: 'b1', name: 'Platinum HVAC LLC', runs: [run], queries: [], competitors: [] }, null);

  it('Positive tone matches the API: positive out of answered answers', () => {
    expect(pos).toBe(28);
    expect(data.positivePct).toBe(28);
  });
  it('the questions grid and engine cards include all seven engines', () => {
    expect(Object.keys(data.grid?.[0].engines || {}).sort()).toEqual([...engines, 'Perplexity', 'Grok'].sort());
    expect(data.engines?.map(e => e.name)).toHaveLength(7);
    expect(data.engines?.filter(e => e.state === 'no-answers').map(e => e.name)).toEqual(['Perplexity', 'Grok']);
    // Shared rule: failed answers are not in the total.
    expect(data.answersTotal).toBe(100);
    expect(data.answersFailed).toBe(40);
  });
  it('the headline score is named / answers that came back (45 of 100)', () => {
    expect(data.sov).toBe(45);
    expect(data.score).toMatchObject({ found: 45, answered: 100, failed: 40, asked: 140, sov: 45 });
  });
});

describe('xTickIndexes', () => {
  const at = (iso: string) => new Date(iso).getTime();
  it('prints a date once when two scans share a day', () => {
    const times = [at('2026-12-18T09:00:00Z'), at('2026-12-20T08:00:00Z'), at('2026-12-20T15:00:00Z'), at('2026-12-22T09:00:00Z')];
    const idx = xTickIndexes(times, 1);
    const labels = idx.map(i => fmtDay(times[i]));
    expect(labels).toEqual(['18 Dec', '20 Dec', '22 Dec']);
    expect(new Set(labels).size).toBe(labels.length);
  });
  it('keeps the latest point labelled when it shares a day with the scan before it', () => {
    const times = [at('2026-12-18T09:00:00Z'), at('2026-12-20T09:00:00Z'), at('2026-12-22T08:00:00Z'), at('2026-12-22T16:00:00Z')];
    expect(xTickIndexes(times, 1)).toEqual([0, 1, 3]);
  });
  it('labels one date when every scan is on the same day', () => {
    const times = [at('2026-12-22T08:00:00Z'), at('2026-12-22T12:00:00Z'), at('2026-12-22T16:00:00Z')];
    expect(xTickIndexes(times, 1)).toEqual([0]);
  });
  it('is unchanged when every scan is on its own day', () => {
    const times = [0, 1, 2, 3, 4, 5, 6].map(d => at('2026-12-01T10:00:00Z') + d * 86400_000);
    expect(xTickIndexes(times, 1)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(xTickIndexes(times, 3)).toEqual([0, 3, 6]);
    expect(xTickIndexes([at('2026-12-01T10:00:00Z')], 1)).toEqual([0]);
  });
});
