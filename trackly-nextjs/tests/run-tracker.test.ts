/**
 * Per-brand scan tracking (src/lib/run-tracker.ts).
 *
 * Bug this guards: "Retry failed" on a brand, switch to another brand and
 * back, and the page looked idle as if the scan had stopped. Live progress
 * was one global slot that a brand switch wiped, and nothing asked the
 * server again.
 *
 * Covered: switch away and back mid-run, refresh mid-run, two brands running
 * at once, double click on retry, and a run that ended while nobody watched.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RunTracker, ACTIVE_RUNS_KEY, LEGACY_ACTIVE_RUN_KEY } from '@/lib/run-tracker';
import { stillFailedPairs } from '@/lib/run-merge';
import { lastRunMs, lastScanMs } from '@/components/dashboard/v3/hooks';

interface ServerRun {
  id: string; brandId: string; status: 'running' | 'done' | 'error';
  total: number; results: Array<{ platform: string; query: string; mentioned: boolean }>;
  startedAt: string; body: unknown;
}

/** In-memory stand-in for /run, /run-status and /run-status/:runId. */
function fakeServer() {
  const runs: ServerRun[] = [];
  const calls: Array<{ method: string; url: string }> = [];
  let seq = 0;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const active = (brandId: string) => runs.find(r => r.brandId === brandId && r.status === 'running');
  const latest = (brandId: string) => [...runs].reverse().find(r => r.brandId === brandId);

  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method || 'GET';
    calls.push({ method, url });
    let m = url.match(/^\/api\/brands\/([^/]+)\/run\?/);
    if (m && method === 'POST') {
      // Same rule as the real route: one running row per brand.
      if (active(m[1])) return json({ error: 'A run is already in progress for this brand. Please wait for it to finish.' }, 409);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      const total = body?.pairs ? body.pairs.length : 10;
      const run: ServerRun = { id: `run_${++seq}`, brandId: m[1], status: 'running', total, results: [], startedAt: new Date().toISOString(), body };
      runs.push(run);
      return json({ runId: run.id, totalExpected: total, queries: ['q'], platforms: ['ChatGPT'] });
    }
    m = url.match(/^\/api\/brands\/([^/]+)\/run-status$/);
    if (m) {
      const run = active(m[1]) || latest(m[1]);
      if (!run) return json({ status: 'none', brandId: m[1] });
      return json({ status: run.status, runId: run.id, brandId: run.brandId, totalExpected: run.total,
        received: run.results.length, foundCount: run.results.filter(r => r.mentioned).length, errorCount: 0, startedAt: run.startedAt });
    }
    m = url.match(/^\/api\/brands\/([^/]+)\/run-status\/([^/?]+)\?since=(\d+)$/);
    if (m) {
      const run = runs.find(r => r.id === m![2] && r.brandId === m![1]);
      if (!run) return json({ error: 'Run not found' }, 404);
      const since = Number(m[3]);
      return json({
        status: run.status, runId: run.id, received: run.results.length, totalExpected: run.total,
        foundCount: run.results.filter(r => r.mentioned).length, errorCount: 0,
        results: run.results.slice(since), totalResults: run.results.length,
        ...(run.status === 'done' ? { finalData: { sov: 50, totalM: run.results.filter(r => r.mentioned).length, totalQ: run.results.length } } : {}),
      });
    }
    return json({ error: 'not found' }, 404);
  });

  return {
    fetchFn, runs, calls,
    posts: () => calls.filter(c => c.method === 'POST'),
    polls: (runId: string) => calls.filter(c => c.url.includes(`/run-status/${runId}?`)),
    progress(brandId: string, n: number) {
      const run = active(brandId)!;
      for (let i = 0; i < n; i++) run.results.push({ platform: 'ChatGPT', query: `q${run.results.length}`, mentioned: true });
    },
    finish(brandId: string) { active(brandId)!.status = 'done'; },
  };
}

function memoryStorage(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
    data,
  };
}

