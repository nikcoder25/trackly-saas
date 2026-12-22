'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useBrands } from '@/contexts/BrandContext';
import { useRun, type LiveResult } from '@/contexts/RunContext';
import { useAuth } from '@/contexts/AuthContext';
import { scoreAnswers } from '@/lib/run-sov';

// Full brand payloads (every stored run with its raw AI answers) can run to
// several MB. Pages share one copy per brand so navigating between dashboard
// pages reuses it instead of re-downloading it on every page mount.
const FULL_BRAND_FRESH_MS = 30_000;
const fullBrandCache = new Map<string, { brand: Record<string, unknown> | null; at: number }>();
const fullBrandInflight = new Map<string, Promise<Record<string, unknown> | null>>();

// Keyed by viewer + brand so a different sign-in in the same tab never sees
// another account's copy.
function loadFullBrand(key: string, id: string, force = false): Promise<Record<string, unknown> | null> {
  const pending = fullBrandInflight.get(key);
  if (pending && !force) return pending;
  const p = (async () => {
    const res = await fetch(`/api/brands/${id}`, { credentials: 'include' });
    if (!res.ok) throw new Error('Failed to load brand data');
    const d = await res.json();
    const brand = (d.brand || null) as Record<string, unknown> | null;
    fullBrandCache.set(key, { brand, at: Date.now() });
    return brand;
  })().finally(() => {
    if (fullBrandInflight.get(key) === p) fullBrandInflight.delete(key);
  });
  fullBrandInflight.set(key, p);
  return p;
}

/**
 * Hook that syncs with BrandContext's selected brand.
 * - Returns the trimmed brand data from the list by default.
 * - If `fullData: true`, fetches full (unstripped) brand data via /api/brands/${id}.
 * - Re-fetches when the selected brand changes in the Topbar.
 * - Auto-reloads when a run completes (`livesov:run-complete` event) so every
 *   dashboard page (Mentions, Proof, Platforms, Competitors, SOV Trends,
 *   Accuracy, Citations, Query Tracker, Recommendations) reflects the latest
 *   run without manual refresh.
 * - While a run is active, merges the live results from RunContext into the
 *   returned brand as a synthetic in-progress run so pages display results in
 *   real time - the same data that drives the bottom-right toasts.
 */
export function useBrandData({ fullData = false }: { fullData?: boolean } = {}) {
  const { selectedBrand, brands, loading: contextLoading, error: contextError, refreshBrands } = useBrands();
  const { live } = useRun();
  const { user } = useAuth();
  const brandId = selectedBrand?.id;
  const cacheKey = `${user?.id ?? ''}:${brandId ?? ''}`;
  // Seed from the shared cache so a revisited page paints on its first render.
  const [fullBrand, setFullBrand] = useState<Record<string, unknown> | null>(
    () => (fullData && brandId ? fullBrandCache.get(cacheKey)?.brand ?? null : null),
  );
  const [fullLoading, setFullLoading] = useState(false);
  const [fullError, setFullError] = useState<string | null>(null);

  // Bumped on every write to the brand row; a cached copy whose stamp differs
  // from the list's is revalidated even inside the freshness window.
  const listUpdatedAt = selectedBrand?.updatedAt == null ? null : String(selectedBrand.updatedAt);

  const fetchFullBrand = useCallback((id: string, force = false) => loadFullBrand(cacheKey, id, force), [cacheKey]);

  // Fetch full brand data when selected brand changes. A cached copy (from
  // an earlier page) renders immediately and is revalidated in the
  // background, so switching pages no longer waits on the full payload.
  useEffect(() => {
    if (!fullData || !brandId) {
      setFullBrand(null);
      return;
    }
    let cancelled = false;
    const cached = fullBrandCache.get(cacheKey);
    setFullError(null);
    if (cached) {
      setFullBrand(cached.brand);
      setFullLoading(false);
      const sameVersion = listUpdatedAt == null || String(cached.brand?.updatedAt ?? '') === listUpdatedAt;
      if (sameVersion && Date.now() - cached.at < FULL_BRAND_FRESH_MS) return;
    } else {
      setFullBrand(null);
      setFullLoading(true);
    }
    fetchFullBrand(brandId)
      .then(b => { if (!cancelled) setFullBrand(b); })
      .catch(err => {
        // Keep showing the cached copy if the background refresh fails.
        if (!cancelled && !cached) { setFullBrand(null); setFullError((err as Error)?.message || 'Failed to load brand data'); }
      })
      .finally(() => { if (!cancelled) setFullLoading(false); });
    return () => { cancelled = true; };
  }, [fullData, brandId, listUpdatedAt, fetchFullBrand]);

  const baseBrand = fullData ? (fullBrand as typeof selectedBrand) : selectedBrand;
  // Surface the brand-*list* failure alongside the full-brand fetch failure.
  // Without this a consumer cannot tell "this account has no brands" from "we
  // couldn't reach /api/brands" - both look like brands:[] + selectedBrand:null.
  // The Overview relies on that distinction: the first is the one state where
  // its sample dashboard is the right answer, the second must show a retry.
  const error = contextError || fullError;
  // Hold `loading` true through the one-render gap between BrandContext
  // resolving and the fetch effect flipping `fullLoading` to true. Without
  // the `!fullBrand && !error` clause, the page briefly mounts with
  // `loading=false` AND `fullBrand=null`, which on Mentions surfaces as
  // a flash of "0% / 0 / 2 / 0%" KPI tiles before the real data lands.
  // Effects run after commit, so we have to gate on the post-fetch state
  // synchronously here.
  const loading = contextLoading
    || (fullData && (fullLoading || (!!brandId && !fullBrand && !error)));

  const reload = useCallback(async () => {
    await refreshBrands();
    // If full data mode, re-fetch the full brand too
    if (fullData && brandId) {
      try {
        const b = await fetchFullBrand(brandId, true);
        setFullBrand(b);
        // Clear a prior failure so a successful retry actually leaves the
        // error state, rather than the consumer having to infer it from
        // `brand` becoming non-null.
        setFullError(null);
      } catch (err) { setFullError((err as Error)?.message || 'Failed to reload brand data'); }
    }
  }, [fullData, brandId, refreshBrands, fetchFullBrand]);

  // Keep a ref so the window event listener always sees the latest reload fn
  const reloadRef = useRef(reload);
  useEffect(() => { reloadRef.current = reload; }, [reload]);

  // Auto-reload whenever a run completes. RunContext dispatches this event
  // after writing the finished run to brands.data.runs, so every page picks up
  // the new results automatically - no manual refresh / remount required.
  useEffect(() => {
    const handler = () => { reloadRef.current(); };
    window.addEventListener('livesov:run-complete', handler);
    return () => window.removeEventListener('livesov:run-complete', handler);
  }, []);

  // Build a synthetic in-progress run from live.results so pages show results
  // in real time while the query worker is still running. Only applied to the
  // brand that is actively being run and only when there are results.
  const brand = useMemo(() => {
    if (!baseBrand) return baseBrand;
    if (!live.running || !live.results.length) return baseBrand;
    if (!live.brandId || live.brandId !== (baseBrand as { id?: string }).id) return baseBrand;

    const b = baseBrand as Record<string, unknown>;
    const existingRuns = Array.isArray(b.runs) ? (b.runs as Array<Record<string, unknown>>) : [];
    const liveRun = buildLiveRun(live.runId, live.results, live.liveSov);
    return { ...(b as object), runs: [...existingRuns, liveRun] } as unknown as typeof baseBrand;
  }, [baseBrand, live.running, live.brandId, live.runId, live.results, live.liveSov]);

  return { brand, brands, loading, error, reload, refreshBrands };
}

