'use client';

import * as React from 'react';
import { PLAN_LIMITS } from '@/lib/constants';
import { defaultRefresh, type RecommendationRow } from '@/app/(dashboard)/dashboard/recommendations/load-recs';

/** Fired by pages that change a recommendation's status, so the sidebar
 *  badge and the Overview's "Do these next" list refresh. */
export const RECS_UPDATED_EVENT = 'livesov:recs-updated';

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/**
 * Open recommendations for a brand, most severe first. Returns
 * `available: false` when the plan does not include recommendations (the
 * API answers 403) so callers can hide the badge instead of showing 0.
 */
function useOpenRecommendationsFetch(brandId: string | undefined) {
  const [recs, setRecs] = React.useState<RecommendationRow[]>([]);
  // `loaded` only turns true once this brand's list really arrived (or the
  // plan has no recommendations). Callers must not read an empty list as
  // "nothing to fix" before then: on first open the brand id is not known
  // yet and the first request can 401 while the session cookie refreshes,
  // which used to flash "All clear" over a brand with open fixes.
  const [loaded, setLoaded] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const [available, setAvailable] = React.useState(true);

  const load = React.useCallback(async (signal?: AbortSignal) => {
    if (!brandId) return;
    const url = `/api/brands/${brandId}/recommendations?status=open`;
    try {
      let res = await fetch(url, { credentials: 'include', cache: 'no-store', signal });
      if (signal?.aborted) return;
      if (res.status === 401 && (await defaultRefresh())) {
        if (signal?.aborted) return;
        res = await fetch(url, { credentials: 'include', cache: 'no-store', signal });
        if (signal?.aborted) return;
      }
      if (res.status === 403) { setAvailable(false); setRecs([]); setFailed(false); setLoaded(true); return; }
      if (!res.ok) { setFailed(true); setLoaded(true); return; }
      const data = await res.json();
      if (signal?.aborted) return;
      const list: RecommendationRow[] = Array.isArray(data?.recommendations) ? data.recommendations : [];
      list.sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9));
      setAvailable(true);
      setRecs(list.filter(r => r.status === 'open'));
      setFailed(false);
      setLoaded(true);
    } catch {
      // Aborted: a newer load owns the state. Offline: keep the last list,
      // but say so instead of leaving a spinner forever.
      if (!signal?.aborted) { setFailed(true); setLoaded(true); }
    }
  }, [brandId]);

  React.useEffect(() => {
    const ac = new AbortController();
    setLoaded(false);
    setFailed(false);
    setRecs([]);
    load(ac.signal);
    return () => ac.abort();
  }, [load]);

  React.useEffect(() => {
    const h = () => load();
    window.addEventListener('livesov:run-complete', h);
    window.addEventListener(RECS_UPDATED_EVENT, h);
    return () => {
      window.removeEventListener('livesov:run-complete', h);
      window.removeEventListener(RECS_UPDATED_EVENT, h);
    };
  }, [load]);

  return { recs, count: recs.length, loaded, failed, available, reload: load };
}

type OpenRecs = ReturnType<typeof useOpenRecommendationsFetch>;
const OpenRecsContext = React.createContext<OpenRecs | null>(null);

/** One fetch per brand for the whole v3 shell (sidebar badge, drawer,
 *  bottom bar and Overview all read the same list). */
export function OpenRecsProvider({ brandId, children }: { brandId: string | undefined; children: React.ReactNode }) {
  const value = useOpenRecommendationsFetch(brandId);
  return <OpenRecsContext.Provider value={value}>{children}</OpenRecsContext.Provider>;
}

export function useOpenRecommendations(): OpenRecs {
  const ctx = React.useContext(OpenRecsContext);
  return ctx || { recs: [], count: 0, loaded: false, failed: false, available: false, reload: async () => {} };
}

type RunLike = { retriedAt?: string; time?: string; date?: string; created_at?: string; watchdogReap?: boolean; emergencySave?: boolean };

/** Newest real run timestamp (ms) on a brand, skipping reaper stamps. */
export function lastRunMs(brand: Record<string, unknown> | null | undefined): number | null {
  const runs = (brand?.runs as RunLike[] | undefined) || [];
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i];
    if (!r || r.watchdogReap || r.emergencySave) continue;
    const t = new Date(r.time || r.date || r.created_at || 0).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  return null;
}

/**
 * When the brand was last scanned, counting a "Retry failed" too: a retry is
 * saved into the scan it fixes (stamped `retriedAt`), so the scan keeps its
 * own time. Used for the top bar's "Last scan"; the next automatic scan is
 * still timed from lastRunMs.
 */
export function lastScanMs(brand: Record<string, unknown> | null | undefined): number | null {
  const last = lastRunMs(brand);
  let best = last;
  for (const r of (brand?.runs as RunLike[] | undefined) || []) {
    if (!r || !r.retriedAt) continue;
    const t = new Date(r.retriedAt).getTime();
    if (!isNaN(t) && t > (best ?? 0)) best = t;
  }
  return best;
}

/** "3m ago", "5h ago", "2d ago". */
export function agoLabel(ms: number | null, now = Date.now()): string {
  if (ms == null) return 'never';
  const diff = Math.max(0, now - ms);
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/**
 * When the scheduler will next pick this brand up: the later of its own
 * schedule and the plan's minimum gap after the last run. Null when the
 * plan has no scheduled runs.
 */
export function nextScanMs(brand: Record<string, unknown> | null | undefined, plan: string): number | null {
  const limits = PLAN_LIMITS[plan] || PLAN_LIMITS.free;
  if (!limits?.scheduledRuns) return null;
  const raw = brand?.schedule;
  const hours = Math.max(raw != null ? (parseInt(String(raw), 10) || 24) : 24, limits.minScheduleHours || 24);
  const last = lastRunMs(brand);
  if (last == null) return Date.now();
  return last + hours * 3600_000;
}

export function untilLabel(ms: number | null, now = Date.now()): string {
  if (ms == null) return 'Manual scans on your plan';
  const diff = ms - now;
  if (diff < -60 * 60_000) return 'Overdue';
  if (diff <= 60 * 60_000) return 'Due now';
  const h = Math.round(diff / 3600_000);
  if (h < 24) return `In about ${h}h`;
  const d = Math.round(h / 24);
  return `In about ${d} day${d === 1 ? '' : 's'}`;
}

export { initials } from '@/lib/initials';
