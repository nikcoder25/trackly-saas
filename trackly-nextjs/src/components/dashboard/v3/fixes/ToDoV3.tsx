'use client';
// v3 "Fixes to make" > To do. Fixes come from the selected client's stored
// recommendations; each one's words, numbers and steps are built at read
// time from that client's own scans and facts (lib/fix-list/fix-steps).
// One status control per fix saves to PUT /recommendations.

import * as React from 'react';
import Link from 'next/link';
import { useBrands } from '@/contexts/BrandContext';
import { useBrandData } from '@/hooks/useBrandData';
import { useToast } from '@/components/dashboard/Toast';
import { defaultRefresh } from '@/app/(dashboard)/dashboard/recommendations/load-recs';
import { RECS_UPDATED_EVENT } from '../hooks';
import { V3Icon } from '../icons';
import {
  buildFix, fmtWhen, orderFixes, progressOf, realScans,
  type FixView, type RecRow, type ScanLike,
} from '@/lib/fix-list/fix-steps';
import { FixesHead, ConfirmDialog, useCanEdit, useDismiss } from './common';
import './fixes.css';

type Status = 'open' | 'in_progress' | 'done';
const STATUS_LABEL: Record<Status, string> = { open: 'To do', in_progress: 'Doing', done: 'Done' };
const STATUSES: Status[] = ['open', 'in_progress', 'done'];

async function getJson(url: string, signal?: AbortSignal): Promise<Response> {
  let res = await fetch(url, { credentials: 'include', cache: 'no-store', signal });
  if (res.status === 401 && (await defaultRefresh())) res = await fetch(url, { credentials: 'include', cache: 'no-store', signal });
  return res;
}

/* ─────────────────────────── status control ─────────────────────────── */

