'use client';
/**
 * Shared pieces of the v3 rank tracking tabs. Every tab works on the client
 * picked in the sidebar only: requests carry ?brand=<id> and the API keeps
 * them to that client's linked website (lib/rank-tracking/brand-scope.ts).
 *
 * One of the owner's own websites (no client) can be picked instead. The
 * tabs then get it as `brand` with `own: true`, its domain as the name, and
 * requests carry ?site=<website id>: the same tabs, on that website alone.
 */
import React from 'react';
import { useBrands } from '@/contexts/BrandContext';
import { rtFetch } from '@/components/rank-tracking/RankUi';
import { V3Icon } from '@/components/dashboard/v3/icons';
import { initials } from '@/components/dashboard/v3/hooks';
import './rank-v3.css';

export { rtFetch };

export interface RankBrand {
  /** The client's id, or `site:<website id>` for an own website. */
  id: string; name: string; website: string;
  /** One of the owner's own websites: no client behind it. */
  own?: boolean;
  /** The own website's id. */
  siteId?: string;
}

/** The client picked in the sidebar and a helper that scopes an API path to it. */
export function useRankBrand(): { ready: boolean; brand: RankBrand | null; api: (path: string) => string } {
  const { selectedBrand, selectedSite, loading } = useBrands();
  const siteId = selectedSite?.id, siteDomain = selectedSite?.domain;
  const brand = React.useMemo<RankBrand | null>(() => (siteId && siteDomain
    ? { id: `site:${siteId}`, name: siteDomain, website: siteDomain, own: true, siteId }
    : selectedBrand
      ? { id: selectedBrand.id, name: selectedBrand.name, website: typeof selectedBrand.website === 'string' ? selectedBrand.website.trim() : '' }
      : null), [selectedBrand, siteId, siteDomain]);
  const api = React.useCallback((path: string) => {
    if (!brand) return path;
    const q = brand.own ? `site=${encodeURIComponent(brand.siteId || '')}` : `brand=${encodeURIComponent(brand.id)}`;
    return `${path}${path.includes('?') ? '&' : '?'}${q}`;
  }, [brand]);
  return { ready: !loading, brand, api };
}

/**
 * Load JSON for the current client; reloads when the client changes and
 * drops answers that arrive for a client no longer picked.
 */
export function useScopedLoad<T>(path: string | null, deps: unknown[] = []): { data: T | null; error: string; loading: boolean; reload: () => Promise<void> } {
  const [data, setData] = React.useState<T | null>(null);
  const [error, setError] = React.useState('');
  const [loading, setLoading] = React.useState(!!path);
  const seq = React.useRef(0);
  const load = React.useCallback(async () => {
    if (!path) { setLoading(false); return; }
    const n = ++seq.current;
    setLoading(true);
    try {
      const d = await rtFetch<T>(path);
      if (n !== seq.current) return;
      setData(d);
      setError('');
    } catch (e) {
      if (n !== seq.current) return;
      setError((e as Error).message || 'Could not load this page.');
    } finally {
      if (n === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  React.useEffect(() => { setData(null); load(); }, [load]);
  return { data, error, loading, reload: load };
}

export function fmtDay(iso: string | null | undefined, weekday = false): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', weekday ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' });
}

export function fmtWhen(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The client chip under each tab title. */
export function ClientChip({ name, own }: { name: string; own?: boolean }) {
  return (
    <span className={'rk-chip' + (own ? ' own' : '')} data-testid="rk-client-chip">
      <span className="rk-chip-mark" aria-hidden="true">{own ? <V3Icon name="globe" size={11} /> : initials(name)}</span>
      <span><span className="v3-sr">{own ? 'Your own website: ' : 'Client: '}</span>{name}</span>
    </span>
  );
}

export function RankHeader({ title, brand, lede, actions }: { title: string; brand: RankBrand | null; lede: string; actions?: React.ReactNode }) {
  return (
    <header className="rk-head v3-rise">
      <div className="rk-head-copy">
        <h1 className="v3-large-title">{title}</h1>
        {brand && <ClientChip name={brand.name} own={brand.own} />}
        <p className="rk-lede">{lede}</p>
      </div>
      {actions && <div className="rk-actions">{actions}</div>}
    </header>
  );
}

/** Shown when no client is picked, or the picked one is shared by another account. */
export function NoClient({ title, lede, shared }: { title: string; lede: string; shared?: boolean }) {
  return (
    <div className="v3-page v3-ov">
      <RankHeader title={title} brand={null} lede={lede} />
      <section className="v3-card" style={{ textAlign: 'center', padding: '40px 24px' }}>
        <h2 className="v3-card-title">{shared ? 'Rank tracking for this client is managed by its owner' : 'Pick a client first'}</h2>
        <p className="v3-card-sub" style={{ marginTop: 8 }}>
          {shared ? 'Shared clients show their AI visibility here. Google rankings stay with the account that tracks them.' : 'Choose a client at the top left of the sidebar, or add one there.'}
        </p>
      </section>
    </div>
  );
}

export function ErrorCard({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className="v3-card" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <span style={{ flex: 1, color: 'var(--v3-bad)' }}>{text}</span>
      <button type="button" className="v3-btn v3-btn-secondary" onClick={onRetry}>Try again</button>
    </div>
  );
}

export function Skeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <span className="v3-sr">Loading</span>
      {Array.from({ length: rows }, (_, i) => <div key={i} className="v3-skel" style={{ height: i ? 260 : 110 }} />)}
    </div>
  );
}

