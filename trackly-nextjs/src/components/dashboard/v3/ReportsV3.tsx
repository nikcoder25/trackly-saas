'use client';
// v3 Reports (/dashboard/reports). One client at a time: the one picked in
// the sidebar switcher (the only client switcher). Every number, report,
// schedule and action below reads or changes that client only, and a
// client change drops every open panel, menu, draft and pending request.
//
// Order: the hero with a real preview and the one primary "Download
// report"; what goes in the report; send it automatically; past reports.

import { initials } from '@/lib/initials';
import { clipQuote } from '@/lib/quote';
import * as React from 'react';
import Link from 'next/link';
import { useBrands } from '@/contexts/BrandContext';
import { useClientAccess } from '@/contexts/AuthContext';
import { useToast } from '@/components/dashboard/Toast';
import { defaultRefresh } from '@/app/(dashboard)/dashboard/recommendations/load-recs';
import {
  ALL_SECTIONS, MAX_RECIPIENTS, REPORT_SECTIONS, direction, frequencyLine, lastReportNudge, parseRecipients,
  shortDate, storedSections, type Comparison, type Frequency, type SectionKey,
} from '@/lib/client-report';
import { changeText, heroHeading, HERO_NEUTRAL, shownPeriods, type Progress, type ProgressPeriod } from '@/lib/progress-report';
import { V3Icon } from './icons';
// Styles: reports-v3.css, loaded by ShellV3 (see the note there).

/* ─────────────────────────── data ─────────────────────────── */

type Days = 7 | 30 | 90;
const RANGES: Days[] = [7, 30, 90];

interface PastReport { id: string; kind: 'standard' | 'custom'; title: string; createdAt: string; storedSov: number | null }
interface PromptRate { prompt: string; answered: number; named: number; rate: number | null }
interface Quote { id: string; engine: string; prompt: string; quote: string; at: string | null }
interface PageData {
  brandId: string; brandName: string; days: Days; canEdit: boolean;
  comparison: Comparison;
  history: PastReport[];
  schedule: { frequency: Frequency; recipients: string[]; sections: string[] | null; lastRunAt: string | null };
  prompts: PromptRate[];
  quotes: Quote[];
  fixesDone: { action: string; at: string }[];
  siteHealth?: { score: number; checkedAt: string } | null;
  branding: { agencyName: string; logoSrc: string };
  progress: Progress;
  positive?: string | null;
  lastChange?: number | null;
}

async function call(url: string, init?: RequestInit): Promise<Response> {
  const opts: RequestInit = { credentials: 'include', cache: 'no-store', ...init };
  let res = await fetch(url, opts);
  if (res.status === 401 && (await defaultRefresh())) res = await fetch(url, opts);
  return res;
}

async function getJson(url: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const res = await call(url, init);
  let body: Record<string, unknown> | null = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body };
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fileName(res: Response, fallback: string): string {
  const m = (res.headers.get('Content-Disposition') || '').match(/filename="?([^"]+)"?/);
  return m ? m[1] : fallback;
}

/** Which toggles have real data for this client right now. */
function sectionState(d: PageData): Record<SectionKey, { ok: boolean; why?: string }> {
  return {
    score: { ok: true },
    progress: { ok: true },
    engines: { ok: true },
    prompts: { ok: true },
    quotes: d.quotes.length ? { ok: true } : { ok: false, why: 'None saved yet. Add them from Proof.' },
    rivals: { ok: true },
    fixes: d.fixesDone.length ? { ok: true } : { ok: false, why: `None marked done in the last ${d.days} days.` },
    site: d.siteHealth ? { ok: true, why: `Site audit of ${shortDate(d.siteHealth.checkedAt)}: ${d.siteHealth.score} of 100, with the top fixes.` } : { ok: false, why: 'No site audit yet. It runs from Audits.' },
  };
}

/* ─────────────────────────── small parts ─────────────────────────── */

function ClientChip({ name }: { name: string }) {
  return (
    <span className="v3-src-client" data-testid="client-chip">
      <span className="v3-src-client-i" aria-hidden="true">{initials(name)}</span>
      {name}
    </span>
  );
}

