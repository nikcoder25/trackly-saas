'use client';
// v3 Competitors area: three tabs (Rivals, Trend, Engine health) under the
// shell's sticky tab row. Every number comes from the selected client's own
// rows through /api/brands/:id/{rivals,sov-trend,engine-health}; the client
// is only ever the one picked in the sidebar switcher. A response for any
// other client is dropped, and the tab shows a skeleton until the selected
// client's data lands, never the previous client's numbers.

import { initials } from '@/lib/initials';
import * as React from 'react';
import Link from 'next/link';
import { useBrands } from '@/contexts/BrandContext';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/components/dashboard/Toast';
import { applyEngineAccess, trackedEngines, engineStateLabel, notShownNote, type EngineSummary } from '@/lib/engine-status';
import { pointsFor, shortDay, labelIndexes, engineChange, type TrendRange, type TrendPoint } from '@/lib/sov-trend';
import { rivalLabel } from '../overview-model';
import { V3Icon } from '../icons';
import { WhyPopover, whyItem } from '../OverviewV3';
import { EngineIcon } from '../pa/EngineIcon';
import './competitors.css';

/* ─────────────────────────── data ─────────────────────────── */

type Loaded<T> = { data: T | null; loading: boolean; error: string | null; reload: () => Promise<void> };

/**
 * GET a per-client endpoint for the selected client only. Keyed by the
 * client id: switching clients clears the data at once and a late answer
 * for the old client is ignored.
 */
function useClientData<T extends { brandId: string }>(path: (id: string) => string): Loaded<T> & { brandId: string | null } {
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
    const again = () => { if (current.current) load(current.current); };
    window.addEventListener('livesov:run-complete', again);
    return () => { ac.abort(); window.removeEventListener('livesov:run-complete', again); };
  }, [brandId, load]);

  const mine = state.for === brandId;
  return {
    brandId,
    data: mine ? state.data : null,
    error: mine ? state.error : null,
    loading: !!brandId && !mine,
    reload: React.useCallback(async () => { if (current.current) await load(current.current); }, [load]),
  };
}

/* ─────────────────────────── shared parts ─────────────────────────── */

function pct(n: number | null | undefined) { return n == null ? '' : `${n}%`; }
function plural(n: number, w: string, many?: string) { return `${n} ${n === 1 ? w : many || w + 's'}`; }

function ClientChip() {
  const { selectedBrand } = useBrands();
  const name = selectedBrand?.name || '';
  if (!name) return null;
  return (
    <span className="cv3-client" data-testid="client-chip">
      <span className="cv3-client-tile" aria-hidden="true">{initials(name)}</span>
      <span className="cv3-client-name">{name}</span>
    </span>
  );
}

function Head({ title, sub, right }: { title: string; sub: React.ReactNode; right?: React.ReactNode }) {
  return (
    <header className="cv3-head">
      <div className="cv3-head-copy">
        <h1 className="cv3-title">{title}</h1>
        <ClientChip />
        <p className="cv3-sub">{sub}</p>
      </div>
      {right && <div className="cv3-head-right">{right}</div>}
    </header>
  );
}

function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="cv3-skel" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="v3-skel cv3-skel-row" />)}
    </div>
  );
}

function LoadError({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div className="v3-card cv3-empty" role="alert">
      <p>{error}</p>
      <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={retry}>Try again</button>
    </div>
  );
}

function useCanEdit() {
  const { selectedBrand } = useBrands();
  const role = (selectedBrand as Record<string, unknown> | null)?.teamRole;
  return role !== 'viewer';
}

