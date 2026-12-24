'use client';
// v3 "Sources AI cites" (/dashboard/citations). Every number comes from
// GET /api/brands/:id/sources for the client picked in the sidebar switcher
// (the only client switcher). Changing the client drops every row, filter,
// opened answer list and pending request of the previous one.

import { initials } from '@/lib/initials';
import * as React from 'react';
import Link from 'next/link';
import { useBrands } from '@/contexts/BrandContext';
import { useToast } from '@/components/dashboard/Toast';
import { PLATFORM_COLORS } from '@/lib/constants';
import type { SourceType } from '@/lib/source-type';
import { defaultRefresh } from '@/app/(dashboard)/dashboard/recommendations/load-recs';
import { V3Icon } from './icons';
import { RECS_UPDATED_EVENT } from './hooks';
import {
  PAGE_SIZE, SORT_LABEL, TYPE_CHIPS, TYPE_LABEL, answerHref, plural, shortDay, typeCounts, viewRows,
  type SortKey, type TypeFilter,
} from './sources-model';
// Styles: sources-v3.css, loaded by ShellV3 (see the note there).

/* ─────────────────────────── data ─────────────────────────── */

type Days = 7 | 30 | 90;
const RANGES: Days[] = [7, 30, 90];
const ANSWERS_SHOWN = 10;

interface SourceRow { site: string; merged: string[]; type: SourceType; cites: number; share: number }
interface DirectoryRow { site: string; cites: number; listing: { state: 'not_checked' | 'matches' | 'issues' | 'unreadable'; text: string }; inFixes: boolean }
interface Report {
  brandId: string; brandName: string; days: Days; from: string; to: string;
  totalCites: number; totalSources: number; ownSite: string;
  own: { cites: number; share: number; rank: number } | null;
  sources: SourceRow[]; directories: DirectoryRow[]; mixups: { site: string; cites: number }[];
  nameWord: string; canAddFixes: boolean;
}
interface Answer { id: string; engine: string; prompt: string; at: string; sites: string[] }

async function getJson(url: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const opts: RequestInit = { credentials: 'include', cache: 'no-store', ...init };
  let res = await fetch(url, opts);
  if (res.status === 401 && (await defaultRefresh())) res = await fetch(url, opts);
  let body: Record<string, unknown> | null = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body };
}

/** Answers that cited some sites, for one client and range. Cached per key. */
function useAnswers(brandId: string, days: Days, sites: string[], cache: React.MutableRefObject<Map<string, { total: number; answers: Answer[] }>>) {
  const key = `${brandId}|${days}|${sites.join(',')}`;
  const [state, setState] = React.useState<{ key: string; total: number; answers: Answer[]; error?: string } | null>(() => {
    const hit = cache.current.get(key);
    return hit ? { key, ...hit } : null;
  });
  React.useEffect(() => {
    const hit = cache.current.get(key);
    if (hit) { setState({ key, ...hit }); return; }
    const ac = new AbortController();
    setState(null);
    getJson(`/api/brands/${encodeURIComponent(brandId)}/sources?days=${days}&sites=${encodeURIComponent(sites.join(','))}`, { signal: ac.signal })
      .then(({ status, body }) => {
        if (ac.signal.aborted) return;
        if (status !== 200 || !body || body.brandId !== brandId) { setState({ key, total: 0, answers: [], error: 'We could not load these answers.' }); return; }
        const v = { total: Number(body.total) || 0, answers: (body.answers as Answer[]) || [] };
        cache.current.set(key, v);
        setState({ key, ...v });
      })
      .catch(() => { if (!ac.signal.aborted) setState({ key, total: 0, answers: [], error: 'We could not load these answers.' }); });
    return () => ac.abort();
  }, [key, brandId, days, sites, cache]);
  return state && state.key === key ? state : null;
}

/* ─────────────────────────── small parts ─────────────────────────── */

function EngineMark({ name }: { name: string }) {
  return (
    <span className="v3-emark" style={{ width: 24, height: 24, background: PLATFORM_COLORS[name] || 'var(--v3-ink)' }} aria-hidden="true">
      {name.charAt(0)}
    </span>
  );
}

function WarnIcon() {
  return (
    <svg className="v3-src-warn-ico" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 4l9 16H3zM12 10v4M12 17v.5" />
    </svg>
  );
}