function Arrow({ dir }: { dir: 'up' | 'down' }) {
  return (
    <span className={`v3-rep-arrow ${dir}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round">
        <path d={dir === 'up' ? 'M12 19V5M6 11l6-6 6 6' : 'M12 5v14M6 13l6 6 6-6'} />
      </svg>
    </span>
  );
}

function HeroLine({ c }: { c: Comparison }) {
  const dir = direction(c);
  if (!c.now) return <p className="v3-rep-line" data-testid="hero-line">No scan yet. Run the first scan to fill the report.</p>;
  const nowDay = shortDate(c.now.at);
  if (c.now.sov == null) return <p className="v3-rep-line" data-testid="hero-line">No answers came back in the {nowDay} scan.</p>;
  return (
    <p className="v3-rep-line" data-testid="hero-line">
      {(dir === 'up' || dir === 'down') && <Arrow dir={dir} />}
      {c.then && c.then.sov != null
        ? <span>Named in <strong>{c.then.sov}%</strong> of answers on {shortDate(c.then.at)}, <strong>{c.now.sov}%</strong> on {nowDay}</span>
        : <span>Named in <strong>{c.now.sov}%</strong> of answers on {nowDay}</span>}
    </p>
  );
}

function AgencyMark({ b }: { b: PageData['branding'] }) {
  if (b.logoSrc) return <img className="v3-rep-plogo" src={b.logoSrc} alt={b.agencyName || 'Agency logo'} />;
  return <span className="v3-rep-pk">{b.agencyName || 'AI visibility report'}</span>;
}

/** The PDF cover in small: the same name, score, comparison and dates. */
function Preview({ d, sections }: { d: PageData; sections: SectionKey[] }) {
  const c = d.comparison;
  const now = c.now?.sov ?? null;
  const then = c.then?.sov ?? null;
  const label = now == null
    ? `Report preview: ${d.brandName}, no score yet`
    : `Report preview: ${d.brandName}, named in ${now}% of answers${then != null && c.then ? `, ${then}% on ${shortDate(c.then.at)}` : ''}`;
  const showScore = sections.includes('score') && now != null;
  return (
    <div className="v3-rep-preview" role="img" aria-label={label} data-testid="preview">
      <span className="v3-rep-ptag">PREVIEW</span>
      <AgencyMark b={d.branding} />
      {(d.branding.logoSrc || d.branding.agencyName) && <span className="v3-rep-pk">AI visibility report</span>}
      <span className="v3-rep-pname">{d.brandName}</span>
      <div className="v3-rep-prule" />
      {showScore ? (
        <>
          <span className="v3-rep-pscore"><span className="v3-num">{now}%</span><span>named in answers</span></span>
          <div className="v3-rep-bars">
            {then != null && c.then && (
              <div className="v3-rep-bar"><span className="v3-num">{then}%</span><i className="old" style={{ height: `${Math.max(4, then * 0.68)}px` }} /></div>
            )}
            <div className="v3-rep-bar"><span className="v3-num">{now}%</span><i style={{ height: `${Math.max(4, now * 0.68)}px` }} /></div>
          </div>
          <div className="v3-rep-barx">
            {then != null && c.then && <span>{shortDate(c.then.at)}</span>}
            <span>{shortDate(c.now!.at)}</span>
          </div>
        </>
      ) : (
        <span className="v3-rep-pnone">{now == null ? 'No score yet' : 'Score left out'}</span>
      )}
      {sections.includes('site') && d.siteHealth && <span className="v3-rep-pk" data-testid="preview-site">Site health {d.siteHealth.score} of 100</span>}
      <span className="v3-rep-pcount" data-testid="preview-count">{sections.length} of {REPORT_SECTIONS.length} sections</span>
    </div>
  );
}

function Switch({ label, on, disabled, why, onChange }: { label: string; on: boolean; disabled?: boolean; why?: string; onChange: (v: boolean) => void }) {
  const id = React.useId();
  return (
    <div className={'v3-rep-tg' + (disabled ? ' off' : '')}>
      <span className="v3-rep-tg-t">
        <span id={id}>{label}</span>
        {why && <span className="v3-rep-tg-why">{why}</span>}
      </span>
      <button type="button" role="switch" className={'v3-rep-sw' + (on ? ' on' : '')} aria-checked={on} aria-labelledby={id}
        disabled={disabled} data-section={label} onClick={() => onChange(!on)} />
    </div>
  );
}

/* ─────────────────────────── progress since you started ─────────────────────────── */

function Change({ p }: { p: ProgressPeriod }) {
  if (p.kind === 'baseline') return <span className="v3-dim">Baseline</span>;
  if (p.change == null) return <span className="v3-dim">{p.sov == null ? 'No scans' : 'No baseline'}</span>;
  return <span className={'v3-rep-chg ' + (p.change > 0 ? 'up' : p.change < 0 ? 'down' : 'same')}>{changeText(p.change)}</span>;
}

/** The quiet control that moves the baseline date of this one client. */
function StartDate({ d, onSaved }: { d: PageData; onSaved: () => void }) {
  const { toast } = useToast();
  const p = d.progress;
  const [open, setOpen] = React.useState(false);
  const [value, setValue] = React.useState(p.startDate || '');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const id = React.useId();
  const today = new Date().toISOString().slice(0, 10);
  const save = async (start: string | null) => {
    setErr('');
    if (start !== null && !/^\d{4}-\d{2}-\d{2}$/.test(start)) { setErr('Pick a date first.'); return; }
    setBusy(true);
    try {
      const { status, body } = await getJson(`/api/brands/${encodeURIComponent(d.brandId)}/report/progress`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ start }),
      });
      if (status !== 200 || !body || body.brandId !== d.brandId) { setErr(String(body?.error || 'We could not save the start date.')); return; }
      toast(start ? `Start date saved for ${d.brandName}.` : `Counting from the first scan for ${d.brandName}.`);
      setOpen(false);
      onSaved();
    } catch {
      setErr('We could not save the start date.');
    } finally {
      setBusy(false);
    }
  };
  const from = p.start != null ? shortDate(new Date(p.start), { timeZone: 'UTC' }) : '';
  return (
    <div className="v3-rep-start" data-testid="progress-start">
      <p className="v3-rep-start-l">
        {from
          ? <span>Counted from {from}{p.startSource === 'custom' ? ', the start date you set' : ', the first stored scan'}.</span>
          : <span>Counted from the first scan.</span>}
        {d.canEdit && !open && <button type="button" className="v3-link-btn" onClick={() => { setValue(p.startDate || ''); setErr(''); setOpen(true); }}>Change start date</button>}
      </p>
      {open && (
        <div className="v3-rep-start-f">
          <label htmlFor={id}>Start date</label>
          <input id={id} type="date" className="v3-input v3-rep-date" value={value} max={today} onChange={e => setValue(e.target.value)} />
          <button type="button" className="v3-btn v3-btn-secondary" disabled={busy || !value} onClick={() => save(value)}>{busy ? 'Saving…' : 'Save start date'}</button>
          {p.startSource === 'custom' && <button type="button" className="v3-link-btn" disabled={busy} onClick={() => save(null)}>Use the first scan</button>}
          <button type="button" className="v3-link-btn" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          {err && <p className="v3-rep-err" role="alert">{err}</p>}
          <p className="v3-rep-start-n">The baseline is the first 7 days from this date. No scan is changed.</p>
        </div>
      )}
    </div>
  );
}

/** Baseline against Month 1, 2, 3: real scans of this client only. */
function ProgressCard({ d, onSaved }: { d: PageData; onSaved: () => void }) {
  const p = d.progress;
  const [all, setAll] = React.useState(false);
  const [details, setDetails] = React.useState(false);
  const { shown, hidden } = shownPeriods(p.periods, all);
  const ready = p.state === 'ready';
  const hasDetails = shown.some(x => x.engines.length || x.promptsWon || x.rivalShare != null);
  return (
    <section className="v3-card v3-rep-prog v3-rise" aria-labelledby="v3-rep-prog-t" data-testid="progress" data-state={p.state}>
      <h2 id="v3-rep-prog-t" className="v3-card-title">Progress since you started</h2>
      <p className={'v3-rep-prog-line' + (ready ? '' : ' calm')} data-testid="progress-line">
        {ready && (p.direction === 'up' || p.direction === 'down') && <Arrow dir={p.direction} />}
        <span>{p.headline}</span>
      </p>
      {p.detail && <p className="v3-rep-prog-sub">{p.detail}</p>}
      {ready && p.likeForLike && <p className="v3-rep-prog-sub" data-testid="progress-like">{p.likeForLike}</p>}
      {ready && (
        <>
          <div className="v3-rep-pbars" role="img" aria-label={shown.map(x => `${x.label}: ${x.sov == null ? 'no scans' : `${x.sov}%`}`).join(', ')} data-testid="progress-bars">
            {shown.map(x => (
              <div key={x.key} className={'v3-rep-pbar' + (x.kind === 'baseline' ? ' base' : p.latest && x.key === p.latest.key ? ' now' : '')}>
                <span className="v3-rep-pbar-n">{x.label}</span>
                <span className="v3-rep-pbar-t">{x.sov != null && <i style={{ width: `${Math.max(1, Math.min(100, x.sov))}%` }} />}</span>
                <span className="v3-rep-pbar-v">{x.sov == null ? <span className="v3-dim">No scans</span> : <span className="v3-num">{x.sov}%</span>}</span>
              </div>
            ))}
          </div>
          <table className="v3-table v3-rep-ptable" data-testid="progress-table">
            <thead>
              <tr><th scope="col">Period</th><th scope="col" className="c-d">Dates</th><th scope="col" className="r">Named in answers</th><th scope="col" className="r">Change vs baseline</th><th scope="col" className="r">Scans</th></tr>
            </thead>
            <tbody>
              {shown.map(x => (
                <tr key={x.key}>
                  <th scope="row">{x.label}<span className="v3-rep-pt-d">{x.dates}</span></th>
                  <td className="c-d">{x.dates}</td>
                  <td className="r v3-num">{x.sov == null ? <span className="v3-dim">No scans</span> : `${x.sov}%`}</td>
                  <td className="r"><Change p={x} /></td>
                  <td className="r v3-num">{x.scans}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="v3-rep-prog-more">
            {(hidden > 0 || (all && p.periods.length > 12)) && (
              <button type="button" className="v3-link-btn" aria-expanded={all} onClick={() => setAll(v => !v)}>{all ? 'Show the latest 12' : `Show all (${hidden} more)`}</button>
            )}
            {hasDetails && <button type="button" className="v3-link-btn" aria-expanded={details} onClick={() => setDetails(v => !v)}>{details ? 'Hide engines, prompts and rivals' : 'Show engines, prompts and rivals'}</button>}
          </div>
          {details && (
            <ul className="v3-rep-pdet" data-testid="progress-details">
              {shown.filter(x => x.sov != null).map(x => (
                <li key={x.key}>
                  <strong>{x.label}</strong>
                  <span>
                    {[
                      ...x.engines.map(e => `${e.engine} ${e.sov}%`),
                      x.promptsWon ? `Prompts won: ${x.promptsWon.won} of ${x.promptsWon.of}` : '',
                      x.rivalShare != null ? `Rivals' share of mentions: ${x.rivalShare}%` : '',
                    ].filter(Boolean).join(' · ') || 'No engine detail stored for these scans.'}
                  </span>
                </li>
              ))}
              <li className="v3-rep-pdet-n"><span>A prompt is won when the client is named in at least 30% of its answers.</span></li>
            </ul>
          )}
        </>
      )}
      <StartDate key={`${d.brandId}|${p.startDate}|${p.startSource}`} d={d} onSaved={onSaved} />
    </section>
  );
}

