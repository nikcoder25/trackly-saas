'use client';
// v3 "Fixes to make" > Facts AI gets wrong. Reads the selected client's
// facts, wrong claims and last fact check from GET /accuracy, and its last
// scan (for engines that did not answer) from the full brand payload.
// No primary button on this tab.

import * as React from 'react';
import { useBrands } from '@/contexts/BrandContext';
import { useBrandData } from '@/hooks/useBrandData';
import { useToast } from '@/components/dashboard/Toast';
import { defaultRefresh } from '@/app/(dashboard)/dashboard/recommendations/load-recs';
import { V3Icon } from '../icons';
import { EngineIcon } from '../pa/EngineIcon';
import { canonicalEngine } from '@/lib/engine-status';
import { fmtWhen, realScans, type ScanLike } from '@/lib/fix-list/fix-steps';
import { factRows, factLabel, FACT_GROUPS, type FactRow, type StoredFact } from '@/lib/fix-list/facts';
import {
  accuracyTrend, checkedLine, enginesNotAnswering, factEngines, trackedFactEngines, type AccuracyPoint,
} from '@/lib/fix-list/fact-engines';
import { FixesHead, ConfirmDialog, useCanEdit, useDismiss } from './common';
import './fixes.css';

interface Issue {
  id?: number; platform: string; fact_key: string; expected: string; found: string; severity: string;
  date?: string; query?: string; fixed?: boolean; fixed_at?: string; explanation?: string;
}
interface AccuracyData {
  facts: StoredFact[];
  issues: Issue[];
  accuracyRate: number | null;
  platformStats: Record<string, { total: number; accurate: number }>;
  lastCheckAt: string | null;
  history: AccuracyPoint[];
}

async function call(url: string, init?: RequestInit): Promise<Response> {
  const opts: RequestInit = { credentials: 'include', cache: 'no-store', ...init };
  let res = await fetch(url, opts);
  if (res.status === 401 && (await defaultRefresh())) res = await fetch(url, opts);
  return res;
}

const EditIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" /></svg>
);
const MoreIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>
);
const WarnIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4l9 16H3zM12 10v4M12 17v.5" /></svg>
);

/* ─────────────────────────── one fact row ─────────────────────────── */

function FactLine({ row, canEdit, onSave, onDelete }: {
  row: FactRow; canEdit: boolean; onSave: (row: FactRow, value: string) => Promise<boolean>; onDelete: (row: FactRow) => Promise<void>;
}) {
  const [editing, setEditing] = React.useState(false);
  const [value, setValue] = React.useState(row.value);
  const [saving, setSaving] = React.useState(false);
  const [menu, setMenu] = React.useState<'closed' | 'menu' | 'confirm'>('closed');
  const close = React.useCallback(() => setMenu('closed'), []);
  const ref = useDismiss(menu !== 'closed', close);
  const inputId = React.useId();

  const save = async () => {
    const v = value.trim();
    if (!v || v === row.value) { setEditing(false); setValue(row.value); return; }
    setSaving(true);
    const ok = await onSave(row, v);
    setSaving(false);
    if (ok) setEditing(false);
  };

  return (
    <tr data-testid="fx-fact">
      <th scope="row">{editing ? <label htmlFor={inputId}>{row.label}</label> : row.label}</th>
      <td>
        {editing ? (
          <form className="fx-edit" onSubmit={e => { e.preventDefault(); save(); }}>
            <input id={inputId} className="fx-input" value={value} onChange={e => setValue(e.target.value)} autoFocus maxLength={5000}
              onKeyDown={e => { if (e.key === 'Escape') { setEditing(false); setValue(row.value); } }} />
            <button type="submit" className="v3-btn v3-btn-dark v3-btn-sm" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
            <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={() => { setEditing(false); setValue(row.value); }}>Cancel</button>
          </form>
        ) : <span className="fx-fact-v">{row.display}</span>}
      </td>
      <td className="fx-fact-act">
        {canEdit && !editing && (
          <div className="fx-act" ref={ref}>
            <button type="button" className="fx-xp" aria-label={`Edit ${row.label}`} onClick={() => { setValue(row.value); setEditing(true); }}><EditIcon /></button>
            <button type="button" className="fx-xp" aria-label={`More for ${row.label}`} aria-haspopup="menu" aria-expanded={menu !== 'closed'}
              onClick={() => setMenu(m => (m === 'closed' ? 'menu' : 'closed'))}><MoreIcon /></button>
            {menu === 'menu' && (
              <div className="fx-pop" role="menu" aria-label={`${row.label} actions`}>
                <button type="button" role="menuitem" className="fx-mi bad" autoFocus onClick={() => setMenu('confirm')}>Delete</button>
              </div>
            )}
            {menu === 'confirm' && (
              <div className="fx-pop fx-pop-confirm" role="dialog" aria-label="Delete fact">
                <span>Delete the fact <strong>{row.label}</strong>?{row.keys.length > 1 ? ` It is saved ${row.keys.length} times; all are deleted.` : ''}</span>
                <div className="fx-pop-actions">
                  <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={close} autoFocus>Cancel</button>
                  <button type="button" className="v3-btn v3-btn-sm fx-btn-danger" onClick={async () => { await onDelete(row); close(); }}>Delete</button>
                </div>
              </div>
            )}
          </div>
        )}
      </td>
    </tr>
  );
}