function makeTracker(server: ReturnType<typeof fakeServer>, storage = memoryStorage()) {
  const onComplete = vi.fn();
  const onChange = vi.fn();
  const tracker = new RunTracker({ fetch: server.fetchFn as never, onChange, onComplete, storage });
  return { tracker, onComplete, onChange, storage };
}

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const RETRY = { pairs: [{ platform: 'Grok', query: 'best crm' }, { platform: 'Grok', query: 'top crm' }], mergeIntoRunId: 'scan_1' };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('switch away and back mid-run', () => {
  it('keeps the retry progress of the first brand while another brand is on screen', async () => {
    const server = fakeServer();
    const { tracker } = makeTracker(server);

    await tracker.start({ brandId: 'A', options: { ...RETRY, brandId: 'A' } });
    server.progress('A', 1);
    await tick(2600);
    expect(tracker.get('A')).toMatchObject({ running: true, received: 1, totalExpected: 2, brandId: 'A' });

    // Switch to brand B: it is idle, and it never shows A's numbers.
    await tracker.sync('B');
    expect(tracker.get('B')).toMatchObject({ running: false, status: 'idle', received: 0 });
    expect(tracker.isBusy('B')).toBe(false);

    // A keeps moving while B is on screen.
    server.progress('A', 1);
    await tick(3000);

    // Switch back to A: still live, with the progress made meanwhile.
    await tracker.sync('A');
    expect(tracker.get('A')).toMatchObject({ running: true, received: 2, runId: 'run_1' });
    expect(tracker.get('A').results).toHaveLength(2);
    expect(tracker.isBusy('A')).toBe(true);
    // Already tracked in memory: no second status lookup and no second loop.
    expect(server.calls.filter(c => c.url === '/api/brands/A/run-status')).toHaveLength(0);
    tracker.dispose();
  });

  it('shows a run started somewhere else (cron, another tab) when the brand is opened', async () => {
    const server = fakeServer();
    await server.fetchFn('/api/brands/A/run?x=1', { method: 'POST' });
    server.progress('A', 4);
    const { tracker } = makeTracker(server);

    expect(tracker.get('A').running).toBe(false);
    await tracker.sync('A');
    expect(tracker.get('A')).toMatchObject({ running: true, runId: 'run_1', received: 4, totalExpected: 10 });
    await tick(100);
    expect(server.polls('run_1').length).toBeGreaterThan(0);
    tracker.dispose();
  });

  it('reloads the answers when the run finished while the user was away', async () => {
    const server = fakeServer();
    const { tracker, onComplete } = makeTracker(server);
    await tracker.start({ brandId: 'A', options: RETRY });
    await tracker.sync('B');
    server.progress('A', 2);
    server.finish('A');
    await tick(2600);
    expect(tracker.get('A')).toMatchObject({ running: false, status: 'done' });
    expect(onComplete).not.toHaveBeenCalled();
    await tick(2600);
    expect(onComplete).toHaveBeenCalledWith('A');
    // Back on A: idle again, so Retry failed and Scan now are usable.
    expect(tracker.get('A')).toMatchObject({ running: false, status: 'idle' });
    expect(tracker.isBusy('A')).toBe(false);
    tracker.dispose();
  });
});