/* ─────────────────────────── schedule ─────────────────────────── */

function Schedule({ d, sections, onSaved }: { d: PageData; sections: SectionKey[]; onSaved: () => void }) {
  const { toast } = useToast();
  const saved = d.schedule;
  const [freq, setFreq] = React.useState<Frequency>(saved.frequency);
  const [to, setTo] = React.useState(saved.recipients.join(', '));
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const parsed = parseRecipients(to);
  const dirty = freq !== saved.frequency || parsed.ok.join(',') !== saved.recipients.join(',')
    || (freq !== 'off' && (saved.sections == null || storedSections(saved.sections).join(',') !== sections.join(',')));
  const save = async () => {
    setErr('');
    if (parsed.bad.length) { setErr(`Not an email address: ${parsed.bad.join(', ')}`); return; }
    if (parsed.ok.length > MAX_RECIPIENTS) { setErr(`Up to ${MAX_RECIPIENTS} email addresses.`); return; }
    setBusy(true);
    try {
      const { status, body } = await getJson(`/api/brands/${encodeURIComponent(d.brandId)}/report/schedule`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ frequency: freq, recipients: parsed.ok, sections }),
      });
      if (status !== 200 || !body || body.brandId !== d.brandId) { setErr(String(body?.error || 'We could not save the schedule.')); return; }
      toast(freq === 'off' ? 'Automatic reports are off.' : `Saved. ${freq === 'weekly' ? 'Weekly' : 'Monthly'} reports for ${d.brandName}.`);
      onSaved();
    } catch {
      setErr('We could not save the schedule.');
    } finally {
      setBusy(false);
    }
  };
  const chip = saved.frequency === 'off' ? 'Off' : saved.frequency === 'weekly' ? 'Weekly' : 'Monthly';
  return (
    <section data-owner-only="" className="v3-card v3-rep-auto v3-rise" aria-labelledby="v3-rep-auto-t" data-testid="schedule">
      <div className="v3-rep-auto-h">
        <h2 id="v3-rep-auto-t" className="v3-card-title">Send it automatically</h2>
        <span className={'v3-rep-chip' + (saved.frequency !== 'off' ? ' on' : '')} data-testid="schedule-chip">{chip}</span>
      </div>
      <p className="v3-rep-auto-p">{frequencyLine(freq)}</p>
      <div className="v3-rep-pills" role="group" aria-label="How often">
        {(['off', 'weekly', 'monthly'] as Frequency[]).map(f => (
          <button key={f} type="button" className={'v3-rep-pill' + (freq === f ? ' on' : '')} aria-pressed={freq === f} disabled={!d.canEdit} onClick={() => setFreq(f)}>
            {f === 'off' ? 'Off' : f === 'weekly' ? 'Weekly' : 'Monthly'}
          </button>
        ))}
      </div>
      <label className="v3-rep-field">
        <span>Send to</span>
        <input type="text" inputMode="email" autoComplete="off" placeholder="client@example.com" value={to} disabled={!d.canEdit}
          onChange={e => setTo(e.target.value)} aria-describedby="v3-rep-to-h" />
      </label>
      <p id="v3-rep-to-h" className="v3-rep-hint">
        {freq !== 'off' && parsed.ok.length === 0 ? 'No address: the report is only saved to Past reports.' : `Up to ${MAX_RECIPIENTS} addresses, separated by commas.`}
      </p>
      {err && <p className="v3-rep-err" role="alert">{err}</p>}
      <div className="v3-rep-auto-f">
        <button type="button" className="v3-btn v3-btn-secondary" onClick={save} disabled={!d.canEdit || busy || !dirty}>
          {busy ? 'Saving…' : 'Save schedule'}
        </button>
        {!d.canEdit && <span className="v3-dim">Viewers cannot change the schedule.</span>}
      </div>
    </section>
  );
}

