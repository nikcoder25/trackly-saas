'use client';
// v3 Audits area: three tabs (Page check, By city, Listings) under the
// shell's sticky tab row. Every audit, score, list and action is the
// selected client's only: the client is the one picked in the sidebar
// switcher, every request carries its id, and an answer for any other
// client is dropped. Until the selected client's data lands the tab shows
// a skeleton, never the previous client's numbers.
//
// Nothing here starts an audit, a re-run or a delete without a confirm
// dialog that states what it costs.

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useBrands } from '@/contexts/BrandContext';
import { useCredits } from '@/contexts/CreditsContext';
import { useToast } from '@/components/dashboard/Toast';
import { computeAuditCreditState, computeAuditCost } from '@/components/dashboard/geo-audits/audit-credit-confirm-state';
import { GEO_AUDIT_PLATFORMS } from '@/lib/geo-audit-platforms';
import NewNapAuditModal from '@/components/dashboard/nap-audits/NapNewAuditModal';
import {
  shortDate, lastCheckedText, listingStats, fixFirst, linkByDomain, hostKey,
  type QuickPick, type PageCheckQuota, type FixFirstRow, type NapResultLike,
} from '@/lib/audits-model';
import './audits.css';

/* ─────────────────────────── types ─────────────────────────── */

interface PageAuditItem { id: string; url: string; score: number; title: string | null; createdAt: string; linkedByDomain?: boolean; local?: boolean }
interface PageData { brandId: string; website: string | null; audits: PageAuditItem[]; unlinked: PageAuditItem[]; quickPicks: QuickPick[]; quota: PageCheckQuota }

type CityStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
interface CityAudit { id: string; regions: string[]; promptsCount: number; status: CityStatus; mentionRate: number | null; createdAt: string; completedAt: string | null; received: number; totalExpected: number }
interface CityData { brandId: string; audits: CityAudit[]; engines?: string[]; monthly?: { used: number; limit: number; unlimited: boolean } }

type NapStatus = 'queued' | 'running' | 'done' | 'failed';
interface NapAudit {
  id: string; label: string; canonical: { name: string; website?: string }; urlCount: number; status: NapStatus; error: string | null;
  score: number | null; summary: { total: number; clean: number; withIssues: number; deadLinks: number; blocked?: number } | null;
  progressDone: number; createdAt: string; lastRunAt: string | null; linkedByDomain?: boolean;
}
interface NapData { brandId: string; audits: NapAudit[]; unlinked?: NapAudit[] }

/* ─────────────────────────── data ─────────────────────────── */

type Loaded<T> = { data: T | null; loading: boolean; error: string | null; reload: () => Promise<void> };

/**
 * GET a per-client list for the selected client only, keyed by its id:
 * switching clients clears the data at once and a late answer for the old
 * client is ignored. The answer must name the client it is for.
 */
function useClientList<T extends { brandId: string }>(path: (id: string) => string): Loaded<T> {
  const { selectedBrand } = useBrands();
  const brandId = selectedBrand?.id ?? null;
  const [state, setState] = React.useState<{ for: string | null; data: T | null; error: string | null }>({ for: null, data: null, error: null });
  const current = React.useRef(brandId);
  current.current = brandId;
  const pathRef = React.useRef(path);
  pathRef.current = path;

  const load = React.useCallback(async (id: string, signal?: AbortSignal) => {
    try {
      const res = await fetch(pathRef.current(id), { credentials: 'include', cache: 'no-store', signal });
      const body = await res.json().catch(() => ({}));
      if (signal?.aborted || current.current !== id) return;
      if (!res.ok) { setState({ for: id, data: null, error: body?.error || `Could not load (HTTP ${res.status})` }); return; }
      if (body?.brandId !== id) return;
      setState({ for: id, data: body as T, error: null });
    } catch (e) {
      if (signal?.aborted || current.current !== id) return;
      setState({ for: id, data: null, error: (e as Error).message || 'Could not load' });
    }
  }, []);

  React.useEffect(() => {
    if (!brandId) return;
    const ac = new AbortController();
    load(brandId, ac.signal);
    return () => ac.abort();
  }, [brandId, load]);

  const mine = state.for === brandId;
  return {
    data: mine ? state.data : null,
    error: mine ? state.error : null,
    loading: !!brandId && !mine,
    reload: React.useCallback(async () => { if (current.current) await load(current.current); }, [load]),
  };
}

const enc = encodeURIComponent;
const usePageData = () => useClientList<PageData>(id => `/api/page-audits?brandId=${enc(id)}`);
const useCityData = () => useClientList<CityData>(id => `/api/geo-audits?brandId=${enc(id)}`);
const useNapData = () => useClientList<NapData>(id => `/api/nap-audits?brandId=${enc(id)}`);

/** Re-load while something is still running (the worker finishes in the background). */
function usePollWhile(active: boolean, reload: () => Promise<void>, ms = 5000) {
  React.useEffect(() => {
    if (!active) return;
    const t = setInterval(() => { reload(); }, ms);
    return () => clearInterval(t);
  }, [active, reload, ms]);
}

/**
 * Page checks saved before checks were stored on the server live only in
 * this browser (one list for every account and client). They are shown,
 * never removed: under the client whose website domain they match (and no
 * other), or under "Not linked to a client".
 */