function ClientChip({ name }: { name: string }) {
  return (
    <span className="v3-src-client" data-testid="client-chip">
      <span className="v3-src-client-i" aria-hidden="true">{initials(name)}</span>
      {name}
    </span>
  );
}

function AnswerList({ brandId, days, sites, cache, label }: {
  brandId: string; days: Days; sites: string[]; label: string;
  cache: React.MutableRefObject<Map<string, { total: number; answers: Answer[] }>>;
}) {
  const data = useAnswers(brandId, days, sites, cache);
  const [all, setAll] = React.useState(false);
  if (!data) return <div className="v3-src-answers" aria-busy="true"><p className="v3-empty">Loading answers…</p></div>;
  if (data.error) return <div className="v3-src-answers"><p className="v3-empty">{data.error}</p></div>;
  const shown = all ? data.answers : data.answers.slice(0, ANSWERS_SHOWN);
  return (
    <div className="v3-src-answers" data-testid="answers">
      <h3 className="v3-src-answers-t">{label}</h3>
      {data.answers.length === 0 ? (
        <p className="v3-empty">No answers in this range.</p>
      ) : (
        <ul className="v3-src-alist">
          {shown.map(a => (
            <li key={a.id}>
              <EngineMark name={a.engine} />
              <span className="v3-src-aeng">{a.engine}</span>
              <span className="v3-src-aprompt">{a.prompt}{sites.length > 1 && <span className="v3-src-asites"> · {a.sites.join(', ')}</span>}</span>
              <span className="v3-src-adate v3-num">{shortDay(a.at)}</span>
              <Link className="v3-link" href={answerHref(a)}>Open answer</Link>
            </li>
          ))}
        </ul>
      )}
      {data.answers.length > ANSWERS_SHOWN && (
        <button type="button" className="v3-link-btn v3-src-more" onClick={() => setAll(v => !v)} aria-expanded={all}>
          {all ? 'Show fewer' : `Show all ${data.answers.length}`}
        </button>
      )}
      {data.total > data.answers.length && <p className="v3-dim v3-src-cap">Showing the newest {data.answers.length} of {data.total} answers.</p>}
    </div>
  );
}

/* ─────────────────────────── add to fixes ─────────────────────────── */

function ConfirmFixes({ toAdd, already, busy, onCancel, onConfirm }: {
  toAdd: string[]; already: string[]; busy: boolean; onCancel: () => void; onConfirm: () => void;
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
    <div className="v3-src-modal-back" onPointerDown={e => { if (e.target === e.currentTarget) onCancel(); }}>
      <div ref={ref} className="v3-src-modal" role="dialog" aria-modal="true" aria-labelledby="v3-src-confirm-t">
        <h2 id="v3-src-confirm-t" className="v3-card-title">Add {plural(toAdd.length, 'fix', 'fixes')} to Fixes to make?</h2>
        <p className="v3-card-sub">For this client only. Each one asks you to check the listing exists and its name, address and phone match.</p>
        <ul className="v3-src-modal-list">
          {toAdd.map(s => <li key={s}><span className="v3-src-dom">Get listed on {s}</span></li>)}
        </ul>
        {already.length > 0 && <p className="v3-dim v3-src-modal-note">Already in fixes, not added again: {already.join(', ')}</p>}
        <div className="v3-src-modal-actions">
          <button type="button" className="v3-btn v3-btn-secondary" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className="v3-btn v3-btn-dark" onClick={onConfirm} disabled={busy}>{busy ? 'Adding…' : `Add ${plural(toAdd.length, 'fix', 'fixes')}`}</button>
        </div>
      </div>
    </div>
  );
}

