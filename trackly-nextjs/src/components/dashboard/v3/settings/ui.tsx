'use client';
/* Small shared parts of the Settings sections. */

import * as React from 'react';
import { ClientChip } from '../pa/common';

/** "Dec 15", or "Dec 15, 2025" outside this year. Never ISO. */
export function fmtDay(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-US', sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

export function SectionHead({ title, lede, client, right }: { title: string; lede: string; client?: string; right?: React.ReactNode }) {
  return (
    <div className="st-head">
      <div className="st-head-row">
        <h2 className="st-h2">{title}</h2>
        {right}
      </div>
      <p className="st-lede">{lede}</p>
      {client && <span className="st-scope">For <ClientChip name={client} /></span>}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" className="st-sw" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={() => onChange(!checked)} />
  );
}

/** "..." button with a small menu. Items close the menu when picked. */
export function MoreMenu({ label, items }: { label: string; items: Array<{ label: string; onSelect: () => void; danger?: boolean; disabled?: boolean }> }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className={'pa-more' + (open ? ' open' : '')} ref={ref}>
      <button type="button" className="pa-more-btn" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen(o => !o)}>
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8" fill="currentColor" /><circle cx="12" cy="12" r="1.8" fill="currentColor" /><circle cx="19" cy="12" r="1.8" fill="currentColor" /></svg>
      </button>
      {open && (
        <div className="pa-menu" role="menu">
          {items.map(it => (
            <button key={it.label} type="button" role="menuitem" className={it.danger ? 'pa-menu-danger' : undefined} disabled={it.disabled}
              onClick={() => { setOpen(false); it.onSelect(); }}>{it.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

export function SkeletonCards({ label, n = 3 }: { label: string; n?: number }) {
  return (
    <div className="st-skel" role="status" aria-label={label}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="st-card">
          <span className="pa-sk" style={{ width: 140, height: 16 }} />
          <span className="pa-sk" style={{ width: '70%', height: 14 }} />
          <span className="pa-sk" style={{ width: '45%', height: 14 }} />
        </div>
      ))}
    </div>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