/**
 * Shape a synthetic run from live polling results so the same pages that
 * render completed runs can render an in-progress run without special-casing.
 * Mirrors the structure the API persists on run completion.
 */
function buildLiveRun(
  runId: string | null,
  results: LiveResult[],
  liveSov: number | null,
): Record<string, unknown> {
  const nowIso = new Date().toISOString();
  // Shared score rule (run-sov): named / answers that came back.
  const score = scoreAnswers(results);
  const sov = liveSov != null ? liveSov : (score.sov ?? 0);

  // Aggregate per-platform stats (mirrors the shape used by PlatformsPage + TrendsPage).
  const platforms: Record<string, { sov: number; total: number; mentions: number; errors: number; queries: number }> = {};
  for (const r of results) {
    const key = r.platform || 'Unknown';
    if (!platforms[key]) platforms[key] = { sov: 0, total: 0, mentions: 0, errors: 0, queries: 0 };
    const p = platforms[key];
    p.total += 1;
    p.queries += 1;
    if (r.error) p.errors += 1;
    else if (r.mentioned) p.mentions += 1;
  }
  for (const key of Object.keys(platforms)) {
    const p = platforms[key];
    // Shared rule: failed answers are not in the engine's total.
    const answered = p.total - p.errors;
    p.sov = answered > 0 ? Math.round((p.mentions / answered) * 100) : 0;
  }

  // Map live results to the Mention shape the pages consume.
  const allResults = results.map(r => ({
    query: r.query,
    platform: r.platform,
    model: r.model,
    mentioned: r.mentioned,
    recommended: r.recommended,
    sentiment: r.sentiment,
    position: r.listPosition ?? null,
    listPosition: r.listPosition ?? null,
    response: r.context,
    raw: r.context,
    context: r.context,
    citations: r.citations || [],
    error: r.error ? (r.errorMessage || 'error') : undefined,
    errorMessage: r.errorMessage,
  }));

  const uniqueQueries = Array.from(new Set(results.map(r => r.query).filter(Boolean)));

  return {
    id: runId ? `live-${runId}` : `live-${Date.now()}`,
    live: true,
    date: nowIso,
    time: nowIso,
    created_at: nowIso,
    sov,
    platforms,
    queries: uniqueQueries,
    allResults,
    results: allResults,
  };
}
