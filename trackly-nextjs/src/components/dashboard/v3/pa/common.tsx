'use client';
// Shared parts of the four Prompts & answers tabs: page header with the
// client chip, brand-scoped data loading, dialogs, pagination, skeleton.

import * as React from 'react';
import { useBrands } from '@/contexts/BrandContext';
import { V3Icon } from '../icons';
import './pa.css';
import { initials } from '../hooks';

/* ─────────────────────────── data ─────────────────────────── */

export interface Scoped<T> {
  data: T | null;
  /** True until data for THIS url (brand + filters) has arrived. */
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * Fetch JSON for the selected client. The result is tied to the URL it was
 * fetched for: after a client switch the old client's data is never
 * returned, not even for one render, and a late answer for the old client
 * is dropped.
 */
export function useScopedJson<T>(url: string | null): Scoped<T> {
  const { loading: brandsLoading } = useBrands();
  const [state, setState] = React.useState<{ url: string | null; data: T | null; error: string | null }>({ url: null, data: null, error: null });
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!url) return;
    const ac = new AbortController();
    (async () => {
      try {
        let res = await fetch(url, { credentials: 'include', cache: 'no-store', signal: ac.signal });
        if (res.status === 401) {
          const r = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include', signal: ac.signal });
          if (r.ok) res = await fetch(url, { credentials: 'include', cache: 'no-store', signal: ac.signal });
        }
        const body = await res.json().catch(() => ({}));
        if (ac.signal.aborted) return;
        if (!res.ok) { setState({ url, data: null, error: (body as { error?: string }).error || 'Could not load this tab.' }); return; }
        setState({ url, data: body as T, error: null });
      } catch {
        if (!ac.signal.aborted) setState({ url, data: null, error: 'Could not reach the server.' });
      }
    })();
    return () => ac.abort();
  }, [url, tick]);
  React.useEffect(() => {
    const on = () => setTick(t => t + 1);
    window.addEventListener('livesov:run-complete', on);
    return () => window.removeEventListener('livesov:run-complete', on);
  }, []);
  const mine = state.url === url;
  return {
    data: mine ? state.data : null,
    // No client yet: still loading while the client list is on its way.
    loading: url ? (!mine || (!state.data && !state.error)) : brandsLoading,
    error: mine ? state.error : null,
    reload: React.useCallback(() => setTick(t => t + 1), []),
  };
}

/**
 * The selected client for this tab: the sidebar pick, or while the client
 * list is still loading, the saved pick (so data loads in parallel with the
 * client list instead of after it). Every API call checks access again.
 */
export function useClient(): { id: string | undefined; name: string | undefined } {
  const { selectedBrand, brandHint } = useBrands();
  if (selectedBrand) return { id: selectedBrand.id, name: selectedBrand.name };
  return { id: brandHint?.id, name: brandHint?.name };
}

/** JSON request helper for the tab actions. Throws the server's message. */
export async function sendJson<T = unknown>(url: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method, credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || 'That did not work. Try again.');
  return data as T;
}

/* ─────────────────────────── header ─────────────────────────── */

export function ClientChip({ name }: { name: string }) {
  return (
    <span className="pa-client" data-testid="pa-client-chip">
      <span className="pa-client-i" aria-hidden="true">{initials(name)}</span>
      <span className="pa-client-n">{name}</span>
    </span>
  );
}

export function PageHeader({ title, badge, blurb, actions }: {
  title: string; badge?: string; blurb: string; actions?: React.ReactNode;
}) {
  const client = useClient();
  return (
    <header className="pa-head">
      <div className="pa-head-copy">
        <div className="pa-title-row">
          <h1 className="pa-title">{title}</h1>
          {badge && <span className="v3-pill accent">{badge}</span>}
        </div>
        {client.name ? <ClientChip name={client.name} /> : <span className="pa-sk" style={{ width: 150, height: 22, borderRadius: 99 }} />}
        <p className="pa-blurb">{blurb}</p>
      </div>
      {actions && <div className="pa-head-actions">{actions}</div>}
    </header>
  );
}

/* ─────────────────────────── controls ─────────────────────────── */