describe('refresh mid-run', () => {
  it('resumes polling the same run after a page reload', async () => {
    const server = fakeServer();
    const first = makeTracker(server);
    await first.tracker.start({ brandId: 'A', options: RETRY });
    server.progress('A', 1);
    await tick(2600);
    first.tracker.dispose(); // the page goes away, the server run carries on

    const pollsBefore = server.polls('run_1').length;
    const second = makeTracker(server, first.storage);
    expect(second.tracker.get('A').running).toBe(false);
    await second.tracker.resumeKnown();
    expect(second.tracker.get('A')).toMatchObject({ running: true, runId: 'run_1', received: 1, totalExpected: 2, statusText: 'Resuming active run...' });

    server.progress('A', 1);
    await tick(2600);
    expect(server.polls('run_1').length).toBeGreaterThan(pollsBefore);
    expect(second.tracker.get('A').received).toBe(2);
    // No new run was started, so nothing was charged again.
    expect(server.posts()).toHaveLength(1);
    second.tracker.dispose();
  });

  it('resumes without any saved hint, from the server alone', async () => {
    const server = fakeServer();
    const first = makeTracker(server);
    await first.tracker.start({ brandId: 'A' });
    first.tracker.dispose();

    const second = makeTracker(server); // fresh storage: cookie clear, other browser
    await second.tracker.sync('A');
    expect(second.tracker.get('A')).toMatchObject({ running: true, runId: 'run_1' });
    second.tracker.dispose();
  });

  it('loads fresh data when the run ended while the page was closed', async () => {
    const server = fakeServer();
    const first = makeTracker(server);
    await first.tracker.start({ brandId: 'A', options: RETRY });
    first.tracker.dispose();
    server.progress('A', 2);
    server.finish('A');

    const second = makeTracker(server, first.storage);
    await second.tracker.resumeKnown();
    expect(second.tracker.get('A').running).toBe(false);
    expect(second.onComplete).toHaveBeenCalledWith('A');
    expect(second.storage.data.has(ACTIVE_RUNS_KEY)).toBe(false);
    second.tracker.dispose();
  });

  it('picks up the old single-run storage key once', async () => {
    const server = fakeServer();
    await server.fetchFn('/api/brands/A/run?x=1', { method: 'POST' });
    const storage = memoryStorage({ [LEGACY_ACTIVE_RUN_KEY]: JSON.stringify({ runId: 'run_1', brandId: 'A', startedAt: Date.now() }) });
    const { tracker } = makeTracker(server, storage);
    await tracker.resumeKnown();
    expect(tracker.get('A').running).toBe(true);
    expect(storage.data.has(LEGACY_ACTIVE_RUN_KEY)).toBe(false);
    tracker.dispose();
  });
});

describe('two brands running at once', () => {
  it('tracks each brand on its own and never mixes progress', async () => {
    const server = fakeServer();
    const { tracker, onComplete } = makeTracker(server);
    await tracker.start({ brandId: 'A' });
    await tracker.start({ brandId: 'B', options: RETRY });
    expect(server.posts()).toHaveLength(2);
    expect(tracker.runningBrandIds().sort()).toEqual(['A', 'B']);

    server.progress('A', 3);
    server.progress('B', 1);
    await tick(2600);
    expect(tracker.get('A')).toMatchObject({ running: true, runId: 'run_1', received: 3, totalExpected: 10 });
    expect(tracker.get('B')).toMatchObject({ running: true, runId: 'run_2', received: 1, totalExpected: 2 });
    expect(tracker.get('A').results).toHaveLength(3);
    expect(tracker.get('B').results).toHaveLength(1);

    // B finishes; A is untouched and still running.
    server.progress('B', 1);
    server.finish('B');
    await tick(5200);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith('B');
    expect(tracker.get('B').running).toBe(false);
    expect(tracker.get('A')).toMatchObject({ running: true, received: 3 });
    expect(tracker.runningBrandIds()).toEqual(['A']);
    tracker.dispose();
  });
});