function StatusControl({ fix, onChange, disabled, openRef }: {
  fix: FixView; onChange: (s: Status) => void; disabled?: boolean; openRef?: React.MutableRefObject<(() => void) | null>;
}) {
  const [open, setOpen] = React.useState(false);
  const close = React.useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const cur = (STATUSES.includes(fix.status as Status) ? fix.status : 'open') as Status;
  const menuRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (openRef) openRef.current = () => setOpen(true); }, [openRef]);
  React.useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [open]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') || []);
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  };
  return (
    <div className="fx-st-wrap" ref={ref}>
      <button type="button" className={`fx-st s-${cur}`} aria-haspopup="menu" aria-expanded={open} disabled={disabled}
        aria-label={`Status: ${STATUS_LABEL[cur]}. Change status of ${fix.title}`} data-testid="fx-status"
        onClick={() => setOpen(o => !o)}>
        {STATUS_LABEL[cur]}<V3Icon name="chevron-down" size={15} />
      </button>
      {open && (
        <div className="fx-st-menu" role="menu" aria-label="Status" ref={menuRef} onKeyDown={onKey}>
          {STATUSES.map(s => (
            <button key={s} type="button" role="menuitemradio" aria-checked={s === cur} className="fx-mi"
              onClick={() => { setOpen(false); if (s !== cur) onChange(s); }}>
              <i className={`fx-st-dot s-${s}`} aria-hidden="true" />{STATUS_LABEL[s]}
              {s === cur && <V3Icon name="check" size={15} className="fx-mi-check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────── fix card ─────────────────────────── */

function FixCard({ fix, lead, onStatus, canEdit, focusRef }: {
  fix: FixView; lead: boolean; onStatus: (s: Status) => void; canEdit: boolean; focusRef?: React.Ref<HTMLElement>;
}) {
  const titleId = `fx-t-${fix.id}`;
  return (
    <article className={'v3-card fx-card' + (lead ? ' lead' : '')} id={`rec-${fix.id}`} aria-labelledby={titleId} ref={focusRef} tabIndex={-1} data-testid="fx-card">
      {(lead || fix.status === 'in_progress') && (
        <span className={'fx-chip' + (fix.status === 'in_progress' ? ' doing' : '')}>{fix.status === 'in_progress' ? 'Doing' : 'Next up'}</span>
      )}
      <h2 className="fx-card-title" id={titleId}>{fix.title}</h2>
      <div className="fx-sec">
        <span className="fx-lb">Why</span>
        <p className="fx-why">{fix.why}</p>
      </div>
      <div className="fx-sec">
        <span className="fx-lb">Steps</span>
        {fix.steps.length > 0 ? (
          <ol className="fx-steps">{fix.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
        ) : (
          <p className="fx-nosteps">{fix.noSteps}</p>
        )}
      </div>
      <div className="fx-sec fx-where">
        <span className="fx-lb">Where</span>
        <span className="fx-where-v">{fix.where || 'Not tied to one page or site'}</span>
      </div>
      <div className="fx-card-foot">
        {fix.proof ? <Link className="fx-lk" href={fix.proof.href}>Proof: {fix.proof.label.charAt(0).toLowerCase() + fix.proof.label.slice(1)}</Link> : <span className="fx-dim">No answers to show yet</span>}
        <StatusControl fix={fix} onChange={onStatus} disabled={!canEdit} />
      </div>
    </article>
  );
}

/* ─────────────────────────── progress ─────────────────────────── */

function Ring({ done, total }: { done: number; total: number }) {
  const C = 2 * Math.PI * 42;
  const frac = total > 0 ? done / total : 0;
  return (
    <svg className="fx-ring" viewBox="0 0 100 100" role="img" aria-label={`${done} of ${total} fixes done`}>
      <circle cx="50" cy="50" r="42" fill="none" stroke="var(--v3-good-50)" strokeWidth="10" />
      <circle className="fx-ring-arc" cx="50" cy="50" r="42" fill="none" stroke="var(--v3-good)" strokeWidth="10" strokeLinecap="round"
        strokeDasharray={`${(C * frac).toFixed(1)} ${C.toFixed(1)}`} transform="rotate(-90 50 50)" />
      <text x="50" y="49" textAnchor="middle" fontSize="19" fontWeight="700" fill="var(--v3-ink)">{done}</text>
      <text x="50" y="64" textAnchor="middle" fontSize="10" fontWeight="500" fill="var(--v3-text-2)">of {total}</text>
    </svg>
  );
}

function FindFixes({ onRun, canEdit, busy }: { onRun: () => void; canEdit: boolean; busy: boolean }) {
  return (
    <div className="fx-find">
      <button type="button" data-owner-only="" className="v3-btn v3-btn-secondary" onClick={onRun} disabled={!canEdit || busy} data-testid="fx-find">
        <V3Icon name="search" size={16} />{busy ? 'Looking for fixes…' : 'Find new fixes'}
      </button>
      <span className="fx-cost">Free: uses no credits</span>
    </div>
  );
}

function DoneList({ fixes, onStatus, canEdit }: { fixes: FixView[]; onStatus: (id: string, s: Status) => void; canEdit: boolean }) {
  const [show, setShow] = React.useState(false);
  if (fixes.length === 0) return null;
  return (
    <section className="v3-card fx-done" aria-label="Done">
      <div className="fx-done-head">
        <V3Icon name="check-circle" size={18} className="fx-good" />
        <span className="fx-done-n">{fixes.length} done</span>
        <button type="button" className="fx-show" aria-expanded={show} aria-controls="fx-done-list" onClick={() => setShow(s => !s)}>{show ? 'Hide' : 'Show'}</button>
      </div>
      {show && (
        <ul className="fx-done-list" id="fx-done-list">
          {fixes.map(f => (
            <li key={f.id} id={`rec-${f.id}`}>
              <div className="fx-done-txt">
                <span className="fx-done-title">{f.title}</span>
                <span className="fx-dim">
                  {f.autoClosed ? 'Closed after a scan showed it was no longer true' : 'Done'}{f.updatedAt ? `, ${fmtWhen(f.updatedAt)}` : ''}
                </span>
              </div>
              <StatusControl fix={f} onChange={s => onStatus(f.id, s)} disabled={!canEdit} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ─────────────────────────── page ─────────────────────────── */

export default function ToDoV3() {
  const { selectedBrand, loading: brandsLoading } = useBrands();
  const { brand: full } = useBrandData({ fullData: true });
  const { toast } = useToast();
  const canEdit = useCanEdit();
  const brandId = selectedBrand?.id;

  const [recs, setRecs] = React.useState<RecRow[] | null>(null);
  const [facts, setFacts] = React.useState<{ key: string; value: string }[]>([]);
  const [state, setState] = React.useState<'loading' | 'ok' | 'plan' | 'error'>('loading');
  const [error, setError] = React.useState('');
  const [confirm, setConfirm] = React.useState(false);
  const [finding, setFinding] = React.useState(false);
  const cards = React.useRef(new Map<string, HTMLElement>());
  const loadSeq = React.useRef(0);

  const load = React.useCallback(async (signal?: AbortSignal) => {
    if (!brandId) return;
    const seq = ++loadSeq.current;
    try {
      const [r, f] = await Promise.all([
        getJson(`/api/brands/${brandId}/recommendations`, signal),
        getJson(`/api/brands/${brandId}/facts`, signal).catch(() => null),
      ]);
      if (signal?.aborted || seq !== loadSeq.current) return;
      if (r.status === 403) { setRecs([]); setState('plan'); return; }
      if (!r.ok) { setError((await r.json().catch(() => ({})))?.error || `Request failed (${r.status})`); setState('error'); return; }
      const d = await r.json();
      const rows: RecRow[] = Array.isArray(d?.recommendations) ? d.recommendations : [];
      // Each row must be this client's: the API filters by brand, this guards a late reply after a switch.
      setRecs(rows.filter(x => !(x as { brand_id?: string }).brand_id || (x as { brand_id?: string }).brand_id === brandId));
      if (f && f.ok) {
        const fd = await f.json().catch(() => ({}));
        setFacts((Array.isArray(fd?.facts) ? fd.facts : []).map((x: { fact_key: string; fact_value: string }) => ({ key: x.fact_key, value: x.fact_value })));
      } else setFacts([]);
      setState('ok');
    } catch {
      if (!signal?.aborted && seq === loadSeq.current) { setError('Could not load fixes.'); setState('error'); }
    }
  }, [brandId]);

  React.useEffect(() => {
    const ac = new AbortController();
    // Switching client clears the old client's fixes at once.
    setRecs(null); setFacts([]); setState('loading'); setError('');
    load(ac.signal);
    return () => ac.abort();
  }, [load]);

  React.useEffect(() => {
    const h = () => load();
    window.addEventListener('livesov:run-complete', h);
    return () => window.removeEventListener('livesov:run-complete', h);
  }, [load]);

  // Scans come from the full brand payload, and only when it is this client's.
  const scans = React.useMemo(() => {
    if (!full || full.id !== brandId) return null;
    return realScans((full.runs as ScanLike[] | undefined) || []);
  }, [full, brandId]);

  const fixes = React.useMemo(() => {
    if (!recs || !scans || !selectedBrand) return null;
    const ctx = {
      brandId: selectedBrand.id, brandName: selectedBrand.name,
      website: (full?.website as string | undefined) || (selectedBrand.website as string | undefined) || null,
      scans, facts,
    };
    return orderFixes(recs.filter(r => r.status !== 'ignored')).map(r => ({ rec: r, view: buildFix(r, ctx, scans) }));
  }, [recs, scans, selectedBrand, full, facts]);

  const setStatus = async (id: string, status: Status) => {
    if (!brandId || !recs) return;
    const before = recs;
    setRecs(recs.map(r => (r.id === id ? { ...r, status, updated_at: new Date().toISOString() } : r)));
    try {
      const res = await fetch(`/api/brands/${brandId}/recommendations`, {
        method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, status }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || 'Could not save');
      window.dispatchEvent(new CustomEvent(RECS_UPDATED_EVENT));
    } catch (e) {
      setRecs(before);
      toast(e instanceof Error && e.message ? e.message : 'Could not save the status', 'error');
    }
  };

  const findFixes = async () => {
    if (!brandId || finding) return;
    setFinding(true);
    try {
      const res = await fetch(`/api/brands/${brandId}/recommendations`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'generate' }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error || 'Could not look for fixes');
      await load();
      window.dispatchEvent(new CustomEvent(RECS_UPDATED_EVENT));
      const n = typeof d?.generated === 'number' ? d.generated : 0;
      toast(n > 0 ? `${n} new fix${n === 1 ? '' : 'es'} added` : 'No new fixes. Your list is up to date.', 'success');
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : 'Could not look for fixes', 'error');
    } finally {
      setFinding(false);
      setConfirm(false);
    }
  };

  const lede = 'Clear jobs that help AI name this client more often.';
  const confirmDialog = confirm && (
    <ConfirmDialog
      title="Find new fixes?"
      body={<p>Livesov checks this client&apos;s latest scans against its fix rules and adds any new fixes. No AI is asked. <b>Free: uses no credits.</b></p>}
      confirm="Find fixes" busy={finding} onConfirm={findFixes} onCancel={() => setConfirm(false)}
    />
  );

  if (!brandId) {
    return (
      <div className="v3-page fx-page">
        <FixesHead lede={lede} />
        <div className="v3-card fx-empty">{brandsLoading ? 'Loading…' : 'Add a client to see fixes.'}</div>
      </div>
    );
  }
  if (state === 'plan') {
    return (
      <div className="v3-page fx-page">
        <FixesHead lede={lede} />
        <div className="v3-card fx-empty" role="status">
          <p>Fixes are part of the Starter plan and above.</p>
          <Link href="/dashboard/settings/plan" className="v3-btn v3-btn-primary">See plans</Link>
        </div>
      </div>
    );
  }
  if (state === 'error') {
    return (
      <div className="v3-page fx-page">
        <FixesHead lede={lede} />
        <div className="v3-card fx-empty" role="alert">
          <p>Could not load fixes. {error}</p>
          <button type="button" className="v3-btn v3-btn-primary" onClick={() => { setState('loading'); load(); }}>Try again</button>
        </div>
      </div>
    );
  }
  if (!fixes) {
    return (
      <div className="v3-page fx-page" aria-busy="true">
        <FixesHead lede={lede} />
        <div className="v3-skel" style={{ height: 150 }} />
        <div className="v3-skel-grid"><div className="v3-skel" /><div className="v3-skel" /></div>
      </div>
    );
  }

  const prog = progressOf(fixes.map(f => f.view));
  const live = fixes.filter(f => f.view.status === 'open' || f.view.status === 'in_progress').map(f => f.view);
  const done = fixes.filter(f => f.view.status === 'done').map(f => f.view)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const finishedAt = done.reduce<string | null>((m, f) => (f.updatedAt && (!m || f.updatedAt > m) ? f.updatedAt : m), null);

  const startNext = () => {
    const next = live[0];
    if (!next) return;
    const el = cards.current.get(next.id);
    if (!el) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    el.focus({ preventScroll: true });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  };

  if (prog.total === 0) {
    return (
      <div className="v3-page fx-page">
        <FixesHead lede={lede} />
        <section className="v3-card fx-empty" aria-label="No fixes">
          <p className="fx-empty-t">No fixes yet for this client.</p>
          <p className="fx-dim">Find new fixes checks the latest scans for things to change.</p>
          <FindFixes onRun={() => setConfirm(true)} canEdit={canEdit} busy={finding} />
        </section>
        {confirmDialog}
      </div>
    );
  }

  return (
    <div className="v3-page fx-page">
      <FixesHead lede={lede} />

      {prog.left === 0 ? (
        <section className="fx-hero all-done v3-rise" aria-label="Progress" data-testid="fx-all-done">
          <svg className="fx-ring" viewBox="0 0 100 100" role="img" aria-label={`${prog.done} of ${prog.total} fixes done`}>
            <circle cx="50" cy="50" r="42" fill="none" stroke="var(--v3-good)" strokeWidth="10" />
            <path className="fx-tick" d="M36 51l10 10 19-22" fill="none" stroke="var(--v3-good)" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div className="fx-hero-copy">
            <span className="fx-hero-n">{prog.done} of {prog.total} done</span>
            <span className="fx-hero-s">This list is finished. Nice work.</span>
            {finishedAt && <span className="fx-hero-meta">Finished {fmtWhen(finishedAt)}</span>}
          </div>
          <FindFixes onRun={() => setConfirm(true)} canEdit={canEdit} busy={finding} />
        </section>
      ) : (
        <section className="v3-card fx-hero v3-rise" aria-label="Progress" data-testid="fx-progress">
          <Ring done={prog.done} total={prog.total} />
          <div className="fx-hero-copy">
            <span className="fx-hero-n">{prog.done} of {prog.total} done</span>
            <span className="fx-hero-s">{prog.left} left to finish this list</span>
          </div>
          <button type="button" data-owner-only="" className="v3-btn v3-btn-primary fx-start" onClick={startNext} data-testid="fx-start">
            Start next fix<V3Icon name="arrow-right" size={16} />
          </button>
        </section>
      )}

      {live.length > 0 && (
        <div className="fx-grid">
          {live.map((f, i) => (
            <FixCard key={f.id} fix={f} lead={i === 0} canEdit={canEdit} onStatus={s => setStatus(f.id, s)}
              focusRef={(el: HTMLElement | null) => { if (el) cards.current.set(f.id, el); else cards.current.delete(f.id); }} />
          ))}
        </div>
      )}

      <DoneList fixes={done} onStatus={setStatus} canEdit={canEdit} />

      {prog.left > 0 && <FindFixes onRun={() => setConfirm(true)} canEdit={canEdit} busy={finding} />}
      {confirmDialog}
    </div>
  );
}
