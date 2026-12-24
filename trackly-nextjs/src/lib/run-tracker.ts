/**
 * Per-brand scan tracking for the dashboard (full scans and retries).
 *
 * One slot per brand: its live progress, its poll loop and its queued
 * prompts. Nothing here is tied to the brand the user is looking at, so
 * switching brands never clears or mixes progress, and two brands can scan
 * at the same time. The server is the source of truth: `sync(brandId)` asks
 * it whether that brand has a run in flight and resumes polling if so.
 *
 * Framework-free on purpose (no React, injected fetch and storage) so the
 * behaviour is unit-tested without a DOM. RunContext is the thin React shell.
 */

export interface LiveResult {
  platform: string;
  query: string;
  mentioned: boolean;
  recommended?: boolean;
  sentiment?: string;
  model?: string;
  error?: boolean;
  errorMessage?: string;
  context?: string;
  citations?: string[];
  listPosition?: number | null;
  ts: number;
}

export interface RunLiveState {
  running: boolean;
  runId: string | null;
  brandId: string | null;
  received: number;
  totalExpected: number;
  foundCount: number;
  errorCount: number;
  startTime: number;
  status: 'idle' | 'running' | 'done' | 'error';
  statusText: string;
  errorMsg: string | null;
  results: LiveResult[];
  liveSov: number | null;
  // Additive secondary message shown alongside the running progress when
  // the run is healthy but slower than usual (3-10 min without progress).
  // Hard stalls (>10 min) flip into status: 'error' instead.
  slowWarning: string | null;
}

export interface StartRunOptions {
  auto?: boolean;
  queries?: string[];
  // Run a specific brand instead of the currently-selected one.
  brandId?: string;
  // Restrict the run to specific AI platforms instead of the brand's full selection.
  platforms?: string[];
  // Retry of failed rows: save the results into this earlier scan instead
  // of creating a new scan that only holds the re-run rows.
  mergeIntoRunId?: string;
  // Exact (engine, prompt) pairs to run instead of the queries x platforms grid.
  pairs?: Array<{ platform: string; query: string }>;
}

export const INITIAL_RUN_STATE: RunLiveState = {
  running: false, runId: null, brandId: null,
  received: 0, totalExpected: 0, foundCount: 0, errorCount: 0,
  startTime: 0, status: 'idle', statusText: '', errorMsg: null,
  results: [], liveSov: null, slowWarning: null,
};

/** Runs this browser is following, by brand. Only a hint: the server decides. */
export const ACTIVE_RUNS_KEY = 'livesov_active_runs';
/** Old single-run key, read once and dropped. */
export const LEGACY_ACTIVE_RUN_KEY = 'livesov_active_run';
/** State key used when a scan is asked for with no brand at all. */
export const NO_BRAND = '';

const HINT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SLOW_RUN_NUDGE_MS = 180_000;
const HARD_STALL_MS = 600_000;
const MAX_POLL_ERRORS = 20;

type Hint = { runId: string; startedAt: number };
type Storage = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };

export interface RunTrackerDeps {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Any brand's state changed: re-render. */
  onChange: () => void;
  /** A brand's run ended with saved data (or ended while nobody watched): reload that data. */
  onComplete: (brandId: string) => void;
  refreshCredits?: () => Promise<void> | void;
  storage?: Storage | null;
}

export interface StartArgs {
  brandId: string | null | undefined;
  force?: boolean;
  options?: StartRunOptions;
  /** Credit check shown before a manual run. Resolve false to cancel. */
  confirm?: () => Promise<boolean>;
}

