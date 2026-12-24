'use client';
// Prompts tab (was Query Tracker + Tracked Prompts): the selected client's
// tracked prompts with their win rate over a labelled window.

import { points } from '@/lib/plural';
import * as React from 'react';
import { cleanPrompts, formatShortDate, periodLabel, PA_TABS, type PromptPeriod } from '@/lib/prompts-answers';
import { LOSING_RATE } from '@/lib/prompt-status';
import { V3Icon } from '../icons';
import { EngineIcon } from './EngineIcon';
import {
  PageHeader, Seg, SearchBox, TabSkeleton, ErrorCard, EmptyCard, usePaging, Pager, useScopedJson, sendJson, useNote,
  Dialog, Confirm, useClient,
} from './common';

type Status = 'winning' | 'tracking' | 'losing' | 'none';
interface PromptRow { prompt: string; answered: number; named: number; rate: number | null; status: Status; delta: number | null; lastNamedBy: string[] }
export interface PromptStats {
  brandId: string; period: PromptPeriod; days: number; winRate: number;
  totals: { tracked: number; winning: number; atRisk: number; answered: number; best: { prompt: string; rate: number | null } | null };
  lastScan: { at: string | null; enginesAnswered: string[] };
  closest: Array<{ prompt: string; rate: number; toGo: number }>;
  prompts: PromptRow[];
}
interface Tracked { brandId: string; prompts: string[]; used: number; limit: number | null; canEdit: boolean }

const STATUS_LABEL: Record<Status, string> = { winning: 'Winning', tracking: 'Tracking', losing: 'At risk', none: 'No answers yet' };

function DeltaTag({ d, window }: { d: number | null; window: string }) {
  if (d == null || d === 0) return null;
  return (
    <span className={'pa-delta ' + (d > 0 ? 'good' : 'bad')} title={`Change against the ${window} before`}>
      {d > 0 ? `+${d}` : `\u2212${Math.abs(d)}`}
    </span>
  );
}

function RateBar({ rate, win }: { rate: number | null; win: number }) {
  return (
    <span className="pa-rate-bar" aria-hidden="true">
      <i style={{ width: `${Math.max(0, Math.min(100, rate ?? 0))}%` }} className={(rate ?? 0) >= win ? 'good' : ''} />
      <b style={{ left: `${win}%` }} />
    </span>
  );
}

function RowMenu({ prompt, onRemove }: { prompt: string; onRemove: () => void }) {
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
      <button type="button" className="pa-more-btn" aria-haspopup="menu" aria-expanded={open} aria-label={`More for ${prompt}`} onClick={() => setOpen(o => !o)}>
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8" fill="currentColor" /><circle cx="12" cy="12" r="1.8" fill="currentColor" /><circle cx="19" cy="12" r="1.8" fill="currentColor" /></svg>
      </button>
      {open && (
        <div className="pa-menu" role="menu">
          <button type="button" role="menuitem" className="pa-menu-danger" onClick={() => { setOpen(false); onRemove(); }}>Remove</button>
        </div>
      )}
    </div>
  );
}

function AddPrompts({ brandName, existing, room, onClose, onAdd }: {
  brandName: string; existing: string[]; room: number | null; onClose: () => void; onAdd: (p: string[]) => Promise<string | null>;
}) {
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const { add, skipped } = cleanPrompts(text.split('\n'), existing);
  const over = room != null && add.length > room;
  const submit = async () => {
    if (!add.length || over) return;
    setBusy(true); setErr(null);
    const e = await onAdd(add);
    setBusy(false);
    if (e) setErr(e);
  };
  return (
    <Dialog title={`Add prompts for ${brandName}`} onClose={onClose}>
      <div className="pa-dialog-body">
        <label className="pa-field">
          <span>One prompt per line</span>
          <textarea rows={6} value={text} onChange={e => setText(e.target.value)} placeholder="best hvac company near me" />
        </label>
        <p className="pa-dim">
          {add.length} new prompt{add.length === 1 ? '' : 's'}{skipped.length ? `, ${skipped.length} skipped (already tracked, too short or too long)` : ''}.
          {room != null && ` Room for ${room} more on this plan.`} Nothing is scanned now: the next scan picks them up.
        </p>
      </div>
      {(err || over) && <p className="pa-err" role="alert">{err || `Only ${room} more fit on this plan.`}</p>}
      <div className="pa-dialog-actions">
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="v3-btn v3-btn-primary pa-dialog-primary" disabled={busy || !add.length || over} onClick={submit}>
          {busy ? 'Adding' : `Add ${add.length || ''} prompt${add.length === 1 ? '' : 's'}`.replace('  ', ' ')}
        </button>
      </div>
    </Dialog>
  );
}

