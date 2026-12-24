'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useBrands } from './BrandContext';
import { useCredits } from './CreditsContext';
import { RunTracker, INITIAL_RUN_STATE, type RunLiveState, type StartRunOptions } from '@/lib/run-tracker';

export type { LiveResult, RunLiveState } from '@/lib/run-tracker';

interface RunContextType {
  /** Live scan state of the brand on screen. Other brands keep their own. */
  live: RunLiveState;
  elapsed: string;
  pct: number;
  startRun: (force?: boolean, options?: StartRunOptions) => Promise<void>;
  forceRun: () => Promise<void>;
  /** Brands with a scan in flight right now (any brand, not just the one on screen). */
  runningBrandIds: string[];
}

const RunContext = createContext<RunContextType>({
  live: INITIAL_RUN_STATE, elapsed: '', pct: 0,
  startRun: async () => {}, forceRun: async () => {}, runningBrandIds: [],
});

export function useRun() { return useContext(RunContext); }

/**
 * First-scan auto-dispatch handshake.
 *
 * When a user creates a brand (especially their very first one during
 * onboarding) we want the first scan to start on its own. The brand-creation
 * modal unmounts the instant the brand is saved, so triggering the run from
 * inside it via a setTimeout is a race that silently loses. Instead the modal
 * just *flags* the new brand here, and the always-mounted <AutoFirstRun> effect
 * dispatches the run once the brand shows up in context. Stored in
 * sessionStorage so it survives the modal teardown (and even a refresh) but
 * doesn't leak across sessions.
 */
export const PENDING_FIRST_RUN_KEY = 'livesov_autorun_pending';

export function markPendingFirstRun(brandId: string) {
  try { sessionStorage.setItem(PENDING_FIRST_RUN_KEY, brandId); } catch { /* storage unavailable */ }
}

/**
 * Persistent per-brand "already auto-ran" guard.
 *
 * The sessionStorage creation flag (above) is a single-shot signal that only
 * exists at the instant a brand is created. If it's lost - a refresh, a new
 * tab, the email-verification redirect that bounces the user out and back, or
 * an earlier dispatch that errored - the first scan never starts on its own and
 * the brand sits forever on "Run your first scan". This localStorage marker is
 * the durable counterpart: it records every brand we've auto-started a scan for
 * so the fallback path (below) can fire exactly once per brand per browser
 * without ever looping or double-charging, even across reloads and tabs.
 */
export const AUTORUN_DONE_KEY = 'livesov_autorun_done_v1';

export function getAutoRanBrandIds(): Set<string> {
  try {
    const raw = localStorage.getItem(AUTORUN_DONE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []);
  } catch { return new Set(); }
}

export function markBrandAutoRan(brandId: string) {
  try {
    const ids = getAutoRanBrandIds();
    ids.add(brandId);
    // Cap the stored list so it can't grow unbounded for heavy multi-brand
    // accounts; the most recent 200 brands is far more than any one browser
    // realistically onboards.
    const trimmed = [...ids].slice(-200);
    localStorage.setItem(AUTORUN_DONE_KEY, JSON.stringify(trimmed));
  } catch { /* storage unavailable - the in-memory firedRef guard still holds */ }
}

export type FirstRunDecision =
  | { action: 'idle' }                  // nothing flagged
  | { action: 'wait' }                  // flagged, but not ready to dispatch yet
  | { action: 'clear' }                 // flagged brand already has data - drop the flag
  | { action: 'run'; brandId: string }; // dispatch the first scan now

/**
 * Pure decision for <AutoFirstRun>. Kept separate from the component so it can
 * be unit-tested without a DOM. Given the flagged brand id, the loaded brands
 * and whether a run is already in flight, decide whether to dispatch the
 * automatic first scan, wait for state to settle, clear a stale flag, or do
 * nothing.
 *
 * Retained for the explicit creation-flag fast path and its existing tests;
 * the component now calls resolveAutoFirstScan, which layers the durable
 * fallback on top of this.
 */