/* ─────────────────────────── trend ─────────────────────────── */

function Trend({ points }: { points: AccuracyPoint[] }) {
  const W = 600, H = 150, L = 36, R = 12, T = 12, B = 26;
  const x = (i: number) => L + (i / Math.max(1, points.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - v / 100) * (H - T - B);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.rate).toFixed(1)}`).join('');
  const last = points[points.length - 1];
  return (
    <section className="v3-card fx-trend" aria-label="Facts right over time">
      <div className="v3-card-head">
        <div><h2 className="v3-card-title">Facts right over time</h2><p className="v3-card-sub">One point per fact check. Last check {last.rate}%.</p></div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="fx-trend-svg" role="img" aria-label={`Facts right: ${points.map(p => `${p.rate}% on ${fmtWhen(p.at)}`).join(', ')}`}>
        {[0, 50, 100].map(t => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--v3-line)" strokeDasharray="3 4" />
            <text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--v3-text-3)" data-testid="fx-trend-tick">{t}%</text>
          </g>
        ))}
        <path d={d} fill="none" stroke="var(--v3-accent)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        {points.map((p, i) => <circle key={p.at} cx={x(i)} cy={y(p.rate)} r="3.5" fill="#fff" stroke="var(--v3-accent)" strokeWidth="2" data-rate={p.rate} />)}
        <text x={x(0)} y={H - 6} fontSize="11" fill="var(--v3-text-3)">{fmtWhen(points[0].at)}</text>
        <text x={x(points.length - 1)} y={H - 6} fontSize="11" textAnchor="end" fill="var(--v3-text-3)">{fmtWhen(last.at)}</text>
      </svg>
    </section>
  );
}

/* ─────────────────────────── page ─────────────────────────── */

export default function FactsV3() {
  const { selectedBrand } = useBrands();
  const { brand: full } = useBrandData({ fullData: true });
  const { toast } = useToast();
  const canEdit = useCanEdit();
  const brandId = selectedBrand?.id;
  const [data, setData] = React.useState<AccuracyData | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [showFixed, setShowFixed] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [checking, setChecking] = React.useState(false);
  const [toggling, setToggling] = React.useState<number | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [newKey, setNewKey] = React.useState('');
  const [newValue, setNewValue] = React.useState('');
  const seq = React.useRef(0);

  const load = React.useCallback(async (signal?: AbortSignal) => {
    if (!brandId) return;
    const n = ++seq.current;
    try {
      const res = await call(`/api/brands/${brandId}/accuracy`, { signal });
      if (signal?.aborted || n !== seq.current) return;
      if (!res.ok) { setFailed(true); return; }
      const d = await res.json();
      setData({
        facts: Array.isArray(d.facts) ? d.facts : [],
        issues: Array.isArray(d.issues) ? d.issues : [],
        accuracyRate: typeof d.accuracyRate === 'number' ? d.accuracyRate : null,
        platformStats: d.platformStats || {},
        lastCheckAt: d.lastCheckAt || null,
        history: accuracyTrend(d.history),
      });
      setFailed(false);
    } catch {
      if (!signal?.aborted && n === seq.current) setFailed(true);
    }
  }, [brandId]);

  React.useEffect(() => {
    const ac = new AbortController();
    setData(null); setFailed(false); setShowFixed(false); setAdding(false);
    load(ac.signal);
    return () => ac.abort();
  }, [load]);

  React.useEffect(() => {
    const h = () => load();
    window.addEventListener('livesov:run-complete', h);
    return () => window.removeEventListener('livesov:run-complete', h);
  }, [load]);

  const lastScanRows = React.useMemo(() => {
    if (!full || full.id !== brandId) return null;
    const scans = realScans((full.runs as ScanLike[] | undefined) || []);
    return scans.length ? scans[scans.length - 1].allResults || [] : [];
  }, [full, brandId]);

  const lede = 'What AI says about this client, checked against your facts.';
  if (!brandId || (!data && !failed)) {
    return (
      <div className="v3-page fx-page" aria-busy="true">
        <FixesHead lede={lede} />
        <div className="v3-skel" style={{ height: 96 }} />
        <div className="v3-skel" style={{ height: 220 }} />
      </div>
    );
  }
  if (failed || !data) {
    return (
      <div className="v3-page fx-page">
        <FixesHead lede={lede} />
        <div className="v3-card fx-empty" role="alert">
          <p>Could not load facts for this client.</p>
          <button type="button" className="v3-btn v3-btn-secondary" onClick={() => load()}>Try again</button>
        </div>
      </div>
    );
  }

  const open = data.issues.filter(i => !i.fixed);
  const fixed = data.issues.filter(i => i.fixed);
  const rows = factRows(data.facts);
  const engines = factEngines({
    engines: trackedFactEngines(full && full.id === brandId ? full.platforms : selectedBrand?.platforms),
    notAnswering: enginesNotAnswering(lastScanRows),
    platformStats: data.platformStats,
    openIssues: open,
  });
  const rate = data.facts.length > 0 ? data.accuracyRate : null;

  const saveFact = async (row: FactRow, value: string): Promise<boolean> => {
    const res = await call(`/api/brands/${brandId}/facts`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ facts: row.keys.map(k => ({ fact_key: k, fact_value: value, category: row.category })) }),
    }).catch(() => null);
    if (!res || !res.ok) { toast('Could not save the fact', 'error'); return false; }
    setData(d => d && ({ ...d, facts: d.facts.map(f => (row.keys.includes(f.key) ? { ...f, value } : f)) }));
    toast(`${row.label} saved`);
    return true;
  };

  const deleteFact = async (row: FactRow) => {
    const qs = row.keys.map(k => `key=${encodeURIComponent(k)}`).join('&');
    const res = await call(`/api/brands/${brandId}/facts?${qs}`, { method: 'DELETE' }).catch(() => null);
    if (!res || !res.ok) { toast('Could not delete the fact', 'error'); return; }
    setData(d => d && ({ ...d, facts: d.facts.filter(f => !row.keys.includes(f.key)) }));
    toast(`${row.label} deleted`);
  };

  const addFact = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = newKey.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const value = newValue.trim();
    if (!key || !value) return;
    const res = await call(`/api/brands/${brandId}/facts`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ facts: [{ fact_key: key, fact_value: value, category: 'general' }] }),
    }).catch(() => null);
    if (!res || !res.ok) { toast('Could not add the fact', 'error'); return; }
    setNewKey(''); setNewValue(''); setAdding(false);
    await load();
    toast(`${factLabel(key)} added`);
  };

  const toggleFixed = async (issue: Issue) => {
    if (issue.id == null || toggling != null) return;
    setToggling(issue.id);
    try {
      const res = await call(`/api/brands/${brandId}/accuracy/issues/${issue.id}`, { method: 'POST' });
      if (!res.ok) throw new Error();
      const d = await res.json();
      setData(cur => cur && ({ ...cur, issues: cur.issues.map(i => (i.id === issue.id ? { ...i, fixed: d.fixed, fixed_at: d.fixed_at } : i)) }));
      window.dispatchEvent(new CustomEvent('livesov:accuracy-updated'));
    } catch {
      toast('Could not update the claim', 'error');
    } finally {
      setToggling(null);
    }
  };

  const checkNow = async () => {
    if (checking) return;
    setChecking(true);
    try {
      const res = await call(`/api/brands/${brandId}/accuracy`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'check' }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || d.error) throw new Error(d.error || 'Could not check facts');
      await load();
      window.dispatchEvent(new CustomEvent('livesov:accuracy-updated'));
      toast(d.message || 'Facts checked');
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : 'Could not check facts', 'error');
    } finally {
      setChecking(false);
      setConfirm(false);
    }
  };

  const issueRow = (i: Issue) => {
    const engine = canonicalEngine(i.platform) || i.platform;
    return (
      <li key={i.id ?? `${i.platform}-${i.fact_key}-${i.found}`} className={'fx-issue' + (i.fixed ? ' fixed' : '')} data-testid="fx-issue">
        <div className="fx-issue-top">
          <span className="fx-eng"><EngineIcon name={engine} size={22} />{engine}</span>
          <span className="fx-issue-fact">{factLabel(i.fact_key.replace(/\s*\([^)]*\)\s*$/, ''))}</span>
          {i.fixed && <span className="v3-pill good">Fixed{i.fixed_at ? ` ${fmtWhen(i.fixed_at)}` : ''}</span>}
        </div>
        <dl className="fx-claim">
          <div><dt>AI said</dt><dd>{i.found}</dd></div>
          <div><dt>Your fact</dt><dd>{i.expected || 'Not saved'}</dd></div>
        </dl>
        <div className="fx-issue-foot">
          <span className="fx-dim">{[i.query ? `Asked: \u201c${i.query}\u201d` : '', i.date ? fmtWhen(i.date) : ''].filter(Boolean).join(', ')}</span>
          {canEdit && i.id != null && (
            <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={() => toggleFixed(i)} disabled={toggling === i.id}>
              {i.fixed ? 'Mark not fixed' : 'Mark fixed'}
            </button>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="v3-page fx-page">
      <FixesHead lede={lede} />

      <section aria-label="Summary" className={'fx-wins' + (open.length === 0 && rate != null ? ' good' : '')} data-testid="fx-wins">
        <div><span className="fx-wins-k">Facts right</span><span className="fx-wins-v v3-num" data-testid="fx-rate">{rate != null ? `${rate}%` : 'Not checked yet'}</span></div>
        <div><span className="fx-wins-k">Wrong claims fixed</span><span className="fx-wins-v v3-num">{fixed.length}</span></div>
        <div><span className="fx-wins-k">Open</span><span className="fx-wins-v v3-num" data-testid="fx-open-n">{open.length}</span></div>
      </section>

      <section className="v3-card fx-issues" aria-label="Open issues">
        <h2 className="fx-h2">Open issues</h2>
        {open.length === 0 ? (
          <div className="fx-calm" data-testid="fx-calm">
            <V3Icon name="check-circle" size={24} className="fx-good" />
            <span className="fx-calm-t">{data.facts.length === 0 ? 'Add facts below so AI answers can be checked.' : 'No wrong facts right now.'}</span>
            {fixed.length > 0 && (
              <button type="button" className="fx-show" aria-expanded={showFixed} onClick={() => setShowFixed(s => !s)} data-testid="fx-show-fixed">
                {showFixed ? 'Hide fixed' : `Show ${fixed.length} fixed`}
              </button>
            )}
          </div>
        ) : (
          <>
            <ul className="fx-issue-list">{open.map(issueRow)}</ul>
            {fixed.length > 0 && (
              <button type="button" className="fx-show" aria-expanded={showFixed} onClick={() => setShowFixed(s => !s)} data-testid="fx-show-fixed">
                {showFixed ? 'Hide fixed' : `Show ${fixed.length} fixed`}
              </button>
            )}
          </>
        )}
        {showFixed && fixed.length > 0 && <ul className="fx-issue-list" aria-label="Fixed claims">{fixed.map(issueRow)}</ul>}
      </section>

      <section className="v3-card fx-facts" aria-label="Your facts">
        <div className="fx-facts-head">
          <h2 className="fx-h2">Your facts</h2>
          <span className="fx-dim">AI answers are checked against these.</span>
        </div>
        {rows.length === 0 && <p className="fx-facts-none">No facts saved yet.</p>}
        {FACT_GROUPS.map(g => {
          const list = rows.filter(r => r.group === g);
          if (list.length === 0) return null;
          return (
            <React.Fragment key={g}>
              <h3 className="fx-group">{g}</h3>
              <table className="fx-ft">
                <tbody>
                  {list.map(r => <FactLine key={r.id + r.value} row={r} canEdit={canEdit} onSave={saveFact} onDelete={deleteFact} />)}
                </tbody>
              </table>
            </React.Fragment>
          );
        })}
        {canEdit && (
          adding ? (
            <form className="fx-add" onSubmit={addFact}>
              <label className="fx-add-f"><span>Fact name</span><input className="fx-input" value={newKey} onChange={e => setNewKey(e.target.value)} maxLength={100} placeholder="Year founded" autoFocus /></label>
              <label className="fx-add-f"><span>Value</span><input className="fx-input" value={newValue} onChange={e => setNewValue(e.target.value)} maxLength={5000} /></label>
              <div className="fx-add-actions">
                <button type="submit" className="v3-btn v3-btn-dark v3-btn-sm" disabled={!newKey.trim() || !newValue.trim()}>Add</button>
                <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={() => setAdding(false)}>Cancel</button>
              </div>
            </form>
          ) : (
            <div className="fx-add-row"><button type="button" className="fx-show" onClick={() => setAdding(true)}>Add a fact</button></div>
          )
        )}
      </section>

      <section className="v3-card fx-engines" aria-label="By engine">
        <div className="fx-facts-head">
          <h2 className="fx-h2">By engine</h2>
          <span className="fx-dim" data-testid="fx-checked-line">{checkedLine(engines)}</span>
        </div>
        <div className="fx-eng-grid">
          {engines.map(e => (
            <div key={e.name} className={`fx-eng-tile s-${e.state}`} data-testid="fx-engine" data-engine={e.name} data-state={e.state}>
              <span className="fx-eng"><EngineIcon name={e.name} size={24} />{e.name}</span>
              <span className={`fx-eng-chip s-${e.state}`}>
                {e.state === 'correct' && <V3Icon name="check" size={12} />}
                {(e.state === 'not-answering' || e.state === 'wrong') && <WarnIcon />}
                {e.label}
              </span>
            </div>
          ))}
        </div>
      </section>

      {data.history.length >= 2 && <Trend points={data.history} />}

      <div className="fx-find">
        <button type="button" data-owner-only="" className="v3-btn v3-btn-secondary" onClick={() => setConfirm(true)} disabled={!canEdit || checking || data.facts.length === 0} data-testid="fx-check">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4" /></svg>
          {checking ? 'Checking facts…' : 'Check facts now'}
        </button>
        <span className="fx-cost">Free: uses no credits<span aria-hidden="true"> · </span>{data.lastCheckAt ? `Last checked ${fmtWhen(data.lastCheckAt)}` : 'Not checked yet'}</span>
      </div>

      {confirm && (
        <ConfirmDialog
          title="Check facts now?"
          body={<p>AI reads up to 3 recent answers from each engine that named this client and compares them with your {data.facts.length} facts. It takes a minute. <b>Free: uses no credits.</b></p>}
          confirm="Check facts" busy={checking} onConfirm={checkNow} onCancel={() => setConfirm(false)}
        />
      )}
    </div>
  );
}