const LEGACY_KEY = 'livesov_geo_audits';
interface LegacyCheck { url: string; score: number; date: string; result?: Record<string, unknown> }
export function readLegacyChecks(): LegacyCheck[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = JSON.parse(localStorage.getItem(LEGACY_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((x): x is LegacyCheck => x && typeof x.url === 'string' && Number.isFinite(Number(x.score))) : [];
  } catch { return []; }
}
export const legacyId = (c: LegacyCheck) => `local-${new Date(c.date).getTime()}`;

function useLegacyChecks(brandId: string | null) {
  const { brands } = useBrands();
  const [all, setAll] = React.useState<LegacyCheck[]>([]);
  React.useEffect(() => { setAll(readLegacyChecks()); }, []);
  return React.useMemo(() => {
    const linkable = brands.map(b => ({ id: b.id, website: typeof b.website === 'string' ? b.website : null }));
    const mine: PageAuditItem[] = [];
    const unlinked: PageAuditItem[] = [];
    for (const c of all) {
      const item: PageAuditItem = { id: legacyId(c), url: c.url, score: Math.round(Number(c.score)), title: null, createdAt: c.date, local: true };
      const owner = linkByDomain(c.url, linkable);
      if (owner && owner === brandId) mine.push({ ...item, linkedByDomain: true });
      else if (!owner) unlinked.push(item);
    }
    return { mine, unlinked };
  }, [all, brands, brandId]);
}

/* ─────────────────────────── shared parts ─────────────────────────── */

/** "ChatGPT, Gemini and Grok". */
function listAnd(xs: string[]) { return xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`; }
function plural(n: number, w: string, many?: string) { return `${n.toLocaleString()} ${n === 1 ? w : many || w + 's'}`; }

function ClientChip() {
  const { selectedBrand } = useBrands();
  const name = selectedBrand?.name || '';
  if (!name) return null;
  return (
    <span className="av3-client" data-testid="client-chip">
      <span className="av3-client-tile" aria-hidden="true">{name.trim().charAt(0).toUpperCase()}</span>
      <span className="av3-client-name">{name}</span>
    </span>
  );
}

function Head({ sub }: { sub: string }) {
  return (
    <header className="av3-head">
      <h1 className="av3-title">Audits</h1>
      <ClientChip />
      <p className="av3-sub">{sub}</p>
    </header>
  );
}

function Ring({ value, size = 56, label, big }: { value: number | null; size?: number; label: string; big?: boolean }) {
  const r = big ? 42 : 23;
  const sw = big ? 10 : 6;
  const vb = big ? 100 : 56;
  const c = 2 * Math.PI * r;
  const v = value == null ? null : Math.max(0, Math.min(100, Math.round(value)));
  return (
    <svg className="av3-ring" viewBox={`0 0 ${vb} ${vb}`} width={size} height={size} role="img" aria-label={v == null ? `${label}: no score` : `${label}: ${v} of 100`}>
      <circle cx={vb / 2} cy={vb / 2} r={r} fill="none" stroke="var(--v3-track)" strokeWidth={sw} />
      {v == null ? (
        <rect x={vb / 2 - 7} y={vb / 2 - 1} width="14" height="2" rx="1" fill="#9CA3AF" />
      ) : (
        <>
          <circle className="v3-ring-arc" cx={vb / 2} cy={vb / 2} r={r} fill="none" stroke="var(--v3-accent)" strokeWidth={sw} strokeLinecap="round"
            strokeDasharray={`${(v / 100) * c} ${c}`} transform={`rotate(-90 ${vb / 2} ${vb / 2})`} style={{ ['--v3-ring-c' as string]: c } as React.CSSProperties} />
          <text x={vb / 2} y={big ? 50 : 33} textAnchor="middle" fontSize={big ? 24 : 15} fontWeight={700} fill="var(--v3-ink)">{v}</text>
          {big && <text x={vb / 2} y={65} textAnchor="middle" fontSize={10} fontWeight={500} fill="var(--v3-text-2)">of 100</text>}
        </>
      )}
    </svg>
  );
}

function Skeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div className="av3-skel" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="v3-skel av3-skel-row" />)}
    </div>
  );
}

function LoadError({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div className="v3-card av3-empty" role="alert">
      <p>{error}</p>
      <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={retry}>Try again</button>
    </div>
  );
}

/** Confirm dialog. Every audit start, re-run and delete goes through one. */
function Confirm({ title, body, confirmLabel, danger, busy, onCancel, onConfirm }: {
  title: string; body: React.ReactNode; confirmLabel: string; danger?: boolean; busy?: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); prev?.focus?.(); };
  }, [onCancel]);
  return (
    <div className="av3-modal-back" onPointerDown={e => { if (e.target === e.currentTarget) onCancel(); }}>
      <div ref={ref} className="av3-modal" role="dialog" aria-modal="true" aria-labelledby="av3-confirm-t" data-testid="audit-confirm">
        <h2 id="av3-confirm-t" className="v3-card-title">{title}</h2>
        <div className="av3-modal-body">{body}</div>
        <div className="av3-modal-actions">
          <button type="button" className="v3-btn v3-btn-secondary" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className={'v3-btn ' + (danger ? 'av3-btn-danger' : 'v3-btn-dark')} onClick={onConfirm} disabled={busy} data-testid="audit-confirm-go">
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────── Audit health ─────────────────────────── */

function latestPage(page: PageData | null, legacy: PageAuditItem[]): PageAuditItem | null {
  const all = [...(page?.audits ?? []), ...legacy].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return all[0] ?? null;
}
function latestCity(city: CityData | null): CityAudit | null {
  return (city?.audits ?? []).find(a => a.status === 'done' && a.mentionRate != null) ?? null;
}
function napWhen(a: NapAudit) { return a.lastRunAt || a.createdAt; }
function sortNap(list: NapAudit[]) { return [...list].sort((a, b) => (napWhen(a) < napWhen(b) ? 1 : -1)); }
function latestNap(nap: NapData | null): NapAudit | null {
  return sortNap(nap?.audits ?? []).find(a => a.score != null) ?? null;
}

function HealthItem({ name, value, label, extra, href, testid }: { name: string; value: number | null; label: string; extra?: string; href?: string; testid: string }) {
  return (
    <div className="av3-hl" data-testid={testid}>
      <Ring value={value} label={name} />
      <div className="av3-hl-copy">
        <span className="av3-hl-name">{name}{extra && <span className="av3-hl-extra"> {extra}</span>}</span>
        <span className="av3-hl-sub">{label}</span>
        {href && <Link className="av3-lk" href={href}>What to fix</Link>}
      </div>
    </div>
  );
}

function HealthStrip({ page, city, nap, legacy }: { page: Loaded<PageData>; city: Loaded<CityData>; nap: Loaded<NapData>; legacy: PageAuditItem[] }) {
  if (page.loading || city.loading || nap.loading) return <Skeleton rows={1} />;
  const p = latestPage(page.data, legacy);
  const c = latestCity(city.data);
  const cityRunning = (city.data?.audits ?? []).some(a => a.status === 'queued' || a.status === 'running');
  const n = latestNap(nap.data);
  return (
    <section className="v3-card av3-health v3-rise" aria-label="Audit health">
      <h2 className="av3-k">Audit health</h2>
      <div className="av3-health-grid">
        <HealthItem testid="health-page" name="Page check" value={p ? p.score : null}
          label={p ? `${shortDate(p.createdAt)} · ${hostKey(p.url)}` : 'Not run for this client'}
          href={p ? pageCheckHref(p) : undefined} />
        <HealthItem testid="health-city" name="By city" value={c && c.mentionRate != null ? Math.round(c.mentionRate * 100) : null}
          label={c && c.mentionRate != null ? `Named in ${Math.round(c.mentionRate * 100)}% of answers · ${shortDate(c.completedAt || c.createdAt)}` : cityRunning ? 'Running now' : 'Not run yet'}
          href={c ? `/dashboard/geo-audits/${enc(c.id)}` : undefined} />
        <HealthItem testid="health-listings" name="Listings" value={n ? n.score : null} extra={n ? `${n.score} of 100` : undefined}
          label={n ? `Last checked ${shortDate(napWhen(n))}` : 'Not run yet'}
          href={n ? `/dashboard/nap-audits/${enc(n.id)}` : undefined} />
      </div>
    </section>
  );
}

function pageCheckHref(a: PageAuditItem) { return `/dashboard/audits/page/${enc(a.id)}#what-to-fix`; }

/** All three lists, for the health strip on every tab. */
function useAllAudits() {
  const { selectedBrand } = useBrands();
  const page = usePageData();
  const city = useCityData();
  const nap = useNapData();
  const legacy = useLegacyChecks(selectedBrand?.id ?? null);
  return { page, city, nap, legacy };
}

function NoClient() {
  return <div className="v3-card av3-empty"><p>Pick a client in the switcher at the top left to see its audits.</p></div>;
}

/* ─────────────────────────── Page check ─────────────────────────── */

function pathOf(url: string) {
  try { const u = new URL(url); return (u.hostname.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname)); } catch { return url; }
}

function PageRows({ rows, testid }: { rows: PageAuditItem[]; testid: string }) {
  return (
    <ul className="av3-rows" data-testid={testid}>
      {rows.map(a => (
        <li key={a.id} className="av3-row">
          <span className="av3-row-date">{shortDate(a.createdAt)}</span>
          <span className="av3-row-main" title={a.url}>{pathOf(a.url)}</span>
          <span className="av3-row-score"><b>{a.score}</b> of 100</span>
          <Link className="av3-lk" href={`/dashboard/audits/page/${enc(a.id)}`}>View</Link>
        </li>
      ))}
    </ul>
  );
}

export function PageCheckTab() {
  const { selectedBrand } = useBrands();
  const { page, city, nap, legacy } = useAllAudits();
  const { toast } = useToast();
  const router = useRouter();
  const brandId = selectedBrand?.id ?? null;
  const [url, setUrl] = React.useState('');
  const [confirm, setConfirm] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Prefill with the client's own website; a new client starts fresh.
  const website = page.data?.website ?? null;
  React.useEffect(() => { setUrl(website || ''); setError(null); setConfirm(false); }, [brandId, website]);

  if (!brandId) return <div className="av3-page"><Head sub="See how ready one page is for AI answers." /><NoClient /></div>;

  const d = page.data;
  const quota = d?.quota;
  const none = !!quota && !quota.unlimited && quota.left <= 0;
  const own = [...(d?.audits ?? []), ...legacy.mine].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const unlinked = [...(d?.unlinked ?? []), ...legacy.unlinked].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));

  const run = async () => {
    const forId = brandId;
    setBusy(true); setError(null);
    try {
      const res = await fetch('/api/geo-audit', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim(), brandId: forId }),
      });
      const body = await res.json().catch(() => ({}));
      setConfirm(false);
      if (!res.ok) { setError(body?.error || `The check did not run (HTTP ${res.status}).`); return; }
      if (body?.id && body.brandId === forId) {
        router.push(`/dashboard/audits/page/${enc(body.id)}`);
        return;
      }
      toast('Page checked, but it could not be saved for this client.', 'error');
      page.reload();
    } catch (e) {
      setConfirm(false);
      setError((e as Error).message || 'The check did not run.');
    } finally {
      setBusy(false);
    }
  };

  const costLine = !quota ? null : quota.unlimited
    ? 'Uses 1 page check · Unlimited on your plan'
    : `Uses 1 page check · ${quota.left} of ${quota.limit} left this month`;

  return (
    <div className="av3-page" data-tab="page" data-brand={brandId} data-ready={d ? 'yes' : 'no'}>
      <Head sub="See how ready one page is for AI answers." />
      <HealthStrip page={page} city={city} nap={nap} legacy={legacy.mine} />
      {page.error ? <LoadError error={page.error} retry={page.reload} /> : !d ? <Skeleton rows={2} /> : (
        <>
          <section className="v3-card av3-check v3-rise" aria-label="Check a page">
            <h2 className="v3-card-title">Check a page</h2>
            <form className="av3-check-form" onSubmit={e => { e.preventDefault(); if (url.trim() && !none) setConfirm(true); }}>
              <label className="av3-field">
                <span className="av3-field-k">Page address</span>
                <input className="av3-input" type="text" inputMode="url" autoCapitalize="none" spellCheck={false}
                  value={url} onChange={e => setUrl(e.target.value)} placeholder="yoursite.com/page" data-testid="page-url" />
              </label>
              {d.quickPicks.length > 0 && (
                <div className="av3-picks" role="group" aria-label="Quick picks">
                  <span className="av3-picks-k">Quick picks</span>
                  {d.quickPicks.map(p => (
                    <button key={p.label} type="button" className={'av3-pill' + (url.trim() === p.url ? ' on' : '')} onClick={() => setUrl(p.url)}>{p.label}</button>
                  ))}
                </div>
              )}
              <div className="av3-go">
                <button type="submit" className="v3-btn v3-btn-primary av3-primary" disabled={!url.trim() || none || busy} data-testid="primary">
                  {busy ? 'Checking…' : 'Check this page'}
                </button>
                {costLine && <span className="av3-cost" data-testid="cost">{none ? 'No page checks left this month' : costLine}</span>}
              </div>
              {error && <p className="av3-msg" role="alert">{error}</p>}
            </form>
          </section>

          <section className="v3-card av3-list v3-rise" aria-label="Past checks for this client">
            <h2 className="v3-card-title">Past checks for this client</h2>
            {own.length === 0
              ? <p className="av3-none">No page checked yet for this client.</p>
              : <PageRows rows={own} testid="page-past" />}
          </section>

          {unlinked.length > 0 && (
            <section className="av3-note v3-rise" aria-label="Not linked to a client" data-testid="unlinked">
              <h2 className="av3-note-t">Not linked to a client</h2>
              <p className="av3-note-p">Saved before checks were tied to a client, and the site matches no single client. Kept here, nothing removed.</p>
              <PageRows rows={unlinked} testid="page-unlinked" />
            </section>
          )}
        </>
      )}
      {confirm && (
        <Confirm title="Check this page?" busy={busy} confirmLabel="Check this page" onCancel={() => setConfirm(false)} onConfirm={run}
          body={<>
            <p className="av3-modal-url">{url.trim()}</p>
            <p>{quota?.unlimited ? 'Uses 1 page check. Unlimited on your plan.' : `Uses 1 of your ${quota?.limit ?? ''} page checks this month. ${Math.max(0, (quota?.left ?? 1) - 1)} left after this.`}</p>
            <p className="v3-dim">For {selectedBrand?.name}. No scan credits used.</p>
          </>} />
      )}
    </div>
  );
}