export function resolveFirstRunDispatch(
  pendingId: string | null,
  brands: Array<{ id: string; runs?: unknown }>,
  running: boolean,
): FirstRunDecision {
  if (!pendingId) return { action: 'idle' };
  const brand = brands.find(b => b.id === pendingId);
  if (!brand) return { action: 'wait' };       // brand list hasn't caught up yet
  const runs = brand.runs;
  if (Array.isArray(runs) && runs.length > 0) return { action: 'clear' }; // already has data
  if (running) return { action: 'wait' };      // a run is already happening - leave it
  return { action: 'run', brandId: pendingId };
}

export interface AutoScanBrand { id: string; runs?: unknown; queries?: unknown }

function brandHasRuns(b: AutoScanBrand): boolean {
  return Array.isArray(b.runs) && b.runs.length > 0;
}
function brandHasQueries(b: AutoScanBrand): boolean {
  return Array.isArray(b.queries) && b.queries.length > 0;
}

/**
 * Decide whether to auto-start the first scan, considering BOTH the explicit
 * creation flag and a durable fallback. This is the function the component
 * actually runs; it's pure so the behaviour can be unit-tested without a DOM.
 *
 * Order of precedence:
 *   1. A run is already in flight → wait (never stack a second scan).
 *   2. Explicit creation flag (`pendingId`) → resolve the brand, clear if it
 *      already has data / was already auto-run, otherwise dispatch. This is the
 *      fast path right after "Create Brand & Run" / "Skip wizard & create now".
 *   3. Fallback: the brand the user is currently looking at has tracked prompts
 *      but no results yet and has never been auto-scanned → dispatch. This
 *      rescues the case where the creation flag was lost, so the scan still
 *      kicks off on its own instead of stranding the user on an empty dashboard.
 *      The `autoRanIds` guard keeps it to one automatic attempt per brand, so
 *      it never loops or burns credits twice.
 *
 * Crucially, a brand is resolved from EITHER the loaded `brands` list OR the
 * in-memory `selectedBrand` object. On creation the modal sets `selectedBrand`
 * synchronously but `brands` only updates after the async refreshBrands()
 * round-trip - so keying solely off `brands` made the dispatch wait for that
 * fetch, which is the race that left "Skip wizard & create now" firing late and
 * inconsistently. Reading `selectedBrand` directly lets every creation entry
 * point (full wizard, skip wizard, + Add brand) dispatch instantly. (BUG 2)
 */
export function resolveAutoFirstScan(
  pendingId: string | null,
  selectedBrand: AutoScanBrand | null,
  brands: AutoScanBrand[],
  running: boolean,
  autoRanIds: ReadonlySet<string>,
): FirstRunDecision {
  if (running) return { action: 'wait' };

  // Freshest view of a brand by id: the loaded list wins (authoritative once
  // refreshed), else the in-memory selectedBrand we already hold.
  const lookup = (id: string): AutoScanBrand | undefined =>
    brands.find(b => b.id === id) || (selectedBrand?.id === id ? selectedBrand : undefined);

  if (pendingId) {
    const flagged = lookup(pendingId);
    if (!flagged) return { action: 'wait' };          // not loaded anywhere yet
    if (brandHasRuns(flagged) || autoRanIds.has(pendingId)) return { action: 'clear' };
    return { action: 'run', brandId: pendingId };
  }

  if (selectedBrand && !autoRanIds.has(selectedBrand.id)) {
    const sel = lookup(selectedBrand.id);
    if (sel && !brandHasRuns(sel) && brandHasQueries(sel)) {
      return { action: 'run', brandId: selectedBrand.id };
    }
  }

  return { action: 'idle' };
}

function fmtTime(ms: number): string {
  const secs = Math.floor(ms / 1000);
  const mins = Math.floor(secs / 60);
  const s = secs % 60;
  return mins > 0 ? `${mins}m ${s}s` : `${s}s`;
}