export default function PromptsTab() {
  const selectedBrand = useClient();
  const brandId = selectedBrand.id;
  const [period, setPeriod] = React.useState<PromptPeriod>('month');
  const [q, setQ] = React.useState('');
  const [adding, setAdding] = React.useState(false);
  const [removing, setRemoving] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [rmErr, setRmErr] = React.useState<string | null>(null);
  const note = useNote();
  React.useEffect(() => { setQ(''); setAdding(false); setRemoving(null); }, [brandId]);

  const enc = brandId ? encodeURIComponent(brandId) : '';
  const stats = useScopedJson<PromptStats>(brandId ? `/api/brands/${enc}/prompt-stats?period=${period}` : null);
  const tracked = useScopedJson<Tracked>(brandId ? `/api/brands/${enc}/tracked-prompts` : null);
  const data = stats.data;
  const win = data?.winRate ?? 30;
  const window = periodLabel(period);
  const canEdit = !!tracked.data?.canEdit;
  const room = tracked.data?.limit != null ? Math.max(0, tracked.data.limit - tracked.data.used) : null;

  const rows = React.useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.prompts ?? []).filter(p => !needle || p.prompt.toLowerCase().includes(needle))
      .sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
  }, [data, q]);
  const paging = usePaging(rows.length, `${brandId}|${period}|${q}`);
  const enginesLast = data?.lastScan.enginesAnswered ?? [];

  const reloadAll = () => { stats.reload(); tracked.reload(); };
  const add = async (prompts: string[]) => {
    if (!brandId) return 'No client selected.';
    try {
      const r = await sendJson<{ added: string[] }>(`/api/brands/${enc}/tracked-prompts`, 'POST', { prompts });
      setAdding(false);
      note.show(r.added.length ? `Added ${r.added.length} prompt${r.added.length === 1 ? '' : 's'} for ${selectedBrand.name}.` : 'Those prompts are already tracked.');
      reloadAll();
      return null;
    } catch (e) { return (e as Error).message; }
  };
  const remove = async () => {
    if (!brandId || !removing) return;
    setBusy(true); setRmErr(null);
    try {
      await sendJson(`/api/brands/${enc}/tracked-prompts`, 'DELETE', { prompts: [removing] });
      note.show('Prompt removed.');
      setRemoving(null);
      reloadAll();
    } catch (e) { setRmErr((e as Error).message); } finally { setBusy(false); }
  };

  const loading = stats.loading || tracked.loading;
  const error = stats.error || tracked.error;
  const t = data?.totals;
  const lastScanAt = formatShortDate(data?.lastScan.at);

  return (
    <div className="v3-page pa-page" data-tab="prompts">
      <PageHeader title="Prompts" blurb={PA_TABS[0].blurb} actions={
        <Seg label="Window" value={period} onChange={setPeriod} options={[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]} />
      } />
      {note.el}

      {loading ? <TabSkeleton label="Loading prompts" /> : error ? <ErrorCard message={error} onRetry={reloadAll} /> : !data || !t ? null : (
        <>
          <div className="pa-cards">
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Prompts winning, {window}</span>
              <span className="pa-kpi-v"><b>{t.winning}</b><small>of {t.tracked}</small></span>
              <span className="pa-kpi-bar" aria-hidden="true"><i style={{ width: `${t.tracked ? (t.winning / t.tracked) * 100 : 0}%` }} /></span>
            </div>
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Best prompt, {window}</span>
              <span className="pa-kpi-v"><b>{t.best?.rate != null ? `${t.best.rate}%` : 'None yet'}</b></span>
              <span className="pa-kpi-s pa-wrap2" title={t.best?.prompt || undefined} data-testid="pa-best-prompt">{t.best?.prompt || 'No answers in this window'}</span>
            </div>
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">At risk, {window}</span>
              <span className="pa-kpi-v"><b>{t.atRisk}</b><small>prompt{t.atRisk === 1 ? '' : 's'}</small></span>
              <span className="pa-kpi-s">Below {LOSING_RATE}% win rate</span>
            </div>
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Answers checked, {window}</span>
              <span className="pa-kpi-v"><b>{t.answered.toLocaleString('en-US')}</b></span>
              <span className="pa-kpi-s">Failed answers not counted</span>
            </div>
          </div>

          {data.closest.length > 0 && (
            <section className="v3-card pa-closest" aria-labelledby="pa-closest-t">
              <div className="pa-closest-h">
                <h2 className="v3-card-title" id="pa-closest-t">Closest to winning</h2>
                <span className="pa-dim">Win = {win}% or more of answers name you, {window}</span>
              </div>
              <ul className="pa-closest-l">
                {data.closest.map(c => (
                  <li key={c.prompt}>
                    <span className="pa-closest-p">{c.prompt}</span>
                    <RateBar rate={c.rate} win={win} />
                    <span className="pa-closest-n"><b className="v3-num">{c.rate}%</b><span className="pa-dim">{points(c.toGo)} to go</span></span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="pa-toolbar">
            <SearchBox label="Search prompts" value={q} onChange={setQ} />
            {canEdit && (
              <button type="button" className="v3-btn v3-btn-primary" onClick={() => setAdding(true)} disabled={room === 0} title={room === 0 ? 'No room left on this plan' : undefined}>
                <V3Icon name="plus" size={16} />Add prompts
              </button>
            )}
          </div>

          <div className="v3-card pa-tcard">
            {t.tracked === 0 ? (
              <EmptyCard title="No prompts tracked for this client yet" body="Add the questions buyers ask. The next scan checks them on every engine." />
            ) : rows.length === 0 ? (
              <p className="pa-none">No prompts match this search.</p>
            ) : (
              <table className="v3-table pa-t pa-t-prompts">
                <thead>
                  <tr>
                    <th scope="col" className="pa-c-prompt">Prompt</th>
                    <th scope="col" className="pa-c-status">Status</th>
                    <th scope="col" className="pa-c-rate">Win rate, {window}</th>
                    <th scope="col" className="pa-c-num">Mentions</th>
                    <th scope="col" className="pa-c-num">Answers</th>
                    <th scope="col" className="pa-c-named">
                      Named by in last scan
                      <span className="pa-th-sub">{enginesLast.length} engine{enginesLast.length === 1 ? '' : 's'} answered{lastScanAt ? `, ${lastScanAt}` : ''}</span>
                    </th>
                    {canEdit && <th scope="col" className="pa-c-act"><span className="v3-sr">Actions</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(paging.from, paging.to).map(p => (
                    <tr key={p.prompt}>
                      <td className="pa-c-prompt">{p.prompt}</td>
                      <td className="pa-c-status"><span className={`pa-chip pa-st-${p.status}`}>{STATUS_LABEL[p.status]}</span></td>
                      <td className="pa-c-rate">
                        <span className="pa-rate">
                          <b className="v3-num">{p.rate != null ? `${p.rate}%` : 'None'}</b>
                          <DeltaTag d={p.delta} window={window} />
                          <RateBar rate={p.rate} win={win} />
                        </span>
                      </td>
                      <td className="pa-c-num v3-num">{p.named.toLocaleString('en-US')}</td>
                      <td className="pa-c-num v3-num">{p.answered.toLocaleString('en-US')}</td>
                      <td className="pa-c-named">
                        <span className="pa-named">
                          <span className="pa-etiles">
                            {p.lastNamedBy.map(e => <span key={e} title={e}><EngineIcon name={e} size={22} /></span>)}
                          </span>
                          <span className="pa-dim">{p.lastNamedBy.length} of {enginesLast.length}</span>
                        </span>
                      </td>
                      {canEdit && <td className="pa-c-act"><RowMenu prompt={p.prompt} onRemove={() => { setRmErr(null); setRemoving(p.prompt); }} /></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {rows.length > 0 && <Pager total={rows.length} p={paging} noun="prompts" />}
          </div>
        </>
      )}

      {adding && selectedBrand.name && (
        <AddPrompts brandName={selectedBrand.name} existing={tracked.data?.prompts ?? []} room={room} onClose={() => setAdding(false)} onAdd={add} />
      )}
      {removing && (
        <Confirm
          title="Remove this prompt?"
          body={<p>&ldquo;{removing}&rdquo; stops being tracked for {selectedBrand.name}. Past answers stay in the Answers tab.</p>}
          confirmLabel="Remove prompt" danger busy={busy} error={rmErr}
          onConfirm={remove} onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}