/** PUT a change to the selected client's brand row. Refuses if the client changed meanwhile. */
function useSaveBrand() {
  const { selectedBrand, refreshBrands } = useBrands();
  const id = selectedBrand?.id;
  return React.useCallback(async (forId: string, body: Record<string, unknown>): Promise<{ ok: true } | { ok: false; error: string; planLimit?: boolean }> => {
    if (!id || forId !== id) return { ok: false, error: 'The client changed. Nothing was saved.' };
    const res = await fetch(`/api/brands/${id}`, {
      method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      return { ok: false, error: d?.error || `Could not save (HTTP ${res.status})`, planLimit: !!d?.planLimit };
    }
    refreshBrands();
    return { ok: true };
  }, [id, refreshBrands]);
}

/* ─────────────────────────── Rivals ─────────────────────────── */

interface Named { found: number; answered: number; pct: number | null }
interface BoardRow { key: string; label: string; value: string; host: string; me: boolean; needsName: boolean; named: Named; perEngine: Record<string, Named>; share: number | null; mentions: number }
interface RivalsData {
  brandId: string; brandName: string; canEdit: boolean;
  limit: { max: number; used: number; plan: string };
  scan: { id: string | null; time: string | null; answered: number; failed: number } | null;
  engines: string[]; rows: BoardRow[]; needNames: string[]; shareReady: boolean;
  competitorNames: Record<string, string>;
  discovered: { days: number; rivals: { host: string; count: number }[]; notRivals: { host: string; count: number; reason: string; why: string }[] };
  notRivalsRule: string;
}

function limitMessage(max: number) {
  if (max <= 0) return 'Tracking rivals comes with the Starter plan and up.';
  return `This plan tracks up to ${plural(max, 'rival')}. Remove one to track another.`;
}

/** What the Fix names form needs; Settings > Client details reuses it. */
export interface FixNamesInput {
  brandId: string;
  competitorNames: Record<string, string>;
  rows: Array<{ value: string; needsName: boolean; me?: boolean }>;
}

export function FixNamesDialog({ data, onClose, onSaved }: { data: FixNamesInput; onClose: () => void; onSaved: () => Promise<void> }) {
  const save = useSaveBrand();
  const rivals = data.rows.filter(r => !r.me);
  const [draft, setDraft] = React.useState<Record<string, string>>(() => Object.fromEntries(rivals.map(r => [r.value, data.competitorNames[r.value] || ''])));
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const first = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    const names: Record<string, string> = {};
    for (const [k, v] of Object.entries(draft)) if (v.trim()) names[k] = v.trim();
    const r = await save(data.brandId, { competitorNames: names });
    if (!r.ok) { setErr(r.error); setBusy(false); return; }
    await onSaved();
    setBusy(false);
    onClose();
  };
  return (
    <div className="cv3-modal-back" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="cv3-modal" role="dialog" aria-modal="true" aria-labelledby="cv3-fix-t" onSubmit={submit}>
        <h2 id="cv3-fix-t" className="v3-card-title">Rival names</h2>
        <p className="cv3-modal-lede">AI answers name businesses, not web addresses. Add the name each rival goes by. Answers are matched on the name and the web address.</p>
        <div className="cv3-fix-list">
          {rivals.map((r, i) => {
            const id = `cv3-name-${i}`;
            const hint = rivalLabel(r.value, '').name;
            return (
              <div key={r.value} className="cv3-fix-row">
                <label htmlFor={id}>
                  <span className="cv3-fix-addr">{r.value}</span>
                  {r.needsName && <span className="cv3-chip warn">Name needs fixing</span>}
                </label>
                <input id={id} ref={i === 0 ? first : undefined} className="v3-input" type="text" maxLength={80}
                  placeholder={hint ? `Business name, for example ${hint}` : 'Business name'}
                  value={draft[r.value] || ''} onChange={e => setDraft(d => ({ ...d, [r.value]: e.target.value }))} />
              </div>
            );
          })}
        </div>
        <p className="cv3-modal-note">Saving changes how the next reads are counted, from answers already stored. No scan runs, no credits are used and no stored answer is changed.</p>
        {err && <p className="v3-err" role="alert">{err}</p>}
        <div className="cv3-modal-actions">
          <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="v3-btn v3-btn-dark" disabled={busy}>{busy ? 'Saving…' : 'Save names'}</button>
        </div>
      </form>
    </div>
  );
}