describe('double click on retry', () => {
  it('asks for credits once and starts one run', async () => {
    const server = fakeServer();
    const { tracker } = makeTracker(server);
    let allow!: (ok: boolean) => void;
    const confirm = vi.fn(() => new Promise<boolean>(r => { allow = r; }));

    const a = tracker.start({ brandId: 'A', options: RETRY, confirm });
    const b = tracker.start({ brandId: 'A', options: RETRY, confirm });
    expect(tracker.isBusy('A')).toBe(true);
    allow(true);
    await Promise.all([a, b]);

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(server.posts()).toHaveLength(1);
    expect(server.runs).toHaveLength(1);
    expect((server.runs[0].body as typeof RETRY).mergeIntoRunId).toBe('scan_1');
    tracker.dispose();
  });

  it('ignores another click while the run is in flight', async () => {
    const server = fakeServer();
    const { tracker } = makeTracker(server);
    await tracker.start({ brandId: 'A', options: RETRY });
    await tracker.start({ brandId: 'A', options: RETRY });
    await tracker.start({ brandId: 'A' });
    expect(server.posts()).toHaveLength(1);
    tracker.dispose();
  });

  it('frees the button again when the credit check is cancelled', async () => {
    const server = fakeServer();
    const { tracker } = makeTracker(server);
    await tracker.start({ brandId: 'A', options: RETRY, confirm: async () => false });
    expect(server.posts()).toHaveLength(0);
    expect(tracker.isBusy('A')).toBe(false);
    await tracker.start({ brandId: 'A', options: RETRY, confirm: async () => true });
    expect(server.posts()).toHaveLength(1);
    tracker.dispose();
  });

  it('follows the run already in flight when the server refuses a duplicate (409)', async () => {
    const server = fakeServer();
    await server.fetchFn('/api/brands/A/run?x=1', { method: 'POST' }); // first click, from another tab
    const { tracker } = makeTracker(server);
    await tracker.start({ brandId: 'A', options: RETRY });
    expect(server.runs).toHaveLength(1); // the duplicate created nothing
    expect(tracker.get('A')).toMatchObject({ running: true, runId: 'run_1', status: 'running' });
    tracker.dispose();
  });

  it('shows fresh answers when the server says the retry was already done', async () => {
    const server = fakeServer();
    server.fetchFn.mockImplementationOnce(async () => new Response(
      JSON.stringify({ error: 'These answers were already retried. Nothing is left to retry.', code: 'retry.nothing_failed' }), { status: 409 }));
    const { tracker, onComplete } = makeTracker(server);
    await tracker.start({ brandId: 'A', options: RETRY });
    expect(tracker.get('A')).toMatchObject({ running: false, status: 'error', errorMsg: 'retry_done' });
    expect(onComplete).toHaveBeenCalledWith('A');
    tracker.dispose();
  });
});

describe('server guard: stillFailedPairs', () => {
  const runs = [{
    id: 'scan_1',
    allResults: [
      { platform: 'Grok', query: 'Best CRM', error: true },
      { platform: 'Grok', query: 'top crm', mentioned: true },
      { platform: 'ChatGPT', query: 'best crm', status: 'failed' },
    ],
  }];

  it('keeps only the rows the scan still shows as failed', () => {
    const pairs = [
      { platform: 'Grok', query: 'best crm' },
      { platform: 'Grok', query: 'top crm' },
      { platform: 'ChatGPT', query: 'best crm' },
    ];
    expect(stillFailedPairs(runs, 'scan_1', pairs)).toEqual([pairs[0], pairs[2]]);
  });

  it('leaves nothing to charge once an earlier retry fixed every row', () => {
    const fixed = [{ id: 'scan_1', allResults: [{ platform: 'Grok', query: 'best crm', mentioned: false }] }];
    expect(stillFailedPairs(fixed, 'scan_1', [{ platform: 'Grok', query: 'best crm' }])).toEqual([]);
  });

  it('does not filter when the scan is unknown, and keeps rows the scan never had', () => {
    const pairs = [{ platform: 'Gemini', query: 'new prompt' }];
    expect(stillFailedPairs(runs, 'nope', pairs)).toEqual(pairs);
    expect(stillFailedPairs(runs, 'scan_1', pairs)).toEqual(pairs);
  });
});

describe('top bar "Last scan" after a retry', () => {
  it('uses the retry time, while the next automatic scan still counts from the scan itself', () => {
    const brand = { runs: [
      { id: 'scan_0', time: '2026-12-20T10:00:00Z' },
      { id: 'scan_1', time: '2026-12-22T10:00:00Z', retriedAt: '2026-12-24T09:30:00Z' },
    ] };
    expect(lastScanMs(brand)).toBe(new Date('2026-12-24T09:30:00Z').getTime());
    expect(lastRunMs(brand)).toBe(new Date('2026-12-22T10:00:00Z').getTime());
    expect(lastScanMs({ runs: [{ time: '2026-12-22T10:00:00Z' }] })).toBe(new Date('2026-12-22T10:00:00Z').getTime());
    expect(lastScanMs(null)).toBeNull();
  });
});