export function RankBadge({ rank, depth = 30 }: { rank: number | null; depth?: number }) {
  const cls = rank != null && rank <= 3 ? ' top3' : rank != null && rank <= 10 ? ' top10' : '';
  return <span className={'rk-rank' + cls}>{rank ?? `${depth}+`}<span className="v3-sr">{rank == null ? ` not in the top ${depth}` : ''}</span></span>;
}

/** Positions gained (positive) or lost (negative), as a pill. */
export function ChangePill({ v, sm, avg }: { v: number; sm?: boolean; avg?: boolean }) {
  // An average keeps one decimal ("-2.2"); a single keyword's change is whole.
  const n = avg ? Math.round(Math.abs(v) * 10) / 10 : Math.abs(Math.round(v));
  if (!n) return <span className={'v3-delta' + (sm ? ' sm' : '')}>0<span className="v3-sr"> no change</span></span>;
  return (
    <span className={'v3-delta ' + (v > 0 ? 'up' : 'down') + (sm ? ' sm' : '')}>
      <V3Icon name={v > 0 ? 'arrow-up' : 'arrow-down'} size={12} />{v > 0 ? '+' : '-'}{n}
      <span className="v3-sr">{v > 0 ? ' positions up' : ' positions down'}{avg ? ' on average per keyword' : ''}</span>
    </span>
  );
}

/** Rank over time; position 1 at the top, not ranking at the bottom. Green when better than the first point, red when worse. */
export function Spark({ ranks, depth = 30, label }: { ranks: (number | null)[]; depth?: number; label: string }) {
  const pts = ranks.slice(-8);
  if (pts.length < 2) return <span className="v3-dim" aria-label="Not enough checks for a trend">-</span>;
  const w = 84, h = 26, max = depth + 1;
  const y = (r: number | null) => 3 + ((Math.min(r ?? max, max) - 1) / (max - 1)) * (h - 6);
  const x = (i: number) => 2 + (i / (pts.length - 1)) * (w - 4);
  const first = pts[0] ?? max, last = pts[pts.length - 1] ?? max;
  const color = last < first ? 'var(--v3-good-vivid)' : last > first ? 'var(--v3-bad-vivid)' : 'var(--v3-text-3)';
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
      <polyline points={pts.map((r, i) => `${x(i).toFixed(1)},${y(r).toFixed(1)}`).join(' ')} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** Tag for an alert or activity line, from its wording. */
export function alertKind(message: string, kind: string): { label: string; tone: 'up' | 'down' | 'mid' } {
  const m = message.toLowerCase();
  if (/ai answers|mentioned/.test(m)) return { label: 'AI', tone: 'mid' };
  const top = m.match(/entered the top (\d+)/);
  if (top) return { label: `▲ TOP ${top[1]}`, tone: 'up' };
  if (/new best/.test(m)) return { label: '★ BEST', tone: 'up' };
  if (/gained/.test(m)) return { label: '▲ UP', tone: 'up' };
  if (/left the top|new worst|lost|drop/.test(m)) return { label: '▼ DROP', tone: 'down' };
  return { label: kind === 'alert' ? 'ALERT' : 'MOVE', tone: 'mid' };
}

export interface ActivityRow { message: string; kind: string; at: string }

export function ActivityList({ rows, empty }: { rows: ActivityRow[]; empty: string }) {
  if (!rows.length) return <p className="rk-empty-line">{empty}</p>;
  return (
    <ul className="rk-list">
      {rows.map((a, i) => {
        const t = alertKind(a.message, a.kind);
        return (
          <li key={`${a.at}-${i}`}>
            <span className={`rk-atag ${t.tone}`}>{t.label}</span>
            <span className="grow"><b>{a.message}</b><small>{fmtDay(a.at)}</small></span>
          </li>
        );
      })}
    </ul>
  );
}

export function winsDrops(rows: ActivityRow[]): { wins: number; drops: number } {
  let wins = 0, drops = 0;
  for (const a of rows) { const t = alertKind(a.message, a.kind).tone; if (t === 'up') wins++; else if (t === 'down') drops++; }
  return { wins, drops };
}

/** A small modal dialog. Escape and the backdrop close it unless busy. */
export function Dialog({ title, onClose, busy, children, footer, labelId }: {
  title: string; onClose: () => void; busy?: boolean; children: React.ReactNode; footer: React.ReactNode; labelId: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, textarea, select, button:not([data-close])');
    first?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('keydown', esc); prev?.focus?.(); };
  }, [busy, onClose]);
  return (
    <div className="rk-modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div ref={ref} className="rk-modal" role="dialog" aria-modal="true" aria-labelledby={labelId}>
        <div className="rk-modal-h">
          <h2 id={labelId}>{title}</h2>
          <button type="button" data-close className="v3-icon-btn" aria-label="Close" onClick={onClose} disabled={busy}><V3Icon name="close" size={18} /></button>
        </div>
        <div className="rk-modal-b">{children}</div>
        <div className="rk-modal-f">{footer}</div>
      </div>
    </div>
  );
}

/** Close a popover menu on outside click or Escape. */
export function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null>) {
  React.useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', click);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', click); document.removeEventListener('keydown', key); };
  }, [open, close, ref]);
}

export function GlobeIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" />
    </svg>
  );
}

export function LinkIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </svg>
  );
}

export function DotsIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>;
}