// ── Provider ─────────────────────────────────────────
// All run logic lives in RunTracker (src/lib/run-tracker.ts), which keeps one
// slot per brand. This provider only picks the slot of the brand on screen.
export function RunProvider({ children }: { children: ReactNode }) {
  const { selectedBrand, refreshBrands } = useBrands();
  const { confirmRun, refresh: refreshCredits } = useCredits();
  const [, setVersion] = useState(0);
  const [elapsed, setElapsed] = useState('');

  // Latest callbacks, read through a ref so the tracker is built once.
  const depsRef = useRef({ refreshBrands, refreshCredits });
  depsRef.current = { refreshBrands, refreshCredits };

  const trackerRef = useRef<RunTracker | null>(null);
  const getTracker = useCallback(() => {
    if (!trackerRef.current) {
      trackerRef.current = new RunTracker({
        fetch: (input, init) => fetch(input, init),
        onChange: () => setVersion(v => v + 1),
        onComplete: () => {
          // Fresh brand data (top bar "Last scan"), and every open tab
          // reloads its own data (answers, overview, sources...).
          Promise.resolve(depsRef.current.refreshBrands()).catch(() => {});
          window.dispatchEvent(new CustomEvent('livesov:run-complete'));
        },
        refreshCredits: () => depsRef.current.refreshCredits(),
        storage: typeof window !== 'undefined' ? window.localStorage : null,
      });
    }
    return trackerRef.current;
  }, []);

  // Page load / refresh: pick up every run this browser was following.
  useEffect(() => {
    const tracker = getTracker();
    tracker.resumeKnown();
    return () => { tracker.dispose(); trackerRef.current = null; };
  }, [getTracker]);

  // Brand load and brand switch: ask the server whether this brand has a run
  // in flight (full scan or retry, started here or anywhere else) and resume
  // its live progress. Nothing is cleared for the brand we just left.
  const selectedId = selectedBrand?.id ?? null;
  useEffect(() => {
    if (selectedId) getTracker().sync(selectedId);
  }, [selectedId, getTracker]);

  const live = trackerRef.current?.get(selectedId) ?? INITIAL_RUN_STATE;
  const runningBrandIds = trackerRef.current?.runningBrandIds() ?? [];

  // Live timer for the brand on screen.
  useEffect(() => {
    if (!live.running || !live.startTime) { setElapsed(''); return; }
    const tick = () => setElapsed(fmtTime(Math.max(0, Date.now() - live.startTime)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [live.running, live.startTime]);

  const pct = live.totalExpected > 0 ? Math.round((live.received / live.totalExpected) * 100) : 0;

  // ── Start run (POST + poll) ────────────────────────
  const startRun = useCallback(async (force = false, options?: StartRunOptions) => {
    // Target an explicit brandId when given (Tracked Prompts page, setup
    // save/create, Retry failed), otherwise the brand on screen.
    const brandId = options?.brandId || selectedBrand?.id || null;
    // Pre-flight credit confirmation for manual user-initiated runs. Auto
    // runs skip the modal. The server enforces the cap either way.
    let confirm: (() => Promise<boolean>) | undefined;
    if (!options?.auto && selectedBrand) {
      const platforms = options?.platforms?.length
        ? options.platforms.length
        : ((selectedBrand as { platforms?: string[] })?.platforms?.length ?? 0);
      const queriesCount = options?.queries
        ? options.queries.length
        : ((selectedBrand as { queries?: string[] })?.queries?.length ?? 0);
      const cost = options?.pairs?.length
        ? options.pairs.length
        : Math.max(1, queriesCount * Math.max(1, platforms || 5));
      const name = selectedBrand.name;
      confirm = () => confirmRun(cost, name);
    }
    await getTracker().start({ brandId, force, options, confirm });
  }, [selectedBrand, confirmRun, getTracker]);

  // ── Force-run ──────────────────────────────────────
  const forceRun = useCallback(async () => {
    await getTracker().forceRun(selectedBrand?.id ?? null, () => { startRun(true); });
  }, [selectedBrand, startRun, getTracker]);

  return (
    <RunContext.Provider value={{ live, elapsed, pct, startRun, forceRun, runningBrandIds }}>
      {children}
    </RunContext.Provider>
  );
}
