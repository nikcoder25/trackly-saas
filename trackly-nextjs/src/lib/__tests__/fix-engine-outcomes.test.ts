/**
 * Fix Engine - outcome pass + regression watch (schema/engine/GSC mocked).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const state = vi.hoisted(() => ({
  due: [] as any[],
  due14: [] as any[],
  stale: [] as any[],
  unverifiedShipped: [] as any[],
  liveMetrics: { clicks: 60, impressions: 1200, ctr: 0.05, position: 8 } as any,
  siteMetrics: null as any,
  recheckResult: 'verified' as string,
  measuredRevert: false,
  revertable: true,
  revertCalls: [] as string[],
  updates: [] as { id: string; patch: any }[],
  events: [] as { fixId: string | null; event: string; detail: any }[],
}));

vi.mock('@/lib/fix-engine/schema', () => ({
  findFixesDueOutcome: vi.fn(async () => state.due),
  findFixesDueCheck14: vi.fn(async () => state.due14),
  findStaleVerifiedFixes: vi.fn(async () => state.stale),
  findUnverifiedShippedFixes: vi.fn(async () => state.unverifiedShipped),
  updateFix: vi.fn(async (id: string, patch: any) => { state.updates.push({ id, patch }); }),
  logFixEvent: vi.fn(async (fixId: string | null, _b: string, _u: unknown, event: string, detail: any) => { state.events.push({ fixId, event, detail }); }),
}));
vi.mock('@/lib/fix-engine/engine', () => ({
  getOwnerId: vi.fn(async () => 'owner1'),
  recheckFix: vi.fn(async (id: string) => ({ id, status: state.recheckResult })),
  revertFix: vi.fn(async (id: string) => { state.revertCalls.push(id); return { id, status: 'reverted' }; }),
}));
vi.mock('@/lib/fix-engine/registry', () => ({
  getModule: vi.fn(() => ({ key: 'm', revert: state.revertable ? async () => ({ ok: true, detail: {} }) : undefined })),
}));
vi.mock('@/lib/fix-engine/automation', () => ({
  getAutomation: vi.fn(async () => ({ measuredRevert: state.measuredRevert })),
}));
vi.mock('@/lib/fix-engine/notify', () => ({ notifyBrand: vi.fn(async () => ({ ok: true, channel: 'webhook' })) }));
vi.mock('@/lib/fix-engine/page-metrics', () => ({
  PAGE_METRICS_WINDOW_DAYS: 28,
  fetchUrlMetricsLive: vi.fn(async () => (state.liveMetrics ? { url: 'u', ...state.liveMetrics, fetchedAt: 'now' } : null)),
  // Site-wide control for the same window. Null by default so these tests
  // keep exercising the raw-delta path; set state.siteMetrics to exercise
  // the baseline-adjusted one.
  fetchSiteMetricsLive: vi.fn(async () => (state.siteMetrics ? { url: 's', ...state.siteMetrics, fetchedAt: 'now' } : null)),
}));

import { runOutcomePass, runRegressionWatch, runShipVerifyPass, runCheck14Pass, compareCheck14 } from '@/lib/fix-engine/outcomes';
import { recheckFix } from '@/lib/fix-engine/engine';

beforeEach(() => {
  state.due = [{ id: 'f1', brandId: 'b1', moduleKey: 'title-rewrite', targetUrl: 'https://a.com/p', gscBefore: { ctr: 0.04, impressions: 1000, at: '2026-06-01' } }];
  state.due14 = [{ id: 'c1', brandId: 'b1', moduleKey: 'title-rewrite', targetUrl: 'https://a.com/p', gscBefore: { clicks: 56, impressions: 2800, ctr: 0.02, position: 9, at: '2026-06-01' } }];
  state.stale = [{ id: 'v1', brandId: 'b1', moduleKey: 'title-rewrite', targetUrl: 'https://a.com/p', status: 'verified' }];
  state.unverifiedShipped = [{ id: 's1', brandId: 'b1', moduleKey: 'title-rewrite', targetUrl: 'https://a.com/p', status: 'shipped' }];
  state.liveMetrics = { clicks: 60, impressions: 1200, ctr: 0.05, position: 8 };
  state.siteMetrics = null;
  state.recheckResult = 'verified';
  state.measuredRevert = false; state.revertable = true; state.revertCalls = [];
  state.updates = []; state.events = [];
  vi.clearAllMocks();
});

describe('runOutcomePass', () => {
  it('stores gscAfter and logs the CTR delta', async () => {
    const r = await runOutcomePass();
    expect(r.measured).toBe(1);
    expect(r.improved).toBe(1);
    expect(state.updates[0].patch.gscAfter.ctr).toBe(0.05);
    const ev = state.events.find((e) => e.event === 'outcome.measured')!;
    expect(ev.detail.ctrDelta).toBeCloseTo(0.25);
  });

  it('records unavailable when GSC has no data for the URL', async () => {
    state.liveMetrics = null;
    const r = await runOutcomePass();
    expect(r.measured).toBe(1);
    expect(state.updates[0].patch.gscAfter.unavailable).toBe(true);
    expect(state.events.find((e) => e.event === 'outcome.measured')!.detail.ctrDelta).toBeNull();
  });
});

describe('measured auto-revert', () => {
  const bigDrop = { clicks: 20, impressions: 1100, ctr: 0.025, position: 9 }; // 0.04 → 0.025 = -37%

  it('auto-reverts a big, well-fed CTR drop when Measured mode is on', async () => {
    state.measuredRevert = true;
    state.liveMetrics = bigDrop;
    const r = await runOutcomePass();
    expect(r.reverted).toBe(1);
    expect(state.revertCalls).toEqual(['f1']);
    expect(state.events.map((e) => e.event)).toContain('outcome.autoreverted');
  });

  it('does NOT revert when the whole site fell just as hard', async () => {
    // The regression this guards: a core update or a seasonal trough drags
    // every page down together. Judged on the raw page delta the fix looks
    // like a 37% failure and gets un-shipped; judged against the site's own
    // trend it merely moved with the market, and should be left alone.
    state.measuredRevert = true;
    state.due = [{
      id: 'f1', brandId: 'b1', moduleKey: 'title-rewrite', targetUrl: 'https://a.com/p',
      gscBefore: { ctr: 0.04, impressions: 1000, at: '2026-06-01', site: { ctr: 0.04 } },
    }];
    state.liveMetrics = bigDrop;           // page 0.04 → 0.025  (-37%)
    state.siteMetrics = { clicks: 100, impressions: 50_000, ctr: 0.025, position: 12 }; // site -37% too

    const r = await runOutcomePass();
    expect(r.reverted).toBe(0);
    expect(state.revertCalls).toEqual([]);

    const measured = state.events.find((e) => e.event === 'outcome.measured')!;
    expect(measured.detail.baselineAdjusted).toBe(true);
    expect(measured.detail.ctrDelta).toBeCloseTo(0, 5);       // neutral once adjusted
    expect(measured.detail.rawCtrDelta).toBeLessThan(-0.3);   // raw still looks terrible
  });

  it('still reverts a page that fell while the site held steady', async () => {
    state.measuredRevert = true;
    state.due = [{
      id: 'f1', brandId: 'b1', moduleKey: 'title-rewrite', targetUrl: 'https://a.com/p',
      gscBefore: { ctr: 0.04, impressions: 1000, at: '2026-06-01', site: { ctr: 0.04 } },
    }];
    state.liveMetrics = bigDrop;
    state.siteMetrics = { clicks: 100, impressions: 50_000, ctr: 0.04, position: 12 }; // site flat

    const r = await runOutcomePass();
    expect(r.reverted).toBe(1);
    expect(state.revertCalls).toEqual(['f1']);
  });

  it('does nothing when Measured mode is off (default)', async () => {
    state.liveMetrics = bigDrop;
    const r = await runOutcomePass();
    expect(r.reverted).toBe(0);
    expect(state.revertCalls).toEqual([]);
  });

  it('never reverts on a small drop, a non-revertable module, or thin traffic', async () => {
    state.measuredRevert = true;
    // Small drop (-12%, above the -20% threshold)
    state.liveMetrics = { clicks: 40, impressions: 1100, ctr: 0.035, position: 9 };
    expect((await runOutcomePass()).reverted).toBe(0);
    // Non-revertable module
    state.liveMetrics = bigDrop; state.revertable = false;
    expect((await runOutcomePass()).reverted).toBe(0);
    // Thin traffic in the after window (< 300 impressions)
    state.revertable = true;
    state.liveMetrics = { clicks: 5, impressions: 150, ctr: 0.025, position: 9 };
    expect((await runOutcomePass()).reverted).toBe(0);
    expect(state.revertCalls).toEqual([]);
  });
});

describe('runShipVerifyPass', () => {
  it('re-verifies shipped fixes and counts the ones that flip to verified', async () => {
    const r = await runShipVerifyPass();
    expect(r).toEqual({ checked: 1, verified: 1 });
    expect(recheckFix).toHaveBeenCalledWith('s1', 'b1', null);
  });

  it('counts a still-cached page as checked but not verified', async () => {
    state.recheckResult = 'shipped'; // live page still shows the old value
    const r = await runShipVerifyPass();
    expect(r).toEqual({ checked: 1, verified: 0 });
  });

  it('does nothing when no shipped fixes are pending verification', async () => {
    state.unverifiedShipped = [];
    const r = await runShipVerifyPass();
    expect(r).toEqual({ checked: 0, verified: 0 });
    expect(recheckFix).not.toHaveBeenCalled();
  });
});

describe('runRegressionWatch', () => {
  it('does not flag fixes that re-verify', async () => {
    const r = await runRegressionWatch();
    expect(r).toEqual({ checked: 1, regressed: 0 });
    expect(state.events.filter((e) => e.event === 'regression.detected')).toHaveLength(0);
  });

  it('flags fixes whose recheck comes back un-verified', async () => {
    state.recheckResult = 'shipped';
    const r = await runRegressionWatch();
    expect(r).toEqual({ checked: 1, regressed: 1 });
    const ev = state.events.find((e) => e.event === 'regression.detected')!;
    expect(ev.fixId).toBe('v1');
    expect(ev.detail.module).toBe('title-rewrite');
  });
});

describe('compareCheck14', () => {
  it('normalises per day: 28d baseline vs 14d window', () => {
    // 2 clicks/day before, 3 clicks/day after = +50%.
    const r = compareCheck14({ clicks: 56, impressions: 2800, ctr: 0.02, position: 9 }, { clicks: 42, impressions: 1400, ctr: 0.03, position: 7 });
    expect(r.clicksPerDayDelta).toBeCloseTo(0.5);
    expect(r.impressionsPerDayDelta).toBeCloseTo(0);
    expect(r.positionDelta).toBe(2);
    expect(r.verdict).toBe('up');
  });
  it('flags a drop', () => {
    const r = compareCheck14({ clicks: 56, impressions: 2800, position: 5 }, { clicks: 14, impressions: 1400, position: 6 });
    expect(r.verdict).toBe('down');
  });
  it('flat within noise, position breaks the tie', () => {
    expect(compareCheck14({ clicks: 56, impressions: 2800, position: 5 }, { clicks: 29, impressions: 1400, position: 5.2 }).verdict).toBe('flat');
    expect(compareCheck14({ clicks: 56, impressions: 2800, position: 8 }, { clicks: 29, impressions: 1400, position: 6.5 }).verdict).toBe('up');
  });
  it('thin when impressions are too low or data missing', () => {
    expect(compareCheck14({ clicks: 1, impressions: 40 }, { clicks: 1, impressions: 20 }).verdict).toBe('thin');
    expect(compareCheck14(null, { clicks: 1, impressions: 999 }).verdict).toBe('thin');
  });
});

describe('runCheck14Pass', () => {
  it('stores the 14-day reading and logs an event', async () => {
    state.liveMetrics = { clicks: 42, impressions: 1400, ctr: 0.03, position: 7 };
    const r = await runCheck14Pass();
    expect(r).toMatchObject({ checked: 1, up: 1 });
    const u = state.updates.find((x) => x.id === 'c1');
    expect(u?.patch.gscCheck14).toMatchObject({ clicks: 42, windowDays: 14, verdict: 'up', positionDelta: 2 });
    expect(state.events.map((e) => e.event)).toContain('outcome.check14');
  });
  it('records unavailable when GSC has no row for the page', async () => {
    state.liveMetrics = null;
    const r = await runCheck14Pass();
    expect(r).toMatchObject({ checked: 1, thin: 1 });
    expect(state.updates[0].patch.gscCheck14).toMatchObject({ unavailable: true, verdict: 'thin' });
  });
});