function RowMenu({ row, onRemove, disabled }: { row: BoardRow; onRemove: () => Promise<void>; disabled: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) { setOpen(false); setConfirm(false); } };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); setConfirm(false); } };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <div className="cv3-more" ref={ref}>
      <button type="button" className="cv3-more-btn" aria-label={`More for ${row.label}`} aria-expanded={open} aria-haspopup="true"
        disabled={disabled} onClick={() => { setOpen(o => !o); setConfirm(false); }}>
        <svg width={18} height={18} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>
      </button>
      {open && (
        <div className="cv3-pop" role={confirm ? 'dialog' : 'menu'} aria-label={confirm ? 'Remove rival' : `Actions for ${row.label}`}>
          {!confirm ? (
            <button type="button" role="menuitem" className="cv3-pop-item danger" onClick={() => setConfirm(true)}>Remove rival</button>
          ) : (
            <>
              <p className="cv3-pop-q">Remove <strong>{row.label}</strong> from tracked rivals? Its past answers stay stored.</p>
              <div className="cv3-pop-actions">
                <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={() => { setOpen(false); setConfirm(false); }} disabled={busy}>Cancel</button>
                <button type="button" className="v3-btn v3-btn-sm cv3-danger" disabled={busy}
                  onClick={async () => { setBusy(true); await onRemove(); setBusy(false); setOpen(false); setConfirm(false); }}>
                  {busy ? 'Removing…' : 'Remove'}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function AddRival({ onAdd, full, max }: { onAdd: (v: string) => Promise<boolean>; full: boolean; max: number }) {
  const [open, setOpen] = React.useState(false);
  const [v, setV] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  if (!open) return <button type="button" className="v3-link-btn" onClick={() => setOpen(true)}>Add a rival</button>;
  if (full) return <p className="cv3-limit" role="status">{limitMessage(max)}</p>;
  return (
    <form className="cv3-add" onSubmit={async e => { e.preventDefault(); if (!v.trim()) return; setBusy(true); const ok = await onAdd(v.trim()); setBusy(false); if (ok) { setV(''); setOpen(false); } }}>
      <label htmlFor="cv3-add-in" className="v3-sr">Rival business name or web address</label>
      <input id="cv3-add-in" className="v3-input" value={v} onChange={e => setV(e.target.value)} maxLength={200} placeholder="Business name or web address" autoFocus />
      <button type="submit" className="v3-btn v3-btn-secondary v3-btn-sm" disabled={busy || !v.trim()}>{busy ? 'Adding…' : 'Add'}</button>
      <button type="button" className="v3-link-btn" onClick={() => setOpen(false)}>Cancel</button>
    </form>
  );
}

export function RivalsTab() {
  const { data, loading, error, reload, brandId } = useClientData<RivalsData>(id => `/api/brands/${id}/rivals`);
  const { selectedBrand, loading: brandsLoading } = useBrands();
  const save = useSaveBrand();
  const { toast } = useToast();
  const canEditCtx = useCanEdit();
  const [fixOpen, setFixOpen] = React.useState(false);
  const [notOpen, setNotOpen] = React.useState(false);
  const [msg, setMsg] = React.useState<string | null>(null);
  const [busyHost, setBusyHost] = React.useState<string | null>(null);
  React.useEffect(() => { setMsg(null); setFixOpen(false); setNotOpen(false); }, [brandId]);

  const head = <Head title="Rivals" sub="Who AI names next to this client, and who is worth tracking." />;
  // The client list is still loading: a skeleton, never the "pick a client" note.
  if (!selectedBrand && brandsLoading) return <div className="cv3-page">{head}<Skeleton rows={4} /></div>;
  if (!selectedBrand) return <div className="cv3-page">{head}<div className="v3-card cv3-empty"><p>Pick a client in the sidebar.</p></div></div>;
  if (loading) return <div className="cv3-page">{head}<Skeleton rows={4} /></div>;
  if (error || !data) return <div className="cv3-page">{head}<LoadError error={error || 'Could not load rivals'} retry={reload} /></div>;

  const canEdit = data.canEdit && canEditCtx;
  const tracked = data.rows.filter(r => !r.me).map(r => r.value);
  const full = data.limit.used >= data.limit.max;
  const me = data.rows.find(r => r.me)!;
  const rivals = data.rows.filter(r => !r.me);
  const needNames = data.rows.filter(r => r.needsName);
  const zeroNeed = needNames.filter(r => r.mentions === 0).length;
  const watch = data.discovered.rivals[0] || null;
  const others = data.discovered.rivals.slice(watch ? 1 : 0, (watch ? 1 : 0) + 5);
  const maxCount = Math.max(1, ...data.discovered.rivals.slice(0, 6).map(d => d.count));

  const setCompetitors = async (next: string[], done: string) => {
    const r = await save(data.brandId, { competitors: next });
    if (!r.ok) { setMsg(r.planLimit ? `${r.error}` : r.error); return false; }
    setMsg(null);
    toast(done, 'success');
    await reload();
    return true;
  };
  const track = async (host: string) => {
    if (!canEdit) return false;
    if (full) { setMsg(limitMessage(data.limit.max)); return false; }
    if (tracked.some(t => t.toLowerCase() === host.toLowerCase())) return false;
    setBusyHost(host);
    const ok = await setCompetitors([...tracked, host], `Now tracking ${host}`);
    setBusyHost(null);
    return ok;
  };
  const remove = async (value: string, label: string) => { await setCompetitors(tracked.filter(t => t !== value), `Removed ${label}`); };
  const moveBack = async (host: string) => {
    const brandRow = selectedBrand as Record<string, unknown>;
    const current = (brandRow.rivalHostOverrides && typeof brandRow.rivalHostOverrides === 'object' ? brandRow.rivalHostOverrides : {}) as Record<string, string>;
    setBusyHost(host);
    const r = await save(data.brandId, { rivalHostOverrides: { ...current, [host]: 'rival' } });
    setBusyHost(null);
    if (!r.ok) { setMsg(r.error); return; }
    toast(`${host} moved to rivals`, 'success');
    await reload();
  };

  const closest = data.shareReady ? [...rivals].sort((a, b) => Math.abs((a.named.pct ?? 0) - (me.named.pct ?? 0)) - Math.abs((b.named.pct ?? 0) - (me.named.pct ?? 0)))[0] : null;
  const lead = rivals.filter(r => (me.named.pct ?? 0) > (r.named.pct ?? 0)).length;

  return (
    <div className="cv3-page" data-tab="rivals">
      {head}

      {needNames.length > 0 && (
        <div className="cv3-notice v3-rise" role="status" data-testid="names-notice">
          <V3Icon name="target" size={22} />
          <div className="cv3-notice-copy">
            <b>{plural(needNames.length, 'tracked rival')} {needNames.length === 1 ? 'was' : 'were'} saved as {needNames.length === 1 ? 'a web address' : 'web addresses'}.</b>
            <span>AI answers name businesses. Add each business name so answers that name {needNames.length === 1 ? 'it' : 'them'} are counted{zeroNeed > 0 ? `; ${zeroNeed} of them ${zeroNeed === 1 ? 'has' : 'have'} 0 mentions in the last scan` : ''}.</span>
          </div>
          {canEdit && <button type="button" className="v3-btn v3-btn-secondary cv3-notice-btn" onClick={() => setFixOpen(true)}>Fix names</button>}
        </div>
      )}

      {data.shareReady && data.scan && (
        <section className="cv3-wins v3-rise" aria-label="Where you stand" data-testid="wins">
          <div><span>You lead</span><b>{lead} of {plural(rivals.length, 'rival')}</b></div>
          <div><span>Named in answers</span><b>{me.named.pct == null ? 'No answers' : pct(me.named.pct)}</b></div>
          <div><span>Share vs rivals</span><b>{pct(me.share)}</b></div>
          {closest && <div><span>Closest rival</span><b className="cv3-wins-name">{closest.label}</b></div>}
        </section>
      )}

      {msg && <p className="cv3-msg" role="alert" data-testid="rivals-msg">{msg}</p>}

      <div className="cv3-two">
        <section className="v3-card cv3-watch v3-rise" aria-labelledby="cv3-watch-t">
          <h2 id="cv3-watch-t" className="cv3-k">Rival to watch</h2>
          {watch ? (
            <>
              <span className="cv3-watch-name">{watch.host}</span>
              <span className="cv3-watch-n"><b className="v3-num">{watch.count.toLocaleString('en-US')}</b> times AI cited it in {data.discovered.days} days</span>
              <p className="cv3-watch-p">AI cites it more than any other business you do not track.</p>
              {canEdit && (
                <button type="button" className="v3-btn v3-btn-primary cv3-watch-btn" disabled={busyHost === watch.host} onClick={() => track(watch.host)} data-testid="track-watch">
                  <V3Icon name="plus" size={16} />{busyHost === watch.host ? 'Tracking…' : 'Track this rival'}
                </button>
              )}
            </>
          ) : (
            <p className="cv3-watch-p">No untracked business was cited for this client in the last {data.discovered.days} days.</p>
          )}
        </section>

        <section className="v3-card cv3-cited v3-rise" aria-labelledby="cv3-cited-t">
          <div className="cv3-cited-head">
            <h2 id="cv3-cited-t" className="v3-card-title">Rivals AI already cites</h2>
            <span className="v3-dim">Times cited in {data.discovered.days} days</span>
          </div>
          {others.length === 0 ? (
            <p className="v3-dim cv3-cited-none">No other business sites were cited.</p>
          ) : (
            <ul className="cv3-cited-list">
              {others.map(d => (
                <li key={d.host}>
                  <span className="cv3-cited-name">{d.host}</span>
                  <span className="cv3-cited-bar" aria-hidden="true"><i style={{ width: `${(d.count / maxCount) * 100}%` }} /></span>
                  <span className="cv3-cited-n v3-num">{d.count.toLocaleString('en-US')}</span>
                  {canEdit && <button type="button" className="v3-link-btn" disabled={busyHost === d.host} onClick={() => track(d.host)} aria-label={`Track ${d.host}`}>Track</button>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {data.discovered.notRivals.length > 0 && (
        <section className="v3-card cv3-not v3-rise" aria-label="Not rivals">
          <button type="button" className="cv3-not-btn" aria-expanded={notOpen} onClick={() => setNotOpen(o => !o)} data-testid="not-rivals-toggle">
            <V3Icon name="chevron-right" size={16} className={notOpen ? 'cv3-rot' : ''} />
            <b>Not rivals</b>
            <span className="cv3-chip">{data.discovered.notRivals.length}</span>
            <span className="v3-dim">{data.notRivalsRule}</span>
          </button>
          {notOpen && (
            <ul className="cv3-not-list" data-testid="not-rivals">
              {data.discovered.notRivals.map(n => (
                <li key={n.host}>
                  <span className="cv3-not-host">{n.host}</span>
                  <span className="v3-dim cv3-not-why">{n.why} · cited {n.count.toLocaleString('en-US')}</span>
                  {canEdit && <button type="button" className="v3-link-btn" disabled={busyHost === n.host} onClick={() => moveBack(n.host)} aria-label={`Move ${n.host} to rivals`}>Move to rivals</button>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="v3-card v3-flush cv3-board v3-rise" aria-labelledby="cv3-board-t">
        <div className="cv3-board-head">
          <div>
            <h2 id="cv3-board-t" className="v3-card-title">Leaderboard</h2>
            <p className="v3-card-sub">Named in answers: share of answers in the last scan that name the business. Share vs rivals: its mentions against all mentions of you and your tracked rivals.</p>
          </div>
          <div className="cv3-board-side">
            <span className="v3-dim" data-testid="rival-limit">{data.limit.max >= 9999 ? plural(data.limit.used, 'rival') + ' tracked' : `${data.limit.used} of ${data.limit.max} rivals tracked`}</span>
            {canEdit && <AddRival full={full} max={data.limit.max} onAdd={async v => (full ? (setMsg(limitMessage(data.limit.max)), false) : setCompetitors([...tracked, v], `Now tracking ${v}`))} />}
          </div>
        </div>
        {!data.scan ? (
          <p className="v3-empty cv3-pad">Rival numbers start after this client&apos;s first scan.</p>
        ) : (
          <div className="v3-table-scroll cv3-board-scroll" tabIndex={0} aria-label="Leaderboard, scrolls sideways">
            <table className="v3-table cv3-table" data-testid="leaderboard">
              <thead>
                <tr>
                  <th scope="col" className="cv3-col-biz">Business</th>
                  <th scope="col">Named in answers</th>
                  <th scope="col">Share vs rivals</th>
                  {data.engines.map(e => <th scope="col" key={e} className="c"><EngineIcon name={e} size={26} label={e} /></th>)}
                  <th scope="col"><span className="v3-sr">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map(r => (
                  <tr key={r.key} className={r.me ? 'cv3-me' : ''} data-rival={r.me ? undefined : r.value}>
                    <th scope="row" className="cv3-col-biz">
                      <span className="cv3-biz">
                        <span className="cv3-biz-name">{r.label}</span>
                        {r.me && <span className="cv3-chip you">You</span>}
                        {r.needsName && <span className="cv3-chip warn">Name needs fixing</span>}
                      </span>
                      {!r.me && r.label !== r.value && <span className="cv3-biz-addr">{r.value}</span>}
                    </th>
                    <td className={'v3-num cv3-big' + (r.named.found === 0 ? ' cv3-zero' : '')}>{r.named.pct == null ? <span className="cv3-na">No answers</span> : pct(r.named.pct)}</td>
                    <td>{r.share == null
                      ? (rivals.length === 0 ? <span className="v3-dim">No rivals yet</span> : <span className="cv3-chip">Fix names first</span>)
                      : <span className={'v3-num' + (r.share === 0 ? ' cv3-zero' : '')}>{pct(r.share)}</span>}</td>
                    {data.engines.map(e => {
                      const v = r.perEngine[e];
                      return <td key={e} className={'c v3-num' + (v && v.found === 0 && v.answered > 0 ? ' cv3-zero' : '')}>{!v || v.pct == null ? <span className="cv3-na">No answer</span> : pct(v.pct)}</td>;
                    })}
                    <td className="cv3-col-act">{!r.me && canEdit && <RowMenu row={r} disabled={!canEdit} onRemove={() => remove(r.value, r.label)} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data.scan && data.engines.length > 0 && (
          <div className="cv3-legend">
            {data.engines.map(e => <span key={e}><EngineIcon name={e} size={18} muted={false} />{e}</span>)}
            {data.scan.failed > 0 && <span className="cv3-legend-note">{plural(data.scan.failed, 'answer')} failed and {data.scan.failed === 1 ? 'is' : 'are'} not counted.</span>}
          </div>
        )}
      </section>

      {fixOpen && <FixNamesDialog data={data} onClose={() => setFixOpen(false)} onSaved={reload} />}
    </div>
  );
}

/* ─────────────────────────── Trend ─────────────────────────── */

interface TrendData {
  brandId: string;
  points: TrendPoint[];
  firstScan: number | null;
  latest: { sov: number | null; delta: number; hasPrev: boolean };
  goal: number | null;
  engines: { name: string; state: string; sov: number; delta: number; hasPrev: boolean; answered: number; total: number }[];
}

const RANGES: TrendRange[] = [7, 30, 90];

function TrendChart({ points, goal, range }: { points: TrendData['points']; goal: number | null; range: TrendRange }) {
  const box = React.useRef<HTMLDivElement>(null);
  const [W, setW] = React.useState(720);
  React.useEffect(() => {
    const el = box.current;
    if (!el) return;
    setW(Math.max(260, Math.round(el.clientWidth || 720)));
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pts = pointsFor(points, range);
  const n = pts.length;
  const H = 260, padL = 40, padR = 16, padT = 14, padB = 30;
  const peak = Math.max(goal || 0, ...pts.map(p => p.sov));
  const maxY = peak <= 75 ? 80 : 105;
  const ticks = peak <= 75 ? [0, 25, 50, 75] : [0, 25, 50, 75, 100];
  const x = (i: number) => (n <= 1 ? (padL + W - padR) / 2 : padL + (i / (n - 1)) * (W - padL - padR));
  const y = (v: number) => padT + (1 - v / maxY) * (H - padT - padB);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.sov).toFixed(1)}`).join(' ');
  const labels = labelIndexes(n, Math.max(2, Math.min(6, Math.floor((W - padL - padR) / 90))));
  const [hover, setHover] = React.useState<number | null>(null);
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!n) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let b = 0;
    pts.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(b) - px)) b = i; });
    setHover(b);
  };
  const hp = hover != null ? pts[hover] : null;
  const last = pts[n - 1];
  return (
    <div ref={box} className="cv3-chart-box">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="cv3-chart" role="img" data-testid="trend-chart" data-points={n}
        aria-label={`Named in answers, ${plural(n, 'scan')} from ${shortDay(pts[0].t)} to ${shortDay(last.t)}, latest ${last.sov}%`}
        onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {ticks.map(t => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className="cv3-grid" />
            <text x={padL - 8} y={y(t) + 4} textAnchor="end" className="cv3-tick">{t}%</text>
          </g>
        ))}
        {goal != null && goal > 0 && (
          <g>
            <line x1={padL} x2={W - padR} y1={y(goal)} y2={y(goal)} className="cv3-goal" />
            <text x={W - padR} y={y(goal) - 6} textAnchor="end" className="cv3-goal-t">Goal {goal}%</text>
          </g>
        )}
        {n > 1 && <path d={line} className="cv3-line" />}
        {pts.map((p, i) => (
          <circle key={p.t} cx={x(i)} cy={y(p.sov)} r={n > 40 ? 2.5 : 4} className={'cv3-dot' + (i === hover ? ' on' : '')}>
            <title>{`${shortDay(p.t)}: ${p.sov}% (${p.found} of ${p.answered} answers)`}</title>
          </circle>
        ))}
        {labels.map(i => (
          <text key={i} x={x(i)} y={H - 8} textAnchor={i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'} className="cv3-tick">{shortDay(pts[i].t)}</text>
        ))}
        {hp && hover != null && <line x1={x(hover)} x2={x(hover)} y1={padT} y2={H - padB} className="cv3-hover" />}
      </svg>
      <p className="cv3-chart-read" aria-live="polite">
        {hp ? <>{shortDay(hp.t)}: <b>{hp.sov}%</b>, named in {hp.found} of {hp.answered} answers</> : <>Latest scan, {shortDay(last.t)}: <b>{last.sov}%</b>, named in {last.found} of {last.answered} answers</>}
      </p>
    </div>
  );
}

export function TrendTab() {
  const { data, loading, error, reload } = useClientData<TrendData>(id => `/api/brands/${id}/sov-trend`);
  const { selectedBrand } = useBrands();
  const [range, setRange] = React.useState<TrendRange>(7);
  const pills = (
    <div className="v3-seg" role="group" aria-label="Range">
      {RANGES.map(r => <button key={r} type="button" aria-pressed={range === r} className={range === r ? 'on' : ''} onClick={() => setRange(r)}>{r} days</button>)}
    </div>
  );
  const head = <Head title="Trend" sub="How often AI names this client, scan by scan." right={pills} />;
  if (!selectedBrand) return <div className="cv3-page">{head}</div>;
  if (loading) return <div className="cv3-page">{head}<Skeleton rows={3} /></div>;
  if (error || !data) return <div className="cv3-page">{head}<LoadError error={error || 'Could not load the trend'} retry={reload} /></div>;
  const quiet = data.engines.filter(e => e.state !== 'ok');
  const ok = data.engines.filter(e => e.state === 'ok');
  const d = data.latest;
  return (
    <div className="cv3-page" data-tab="trend">
      {head}
      <section className="v3-card cv3-trend v3-rise" aria-labelledby="cv3-trend-t">
        <div className="cv3-trend-head">
          <div>
            <h2 id="cv3-trend-t" className="v3-card-title">Named in answers over time</h2>
            {d.sov != null && (
              <p className="cv3-trend-now" data-testid="trend-change">
                <b>{d.sov}%</b> in the last scan.{' '}
                {!d.hasPrev ? 'First scan.' : d.delta === 0 ? 'No change since the scan before.' : (
                  <span className={d.delta > 0 ? 'cv3-up' : 'cv3-down'}>{d.delta > 0 ? 'Up' : 'Down'} {plural(Math.abs(d.delta), 'point')} since the scan before.</span>
                )}
              </p>
            )}
          </div>
          {data.goal != null && <span className="cv3-goal-key"><i aria-hidden="true" />{data.goal}% goal</span>}
        </div>
        {data.points.length === 0
          ? <p className="v3-empty">The chart starts after this client&apos;s first scan with answers.</p>
          : <TrendChart points={data.points} goal={data.goal} range={range} />}
        {data.firstScan != null && <p className="cv3-trend-foot v3-dim">First scan {shortDay(data.firstScan)}. Each point is one scan: answers that named the client out of answers that came back; failed answers are not counted.</p>}
      </section>

      <section className="cv3-vol v3-rise" aria-labelledby="cv3-vol-t">
        <h2 id="cv3-vol-t" className="v3-card-title">How much answers change</h2>
        {ok.length === 0 ? <p className="v3-dim">No engine answered in the last scan.</p> : (
          <div className="cv3-vol-grid">
            {ok.map(e => {
              const c = engineChange(e.sov, e.hasPrev ? e.sov - e.delta : null);
              return (
                <div key={e.name} className="v3-card cv3-vol-card" data-engine={e.name}>
                  <div className="cv3-vol-top"><EngineIcon name={e.name} size={28} muted={false} />{e.name}</div>
                  <span className={'cv3-vol-l ' + c.dir}>{c.label}</span>
                  <span className="cv3-vol-t">{c.text}</span>
                </div>
              );
            })}
          </div>
        )}
        {quiet.length > 0 && (
          <p className="cv3-vol-note">{quiet.map(e => e.name).join(quiet.length === 2 ? ' and ' : ', ')} {quiet.length === 1 ? 'has' : 'have'} no answers in the last scan. <Link href="/dashboard/competitors/engines" className="v3-link">See Engine health</Link></p>
        )}
      </section>
    </div>
  );
}

/* ─────────────────────────── Engine health ─────────────────────────── */

interface HealthData { brandId: string; scanTime: string | null; engines: EngineSummary[] }

export function EngineHealthTab() {
  const { data, loading, error, reload } = useClientData<HealthData>(id => `/api/brands/${id}/engine-health`);
  const { selectedBrand, plan } = useBrands();
  const { user } = useAuth();
  const showDetail = user?.role === 'admin' || user?.plan === 'owner';
  const engines = React.useMemo(() => {
    if (!data) return [];
    const access = trackedEngines((selectedBrand as Record<string, unknown> | null)?.platforms, plan);
    return applyEngineAccess(data.engines, access);
  }, [data, selectedBrand, plan]);
  const answering = engines.filter(e => e.state === 'ok').length;
  const sub = data && engines.length > 0 ? (
    <span className="cv3-health-sub" data-testid="engines-answering">
      {answering} of {plural(engines.length, 'engine')} answering
      <span className="cv3-dots" role="img" aria-label={`${answering} answering, ${engines.length - answering} not answering`}>
        {engines.map(e => <i key={e.name} className={e.state === 'ok' ? 'ok' : ''} />)}
      </span>
    </span>
  ) : 'Whether each AI engine answered in the last scan.';
  const head = <Head title="Engine health" sub={sub} />;
  if (!selectedBrand) return <div className="cv3-page">{head}</div>;
  if (loading) return <div className="cv3-page">{head}<Skeleton rows={4} /></div>;
  if (error || !data) return <div className="cv3-page">{head}<LoadError error={error || 'Could not load engine health'} retry={reload} /></div>;
  return (
    <div className="cv3-page" data-tab="engines">
      {head}
      <div className="v3-card v3-flush cv3-health v3-rise">
        {engines.length === 0 ? <p className="v3-empty cv3-pad">Engine health shows after this client&apos;s first scan.</p> : (
          <div className="v3-table-scroll" tabIndex={0} aria-label="Engines, scrolls sideways">
            <table className="v3-table cv3-table cv3-health-t" data-testid="engine-table">
              <thead>
                <tr><th scope="col">Engine</th><th scope="col">Named in answers</th><th scope="col">Status</th><th scope="col">Last scan</th></tr>
              </thead>
              <tbody>
                {engines.map(e => {
                  const ok = e.state === 'ok';
                  const partial = ok && !!e.partial && !!e.failure;
                  return (
                    <tr key={e.name} className={ok && !partial ? '' : 'cv3-amber'} data-engine={e.name} data-state={partial ? 'partial' : e.state}>
                      <th scope="row"><span className="cv3-eng"><EngineIcon name={e.name} size={28} muted={!ok} />{e.name}</span></th>
                      <td>{ok ? (
                        <span className="cv3-rate"><span className="v3-num">{e.sov}%</span><span className="v3-bar cv3-rate-bar" aria-hidden="true"><i style={{ width: `${e.sov}%` }} /></span></span>
                      ) : <span className="v3-dim">No answers to score</span>}</td>
                      <td>{!ok
                        ? <span className="cv3-chip warn">{e.state === 'no-answers' ? 'Not answering' : engineStateLabel(e.state)}</span>
                        : partial
                          ? <span className="cv3-chip warn" data-testid="engine-partial">Partly answering</span>
                          : <span className="cv3-chip good"><V3Icon name="check" size={14} />Working</span>}</td>
                      <td>{ok ? (
                        <span className={partial ? 'cv3-fail' : 'cv3-last'}>
                          <span>{e.answered} of {plural(e.total, 'call')} answered{e.failed > 0 ? `, ${e.failed} failed` : ''}</span>
                          {partial && <WhyPopover items={[whyItem(e)]} showDetail={showDetail} />}
                          {notShownNote(e) && <span className="v3-dim cv3-notshown" data-testid="engine-not-shown">{notShownNote(e)}. That is a real result, not a failed call.</span>}
                        </span>
                      ) : (
                        <span className="cv3-fail">
                          <span>{e.state === 'no-answers' ? `${e.failed} of ${plural(e.total, 'call')} failed` : e.failure?.text}</span>
                          {e.state === 'no-answers' && <WhyPopover items={[whyItem(e)]} showDetail={showDetail} />}
                        </span>
                      )}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data.scanTime && <p className="v3-dim cv3-health-foot">From the last scan on {shortDay(new Date(data.scanTime).getTime())}. Failed calls are not counted in any score.</p>}
    </div>
  );
}