function TopPlaces({ report, onAdded }: { report: Report; onAdded: () => void }) {
  const { toast } = useToast();
  const [confirm, setConfirm] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const toAdd = report.directories.filter(d => !d.inFixes).map(d => d.site);
  const already = report.directories.filter(d => d.inFixes).map(d => d.site);
  const add = async () => {
    setBusy(true);
    try {
      const { status, body } = await getJson(`/api/brands/${encodeURIComponent(report.brandId)}/sources/fixes`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sites: toAdd, days: report.days }),
      });
      if (status !== 200 || !body || body.brandId !== report.brandId) {
        toast(String(body?.error || 'We could not add these fixes.'), 'error');
        return;
      }
      const added = (body.added as string[]) || [];
      toast(added.length ? `Added ${plural(added.length, 'fix', 'fixes')} to Fixes to make.` : 'These are already in Fixes to make.');
      window.dispatchEvent(new Event(RECS_UPDATED_EVENT));
      setConfirm(false);
      onAdded();
    } catch {
      toast('We could not add these fixes.', 'error');
    } finally {
      setBusy(false);
    }
  };
  const disabledWhy = !report.canAddFixes ? 'Your role or plan cannot add fixes.' : toAdd.length === 0 ? 'All of these are in Fixes to make.' : '';
  return (
    <section className="v3-card v3-src-places v3-rise" aria-labelledby="v3-src-places-t">
      <div className="v3-src-head">
        <div>
          <h2 id="v3-src-places-t" className="v3-card-title">Top places to get listed</h2>
          <p className="v3-card-sub">Directories AI cites most for this client&apos;s prompts.</p>
        </div>
        <button type="button" data-owner-only="" className="v3-btn v3-btn-primary" onClick={() => setConfirm(true)} disabled={!!disabledWhy} title={disabledWhy || undefined}>
          <V3Icon name="plus" size={16} />Add to fixes
        </button>
      </div>
      <ul className="v3-src-places-list">
        {report.directories.map(d => (
          <li key={d.site}>
            <span className="v3-src-dom v3-src-places-name">{d.site}</span>
            <span className={`v3-src-chip lst-${d.listing.state}`}>{d.listing.text}</span>
            {d.inFixes && <span className="v3-src-chip in-fixes">In fixes</span>}
            <span className="v3-src-places-n v3-num"><b>{d.cites.toLocaleString('en-US')}</b> {d.cites === 1 ? 'cite' : 'cites'}</span>
            <a className="v3-link" href={`https://${d.site}`} target="_blank" rel="noopener noreferrer">Open site<span className="v3-sr"> {d.site} (opens a new tab)</span></a>
          </li>
        ))}
      </ul>
      {confirm && <ConfirmFixes toAdd={toAdd} already={already} busy={busy} onCancel={() => setConfirm(false)} onConfirm={add} />}
    </section>
  );
}

/** Sites the mix-up card lists before "Show N more". */
export const MIXUP_SHOWN = 5;

function MixupCallout({ report, onSee }: { report: Report; onSee: () => void }) {
  // The name word as the client writes it ("Platinum" from "Platinum HVAC LLC").
  const word = report.brandName.split(/\s+/).filter(w => w.length > 1 && report.nameWord.includes(w.toLowerCase().replace(/[^a-z0-9]/g, ''))).join(' ');
  // A client with a common name can match 10 or more sites: list the top 5
  // so the card stays near the height of the card beside it.
  const [all, setAll] = React.useState(false);
  const more = report.mixups.length - MIXUP_SHOWN;
  const rows = all || more <= 0 ? report.mixups : report.mixups.slice(0, MIXUP_SHOWN);
  const listId = React.useId();
  return (
    <section className="v3-src-mix v3-rise" aria-labelledby="v3-src-mix-t" data-testid="mixup">
      <div className="v3-src-mix-head">
        <WarnIcon />
        <h2 id="v3-src-mix-t" className="v3-card-title">AI may mix you up with other {word ? `${word} ` : ''}firms</h2>
      </div>
      <p className="v3-src-mix-sub">These cited sites share your name but are not your site.</p>
      <ul className="v3-src-mix-list" id={listId}>
        {rows.map(m => (
          <li key={m.site}><span className="v3-src-dom">{m.site}</span><span className="v3-num"><b>{m.cites.toLocaleString('en-US')}</b> {m.cites === 1 ? 'cite' : 'cites'}</span></li>
        ))}
      </ul>
      <div className="v3-src-mix-foot">
        {more > 0 && (
          <button type="button" className="v3-link-btn v3-src-mix-more" aria-expanded={all} aria-controls={listId} onClick={() => setAll(v => !v)} data-testid="mixup-more">
            {all ? 'Show less' : `Show ${more} more`}
          </button>
        )}
        <button type="button" className="v3-link-btn v3-src-mix-see" onClick={onSee}>See the answers</button>
      </div>
    </section>
  );
}