export function Seg<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void;
}) {
  return (
    <div className="v3-seg" role="group" aria-label={label}>
      {options.map(o => (
        <button key={o.value} type="button" className={o.value === value ? 'on' : ''} aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SearchBox({ label, value, onChange, className }: { label: string; value: string; onChange: (v: string) => void; className?: string }) {
  return (
    <label className={'pa-search' + (className ? ' ' + className : '')}>
      <V3Icon name="search" size={16} />
      <input type="search" aria-label={label} placeholder={label} value={value} onChange={e => onChange(e.target.value)} />
    </label>
  );
}

export function SelectBox({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: React.ReactNode }) {
  return (
    <span className="pa-select">
      <select aria-label={label} value={value} onChange={e => onChange(e.target.value)}>{children}</select>
      <V3Icon name="chevron-down" size={16} />
    </span>
  );
}

/* ─────────────────────────── pagination ─────────────────────────── */

export const PAGE_SIZES = [15, 25, 50, 100];

export function usePaging(total: number, resetKey: string) {
  const [size, setSize] = React.useState(15);
  const [page, setPage] = React.useState(1);
  React.useEffect(() => { setPage(1); }, [resetKey, size]);
  const pages = Math.max(1, Math.ceil(total / size));
  const cur = Math.min(page, pages);
  return { size, setSize, page: cur, setPage, pages, from: total ? (cur - 1) * size : 0, to: Math.min(total, cur * size) };
}

/** The one pagination footer of a table. */
export function Pager({ total, p, noun = 'rows' }: { total: number; p: ReturnType<typeof usePaging>; noun?: string }) {
  const nums: number[] = [];
  const start = Math.max(1, Math.min(p.page - 2, p.pages - 4));
  for (let i = start; i <= Math.min(p.pages, start + 4); i++) nums.push(i);
  return (
    <div className="pa-foot" data-testid="pa-pager">
      <span className="pa-foot-txt">{total ? `Showing ${p.from + 1} to ${p.to} of ${total}` : `No ${noun}`}</span>
      {total > PAGE_SIZES[0] && (
        <div className="pa-foot-ctl">
          <div className="pa-foot-group" role="group" aria-label="Rows per page">
            <span className="pa-foot-k">Rows</span>
            {PAGE_SIZES.map(s => (
              <button key={s} type="button" className={'pa-pg' + (s === p.size ? ' on' : '')} aria-pressed={s === p.size} onClick={() => p.setSize(s)}>{s}</button>
            ))}
          </div>
          {p.pages > 1 && (
            <nav className="pa-foot-group" aria-label="Pages">
              {nums.map(n => (
                <button key={n} type="button" className={'pa-pg' + (n === p.page ? ' on' : '')} aria-current={n === p.page ? 'page' : undefined} onClick={() => p.setPage(n)}>{n}</button>
              ))}
            </nav>
          )}
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────── dialog ─────────────────────────── */

export function Dialog({ title, children, onClose, labelledBy }: { title: string; children: React.ReactNode; onClose: () => void; labelledBy?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const id = labelledBy || 'pa-dialog-title';
  React.useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    el?.querySelector<HTMLElement>('textarea, input, button.pa-dialog-primary, button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
      if (e.key === 'Tab' && el) {
        const f = Array.from(el.querySelectorAll<HTMLElement>('button, textarea, input, select, a[href]')).filter(x => !x.hasAttribute('disabled'));
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="pa-dialog-wrap" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pa-dialog" role="dialog" aria-modal="true" aria-labelledby={id} ref={ref}>
        <h2 id={id} className="pa-dialog-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** Two-button confirm. The confirm button is the only primary in the dialog. */
export function Confirm({ title, body, confirmLabel, danger, busy, error, onConfirm, onClose }: {
  title: string; body: React.ReactNode; confirmLabel: string; danger?: boolean; busy?: boolean; error?: string | null;
  onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="pa-dialog-body">{body}</div>
      {error && <p className="pa-err" role="alert">{error}</p>}
      <div className="pa-dialog-actions">
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className={'v3-btn pa-dialog-primary ' + (danger ? 'pa-btn-danger' : 'v3-btn-primary')} onClick={onConfirm} disabled={busy}>
          {busy ? 'Working' : confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}

/* ─────────────────────────── states ─────────────────────────── */

export function Sk({ w, h = 14, r }: { w: number | string; h?: number; r?: number }) {
  return <span className="pa-sk" style={{ width: w, height: h, borderRadius: r }} />;
}

/** Skeleton body for any tab: cards then a table. No text. */
export function TabSkeleton({ label, cards = 4 }: { label: string; cards?: number }) {
  return (
    <div role="status" aria-label={label} className="pa-skel">
      <div className="pa-cards">
        {Array.from({ length: cards }, (_, i) => (
          <div key={i} className="v3-card pa-kpi"><Sk w={90} h={12} /><Sk w={70} h={26} /><Sk w={110} h={12} /></div>
        ))}
      </div>
      <div className="v3-card pa-skel-table">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="pa-skel-row"><Sk w="34%" /><Sk w="14%" /><Sk w="18%" /><Sk w="10%" /></div>
        ))}
      </div>
    </div>
  );
}

export function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="v3-card pa-empty" role="alert">
      <p className="pa-empty-t">{message}</p>
      <button type="button" className="v3-btn v3-btn-secondary" onClick={onRetry}>Try again</button>
    </div>
  );
}

export function EmptyCard({ title, body, children }: { title: string; body?: string; children?: React.ReactNode }) {
  return (
    <div className="v3-card pa-empty">
      <p className="pa-empty-t">{title}</p>
      {body && <p className="pa-empty-b">{body}</p>}
      {children}
    </div>
  );
}

/** Small toast for action results, announced politely. */
export function useNote() {
  const [note, setNote] = React.useState<{ text: string; bad?: boolean } | null>(null);
  React.useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 4000);
    return () => clearTimeout(t);
  }, [note]);
  const el = <div className="pa-note-slot" aria-live="polite">{note && <div className={'pa-note' + (note.bad ? ' bad' : '')}>{note.text}</div>}</div>;
  return { show: (text: string, bad = false) => setNote({ text, bad }), el };
}

/** Plain-text CSV download of what the table shows. */
export function downloadCsv(filename: string, rows: Array<Array<string | number>>) {
  const cell = (v: string | number) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const blob = new Blob([rows.map(r => r.map(cell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
}

export function fileSlug(s: string) {
  return (s || 'client').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'client';
}