/* ─────────────────────────── By city ─────────────────────────── */

const CITY_STATUS: Record<CityStatus, string> = { queued: 'Waiting to start', running: 'Running', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' };
const MAX_CITIES = 5;

function brandCities(b: Record<string, unknown> | null): string[] {
  if (!b) return [];
  const out: string[] = [];
  const add = (s: unknown) => { const t = typeof s === 'string' ? s.trim() : ''; if (t && !out.some(x => x.toLowerCase() === t.toLowerCase())) out.push(t); };
  add(b.city);
  if (Array.isArray(b.nearbyAreas)) b.nearbyAreas.forEach(add);
  return out;
}

export function CityTab() {
  const { selectedBrand } = useBrands();
  const { status } = useCredits();
  const { toast } = useToast();
  const { page, city, nap, legacy } = useAllAudits();
  const brandId = selectedBrand?.id ?? null;
  const cities = React.useMemo(() => brandCities(selectedBrand as Record<string, unknown> | null), [selectedBrand]);
  const prompts = React.useMemo(() => {
    const q = (selectedBrand as { queries?: unknown } | null)?.queries;
    return Array.isArray(q) ? q.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
  }, [selectedBrand]);
  const [picked, setPicked] = React.useState<string[]>([]);
  const [confirm, setConfirm] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { setPicked(cities.slice(0, 1)); setConfirm(false); setError(null); }, [brandId, cities]);

  const running = (city.data?.audits ?? []).some(a => a.status === 'queued' || a.status === 'running');
  usePollWhile(running, city.reload);

  if (!brandId) return <div className="av3-page"><Head sub="See what AI answers in each city you serve." /><NoClient /></div>;

  // The engines this check will ask, from the API (the same list the run and
  // the credit reservation use). The shared constant covers a response from
  // before the field existed.
  const engines = city.data?.engines?.length ? city.data.engines : [...GEO_AUDIT_PLATFORMS];
  const engineCount = plural(engines.length, 'AI engine');
  const shape = { regionsCount: picked.length, promptsCount: prompts.length, platformsCount: engines.length };
  const cost = computeAuditCost(shape);
  const credit = computeAuditCreditState(status, shape);
  const monthly = city.data?.monthly;
  const monthlyOut = !!monthly && !monthly.unlimited && monthly.used >= monthly.limit;
  const blocked = !picked.length || !prompts.length || credit.blocked || monthlyOut;
  const left = credit.isUnlimited ? 'Unlimited credits' : `${credit.remaining.toLocaleString()} credits left`;

  const toggle = (c: string) => setPicked(p => p.includes(c) ? p.filter(x => x !== c) : p.length >= MAX_CITIES ? p : [...p, c]);

  const start = async () => {
    const forId = brandId;
    setBusy(true); setError(null);
    try {
      const res = await fetch('/api/geo-audits', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brandId: forId, regions: picked, prompts }),
      });
      const body = await res.json().catch(() => ({}));
      setConfirm(false);
      if (!res.ok) { setError(body?.message || body?.error || `The city check did not start (HTTP ${res.status}).`); return; }
      toast('City check started.', 'success');
      city.reload();
    } catch (e) {
      setConfirm(false);
      setError((e as Error).message || 'The city check did not start.');
    } finally { setBusy(false); }
  };

  const audits = city.data?.audits ?? [];
  return (
    <div className="av3-page" data-tab="city" data-brand={brandId} data-ready={city.data ? 'yes' : 'no'}>
      <Head sub="See what AI answers in each city you serve." />
      <HealthStrip page={page} city={city} nap={nap} legacy={legacy.mine} />
      {city.error ? <LoadError error={city.error} retry={city.reload} /> : !city.data ? <Skeleton rows={2} /> : (
        <>
          <section className="v3-card av3-city v3-rise" aria-label="City check">
            <span className="av3-city-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></svg>
            </span>
            <h2 className="av3-city-t">See what AI answers in each city you serve.</h2>
            {cities.length === 0 ? (
              <p className="av3-city-p">This client has no city yet. Add the cities it serves in <Link className="av3-lk" href="/dashboard/setup">Brand setup</Link>.</p>
            ) : prompts.length === 0 ? (
              <p className="av3-city-p">This client has no tracked questions yet. Add some in <Link className="av3-lk" href="/dashboard/prompts">Tracked prompts</Link>.</p>
            ) : (
              <>
                <div className="av3-picks av3-picks-c" role="group" aria-label="Cities to check">
                  {cities.map(c => (
                    <button key={c} type="button" className={'av3-pill' + (picked.includes(c) ? ' on' : '')} aria-pressed={picked.includes(c)} onClick={() => toggle(c)}>{c}</button>
                  ))}
                </div>
                <p className="av3-city-p">Asks your {plural(prompts.length, 'tracked question')} in {plural(picked.length, 'city', 'cities')}, on <span data-testid="city-engines" data-count={engines.length}>{engineCount} ({listAnd(engines)})</span>. Up to {MAX_CITIES} cities.</p>
                <div className="av3-go av3-go-c">
                  <button type="button" className="v3-btn v3-btn-primary av3-primary" disabled={blocked || busy} onClick={() => setConfirm(true)} data-testid="primary">
                    {busy ? 'Starting…' : 'Run a city check'}
                  </button>
                  <span className="av3-cost" data-testid="cost">
                    {monthlyOut ? `No city checks left this month (${monthly!.used} of ${monthly!.limit} used)`
                      : credit.blocked && credit.blockMessage ? credit.blockMessage
                      : `Uses ${plural(cost, 'credit')} · ${left}`}
                  </span>
                </div>
              </>
            )}
            {error && <p className="av3-msg" role="alert">{error}</p>}
          </section>

          {audits.length > 0 && (
            <section className="v3-card av3-list v3-rise" aria-label="Past city checks">
              <h2 className="v3-card-title">Past city checks</h2>
              <ul className="av3-rows" data-testid="city-past">
                {audits.map(a => (
                  <li key={a.id} className="av3-row">
                    <span className="av3-row-date">{shortDate(a.createdAt)}</span>
                    <span className="av3-row-main">{a.regions.join(', ')}</span>
                    <span className="av3-row-score">
                      {a.status === 'done' && a.mentionRate != null ? <><b>{Math.round(a.mentionRate * 100)}%</b> named</> : CITY_STATUS[a.status]}
                    </span>
                    <Link className="av3-lk" href={`/dashboard/geo-audits/${enc(a.id)}`}>View</Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {confirm && (
        <Confirm title="Run a city check?" busy={busy} confirmLabel={`Run for ${plural(cost, 'credit')}`} onCancel={() => setConfirm(false)} onConfirm={start}
          body={<>
            <p><b>{plural(cost, 'credit')}</b>: {plural(picked.length, 'city', 'cities')} × {plural(prompts.length, 'question')} × <span data-testid="city-confirm-engines">{engineCount}</span>.</p>
            <p className="v3-dim">Engines: {listAnd(engines)}.</p>
            <p>{credit.isUnlimited ? 'Unlimited credits on your plan.' : `${credit.remaining.toLocaleString()} credits left now, ${Math.max(0, credit.remaining - cost).toLocaleString()} after this.`}</p>
            {monthly && !monthly.unlimited && <p>Also uses 1 of your {monthly.limit} city checks this month ({monthly.used} used).</p>}
            <p className="v3-dim">For {selectedBrand?.name}: {picked.join(', ')}.</p>
          </>} />
      )}
    </div>
  );
}

/* ─────────────────────────── Listings ─────────────────────────── */

const STAT_COPY: Array<{ key: 'correct' | 'wrong' | 'blocked' | 'dead'; label: string; meaning: string }> = [
  { key: 'correct', label: 'Correct', meaning: 'Name, address and phone all match.' },
  { key: 'wrong', label: 'Wrong details', meaning: 'Something on the listing is different.' },
  { key: 'blocked', label: 'Blocked', meaning: 'The site would not let us read it.' },
  { key: 'dead', label: 'Dead links', meaning: 'The listing page no longer opens.' },
];

interface NapDetail { id: string; brandId: string | null; results: NapResultLike[]; overrides: Record<string, boolean> }

function useNapDetail(id: string | null, brandId: string | null, version: string) {
  const [state, setState] = React.useState<{ key: string; rows: FixFirstRow[] | null; empty: boolean; error: boolean } | null>(null);
  const key = `${brandId}:${id}:${version}`;
  React.useEffect(() => {
    if (!id || !brandId) return;
    const ac = new AbortController();
    fetch(`/api/nap-audits/${enc(id)}?brandId=${enc(brandId)}`, { credentials: 'include', cache: 'no-store', signal: ac.signal })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(String(r.status))))
      .then((b: { audit?: NapDetail }) => {
        const results = Array.isArray(b.audit?.results) ? b.audit!.results : [];
        setState({ key, rows: fixFirst(results, b.audit?.overrides || {}), empty: results.length === 0, error: false });
      })
      .catch(() => { if (!ac.signal.aborted) setState({ key, rows: null, empty: false, error: true }); });
    return () => ac.abort();
  }, [id, brandId, key]);
  return state && state.key === key ? state : null;
}

function RowMenu({ label, onRerun, onDelete, canWrite }: { label: string; onRerun: () => void; onDelete: () => void; canWrite: boolean }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', off);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', off); document.removeEventListener('keydown', key); };
  }, [open]);
  if (!canWrite) return <span className="av3-menu-spacer" />;
  return (
    <div className="av3-more" ref={ref}>
      <button type="button" className="av3-more-btn" aria-label={`More for ${label}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="currentColor" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /><circle cx="19" cy="12" r="1.6" fill="currentColor" /></svg>
      </button>
      {open && (
        <div className="v3-menu av3-more-menu" role="menu">
          <button type="button" role="menuitem" className="v3-menu-item" onClick={() => { setOpen(false); onRerun(); }}>Re-run</button>
          <button type="button" role="menuitem" className="v3-menu-item av3-danger-item" onClick={() => { setOpen(false); onDelete(); }}>Delete</button>
        </div>
      )}
    </div>
  );
}

type NapAction = { kind: 'rerun' | 'delete'; audit: NapAudit };

export function ListingsTab() {
  const { selectedBrand, selectedBrandLocked } = useBrands();
  const { toast } = useToast();
  const { page, city, nap, legacy } = useAllAudits();
  const brandId = selectedBrand?.id ?? null;
  const [action, setAction] = React.useState<NapAction | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [setup, setSetup] = React.useState(false);
  React.useEffect(() => { setAction(null); setSetup(false); }, [brandId]);

  const audits = React.useMemo(() => sortNap(nap.data?.audits ?? []), [nap.data]);
  const running = audits.some(a => a.status === 'queued' || a.status === 'running');
  usePollWhile(running, nap.reload, 4000);
  const latest = latestNap(nap.data);
  const detail = useNapDetail(latest?.id ?? null, brandId, latest ? `${latest.lastRunAt}` : '');
  const role = (selectedBrand as Record<string, unknown> | null)?.teamRole;
  const canWrite = role !== 'viewer' && !selectedBrandLocked;

  if (!brandId) return <div className="av3-page"><Head sub="Is your name, address and phone the same everywhere?" /><NoClient /></div>;

  const act = async () => {
    if (!action) return;
    const forId = brandId;
    setBusy(true);
    try {
      const res = await fetch(`/api/nap-audits/${enc(action.audit.id)}?brandId=${enc(forId)}`, {
        method: action.kind === 'rerun' ? 'POST' : 'DELETE', credentials: 'include',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) toast(body?.error || (action.kind === 'rerun' ? 'Could not check again.' : 'Could not delete.'), 'error');
      else toast(action.kind === 'rerun' ? 'Checking the listings again.' : 'Check deleted.', 'success');
      setAction(null);
      nap.reload();
    } finally { setBusy(false); }
  };

  const stats = listingStats(latest?.summary);
  const sub = 'Is your name, address and phone the same everywhere?';
  return (
    <div className="av3-page" data-tab="listings" data-brand={brandId} data-ready={nap.data ? 'yes' : 'no'}>
      <Head sub={sub} />
      <HealthStrip page={page} city={city} nap={nap} legacy={legacy.mine} />
      {nap.error ? <LoadError error={nap.error} retry={nap.reload} /> : !nap.data ? <Skeleton rows={3} /> : audits.length === 0 ? (
        <section className="v3-card av3-empty v3-rise" data-testid="listings-empty">
          <p>No listings check for this client yet.</p>
          {canWrite && <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={() => setSetup(true)}>Set up a listings check</button>}
        </section>
      ) : (
        <>
          {latest && (
            <section className="v3-card av3-score v3-rise" aria-label="Listings score">
              <div className="av3-score-head">
                <Ring value={latest.score} size={112} label="Listings score" big />
                <div className="av3-hl-copy">
                  <span className="av3-score-t">Listings score</span>
                  <span className="av3-hl-sub">Last checked {shortDate(napWhen(latest))}</span>
                  <Link className="av3-lk" href={`/dashboard/nap-audits/${enc(latest.id)}`}>What to fix</Link>
                </div>
              </div>
              {stats ? (
                <div className="av3-stats" data-testid="listing-stats">
                  {STAT_COPY.map(s => (
                    <div key={s.key} className="av3-stat">
                      <span className="av3-stat-top"><b className="v3-num">{stats[s.key]}</b><span>{s.label}</span></span>
                      <span className="av3-stat-p">{s.meaning}</span>
                    </div>
                  ))}
                </div>
              ) : <p className="av3-none">This check kept no totals to show.</p>}
            </section>
          )}

          {latest && (
            <section className="v3-card av3-list v3-rise" aria-label="Fix these first">
              <h2 className="v3-card-title">Fix these first</h2>
              {!detail ? <Skeleton rows={1} />
                : detail.error ? <p className="av3-none">Could not load the listings of this check.</p>
                : detail.empty ? <p className="av3-none" data-testid="fix-none">This check did not keep per-site details, so there is no list to show.</p>
                : detail.rows && detail.rows.length === 0 ? <p className="av3-none">Every listing we could read matches. Nothing to fix first.</p>
                : (
                  <ul className="av3-rows" data-testid="fix-first">
                    {detail.rows!.map(r => (
                      <li key={r.url} className="av3-row av3-row-fix">
                        <span className="av3-row-site">{r.site}</span>
                        <span className="av3-row-main">{r.wrong}</span>
                        <a className="av3-lk" href={r.url} target="_blank" rel="noopener noreferrer">Open listing</a>
                      </li>
                    ))}
                  </ul>
                )}
            </section>
          )}

          <section className="v3-card av3-list v3-rise" aria-label="Past checks">
            <div className="av3-list-head">
              <div>
                <h2 className="v3-card-title">Past checks</h2>
                {latest && <span className="av3-hl-sub" data-testid="nudge">{lastCheckedText(napWhen(latest))}.</span>}
              </div>
              {latest && canWrite && (
                <div className="av3-again">
                  <span className="av3-cost">No credits used</span>
                  <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" disabled={running}
                    onClick={() => setAction({ kind: 'rerun', audit: latest })}>{running ? 'Checking now…' : 'Check again'}</button>
                </div>
              )}
            </div>
            <ul className="av3-rows" data-testid="listings-past">
              {audits.map(a => (
                <li key={a.id} className="av3-row av3-row-nap">
                  <span className="av3-row-date">{shortDate(napWhen(a))}</span>
                  <span className="av3-row-main">{a.label}</span>
                  <span className="av3-row-score">
                    {a.status === 'queued' || a.status === 'running'
                      ? `Checking ${a.progressDone} of ${a.urlCount}`
                      : a.score != null ? <><b>{a.score}</b> of 100</> : a.status === 'failed' ? 'Failed' : ''}
                  </span>
                  <Link className="av3-lk" href={`/dashboard/nap-audits/${enc(a.id)}`}>View</Link>
                  <RowMenu label={`${a.label}, ${shortDate(napWhen(a))}`} canWrite={canWrite}
                    onRerun={() => setAction({ kind: 'rerun', audit: a })} onDelete={() => setAction({ kind: 'delete', audit: a })} />
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
      {(nap.data?.unlinked?.length ?? 0) > 0 && (
        <section className="av3-note v3-rise" aria-label="Not linked to a client" data-testid="unlinked">
          <h2 className="av3-note-t">Not linked to a client</h2>
          <p className="av3-note-p">Saved before checks were tied to a client, and the website matches no single client. Kept here, nothing removed.</p>
          <ul className="av3-rows">
            {sortNap(nap.data!.unlinked!).map(a => (
              <li key={a.id} className="av3-row">
                <span className="av3-row-date">{shortDate(napWhen(a))}</span>
                <span className="av3-row-main">{a.label}</span>
                <span className="av3-row-score">{a.score != null ? <><b>{a.score}</b> of 100</> : ''}</span>
                <Link className="av3-lk" href={`/dashboard/nap-audits/${enc(a.id)}`}>View</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {action && (
        <Confirm busy={busy} onCancel={() => setAction(null)} onConfirm={act} danger={action.kind === 'delete'}
          title={action.kind === 'rerun' ? 'Check these listings again?' : 'Delete this check?'}
          confirmLabel={action.kind === 'rerun' ? 'Check again' : 'Delete'}
          body={action.kind === 'rerun'
            ? <><p>Reads all {plural(action.audit.urlCount, 'listing')} of “{action.audit.label}” again. No credits used.</p><p className="v3-dim">Its score history is kept.</p></>
            : <><p>“{action.audit.label}” and its score history are removed for good.</p><p className="v3-dim">The listings themselves are not touched.</p></>} />
      )}
      {setup && brandId && (
        <NewNapAuditModal brandId={brandId} brandName={selectedBrand?.name ?? null}
          brandCity={typeof selectedBrand?.city === 'string' ? selectedBrand.city : null}
          onClose={() => setSetup(false)} onCreated={() => nap.reload()} />
      )}
    </div>
  );
}

/* ─────────────────────────── Page check detail ─────────────────────────── */

interface CategoryResult { name: string; score: number; findings: string[]; label?: string }
interface CheckResult { url: string; overallScore: number; categories: CategoryResult[] | Record<string, CategoryResult>; recommendations: string[]; meta?: { title?: string; wordCount?: number } }

function cats(c: CheckResult['categories'] | undefined): CategoryResult[] {
  if (!c) return [];
  if (Array.isArray(c)) return c;
  return Object.entries(c).map(([k, v]) => ({ ...v, name: v.label || v.name || k }));
}

export function PageCheckDetail({ id }: { id: string }) {
  const { selectedBrand, brands } = useBrands();
  const brandId = selectedBrand?.id ?? null;
  const [state, setState] = React.useState<{ key: string; check: { url: string; score: number; createdAt: string; result: CheckResult } | null; error: string | null } | null>(null);
  const key = `${brandId}:${id}`;

  React.useEffect(() => {
    if (!brandId) return;
    if (id.startsWith('local-')) {
      // A check from before checks were saved on the server: read it from
      // this browser, shown only if it is this client's or no client's.
      const found = readLegacyChecks().find(x => legacyId(x) === id);
      const owner = found ? linkByDomain(found.url, brands.map(b => ({ id: b.id, website: typeof b.website === 'string' ? b.website : null }))) : null;
      const c = found && (!owner || owner === brandId) ? found : null;
      setState({ key, check: c ? { url: c.url, score: Math.round(Number(c.score)), createdAt: c.date, result: (c.result || {}) as unknown as CheckResult } : null, error: c ? null : 'This check is not one of this client’s.' });
      return;
    }
    const ac = new AbortController();
    fetch(`/api/page-audits/${enc(id)}?brandId=${enc(brandId)}`, { credentials: 'include', cache: 'no-store', signal: ac.signal })
      .then(async r => {
        const b = await r.json().catch(() => ({}));
        if (ac.signal.aborted) return;
        if (!r.ok || b.brandId !== brandId) { setState({ key, check: null, error: r.status === 404 ? 'This check is not one of this client’s.' : (b.error || 'Could not load this check.') }); return; }
        setState({ key, check: { url: b.audit.url, score: b.audit.score, createdAt: b.audit.createdAt, result: b.audit.result as CheckResult }, error: null });
      })
      .catch(() => { if (!ac.signal.aborted) setState({ key, check: null, error: 'Could not load this check.' }); });
    return () => ac.abort();
  }, [brandId, id, key, brands]);

  const mine = state && state.key === key ? state : null;

  return (
    <div className="av3-page">
      <header className="av3-head">
        <Link className="av3-back" href="/dashboard/audits">← Page check</Link>
        <h1 className="av3-title">Page check</h1>
        <ClientChip />
      </header>
      {!brandId ? <NoClient /> : !mine ? <Skeleton rows={2} /> : mine.error || !mine.check ? (
        <div className="v3-card av3-empty" role="alert"><p>{mine.error}</p><Link className="v3-btn v3-btn-secondary v3-btn-sm" href="/dashboard/audits">Back to Page check</Link></div>
      ) : (
        <>
          <section className="v3-card av3-score v3-rise" aria-label="Page score">
            <div className="av3-score-head">
              <Ring value={mine.check.score} size={112} label="Page score" big />
              <div className="av3-hl-copy">
                <span className="av3-score-t">{mine.check.result?.meta?.title || hostKey(mine.check.url)}</span>
                <a className="av3-lk av3-url" href={mine.check.url} target="_blank" rel="noopener noreferrer">{pathOf(mine.check.url)}</a>
                <span className="av3-hl-sub">Checked {shortDate(mine.check.createdAt)}</span>
              </div>
            </div>
          </section>
          <section id="what-to-fix" className="v3-card av3-list v3-rise" aria-label="What to fix">
            <h2 className="v3-card-title">What to fix</h2>
            {(mine.check.result?.recommendations ?? []).length === 0
              ? <p className="av3-none">Nothing big to fix on this page.</p>
              : <ol className="av3-fixes">{mine.check.result.recommendations.map((r, i) => <li key={i}>{r}</li>)}</ol>}
          </section>
          {cats(mine.check.result?.categories).length > 0 && (
            <section className="v3-card av3-list v3-rise" aria-label="Scores by area">
              <h2 className="v3-card-title">Scores by area</h2>
              <ul className="av3-areas">
                {cats(mine.check.result.categories).map(c => (
                  <li key={c.name}>
                    <span className="av3-area-top"><span>{c.name}</span><b className="v3-num">{c.score}</b></span>
                    <span className="v3-bar"><i style={{ width: `${Math.max(0, Math.min(100, c.score))}%` }} /></span>
                    {c.findings?.length > 0 && <span className="av3-area-p">{c.findings.slice(0, 3).join('. ')}.</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
