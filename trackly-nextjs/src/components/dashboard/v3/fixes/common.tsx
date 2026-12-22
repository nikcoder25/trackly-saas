'use client';
// Shared parts of the v3 "Fixes to make" tabs: page head with the client
// chip, the confirm dialog, and small helpers. The only client switcher is
// the sidebar's; everything here reads the selected client from BrandContext.

import * as React from 'react';
import { useBrands } from '@/contexts/BrandContext';
import { initials } from '../hooks';

export function FixesHead({ lede }: { lede: string }) {
  const { selectedBrand } = useBrands();
  return (
    <header className="fx-head">
      <h1 className="fx-title">Fixes to make</h1>
      {selectedBrand && (
        <span className="fx-client" data-testid="fx-client">
          <span className="fx-client-tile" aria-hidden="true">{initials(selectedBrand.name).charAt(0)}</span>
          {selectedBrand.name}
        </span>
      )}
      <p className="fx-lede">{lede}</p>
    </header>
  );
}

/** Viewers can read but not change anything (the API refuses them too). */
export function useCanEdit(): boolean {
  const { selectedBrand } = useBrands();
  const b = selectedBrand as Record<string, unknown> | null;
  return !(b && (b.role === 'viewer' || b.teamRole === 'viewer'));
}

/**
 * A small modal that asks before anything that runs work: what it does,
 * what it costs, and Cancel / confirm. Escape and the backdrop cancel.
 */
export function ConfirmDialog({ title, body, confirm, busy, onConfirm, onCancel }: {
  title: string; body: React.ReactNode; confirm: string; busy?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>('[data-confirm]')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } };
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); prev?.focus?.(); };
  }, [onCancel]);
  const id = React.useId();
  return (
    <div className="fx-modal-wrap">
      <div className="fx-modal-backdrop" onClick={onCancel} aria-hidden="true" />
      <div className="fx-modal" role="dialog" aria-modal="true" aria-labelledby={id} ref={ref}>
        <h2 id={id} className="fx-modal-title">{title}</h2>
        <div className="fx-modal-body">{body}</div>
        <div className="fx-modal-actions">
          <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={onCancel}>Cancel</button>
          <button type="button" className="v3-btn v3-btn-dark v3-btn-sm" data-confirm onClick={onConfirm} disabled={busy}>{busy ? 'Working…' : confirm}</button>
        </div>
      </div>
    </div>
  );
}

/** Close on outside click and Escape. */
export function useDismiss(open: boolean, close: () => void) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, close]);
  return ref;
}

export function Dash({ label = 'Not set' }: { label?: string }) {
  return <span className="fx-dash" role="img" aria-label={label} />;
}