/* ─────────────────────────── past reports ─────────────────────────── */

function RowMenu({ r, canEdit, onDownload, onDelete }: { r: PastReport; canEdit: boolean; onDownload: () => void; onDelete: () => Promise<void> }) {
  const [open, setOpen] = React.useState<'menu' | 'confirm' | null>(null);
  const [busy, setBusy] = React.useState(false);
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    box.current?.querySelector<HTMLElement>('[data-first]')?.focus();
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [open]);
  const day = shortDate(r.createdAt);
  return (
    <div className="v3-rep-more" ref={box}>
      <button type="button" className={'v3-icon-btn' + (open ? ' on' : '')} aria-label={`More for the ${day} report`} aria-haspopup="menu" aria-expanded={!!open}
        onClick={() => setOpen(open ? null : 'menu')}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>
      </button>
      {open === 'menu' && (
        <div className="v3-menu v3-rep-pop" role="menu" aria-label={`The ${day} report`}>
          <button type="button" role="menuitem" className="v3-menu-item" data-first onClick={() => { setOpen(null); onDownload(); }}>Download</button>
          {canEdit && <button type="button" role="menuitem" className="v3-menu-item v3-rep-danger" onClick={() => setOpen('confirm')}>Delete</button>}
        </div>
      )}
      {open === 'confirm' && (
        <div className="v3-rep-pop v3-rep-confirm" role="dialog" aria-label="Delete report" data-testid="confirm-delete">
          <span>Delete the <strong>{day}</strong> report?</span>
          <div>
            <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" data-first onClick={() => setOpen(null)} disabled={busy}>Cancel</button>
            <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm v3-rep-danger" disabled={busy}
              onClick={async () => { setBusy(true); try { await onDelete(); } finally { setBusy(false); setOpen(null); } }}>
              {busy ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function PastReports({ d, onChanged, brandIdRef }: { d: PageData; onChanged: () => void; brandIdRef: React.MutableRefObject<string> }) {
  const { toast } = useToast();
  const [now] = React.useState(() => new Date());
  const nudge = lastReportNudge(d.history, now);
  const download = async (r: PastReport) => {
    try {
      const res = await call(`/api/brands/${encodeURIComponent(d.brandId)}/report/history/${encodeURIComponent(r.id)}`);
      if (brandIdRef.current !== d.brandId) return;
      if (!res.ok) { toast('That report is no longer available.', 'error'); onChanged(); return; }
      saveBlob(await res.blob(), fileName(res, 'report.pdf'));
    } catch { toast('We could not download that report.', 'error'); }
  };
  const del = async (r: PastReport) => {
    const res = await call(`/api/brands/${encodeURIComponent(d.brandId)}/report/history?id=${encodeURIComponent(r.id)}`, { method: 'DELETE' });
    if (brandIdRef.current !== d.brandId) return;
    if (!res.ok) { toast('We could not delete that report.', 'error'); return; }
    toast(`Deleted the ${shortDate(r.createdAt)} report.`);
    onChanged();
  };
  return (
    <section className="v3-card v3-rep-past v3-rise" aria-labelledby="v3-rep-past-t" data-testid="past">
      <div className="v3-rep-past-h">
        <h2 id="v3-rep-past-t" className="v3-card-title">Past reports</h2>
        {nudge && <span className="v3-rep-nudge" data-testid="nudge">{nudge}</span>}
      </div>
      {d.history.length === 0 ? (
        <p className="v3-empty v3-rep-none">No reports for {d.brandName} yet. Download one above and it shows here.</p>
      ) : (
        <table className="v3-rep-table">
          <thead>
            <tr><th scope="col">Report</th><th scope="col">Date</th><th scope="col">Named in answers</th><th scope="col"><span className="v3-sr">Download</span></th><th scope="col"><span className="v3-sr">More</span></th></tr>
          </thead>
          <tbody>
            {d.history.map(r => (
              <tr key={r.id} data-id={r.id}>
                <th scope="row" className="c-t">{r.title}</th>
                <td className="c-d v3-num">{shortDate(r.createdAt)}</td>
                <td className="c-s v3-num">{r.storedSov != null ? `${r.storedSov}%` : <span className="v3-rep-dash" role="img" aria-label="No score saved" />}</td>
                <td className="c-l"><button type="button" className="v3-link-btn" onClick={() => download(r)}>Download<span className="v3-sr"> the {shortDate(r.createdAt)} report</span></button></td>
                <td className="c-m"><RowMenu r={r} canEdit={d.canEdit} onDownload={() => download(r)} onDelete={() => del(r)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/* ─────────────────────────── custom report panel ─────────────────────────── */

function CustomPanel({ d0, sections, onClose, onDone, brandIdRef }: {
  d0: PageData; sections: SectionKey[]; onClose: () => void; onDone: () => void; brandIdRef: React.MutableRefObject<string>;
}) {
  const { toast } = useToast();
  const [days, setDays] = React.useState<Days>(d0.days);
  const [data, setData] = React.useState<{ days: Days; prompts: PromptRate[] }>({ days: d0.days, prompts: d0.prompts });
  const [prompts, setPrompts] = React.useState<Set<string>>(() => new Set(d0.prompts.map(p => p.prompt)));
  const [quotes, setQuotes] = React.useState<Set<string>>(() => new Set());
  const [busy, setBusy] = React.useState(false);
  const ref = React.useRef<HTMLElement>(null);

  // Live numbers for the picked range: the same win rate as Prompts & answers.
  React.useEffect(() => {
    if (days === data.days) return;
    const ac = new AbortController();
    getJson(`/api/brands/${encodeURIComponent(d0.brandId)}/report/page?days=${days}`, { signal: ac.signal })
      .then(({ status, body }) => {
        if (ac.signal.aborted || status !== 200 || !body || body.brandId !== d0.brandId) return;
        setData({ days, prompts: (body.prompts as PromptRate[]) || [] });
      })
      .catch(() => { /* keep the last numbers */ });
    return () => ac.abort();
  }, [days, data.days, d0.brandId]);

  React.useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled)')];
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); prev?.focus?.(); };
  }, [onClose]);

  const toggle = (set: Set<string>, v: string, fn: (s: Set<string>) => void) => {
    const n = new Set(set);
    if (n.has(v)) n.delete(v); else n.add(v);
    fn(n);
  };
  const nothing = prompts.size === 0 && quotes.size === 0;
  const download = async () => {
    setBusy(true);
    try {
      const res = await call(`/api/brands/${encodeURIComponent(d0.brandId)}/report/pdf`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sections: sections.filter(s => (s !== 'prompts' || prompts.size > 0) && (s !== 'quotes' || quotes.size > 0))
            .concat(prompts.size > 0 && !sections.includes('prompts') ? ['prompts'] : [])
            .concat(quotes.size > 0 && !sections.includes('quotes') ? ['quotes'] : []),
          prompts: [...prompts], quotes: [...quotes], days,
        }),
      });
      if (brandIdRef.current !== d0.brandId) return;
      if (!res.ok) {
        const j = await res.json().catch(() => ({} as Record<string, unknown>));
        toast(String((j as Record<string, unknown>).error || 'We could not make the report.'), 'error');
        return;
      }
      saveBlob(await res.blob(), fileName(res, 'custom-report.pdf'));
      toast('Custom report downloaded.');
      onDone();
    } catch {
      toast('We could not make the report.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="v3-rep-panel-back" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }} data-testid="panel">
      <aside ref={ref} className="v3-rep-panel" role="dialog" aria-modal="true" aria-labelledby="v3-rep-panel-t">
        <div className="v3-rep-panel-h">
          <h2 id="v3-rep-panel-t">Build a custom report</h2>
          <button type="button" className="v3-icon-btn" aria-label="Close" onClick={onClose}><V3Icon name="close" size={18} /></button>
        </div>
        <div className="v3-rep-panel-b">
          <section aria-labelledby="v3-rep-pp-t">
            <div className="v3-rep-panel-sh">
              <h3 id="v3-rep-pp-t">Pick prompts</h3>
              <span data-testid="rate-label">Win rate, {data.days} days</span>
            </div>
            {data.prompts.length === 0 ? (
              <p className="v3-dim v3-rep-panel-empty">No tracked prompts for this client yet.</p>
            ) : data.prompts.map(p => (
              <label key={p.prompt} className="v3-rep-pick" data-testid="pick-prompt">
                <input type="checkbox" checked={prompts.has(p.prompt)} onChange={() => toggle(prompts, p.prompt, setPrompts)} />
                <span className="v3-rep-pick-t">{p.prompt}</span>
                <span className="v3-num v3-rep-pick-v">{p.rate != null ? `${p.rate}%` : <span className="v3-rep-dash" role="img" aria-label="No answers in this range" />}</span>
              </label>
            ))}
          </section>
          <section aria-labelledby="v3-rep-pq-t">
            <div className="v3-rep-panel-sh"><h3 id="v3-rep-pq-t">Pick proof quotes</h3></div>
            {d0.quotes.length === 0 ? (
              <p className="v3-dim v3-rep-panel-empty" data-testid="no-quotes">
                No quotes saved for {d0.brandName} yet. Use Add to report on <Link className="v3-link" href={`/dashboard/proof?brand=${encodeURIComponent(d0.brandId)}`}>Proof</Link>.
              </p>
            ) : d0.quotes.map(q => (
              <label key={q.id} className="v3-rep-pick" data-testid="pick-quote">
                <input type="checkbox" checked={quotes.has(q.id)} onChange={() => toggle(quotes, q.id, setQuotes)} />
                <span className="v3-rep-pick-t">
                  <span className="v3-rep-q">“{clipQuote(q.quote, 180)}”</span>
                  <span className="v3-dim">{[q.engine, q.at ? shortDate(q.at) : ''].filter(Boolean).join(', ')}</span>
                </span>
              </label>
            ))}
          </section>
          <section aria-labelledby="v3-rep-pr-t" className="v3-rep-panel-range">
            <h3 id="v3-rep-pr-t">Date range</h3>
            <div className="v3-seg" role="group" aria-label="Date range">
              {RANGES.map(n => (
                <button key={n} type="button" className={days === n ? 'on' : ''} aria-pressed={days === n} onClick={() => setDays(n)}>{n} days</button>
              ))}
            </div>
          </section>
        </div>
        <div className="v3-rep-panel-f">
          <button type="button" className="v3-btn v3-btn-primary v3-btn-block" onClick={download} disabled={busy || nothing}>
            <V3Icon name="download" size={18} />{busy ? 'Making the PDF…' : 'Download custom report'}
          </button>
        </div>
      </aside>
    </div>
  );
}

/* ─────────────────────────── page ─────────────────────────── */

export default function ReportsV3() {
  const { selectedBrand } = useBrands();
  // A client login reads its own report: the copy speaks to them, not to an agency.
  const clientLogin = !!useClientAccess();
  const { toast } = useToast();
  const brandId = selectedBrand?.id || '';
  const brandName = String(selectedBrand?.name || '');
  const [state, setState] = React.useState<{ key: string; data?: PageData; error?: string } | null>(null);
  const [reload, setReload] = React.useState(0);
  const [sections, setSections] = React.useState<SectionKey[]>(ALL_SECTIONS);
  const [panel, setPanel] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const brandIdRef = React.useRef(brandId);
  brandIdRef.current = brandId;

  // A new client starts clean.
  React.useEffect(() => { setPanel(false); setBusy(false); setSections(ALL_SECTIONS); }, [brandId]);

  React.useEffect(() => {
    if (!brandId) return;
    const ac = new AbortController();
    getJson(`/api/brands/${encodeURIComponent(brandId)}/report/page?days=30`, { signal: ac.signal })
      .then(({ status, body }) => {
        if (ac.signal.aborted) return;
        if (status !== 200 || !body || body.brandId !== brandId) { setState({ key: brandId, error: String(body?.error || 'We could not load reports.') }); return; }
        setState({ key: brandId, data: body as unknown as PageData });
      })
      .catch(() => { if (!ac.signal.aborted) setState({ key: brandId, error: 'We could not load reports.' }); });
    const refresh = () => setReload(n => n + 1);
    window.addEventListener('livesov:run-complete', refresh);
    return () => { ac.abort(); window.removeEventListener('livesov:run-complete', refresh); };
  }, [brandId, reload]);

  const current = state && state.key === brandId ? state : null;
  const d = current?.data;

  // Toggles start from the saved schedule's sections (when saved from here).
  const initFor = React.useRef('');
  React.useEffect(() => {
    if (!d || initFor.current === d.brandId) return;
    initFor.current = d.brandId;
    if (d.schedule.sections) setSections(storedSections(d.schedule.sections));
  }, [d]);

  const avail = d ? sectionState(d) : null;
  const active = avail ? sections.filter(s => avail[s].ok) : sections;

  const downloadReport = async () => {
    if (!d) return;
    setBusy(true);
    const id = d.brandId;
    try {
      const res = await call(`/api/brands/${encodeURIComponent(id)}/report/pdf?sections=${encodeURIComponent(active.join(','))}`);
      if (brandIdRef.current !== id) return;
      if (!res.ok) {
        const j = await res.json().catch(() => ({} as Record<string, unknown>));
        toast(String((j as Record<string, unknown>).error || 'We could not make the report.'), 'error');
        return;
      }
      saveBlob(await res.blob(), fileName(res, 'report.pdf'));
      toast('Report downloaded.');
      setReload(n => n + 1);
    } catch {
      toast('We could not make the report.', 'error');
    } finally {
      if (brandIdRef.current === id) setBusy(false);
    }
  };

  const head = (
    <header className="v3-rep-top">
      <h1 className="v3-large-title">Reports</h1>
      {brandName && <ClientChip name={brandName} />}
      <p className="v3-rep-lede">{clientLogin ? 'A PDF you can read in one minute.' : 'A PDF your client can read in one minute.'}</p>
    </header>
  );

  if (!brandId || !current) {
    return (
      <div className="v3-page v3-rep" aria-busy="true">
        {head}
        <div className="v3-skel" style={{ height: 240 }} />
        <div className="v3-skel" style={{ height: 300 }} />
      </div>
    );
  }
  if (!d || !avail) {
    return (
      <div className="v3-page v3-rep">
        {head}
        <div className="v3-card v3-empty-card">
          <p>{current.error}</p>
          <button type="button" className="v3-btn v3-btn-secondary" onClick={() => setReload(n => n + 1)}>Try again</button>
        </div>
      </div>
    );
  }

  const hero = heroHeading(d.progress, d.lastChange);

  return (
    <div className="v3-page v3-rep" data-brand={d.brandId}>
      <div className="v3-rep-body" inert={panel ? true : undefined}>
        {head}
        <section className="v3-card v3-rep-hero v3-rise" aria-labelledby="v3-rep-hero-t">
          <div className="v3-rep-hero-copy">
            <h2 id="v3-rep-hero-t" className="v3-rep-hero-h" data-testid="hero-title">{clientLogin ? 'Your AI visibility report' : hero}</h2>
            {(clientLogin || hero === HERO_NEUTRAL) && d.positive && <p className="v3-rep-line v3-rep-pos" data-testid="hero-positive">{d.positive}</p>}
            <HeroLine c={d.comparison} />
            <div className="v3-rep-cta">
              <button type="button" className="v3-btn v3-btn-primary v3-rep-main" onClick={downloadReport} disabled={busy || !d.comparison.now}>
                <V3Icon name="download" size={18} />{busy ? 'Making the PDF…' : 'Download report'}
              </button>
              {!d.comparison.now && <span className="v3-rep-cta-why" data-testid="download-why">Download turns on after the first scan. There is nothing to report yet.</span>}
              <span className="v3-rep-cta-sub">
                {clientLogin ? 'PDF, ready to download.' : d.branding.logoSrc ? 'PDF with your logo, ready to send.' : <>{d.branding.agencyName ? `PDF with ${d.branding.agencyName} on it, ready to send.` : 'PDF, ready to send.'} <Link className="v3-link" href={`/dashboard/rank-tracking/clients?brand=${encodeURIComponent(d.brandId)}`}>Add your logo</Link></>}
              </span>
            </div>
          </div>
          <div className="v3-rep-stage"><Preview d={d} sections={active} /></div>
        </section>

        <ProgressCard d={d} onSaved={() => setReload(n => n + 1)} />

        <div className="v3-rep-pair">
          <section className="v3-card v3-rep-what v3-rise" aria-labelledby="v3-rep-what-t" data-testid="sections">
            <div className="v3-rep-what-h">
              <h2 id="v3-rep-what-t" className="v3-card-title">What goes in the report</h2>
              <button type="button" className="v3-btn v3-btn-secondary" onClick={() => setPanel(true)}>Build a custom report</button>
            </div>
            {REPORT_SECTIONS.map(s => (
              <Switch key={s.key} label={s.label} on={avail[s.key].ok && sections.includes(s.key)} disabled={!avail[s.key].ok} why={avail[s.key].why}
                onChange={v => setSections(prev => (v ? ALL_SECTIONS.filter(k => k === s.key || prev.includes(k)) : prev.filter(k => k !== s.key)))} />
            ))}
          </section>
          <Schedule key={`${d.brandId}|${d.schedule.frequency}|${d.schedule.recipients.join(',')}`} d={d} sections={active} onSaved={() => setReload(n => n + 1)} />
        </div>

        <PastReports d={d} onChanged={() => setReload(n => n + 1)} brandIdRef={brandIdRef} />

        <p className="v3-rep-rank" data-owner-only="">
          Looking for Google rank reports?
          <Link className="v3-link" href={`/dashboard/rank-tracking/reports?brand=${encodeURIComponent(d.brandId)}`}>Open Rank tracking reports</Link>
        </p>
      </div>
      {panel && (
        <CustomPanel d0={d} sections={active} onClose={() => setPanel(false)} onDone={() => { setPanel(false); setReload(n => n + 1); }} brandIdRef={brandIdRef} />
      )}
    </div>
  );
}