interface Slot {
  state: RunLiveState;
  /** Bumped whenever the slot starts something new; stale timers and loops check it. */
  epoch: number;
  /** Between the click and the POST answer (covers the credit check too). */
  starting: boolean;
  polling: boolean;
  pollRunId: string | null;
  pollGen: number;
  syncing: boolean;
  pending: string[] | null;
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export class RunTracker {
  private slots = new Map<string, Slot>();
  private disposed = false;

  constructor(private deps: RunTrackerDeps) {}

  /** Live state for one brand (idle when nothing is known). */
  get(brandId: string | null | undefined): RunLiveState {
    return this.slots.get(brandId ?? NO_BRAND)?.state ?? INITIAL_RUN_STATE;
  }

  /** True from the click until the run ends: use it to disable Scan now / Retry failed. */
  isBusy(brandId: string | null | undefined): boolean {
    const s = this.slots.get(brandId ?? NO_BRAND);
    return !!s && (s.starting || s.state.running);
  }

  /** Brands with a run in flight right now. */
  runningBrandIds(): string[] {
    return [...this.slots.entries()].filter(([, s]) => s.state.running).map(([id]) => id);
  }

  /** Stop every loop (provider unmount). Server-side runs carry on. */
  dispose() {
    this.disposed = true;
    for (const s of this.slots.values()) { s.polling = false; s.pollGen++; s.epoch++; }
  }

  // ── Ask the server ────────────────────────────────────
  /**
   * Does this brand have a run in flight? Called on brand load, brand switch
   * and page refresh. If yes, show it and resume polling. If a run we were
   * following ended while nobody watched, reload the brand's data.
   */
  async sync(brandId: string | null | undefined): Promise<void> {
    if (!brandId || this.disposed) return;
    const slot = this.slot(brandId);
    // Already tracked in memory: its loop is still writing to this slot.
    if (slot.starting || slot.polling || slot.syncing) return;
    slot.syncing = true;
    const epoch = slot.epoch;
    try {
      const res = await this.deps.fetch(`/api/brands/${brandId}/run-status`, { credentials: 'include', cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      // Something started here while we were asking: that wins.
      if (this.disposed || slot.epoch !== epoch || slot.starting || slot.polling) return;
      if (data?.status === 'running' && data.runId) {
        this.attach(brandId, data, 'Resuming active run...');
        return;
      }
      if (this.hints()[brandId]) {
        this.dropHint(brandId);
        if (data?.status === 'done' || data?.status === 'error') this.deps.onComplete(brandId);
      }
    } catch { /* offline: keep the hint and try again on the next switch */ }
    finally { slot.syncing = false; }
  }

  /** After a page load: pick up every run this browser was following. */
  async resumeKnown(): Promise<void> {
    const legacy = this.read(LEGACY_ACTIVE_RUN_KEY) as { runId?: string; brandId?: string; startedAt?: number } | null;
    if (legacy) {
      try { this.deps.storage?.removeItem(LEGACY_ACTIVE_RUN_KEY); } catch { /* ignore */ }
      if (legacy.brandId && legacy.runId) this.saveHint(legacy.brandId, legacy.runId, legacy.startedAt || Date.now());
    }
    await Promise.all(Object.keys(this.hints()).map(id => this.sync(id)));
  }

  // ── Start ─────────────────────────────────────────────
  async start({ brandId: rawId, force = false, options, confirm }: StartArgs): Promise<void> {
    const brandId = rawId || NO_BRAND;
    const slot = this.slot(brandId);
    // One run per brand. A second click (or a double click on Retry failed)
    // does nothing; extra prompts wait for the current run to finish.
    if (slot.starting || slot.state.running) {
      if (slot.state.running && options?.queries?.length) {
        const merged = [...new Set([...(slot.pending || []), ...options.queries])];
        slot.pending = merged;
        this.patch(brandId, prev => ({ ...prev, statusText: prev.statusText + ` · ${merged.length} queries queued` }));
      }
      return;
    }
    slot.starting = true;
    try {
      if (confirm && !(await confirm())) return;
      if (this.disposed) return;

      if (!brandId) {
        this.fail(brandId, 'No brand set up', 'No brand set up', 3000);
        return;
      }

      slot.epoch++;
      slot.polling = false;
      slot.pollGen++;
      this.set(brandId, {
        ...INITIAL_RUN_STATE, running: true, status: 'running', brandId,
        startTime: Date.now(), statusText: 'Connecting to AI platforms...',
      });

      const forceParam = force ? '&force=1' : '';
      const autoParam = options?.auto ? '&auto=1' : '';
      const body = (options?.queries || options?.platforms || options?.mergeIntoRunId || options?.pairs)
        ? JSON.stringify({
            ...(options?.pairs ? { pairs: options.pairs } : {}),
            ...(options?.queries ? { queries: options.queries } : {}),
            ...(options?.platforms ? { platforms: options.platforms } : {}),
            ...(options?.mergeIntoRunId ? { mergeIntoRunId: options.mergeIntoRunId } : {}),
          })
        : undefined;
      const response = await this.deps.fetch(`/api/brands/${brandId}/run?x=1${forceParam}${autoParam}`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body,
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({ error: 'Request failed' }));
        await this.startRejected(brandId, response.status, errData, options);
        return;
      }

      const data = await response.json();
      this.saveHint(brandId, data.runId, Date.now());
      this.patch(brandId, prev => ({
        ...prev, runId: data.runId, brandId, totalExpected: data.totalExpected || 0,
        statusText: `Running ${data.queries?.length || 0} queries on ${data.platforms?.length || 0} platforms...`,
      }));
      this.poll(brandId, data.runId);
    } catch (err) {
      const message = (err as Error).message;
      this.fail(brandId, 'Run failed: ' + message, message, 5000);
    } finally {
      slot.starting = false;
    }
  }

  /** Release a stuck server lock for the brand, then start again. */
  async forceRun(brandId: string | null | undefined, restart: () => void): Promise<void> {
    const id = brandId || NO_BRAND;
    const slot = this.slot(id);
    slot.polling = false;
    slot.pollGen++;
    try {
      if (id) await this.deps.fetch(`/api/brands/${id}/force-release`, { method: 'POST', credentials: 'include' });
      slot.epoch++;
      this.set(id, INITIAL_RUN_STATE);
      setTimeout(restart, 300);
    } catch {
      this.patch(id, prev => ({ ...prev, running: false, statusText: 'Failed to release lock.', status: 'error' }));
      this.clearLater(id, 3000);
    }
  }

  // ── Internals ─────────────────────────────────────────
  private slot(brandId: string): Slot {
    let s = this.slots.get(brandId);
    if (!s) {
      s = { state: INITIAL_RUN_STATE, epoch: 0, starting: false, polling: false, pollRunId: null, pollGen: 0, syncing: false, pending: null };
      this.slots.set(brandId, s);
    }
    return s;
  }

  private set(brandId: string, state: RunLiveState) {
    this.slot(brandId).state = state;
    if (!this.disposed) this.deps.onChange();
  }

  private patch(brandId: string, fn: (prev: RunLiveState) => RunLiveState) {
    this.set(brandId, fn(this.slot(brandId).state));
  }

  /** Show an error on this brand; optionally clear it after a while. */
  private fail(brandId: string, statusText: string, errorMsg: string, clearMs?: number) {
    this.patch(brandId, prev => ({ ...prev, brandId: brandId || null, running: false, status: 'error', statusText, errorMsg, slowWarning: null }));
    if (clearMs) this.clearLater(brandId, clearMs);
  }

  /** Reset the brand to idle later, unless it has started something new by then. */
  private clearLater(brandId: string, ms: number, then?: () => void) {
    const slot = this.slot(brandId);
    const epoch = slot.epoch;
    setTimeout(() => {
      if (this.disposed) return;
      if (slot.epoch === epoch && !slot.starting) this.set(brandId, INITIAL_RUN_STATE);
      then?.();
    }, ms);
  }

  /** Follow a run the server already has (another tab, cron, connector, or before a refresh). */
  private attach(brandId: string, data: Record<string, unknown>, statusText: string) {
    const slot = this.slot(brandId);
    const runId = String(data.runId);
    const started = data.startedAt ? new Date(String(data.startedAt)).getTime() : NaN;
    const startTime = Number.isFinite(started) ? started : Date.now();
    slot.epoch++;
    this.saveHint(brandId, runId, startTime);
    this.set(brandId, {
      ...INITIAL_RUN_STATE, running: true, status: 'running', runId, brandId,
      received: Number(data.received) || 0, totalExpected: Number(data.totalExpected) || 0,
      foundCount: Number(data.foundCount) || 0, errorCount: Number(data.errorCount) || 0,
      startTime, statusText,
    });
    this.poll(brandId, runId);
  }

  private async startRejected(brandId: string, status: number, errData: Record<string, unknown>, options?: StartRunOptions) {
    const slot = this.slot(brandId);
    const error = typeof errData.error === 'string' ? errData.error : '';
    if (status === 409 && errData.code === 'retry.nothing_failed') {
      // Another tab already retried these answers. Nothing was charged: show the fresh ones.
      this.fail(brandId, error || 'These answers were already retried.', 'retry_done', 5000);
      this.deps.onComplete(brandId);
      return;
    }
    if (status === 409) {
      if (options?.queries?.length) slot.pending = [...new Set([...(slot.pending || []), ...options.queries])];
      // A scan for this brand is already running (another tab, the MCP
      // connector, the cron, or the auto first-scan). That is not a failure:
      // attach to it and show its live progress.
      try {
        const sres = await this.deps.fetch(`/api/brands/${brandId}/run-status`, { credentials: 'include', cache: 'no-store' });
        const sdata = sres.ok ? await sres.json() : null;
        if (sdata?.status === 'running' && sdata.runId) {
          this.attach(brandId, sdata, 'Scan already running - showing its progress');
          return;
        }
      } catch { /* fall through to the concurrent error below */ }
      this.fail(brandId, error || 'A run is already in progress for this brand. Wait for it to finish or use Force Run.', 'concurrent');
      return;
    }
    if (status === 429) {
      // planLimit=true is the monthly run cap (persistent, shows upgrade hint).
      // Other 429s (concurrent-run cap, rate limit) are transient and auto-clear.
      const isPlanLimit = errData.planLimit === true;
      this.fail(brandId, error || (isPlanLimit ? 'Monthly run limit reached' : 'Try again in a moment'),
        isPlanLimit ? 'run_limit' : 'rate_limit', isPlanLimit ? undefined : 5000);
      return;
    }
    if (status === 403 && errData.planLimit) {
      this.fail(brandId, 'Brand locked - upgrade plan', 'plan_limit');
      return;
    }
    if (status === 402 || (typeof errData.code === 'string' && errData.code.startsWith('credits.'))) {
      // Out of credits / daily cap / cooldown. Refresh the meter so the banner updates.
      try { await this.deps.refreshCredits?.(); } catch { /* ignore */ }
      this.fail(brandId, error || 'Out of AI credits', typeof errData.code === 'string' ? errData.code : 'credits');
      return;
    }
    this.fail(brandId, 'Run failed: ' + (error || 'Request failed'), error || 'Request failed', 5000);
  }

  // ── Poll one brand's run until it ends ────────────────
  private poll(brandId: string, runId: string) {
    const slot = this.slot(brandId);
    if (slot.polling && slot.pollRunId === runId) return; // already polling this run
    slot.polling = true;
    slot.pollRunId = runId;
    // Generation token: a loop only writes while it still owns the slot, so
    // an old loop that was mid-fetch can never overwrite a newer run's state.
    const myGen = ++slot.pollGen;
    const isCurrent = () => !this.disposed && slot.polling && slot.pollGen === myGen;
    const stop = () => { slot.polling = false; };
    let pollErrors = 0;
    let pollDelay = 2000;
    let lastResultCount = 0;
    // Two-tier stall watchdog, armed by the first real progress so engine
    // warmup cannot trip it: a soft "still working" hint at 3 min, a hard
    // retryable error at 10 min (mirrors the server-side reconciler).
    let lastProgressReceived = 0;
    let lastProgressAt = 0;

    const loop = async () => {
      while (isCurrent()) {
        try {
          const res = await this.deps.fetch(`/api/brands/${brandId}/run-status/${runId}?since=${lastResultCount}`, { credentials: 'include' });
          if (!res.ok) throw new Error('Poll failed');
          const data = await res.json();
          if (!isCurrent()) return;
          pollErrors = 0;

          const newResults: LiveResult[] = (data.results || []).map((r: LiveResult) => ({ ...r, ts: Date.now() }));
          if (newResults.length > 0) {
            lastResultCount = data.totalResults !== undefined ? data.totalResults : (lastResultCount + newResults.length);
            pollDelay = 2000;
          } else {
            pollDelay = Math.min(pollDelay + 500, 5000);
          }

          const serverReceived = data.received || 0;
          if (serverReceived > lastProgressReceived) {
            lastProgressReceived = serverReceived;
            lastProgressAt = Date.now();
          }
          const stalledMs = lastProgressAt === 0 ? 0 : Date.now() - lastProgressAt;
          const slowWarning = data.status === 'running' && stalledMs > SLOW_RUN_NUDGE_MS && stalledMs <= HARD_STALL_MS
            ? 'Still working - taking longer than usual. We will keep checking...'
            : null;

          this.patch(brandId, prev => ({
            ...prev,
            received: serverReceived || prev.received,
            totalExpected: data.totalExpected || prev.totalExpected,
            foundCount: data.foundCount || 0,
            errorCount: data.errorCount || 0,
            statusText: `${serverReceived}/${data.totalExpected || 0} - ${data.foundCount || 0} found`,
            results: newResults.length > 0 ? [...prev.results, ...newResults] : prev.results,
            slowWarning,
          }));

          // Terminal states are handled before any stall check, so a run that
          // finishes inside the stall window never shows the stall error.
          if (data.status === 'done' || data.status === 'error') {
            stop();
            this.dropHint(brandId);
            const finalResult = data.finalData;
            if (data.status === 'done' && finalResult) {
              const queued = slot.pending;
              slot.pending = null;
              this.patch(brandId, prev => ({
                ...prev, running: false, status: 'done',
                liveSov: finalResult.sov ?? null,
                statusText: queued
                  ? `Done! Running ${queued.length} queued queries next...`
                  : `Done! Found in ${finalResult.newMentions || finalResult.totalM || 0} of ${finalResult.totalQ || 0} responses`,
                slowWarning: null,
              }));
              this.clearLater(brandId, 2500, () => {
                this.deps.onComplete(brandId);
                // Prompts added during the run go next, for this same brand.
                if (queued && queued.length > 0) {
                  setTimeout(() => { if (!this.disposed) this.start({ brandId, options: { auto: true, queries: queued } }); }, 500);
                }
              });
            } else {
              this.fail(brandId, 'Run failed: ' + (data.error || 'Unknown error'), data.error || 'Unknown error', 5000);
            }
            return;
          }

          if (data.status === 'running' && lastProgressAt !== 0 && stalledMs > HARD_STALL_MS) {
            stop();
            this.dropHint(brandId);
            this.fail(brandId, 'Run appears stuck - no progress for 10 minutes. Retry?', 'stalled');
            return;
          }

          await sleep(pollDelay);
        } catch {
          if (!isCurrent()) return;
          pollErrors++;
          if (pollErrors >= MAX_POLL_ERRORS) {
            // The hint stays: the run may still be going, and the next
            // switch to this brand asks the server again.
            stop();
            this.fail(brandId, 'Lost connection. Refresh to check status.', 'Lost connection to server', 5000);
            return;
          }
          pollDelay = Math.min(pollDelay * 2, 10000);
          await sleep(pollDelay);
        }
      }
    };
    void loop();
  }

  // ── Storage hints ─────────────────────────────────────
  private read(key: string): unknown {
    try {
      const raw = this.deps.storage?.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }

  private hints(): Record<string, Hint> {
    const raw = this.read(ACTIVE_RUNS_KEY);
    const out: Record<string, Hint> = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [id, h] of Object.entries(raw as Record<string, Hint>)) {
      if (h && typeof h.runId === 'string' && Date.now() - (Number(h.startedAt) || 0) < HINT_MAX_AGE_MS) out[id] = h;
    }
    return out;
  }

  private writeHints(h: Record<string, Hint>) {
    try {
      if (Object.keys(h).length) this.deps.storage?.setItem(ACTIVE_RUNS_KEY, JSON.stringify(h));
      else this.deps.storage?.removeItem(ACTIVE_RUNS_KEY);
    } catch { /* storage unavailable: the server is still asked on every switch */ }
  }

  private saveHint(brandId: string, runId: string, startedAt: number) {
    const h = this.hints();
    h[brandId] = { runId, startedAt };
    this.writeHints(h);
  }

  private dropHint(brandId: string) {
    const h = this.hints();
    if (!(brandId in h)) return;
    delete h[brandId];
    this.writeHints(h);
  }
}