function Wins({ report }: { report: Report }) {
  if (!report.own) {
    return (
      <section className="v3-src-wins none" aria-label="Your site" data-testid="wins">
        <div className="v3-src-stat wide">
          <span className="v3-src-stat-k">Your site</span>
          <span className="v3-src-stat-t">{report.ownSite
            ? <><span className="v3-src-dom">{report.ownSite}</span> was not cited in the last {report.days} days.</>
            : 'Add the client\u2019s website in Brand Setup to see how often AI cites it.'}</span>
        </div>
        <div className="v3-src-stat">
          <span className="v3-src-stat-k">Sources in total</span>
          <span className="v3-src-stat-v v3-num">{report.totalSources.toLocaleString('en-US')}</span>
        </div>
      </section>
    );
  }
  return (
    <section className="v3-src-wins" aria-label="Wins" data-testid="wins">
      <div className="v3-src-stat">
        <span className="v3-src-stat-k">Your site is the</span>
        <span className="v3-src-stat-row"><span className="v3-src-stat-v">#{report.own.rank}</span><span className="v3-src-stat-u">most cited source</span></span>
      </div>
      <div className="v3-src-stat">
        <span className="v3-src-stat-k">Cites of your site</span>
        <span className="v3-src-stat-v v3-num">{report.own.cites.toLocaleString('en-US')}</span>
      </div>
      <div className="v3-src-stat">
        <span className="v3-src-stat-k">Of all cites</span>
        <span className="v3-src-stat-v v3-num">{report.own.share}%</span>
      </div>
      <div className="v3-src-stat">
        <span className="v3-src-stat-k">Sources in total</span>
        <span className="v3-src-stat-v v3-num">{report.totalSources.toLocaleString('en-US')}</span>
      </div>
    </section>
  );
}

/* ─────────────────────────── all sources ─────────────────────────── */

function AllSources({ report, mixOnly, setMixOnly, cache, tableRef }: {
  report: Report; mixOnly: boolean; setMixOnly: (v: boolean) => void;
  cache: React.MutableRefObject<Map<string, { total: number; answers: Answer[] }>>;
  tableRef: React.RefObject<HTMLElement | null>;
}) {
  const [query, setQuery] = React.useState('');
  const [type, setType] = React.useState<TypeFilter>('all');
  const [sort, setSort] = React.useState<SortKey>('most');
  const [showOnce, setShowOnce] = React.useState(false);
  const [page, setPage] = React.useState(0);
  const [open, setOpen] = React.useState<string | null>(null);
  const mixSites = React.useMemo(() => report.mixups.map(m => m.site), [report.mixups]);
  const counts = React.useMemo(() => typeCounts(report.sources), [report.sources]);
  const view = viewRows({ rows: report.sources, query, type, sort, only: mixOnly ? mixSites : null, showOnce, page });
  const max = Math.max(1, ...report.sources.map(s => s.cites));
  React.useEffect(() => { setPage(0); }, [query, type, sort, showOnce, mixOnly]);

  return (
    <section ref={tableRef} className="v3-card v3-src-all v3-rise" aria-labelledby="v3-src-all-t" tabIndex={-1}>
      <h2 id="v3-src-all-t" className="v3-sr">All sources</h2>
      <div className="v3-src-tools">
        <div className="v3-src-filters">
          <label className="v3-src-search">
            <V3Icon name="search" size={16} />
            <input type="search" aria-label="Search sources" placeholder="Search sources" value={query} onChange={e => setQuery(e.target.value)} />
          </label>
          <div className="v3-src-chips" role="group" aria-label="Source type">
            {TYPE_CHIPS.map(c => (
              <button key={c.key} type="button" className={'v3-src-pill' + (type === c.key ? ' on' : '')} aria-pressed={type === c.key} onClick={() => setType(c.key)}>
                {c.label} <span className="v3-num">{counts[c.key]}</span>
              </button>
            ))}
          </div>
        </div>
        <label className="v3-src-sort">
          <span>Sort</span>
          <select value={sort} onChange={e => setSort(e.target.value as SortKey)} aria-label="Sort sources">
            {(Object.keys(SORT_LABEL) as SortKey[]).map(k => <option key={k} value={k}>{SORT_LABEL[k]}</option>)}
          </select>
        </label>
      </div>

      {mixOnly && (
        <div className="v3-src-mixbar">
          <span>Showing the {plural(mixSites.length, 'site')} that share your name, and the answers that cited them.</span>
          <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={() => setMixOnly(false)}>Show all sources</button>
        </div>
      )}
      {mixOnly && (
        <div className="v3-src-mixanswers">
          <AnswerList brandId={report.brandId} days={report.days} sites={mixSites} cache={cache} label="Answers that cite these sites" />
        </div>
      )}

      {view.matching === 0 ? (
        <p className="v3-empty v3-src-none">{query ? `No sources match \u201c${query}\u201d.` : 'No sources of this type in this range.'}</p>
      ) : (
        <div className="v3-src-scroll">
          <table className="v3-table v3-src-table">
            <thead>
              <tr>
                <th scope="col" className="c-src">Source</th>
                <th scope="col" className="c-type">Type</th>
                <th scope="col" className="c-n">Cites</th>
                <th scope="col" className="c-share">Share</th>
                <th scope="col" className="c-x"><span className="v3-sr">Answers</span></th>
              </tr>
            </thead>
            <tbody>
              {view.page.map(r => {
                const isOpen = open === r.site;
                const panelId = `v3-src-p-${r.site.replace(/[^a-z0-9]/gi, '-')}`;
                return (
                  <React.Fragment key={r.site}>
                    <tr className={(r.type === 'you' ? 'you ' : '') + (isOpen ? 'open' : '')} onClick={e => { if ((e.target as HTMLElement).closest('a,button')) return; setOpen(isOpen ? null : r.site); }}>
                      <th scope="row" className="c-src">
                        <span className="v3-src-dom">{r.site}</span>
                        {r.merged.length > 0 && <span className="v3-src-note">includes {r.merged.join(', ')}</span>}
                      </th>
                      <td className="c-type"><span className={`v3-src-chip ty-${r.type}`}>{TYPE_LABEL[r.type]}</span></td>
                      <td className="c-n v3-num">{r.cites.toLocaleString('en-US')}<span className="v3-src-n-u"> {r.cites === 1 ? 'cite' : 'cites'}</span></td>
                      <td className="c-share">
                        <span className="v3-src-share">
                          <span className="v3-src-bar" aria-hidden="true"><i style={{ width: `${(r.cites / max) * 100}%` }} /></span>
                          <span className="v3-num">{r.share}%</span>
                        </span>
                      </td>
                      <td className="c-x">
                        <button type="button" className={'v3-icon-btn v3-src-x' + (isOpen ? ' on' : '')} aria-expanded={isOpen} aria-controls={isOpen ? panelId : undefined}
                          aria-label={`${isOpen ? 'Close' : 'Open'} answers that cited ${r.site}`} onClick={() => setOpen(isOpen ? null : r.site)}>
                          <V3Icon name="chevron-down" size={18} />
                        </button>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="v3-src-panel-row">
                        <td colSpan={5} id={panelId}>
                          <AnswerList brandId={report.brandId} days={report.days} sites={[r.site]} cache={cache} label="Cited in these answers" />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {(view.folded > 0 || (showOnce && view.onceTotal > 0 && !query && !mixOnly)) && (
        <button type="button" className="v3-src-once" aria-expanded={showOnce} onClick={() => setShowOnce(v => !v)}>
          <V3Icon name="chevron-right" size={16} />
          {showOnce ? 'Hide sources cited once' : `Show sources cited once (${view.folded})`}
        </button>
      )}

      <div className="v3-src-foot">
        <span>{PAGE_SIZE} rows per page{view.matching > 0 ? ` · ${plural(view.matching - view.folded, 'source')} shown` : ''}</span>
        <nav className="v3-src-pager" aria-label="Pages">
          <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" disabled={view.pageIndex === 0} onClick={() => setPage(view.pageIndex - 1)}>Previous</button>
          <span className="v3-num" aria-live="polite">Page {view.pageIndex + 1} of {view.pages}</span>
          <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" disabled={view.pageIndex >= view.pages - 1} onClick={() => setPage(view.pageIndex + 1)}>Next</button>
        </nav>
      </div>
    </section>
  );
}

/* ─────────────────────────── page ─────────────────────────── */

function rangeLine(r: { days: number; from: string; to: string }) {
  return `Last ${r.days} days, ${shortDay(r.from)} to ${shortDay(r.to)}`;
}

export default function SourcesV3() {
  const { selectedBrand } = useBrands();
  const brandId = selectedBrand?.id || '';
  const brandName = String(selectedBrand?.name || '');
  const [days, setDays] = React.useState<Days>(30);
  const [state, setState] = React.useState<{ key: string; report?: Report; error?: string } | null>(null);
  const [mixOnly, setMixOnly] = React.useState(false);
  const [reload, setReload] = React.useState(0);
  const cache = React.useRef(new Map<string, { total: number; answers: Answer[] }>());
  const tableRef = React.useRef<HTMLElement | null>(null);
  const key = `${brandId}|${days}`;

  // A new client starts clean: no filter, no cached answers of the last one.
  React.useEffect(() => { setMixOnly(false); cache.current.clear(); }, [brandId]);

  React.useEffect(() => {
    if (!brandId) return;
    const ac = new AbortController();
    getJson(`/api/brands/${encodeURIComponent(brandId)}/sources?days=${days}`, { signal: ac.signal })
      .then(({ status, body }) => {
        if (ac.signal.aborted) return;
        if (status !== 200 || !body || body.brandId !== brandId) {
          setState({ key, error: String(body?.error || 'We could not load the sources.') });
          return;
        }
        setState({ key, report: body as unknown as Report });
      })
      .catch(() => { if (!ac.signal.aborted) setState({ key, error: 'We could not load the sources.' }); });
    const refresh = () => { cache.current.clear(); setReload(n => n + 1); };
    window.addEventListener('livesov:run-complete', refresh);
    return () => { ac.abort(); window.removeEventListener('livesov:run-complete', refresh); };
  }, [brandId, days, key, reload]);

  const current = state && state.key === key ? state : null;
  const report = current?.report;
  const seeAnswers = () => {
    setMixOnly(true);
    requestAnimationFrame(() => {
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      tableRef.current?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
      tableRef.current?.focus({ preventScroll: true });
    });
  };

  const head = (
    <header className="v3-src-top">
      <div className="v3-src-title">
        <h1 className="v3-large-title">Sources AI cites</h1>
        {brandName && <ClientChip name={brandName} />}
        <p className="v3-src-lede">The websites AI quotes when it answers this client&apos;s prompts.</p>
      </div>
      <div className="v3-src-range">
        <div className="v3-seg" role="group" aria-label="Time range">
          {RANGES.map(d => (
            <button key={d} type="button" className={days === d ? 'on' : ''} aria-pressed={days === d} onClick={() => setDays(d)}>{d} days</button>
          ))}
        </div>
        {report && <span className="v3-src-range-t" data-testid="range">{rangeLine(report)}</span>}
      </div>
    </header>
  );

  if (!brandId || !current) {
    return (
      <div className="v3-page v3-src" aria-busy="true">
        {head}
        <div className="v3-skel" style={{ height: 96 }} />
        <div className="v3-skel" style={{ height: 420 }} />
      </div>
    );
  }
  if (!report) {
    return (
      <div className="v3-page v3-src">
        {head}
        <div className="v3-card v3-empty-card">
          <p>{current.error}</p>
          <button type="button" className="v3-btn v3-btn-secondary" onClick={() => setReload(n => n + 1)}>Try again</button>
        </div>
      </div>
    );
  }
  if (report.totalCites === 0) {
    return (
      <div className="v3-page v3-src">
        {head}
        <div className="v3-card v3-empty-card" data-testid="no-sources">
          <p>No answer cited a website in the last {report.days} days.</p>
          <p className="v3-dim">Only engines that search the web cite sources: Perplexity, Gemini with Google Search grounding, and ChatGPT on a web search model. Try a longer range, or check the engines in <Link href="/dashboard/settings/client" className="v3-link">Settings, Client details</Link>.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="v3-page v3-src" data-brand={report.brandId}>
      {head}
      <Wins report={report} />
      {(report.directories.length > 0 || report.mixups.length > 0) && (
        <div className="v3-src-pair">
          {report.directories.length > 0 && <TopPlaces report={report} onAdded={() => setReload(n => n + 1)} />}
          {report.mixups.length > 0 && <MixupCallout key={report.brandId} report={report} onSee={seeAnswers} />}
        </div>
      )}
      <AllSources key={key} report={report} mixOnly={mixOnly} setMixOnly={setMixOnly} cache={cache} tableRef={tableRef} />
    </div>
  );
}
