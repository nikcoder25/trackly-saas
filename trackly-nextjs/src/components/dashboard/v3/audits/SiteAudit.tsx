'use client';
// v3 Audits > Site audit: a full SEO and AI check of one whole website.
//
// The website is the one picked in the top-left switcher: a client, or one
// of the owner's own websites. Every request carries that id and an answer
// for any other website is dropped, so one client never sees another's
// audit. Until the picked website's data lands the tab shows a skeleton.
//
// An audit runs in the background on the server. This page only reads its
// progress (it polls while one runs), so a reload or leaving the page
// changes nothing. Every number shown comes from the saved audit; a check
// that could not be measured says "Not measured".

import * as React from 'react';
import Link from 'next/link';
import { useBrands } from '@/contexts/BrandContext';
import { useClientAccess } from '@/contexts/AuthContext';
import { useToast } from '@/components/dashboard/Toast';
import { initials } from '@/lib/initials';
import { shortDate } from '@/lib/audits-model';
import { notMeasuredReason } from '@/lib/site-audit/reason';
import { PAGE_KIND_LABEL, type PageKind } from '@/lib/site-audit/classify';
import { Ring, Skeleton, LoadError, NoClient, pathOf } from './AuditsV3';
import './audits.css';

/* ─────────────────────────── types ─────────────────────────── */

type Status = 'queued' | 'running' | 'done' | 'partial' | 'failed';
type CheckStatus = 'pass' | 'warning' | 'error' | 'not_measured';
interface Check { id: string; group: string; label: string; weight: number; status: CheckStatus; summary: string; why: string; fix: string; pages: { url: string; note?: string }[] }
interface Summary {
  score: number | null;
  counts: { errors: number; warnings: number; passed: number; notMeasured: number };
  subScores: { id: string; label: string; score: number | null }[];
  groups: { id: string; title: string; question: string; score: number | null }[];
  checks: Check[]; fixFirst: string[]; pagesRead: number; pageCap: number;
  /** Version of the rules that gave these results. Missing on older audits. */
  rules?: number;
}
interface AuditRow {
  id: string; domain: string; status: Status; startedBy: string; phase: string; reason: string | null; cause?: string | null; score: number | null;
  pagesDone: number; pagesTotal: number; createdAt: string; startedAt: string | null; finishedAt: string | null;
}
interface PageItem { id: string; url: string; status: number; score: number | null; title: string | null; errors: number; warnings: number; kind?: PageKind | null }
interface Retry { tries: number; left: number; nextAt: string | null }
interface FullAudit extends AuditRow { summary: Summary | null; pages: PageItem[] }
interface Data {
  brandId: string | null; siteId: string | null;
  target: { name: string; domain: string; kind: 'client' | 'own'; hasWebsite: boolean };
  canRun: boolean; pageCap: number; recheckDays: number; speedMeasured: boolean; rules?: number;
  active: AuditRow | null; latest: FullAudit | null; previousScore: number | null; lastFailed: AuditRow | null;
  history: AuditRow[]; listings: { id: string; score: number; checkedAt: string } | null; inFixes: string[];
  line?: { auto: 'on' | 'off' | 'no_plan'; ahead: number | null; queued: boolean; retry?: Retry } | null;
  catalog?: { id: string; title: string; question: string; checks: { id: string; label: string; why: string }[] }[];
}

/**
 * A long page address, shortened in the middle so its end stays readable:
 * the end of the path is what tells two pages apart. The full address is in
 * the title (hover).
 */
export function midPath(path: string, max = 84): string {
  if (path.length <= max) return path;
  const tail = Math.ceil((max - 1) * 0.62);
  const head = max - 1 - tail;
  return `${path.slice(0, head)}…${path.slice(-tail)}`;
}

/** What happens next after a failed audit. Real state only. */
function retryText(r: Retry | undefined, canRun: boolean): string {
  if (!r || !r.tries) return '';
  if (r.nextAt) {
    const at = new Date(r.nextAt);
    const soon = at.getTime() - Date.now() < 2 * 60_000;
    const time = at.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return `It will be tried again by itself ${soon ? 'within a few minutes' : `around ${time}`} (${r.left === 1 ? 'the last automatic try' : `${r.left} automatic tries left`}).${canRun ? ' You can also run it with the button.' : ''}`;
  }
  return canRun ? 'It will not be tried again by itself before the monthly re-check. Fix the cause, then run it with the button.' : 'It will be tried again at the monthly re-check.';
}

/** Where the site stands in the line, in plain words. Real state only. */
function lineText(line: Data['line'], canRun: boolean): string {
  if (!line) return '';
  if (line.auto === 'off') return canRun ? 'Automatic audits are switched off on this server. Run it with the button.' : 'Automatic audits are switched off.';
  if (line.auto === 'no_plan') return canRun ? 'Automatic audits run on a paid plan or a live trial. You can still run one with the button.' : '';
  if (line.ahead == null) return '';
  if (line.ahead === 0) return 'It is next in line and starts within a few minutes.';
  return `${line.ahead === 1 ? '1 website is' : `${line.ahead.toLocaleString()} websites are`} ahead of it in the line. Audits run one at a time, so no site is loaded.`;
}

/** What an audit checks, before there are results: the 8 groups and their checks, with no scores. */
function Catalog({ groups }: { groups: NonNullable<Data['catalog']> }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const total = groups.reduce((n, g) => n + g.checks.length, 0);
  return (
    <section className="sa3-groups-wrap" aria-label="What the audit checks" data-testid="catalog">
      <div>
        <h2 className="v3-card-title">What the audit checks</h2>
        <p className="v3-card-sub">{total} checks in {groups.length} groups. After the first audit each one shows pass, warning or error, the pages it affects and how to fix it.</p>
      </div>
      <div className="sa3-groups">
        {groups.map(g => (
          <div key={g.id} className="v3-card sa3-group v3-rise" data-testid={`catalog-${g.id}`}>
            <div className="sa3-group-head">
              <div><h3 className="sa3-group-t">{g.title}</h3><p className="sa3-group-q">{g.question}</p></div>
              <span className="sa3-pill sa3-not_measured">{plural(g.checks.length, 'check')}</span>
            </div>
            <ul className="sa3-checks">
              {g.checks.map(c => (
                <li key={c.id}>
                  <button type="button" className="sa3-check" aria-expanded={open === c.id} onClick={() => setOpen(o => (o === c.id ? null : c.id))}>
                    <span className="sa3-dot sa3-not_measured" aria-hidden="true" />
                    <span className="sa3-check-l">{c.label}</span>
                  </button>
                  {open === c.id && <div className="sa3-detail"><p>{c.why}</p></div>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

const enc = encodeURIComponent;
const plural = (n: number, w: string, many?: string) => `${n.toLocaleString()} ${n === 1 ? w : many || w + 's'}`;
const when = (a: AuditRow) => a.finishedAt || a.createdAt;

/* ─────────────────────────── data ─────────────────────────── */

/** The picked website: a client or an own website, as a query string. */
function useTarget() {
  const { selectedBrand, selectedSite, loading } = useBrands();
  if (selectedSite) return { key: `s:${selectedSite.id}`, query: `siteId=${enc(selectedSite.id)}`, body: { siteId: selectedSite.id }, name: selectedSite.domain, loading, brandId: null as string | null, siteId: selectedSite.id as string | null };
  if (selectedBrand) return { key: `b:${selectedBrand.id}`, query: `brandId=${enc(selectedBrand.id)}`, body: { brandId: selectedBrand.id }, name: selectedBrand.name || '', loading, brandId: selectedBrand.id as string | null, siteId: null as string | null };
  return { key: null, query: '', body: {}, name: '', loading, brandId: null, siteId: null };
}

/** GET for the picked website only: a late answer for another one is ignored. */
function useForTarget<T extends { brandId: string | null; siteId: string | null }>(path: (query: string) => string | null) {
  const t = useTarget();
  const [state, setState] = React.useState<{ key: string | null; data: T | null; error: string | null }>({ key: null, data: null, error: null });
  const current = React.useRef(t.key);
  current.current = t.key;
  const url = t.key ? path(t.query) : null;
  const load = React.useCallback(async (key: string, u: string, signal?: AbortSignal) => {
    try {
      const res = await fetch(u, { credentials: 'include', cache: 'no-store', signal });
      const body = await res.json().catch(() => ({}));
      if (signal?.aborted || current.current !== key) return;
      if (!res.ok) { setState({ key, data: null, error: body?.error || `Could not load (HTTP ${res.status})` }); return; }
      const forKey = body?.siteId ? `s:${body.siteId}` : `b:${body?.brandId}`;
      if (forKey !== key) return;
      setState({ key, data: body as T, error: null });
    } catch (e) {
      if (signal?.aborted || current.current !== key) return;
      setState(s => (s.key === key && s.data ? s : { key, data: null, error: (e as Error).message || 'Could not load' }));
    }
  }, []);
  React.useEffect(() => {
    if (!t.key || !url) return;
    const ac = new AbortController();
    load(t.key, url, ac.signal);
    return () => ac.abort();
  }, [t.key, url, load]);
  const mine = state.key === t.key;
  const reload = React.useCallback(async () => { if (current.current && url) await load(current.current, url); }, [load, url]);
  return { target: t, data: mine ? state.data : null, error: mine ? state.error : null, loading: !!t.key && !mine, reload };
}

/* ─────────────────────────── small parts ─────────────────────────── */

function TargetChip({ name }: { name: string }) {
  if (!name) return null;
  return (
    <span className="av3-client" data-testid="client-chip">
      <span className="av3-client-tile" aria-hidden="true">{initials(name)}</span>
      <span className="av3-client-name">{name}</span>
    </span>
  );
}

const STATUS_WORD: Record<CheckStatus, string> = { pass: 'Pass', warning: 'Warning', error: 'Error', not_measured: 'Not measured' };
function StatusPill({ status }: { status: CheckStatus }) {
  return <span className={`sa3-pill sa3-${status}`}>{STATUS_WORD[status]}</span>;
}
function ScorePill({ score }: { score: number | null }) {
  if (score == null) return <span className="sa3-pill sa3-not_measured">Not measured</span>;
  return <span className={`sa3-pill ${score >= 80 ? 'sa3-pass' : score >= 50 ? 'sa3-warning' : 'sa3-error'}`}>{score} of 100</span>;
}

const PHASE: Record<string, string> = {
  waiting: 'Waiting to start',
  opening: 'Opening the home page, robots.txt and the sitemap',
  reading: 'Reading the pages',
  links: 'Checking outbound links',
  images: 'Checking image sizes',
  scoring: 'Working out the score',
};
const STARTED_BY: Record<string, string> = {
  manual: 'Started by hand',
  auto_new: 'Started by itself when the website was added',
  auto_changed: 'Started by itself when the website address changed',
  auto_first: 'First audit, started by itself',
  auto_monthly: 'Monthly re-check, started by itself',
  auto_retry: 'Tried again by itself after a failed audit',
};

/** The affected pages of one check, with what was found on each. */
function CheckPages({ check, pageIds, auditId }: { check: Check; pageIds: Map<string, string>; auditId: string }) {
  const [all, setAll] = React.useState(false);
  const rows = all ? check.pages : check.pages.slice(0, 10);
  return (
    <div className="sa3-detail" data-testid={`check-detail-${check.id}`}>
      <p className="sa3-detail-sum">{check.summary}</p>
      <p className="sa3-detail-fix"><b>How to fix:</b> {check.fix}</p>
      {check.pages.length > 0 && (
        <ul className="sa3-affected">
          {rows.map((p, i) => {
            const pid = pageIds.get(p.url);
            return (
              <li key={p.url + i}>
                {pid ? <Link className="av3-lk sa3-url" href={`/dashboard/audits/site/${enc(auditId)}/${enc(pid)}`}>{pathOf(p.url)}</Link>
                  : <a className="av3-lk sa3-url" href={p.url} target="_blank" rel="noopener noreferrer">{pathOf(p.url)}</a>}
                {p.note && <span className="sa3-affected-note">{p.note}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {check.pages.length > 10 && !all && <button type="button" className="v3-link-btn" onClick={() => setAll(true)}>Show all {check.pages.length.toLocaleString()} pages</button>}
    </div>
  );
}

/** Score over time, oldest to newest. Drawn only with two or more audits. */
function ScoreLine({ points }: { points: { at: string; score: number }[] }) {
  if (points.length < 2) return null;
  const W = 600, H = 96, pad = 10;
  const x = (i: number) => pad + (i * (W - pad * 2)) / (points.length - 1);
  const y = (s: number) => H - pad - (Math.max(0, Math.min(100, s)) / 100) * (H - pad * 2);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.score).toFixed(1)}`).join(' ');
  return (
    <svg className="sa3-line" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" data-testid="score-line"
      aria-label={`Site health score over time: ${points.map(p => `${p.score} on ${shortDate(p.at)}`).join(', ')}`}>
      <line x1={pad} x2={W - pad} y1={y(0)} y2={y(0)} stroke="var(--v3-line-soft)" strokeWidth="1" />
      <line x1={pad} x2={W - pad} y1={y(100)} y2={y(100)} stroke="var(--v3-line-soft)" strokeWidth="1" strokeDasharray="3 4" />
      <path d={d} fill="none" stroke="var(--v3-accent)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {points.map((p, i) => <circle key={i} cx={x(i)} cy={y(p.score)} r="3.5" fill="#fff" stroke="var(--v3-accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}

/* ─────────────────────────── running, failed, empty ─────────────────────────── */

function RunningCard({ a, line }: { a: AuditRow; line?: string }) {
  const total = Math.max(a.pagesTotal, a.pagesDone);
  const pct = a.phase === 'reading' || a.phase === 'opening' || a.phase === 'waiting'
    ? (total > 0 ? Math.min(90, Math.round((a.pagesDone / total) * 90)) : 3)
    : a.phase === 'links' ? 93 : a.phase === 'images' ? 96 : 98;
  return (
    <section className="v3-card sa3-running v3-rise" aria-live="polite" data-testid="audit-running" data-status={a.status}>
      <div className="sa3-running-top">
        <span className="sa3-spin" aria-hidden="true" />
        <div>
          <h2 className="v3-card-title">{a.status === 'queued' && a.pagesDone === 0 ? 'Site audit is waiting to start' : 'Site audit is running'}</h2>
          <p className="v3-card-sub">{a.domain}. {STARTED_BY[a.startedBy] || 'Started'}.</p>
        </div>
      </div>
      <div className="sa3-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Audit progress"><i style={{ width: `${pct}%` }} /></div>
      <p className="sa3-running-p" data-testid="audit-progress">
        <b>{PHASE[a.phase] || 'Working'}.</b>{' '}
        {a.pagesDone > 0 ? `${plural(a.pagesDone, 'page')} read${total > a.pagesDone ? ` of about ${total.toLocaleString()} found so far` : ''}.` : 'No page read yet.'}
      </p>
      {line && <p className="sa3-running-p" data-testid="audit-line">{line}</p>}
      <p className="av3-cost">You can leave or reload this page. The audit keeps running and the results show here when it is done.</p>
    </section>
  );
}

/* ─────────────────────────── results ─────────────────────────── */

function Results({ a, data, onAddFix, adding, inFixes, runAbove }: { a: FullAudit; data: Data | null; onAddFix: ((c: Check) => void) | null; adding: string | null; inFixes: Set<string>; /** The Run site audit button is on this page, above the results. */ runAbove?: boolean }) {
  const s = a.summary!;
  const [open, setOpen] = React.useState<string | null>(null);
  const [allIssues, setAllIssues] = React.useState(false);
  const [q, setQ] = React.useState('');
  const [allPages, setAllPages] = React.useState(false);
  const byId = React.useMemo(() => new Map(s.checks.map(c => [c.id, c])), [s.checks]);
  const pageIds = React.useMemo(() => new Map(a.pages.map(p => [p.url, p.id])), [a.pages]);
  const issues = s.fixFirst.map(id => byId.get(id)).filter((c): c is Check => !!c);
  const shownIssues = allIssues ? issues : issues.slice(0, 5);
  const needle = q.trim().toLowerCase();
  const found = needle ? a.pages.filter(p => p.url.toLowerCase().includes(needle) || (p.title || '').toLowerCase().includes(needle)) : a.pages;
  const shownPages = allPages || needle ? found : found.slice(0, 25);
  const delta = data && data.previousScore != null && a.score != null ? a.score - data.previousScore : null;
  const toggle = (id: string) => setOpen(o => (o === id ? null : id));
  const tiles: { k: string; n: number; t: string; cls: string }[] = [
    { k: 'Errors', n: s.counts.errors, t: 'Hurt rankings now', cls: 'sa3-error' },
    { k: 'Warnings', n: s.counts.warnings, t: 'Worth fixing soon', cls: 'sa3-warning' },
    { k: 'Passed', n: s.counts.passed, t: 'Nothing to do', cls: 'sa3-pass' },
  ];

  return (
    <div className="sa3-results" data-testid="audit-results" data-audit={a.id}>
      {data?.rules != null && (s.rules ?? 1) < data.rules && (
        <p className="av3-msg" role="status" data-testid="audit-old-rules"><b>This audit used the earlier rules.</b> Its score and results are kept as they were. The next audit uses the current rules.{data.canRun ? (runAbove ? ' To check the site again now, press Run site audit above.' : ' To check the site again now, press Run site audit on the Site audit tab.') : ''}</p>
      )}
      {a.status === 'partial' && a.reason && (
        <p className="av3-msg" role="status" data-testid="audit-partial"><b>Part of the site was checked.</b> {a.reason} The score covers what was read.</p>
      )}

      <section className="sa3-top" aria-label="Site health">
        <div className="v3-card sa3-health v3-rise" data-testid="site-health">
          <p className="av3-k">Site health</p>
          <div className="sa3-health-row">
            <Ring value={a.score} size={132} label="Site health" big />
            <div className="sa3-health-copy">
              <span className="sa3-domain">{a.domain}</span>
              <span className="av3-hl-sub" data-testid="health-line">
                {plural(s.pagesRead, 'page')} checked on {shortDate(when(a))}.
                {delta == null ? '' : delta === 0 ? ' Same score as the last audit.' : ` ${delta > 0 ? 'Up' : 'Down'} ${plural(Math.abs(delta), 'point')} since the last audit.`}
              </span>
              {s.counts.notMeasured > 0 && <span className="av3-hl-sub">{plural(s.counts.notMeasured, 'check')} not measured, left out of the score.</span>}
            </div>
          </div>
        </div>
        <div className="sa3-tiles">
          {tiles.map(t => (
            <div key={t.k} className={`v3-card sa3-tile ${t.cls} v3-rise`} data-testid={`count-${t.k.toLowerCase()}`}>
              <span className="sa3-tile-k">{t.k}</span>
              <b className="sa3-tile-n v3-num">{t.n}</b>
              <span className="sa3-tile-t">{t.t}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="v3-card sa3-subs v3-rise" aria-label="Scores by area" data-testid="sub-scores">
        {s.subScores.map(x => (
          <div key={x.id} className="av3-hl">
            <Ring value={x.score} label={x.label} />
            <div className="av3-hl-copy"><span className="av3-hl-name">{x.label}</span><span className="av3-hl-sub">{x.score == null ? 'Not measured' : `${x.score} of 100`}</span></div>
          </div>
        ))}
        {data && data.target.kind === 'client' && (
          <div className="av3-hl" data-testid="sub-listings">
            <Ring value={data.listings?.score ?? null} label="Listings" />
            <div className="av3-hl-copy">
              <span className="av3-hl-name">Listings</span>
              <span className="av3-hl-sub">{data.listings ? `${Math.round(data.listings.score)} of 100, checked ${shortDate(data.listings.checkedAt)}` : 'No listings check yet'}</span>
              <Link className="av3-lk" href="/dashboard/audits/listings">{data.listings ? 'Open Listings' : 'Check listings'}</Link>
            </div>
          </div>
        )}
      </section>

      <section className="v3-card av3-list v3-rise" aria-label="Fix these first" data-testid="fix-first">
        <div className="av3-list-head"><div>
          <h2 className="v3-card-title">Fix these first</h2>
          <p className="v3-card-sub">Sorted by how much each one helps.{onAddFix ? ' Ties to Fixes to make.' : ''}</p>
        </div></div>
        {issues.length === 0 ? <p className="av3-none">Nothing to fix. Every measured check passed.</p> : (
          <ol className="sa3-issues">
            {shownIssues.map((c, i) => (
              <li key={c.id} className="sa3-issue" data-testid={`issue-${c.id}`}>
                <span className={`sa3-num sa3-${c.status}`} aria-hidden="true">{i + 1}</span>
                <div className="sa3-issue-main">
                  <span className="sa3-issue-t">{c.summary}</span>
                  <span className="sa3-issue-why">{c.why}</span>
                </div>
                <span className="sa3-issue-n">{c.pages.length > 0 ? plural(c.pages.length, 'page') : 'Whole site'}</span>
                <div className="sa3-issue-act">
                  <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" aria-expanded={open === c.id} onClick={() => toggle(c.id)}>{open === c.id ? 'Hide' : c.pages.length ? 'See pages' : 'How to fix'}</button>
                  {onAddFix && (inFixes.has(c.id)
                    ? <Link className="av3-lk" href="/dashboard/recommendations" data-owner-only="">In Fixes to make</Link>
                    : <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" data-owner-only="" disabled={adding === c.id} onClick={() => onAddFix(c)} data-testid={`add-fix-${c.id}`}>{adding === c.id ? 'Adding…' : 'Add to fixes'}</button>)}
                </div>
                {open === c.id && <CheckPages check={c} pageIds={pageIds} auditId={a.id} />}
              </li>
            ))}
          </ol>
        )}
        {issues.length > 5 && !allIssues && <button type="button" className="v3-link-btn sa3-more" onClick={() => setAllIssues(true)} data-testid="all-issues">See all {issues.length} issues</button>}
      </section>

      <section className="sa3-groups-wrap" aria-label="What the audit checks">
        <div>
          <h2 className="v3-card-title">What the audit checks</h2>
          <p className="v3-card-sub">8 groups. Each check shows pass, warning or error, the pages it affects and how to fix it.</p>
        </div>
        <div className="sa3-groups" data-testid="groups">
          {s.groups.map(g => (
            <div key={g.id} className="v3-card sa3-group v3-rise" data-testid={`group-${g.id}`}>
              <div className="sa3-group-head">
                <div><h3 className="sa3-group-t">{g.title}</h3><p className="sa3-group-q">{g.question}</p></div>
                <ScorePill score={g.score} />
              </div>
              <ul className="sa3-checks">
                {s.checks.filter(c => c.group === g.id).map(c => (
                  <li key={c.id}>
                    <button type="button" className="sa3-check" aria-expanded={open === `g:${c.id}`} onClick={() => toggle(`g:${c.id}`)} data-testid={`check-${c.id}`} data-status={c.status}>
                      <span className={`sa3-dot sa3-${c.status}`} aria-hidden="true" />
                      <span className="sa3-check-l">
                        {c.label}
                        {/* A row never says "Not measured" without the reason beside it. */}
                        {c.status === 'not_measured' && <span className="sa3-check-why" data-testid={`why-${c.id}`}>{notMeasuredReason(c.summary)}</span>}
                      </span>
                      <StatusPill status={c.status} />
                    </button>
                    {open === `g:${c.id}` && <CheckPages check={c} pageIds={pageIds} auditId={a.id} />}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className="v3-card av3-list v3-rise" aria-label="Pages" data-testid="pages">
        <div className="av3-list-head">
          <div><h2 className="v3-card-title">Pages</h2><p className="v3-card-sub">Worst pages first: most errors, then most warnings. Privacy and terms pages are last. Open a page for its full report.</p></div>
          <label className="sa3-search"><span className="v3-sr">Find a page</span>
            <input className="av3-input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Find a page, for example /service-page" data-testid="page-search" />
          </label>
        </div>
        {found.length === 0 ? <p className="av3-none">No page matches &ldquo;{q}&rdquo;.</p> : (
          <ul className="av3-rows" data-testid="page-rows">
            {shownPages.map(p => (
              <li key={p.id} className="av3-row sa3-prow">
                <span className="av3-row-main sa3-purl" title={p.url}>
                  <span className="sa3-path">{midPath(pathOf(p.url))}</span>
                  {p.kind && PAGE_KIND_LABEL[p.kind] && <span className="sa3-kind" data-kind={p.kind} data-testid="page-kind">{PAGE_KIND_LABEL[p.kind]}</span>}
                </span>
                <span className="av3-row-score">{p.score == null ? (p.status > 0 ? `HTTP ${p.status}` : 'Did not load') : <><b>{p.score}</b> of 100</>}</span>
                <span className="av3-row-score sa3-pcount">{p.errors === 0 && p.warnings === 0 ? 'No issues' : `${plural(p.errors, 'error')}, ${plural(p.warnings, 'warning')}`}</span>
                <Link className="av3-lk" href={`/dashboard/audits/site/${enc(a.id)}/${enc(p.id)}`}>Open page report</Link>
              </li>
            ))}
          </ul>
        )}
        {!needle && !allPages && found.length > 25 && <button type="button" className="v3-link-btn sa3-more" onClick={() => setAllPages(true)}>Show all {found.length.toLocaleString()} pages</button>}
      </section>
    </div>
  );
}

/* ─────────────────────────── the tab ─────────────────────────── */

/** Site audit tab. With `auditId` it shows that one past audit instead of the latest. */
export function SiteAuditTab({ auditId }: { auditId?: string }) {
  const { toast } = useToast();
  // A client login reads its own site: the page speaks to it, not about it.
  const clientLogin = !!useClientAccess();
  const main = useForTarget<Data>(q => `/api/site-audits?${q}`);
  const past = useForTarget<{ brandId: string | null; siteId: string | null; audit: FullAudit }>(q => (auditId ? `/api/site-audits/${enc(auditId)}?${q}` : null));
  const t = main.target;
  const data = main.data;
  const [starting, setStarting] = React.useState(false);
  const [adding, setAdding] = React.useState<string | null>(null);
  const [added, setAdded] = React.useState<string[]>([]);

  // Poll while an audit runs. It survives a reload: the state is on the server.
  const busy = !!data?.active;
  const reload = main.reload;
  React.useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => { reload(); }, 4000);
    return () => clearInterval(id);
  }, [busy, reload]);
  React.useEffect(() => { setAdded([]); }, [t.key]);

  const run = async () => {
    if (!t.key || starting) return;
    setStarting(true);
    try {
      const res = await fetch('/api/site-audits', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(t.body) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) toast(body?.error || 'The audit could not be started.', 'error');
      await reload();
    } catch { toast('The audit could not be started.', 'error'); } finally { setStarting(false); }
  };

  const addFix = async (c: Check) => {
    const a = auditId ? past.data?.audit : data?.latest;
    if (!a || !t.brandId) return;
    setAdding(c.id);
    try {
      const res = await fetch(`/api/site-audits/${enc(a.id)}/fixes`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ brandId: t.brandId, checkId: c.id }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) toast(body?.error || 'Could not add this fix.', 'error');
      else { setAdded(x => [...x, c.id]); toast(body.added ? 'Added to Fixes to make.' : 'Already in Fixes to make.', 'success'); }
    } catch { toast('Could not add this fix.', 'error'); } finally { setAdding(null); }
  };

  const shown: FullAudit | null = auditId ? past.data?.audit ?? null : data?.latest ?? null;
  const inFixes = React.useMemo(() => new Set([...(data?.inFixes ?? []), ...added]), [data?.inFixes, added]);
  const canRun = !!data?.canRun;
  const isClient = t.brandId != null;
  const state = !t.key ? 'no-client' : main.loading || (auditId && past.loading) ? 'loading' : main.error ? 'error'
    : data?.active ? 'running' : shown?.summary ? 'results' : data?.lastFailed ? 'failed' : 'empty';
  const history = data?.history ?? [];
  const scored = history.filter(h => h.status !== 'failed' && h.score != null).map(h => ({ at: when(h), score: h.score as number })).reverse();

  return (
    <div className="av3-page sa3" data-tab="site" data-testid="site-audit" data-state={state} data-brand={t.brandId ?? undefined} data-site={t.siteId ?? undefined}
      data-ready={state === 'loading' || state === 'no-client' ? 'no' : 'yes'}>
      <header className="sa3-head">
        <div className="av3-head">
          {auditId && <Link className="av3-back" href="/dashboard/audits">← Site audit</Link>}
          <h1 className="av3-title">Audits</h1>
          <TargetChip name={t.name} />
          <p className="av3-sub">A full SEO and AI check of {clientLogin ? 'your' : isClient || !t.key ? 'this client’s' : 'this'} whole website, with a clear list of what to fix.</p>
        </div>
        {data && canRun && data.target.hasWebsite && !auditId && (
          <div className="sa3-run" data-owner-only="">
            <button type="button" className="v3-btn v3-btn-primary av3-primary sa3-run-btn" onClick={run} disabled={starting || busy} data-testid="run-site-audit">
              {busy ? 'Audit running…' : starting ? 'Starting…' : 'Run site audit'}
            </button>
            <span className="av3-cost" data-testid="run-cost">Checks up to {data.pageCap.toLocaleString()} pages. Uses no AI credits.</span>
          </div>
        )}
      </header>

      {state === 'no-client' ? <NoClient />
        : state === 'loading' ? <div data-testid="sa3-loading"><Skeleton rows={3} /></div>
        : state === 'error' ? <LoadError error={main.error || 'Could not load'} retry={main.reload} />
        : (
          <>
            {data?.active && <RunningCard a={data.active} line={data.line?.queued ? lineText(data.line, canRun) : undefined} />}

            {!data?.active && data?.lastFailed && !auditId && (
              <section className="v3-card sa3-failed v3-rise" role="alert" data-testid="audit-failed">
                <h2 className="v3-card-title">The last audit could not be finished</h2>
                <p className="sa3-failed-p">{data.lastFailed.reason || 'The audit stopped.'}</p>
                {retryText(data.line?.retry, canRun) && <p className="sa3-failed-next" data-testid="audit-retry">{retryText(data.line?.retry, canRun)}</p>}
                <p className="av3-cost">Tried on {shortDate(when(data.lastFailed))}. Nothing was changed on the site.{shown ? ' The results below are from the audit before it.' : ''}</p>
                {data.lastFailed.cause && <p className="av3-cost sa3-cause" data-testid="audit-cause">Technical detail: {data.lastFailed.cause}</p>}
              </section>
            )}

            {auditId && past.error && <div className="v3-card av3-empty" role="alert"><p>{past.error === 'Audit not found' ? 'This audit is not one of this website’s.' : past.error}</p><Link className="v3-btn v3-btn-secondary v3-btn-sm" href="/dashboard/audits">Back to Site audit</Link></div>}

            {shown?.summary ? (
              <>
                {data?.active && <p className="av3-cost" data-testid="showing-older">Below: the audit from {shortDate(when(shown))}, until the new one is done.</p>}
                <Results a={shown} data={auditId ? (data ? { ...data, previousScore: null } : null) : data} onAddFix={canRun && isClient ? addFix : null} adding={adding} inFixes={inFixes} runAbove={!auditId && canRun && !!data?.target.hasWebsite} />
              </>
            ) : !data?.active && !auditId && data && !data.target.hasWebsite ? (
              <section className="v3-card av3-empty v3-rise" data-testid="audit-no-website">
                <p>{clientLogin ? 'No website address is saved yet, so there is no site audit.' : 'This client has no website address yet. Add it in Settings and the first site audit starts by itself.'}</p>
                <Link className="v3-btn v3-btn-secondary v3-btn-sm" href="/dashboard/settings/client" data-owner-only="">Add the website</Link>
              </section>
            ) : !data?.active && !auditId && !data?.lastFailed ? (
              <section className="v3-card sa3-empty v3-rise" data-testid="audit-empty">
                <p className="sa3-empty-t">No site audit yet for this {isClient && !clientLogin ? 'client' : 'website'}.</p>
                <p className="sa3-empty-p" data-testid="empty-auto">{data?.line?.auto === 'on' ? 'The first audit starts by itself. It sets the starting score.' : canRun ? 'Run the first one to set the starting score.' : 'The first audit has not been run yet.'}</p>
                {lineText(data?.line, canRun) && <p className="sa3-empty-p" data-testid="audit-line">{lineText(data?.line, canRun)}</p>}
                <p className="av3-cost">It reads up to {(data?.pageCap ?? 200).toLocaleString()} public pages of {data?.target.domain || 'the site'}, uses no AI credits and changes nothing on the site.</p>
              </section>
            ) : null}

            {!shown?.summary && !auditId && data?.catalog && data.catalog.length > 0 && <Catalog groups={data.catalog} />}

            {!auditId && history.length > 0 && (
              <section className="v3-card av3-list v3-rise" aria-label="Past audits" data-testid="past-audits">
                <div className="av3-list-head"><div>
                  <h2 className="v3-card-title">Past audits</h2>
                  <p className="v3-card-sub">Each audit is saved, so {isClient && !clientLogin ? 'the client' : 'you'} can see the site health score go up.{isClient ? ` The score and top fixes also go into ${clientLogin ? 'your' : 'the client'} report PDF.` : ''}</p>
                </div></div>
                <ScoreLine points={scored} />
                <ul className="av3-rows">
                  {history.map(h => (
                    <li key={h.id} className="av3-row">
                      <span className="av3-row-date">{shortDate(when(h))}</span>
                      <span className="av3-row-main">{h.status === 'failed' ? `Failed. ${h.reason || ''}` : h.status === 'queued' || h.status === 'running' ? 'Running now' : `${plural(h.pagesDone, 'page')} checked${h.status === 'partial' ? ' (part of the site)' : ''}`}</span>
                      <span className="av3-row-score">{h.score == null ? 'No score' : <><b>{h.score}</b> of 100</>}</span>
                      {h.status === 'done' || h.status === 'partial' ? <Link className="av3-lk" href={`/dashboard/audits/site/${enc(h.id)}`}>View</Link> : <span />}
                    </li>
                  ))}
                </ul>
                <p className="av3-cost sa3-auto">A re-check runs by itself every {data?.recheckDays ?? 30} days.</p>
              </section>
            )}
          </>
        )}
    </div>
  );
}

/* ─────────────────────────── one page of an audit ─────────────────────────── */

interface PageReport {
  brandId: string | null; siteId: string | null; auditId: string; checkedAt: string;
  page: {
    id: string; url: string; status: number; score: number | null;
    report: { overallScore: number; categories: { name: string; score: number; findings: string[] }[]; recommendations: string[]; meta?: { title?: string } } | null;
    issues: { checkId: string; label: string; status: CheckStatus; note: string; fix: string }[];
  };
}

export function SiteAuditPageReport({ auditId, pageId }: { auditId: string; pageId: string }) {
  const r = useForTarget<PageReport>(q => `/api/site-audits/${enc(auditId)}/pages/${enc(pageId)}?${q}`);
  const p = r.data?.page;
  const back = `/dashboard/audits/site/${enc(auditId)}`;
  return (
    <div className="av3-page sa3" data-testid="site-audit-page">
      <header className="av3-head">
        <Link className="av3-back" href={back}>← Site audit</Link>
        <h1 className="av3-title">Page report</h1>
        <TargetChip name={r.target.name} />
      </header>
      {!r.target.key ? <NoClient /> : r.loading ? <Skeleton rows={2} /> : r.error || !p ? (
        <div className="v3-card av3-empty" role="alert"><p>{r.error === 'Page not found' ? 'This page is not part of this website’s audit.' : r.error || 'Could not load this page.'}</p><Link className="v3-btn v3-btn-secondary v3-btn-sm" href="/dashboard/audits">Back to Site audit</Link></div>
      ) : (
        <>
          <section className="v3-card av3-score v3-rise" aria-label="Page score">
            <div className="av3-score-head">
              <Ring value={p.score} size={112} label="Page score" big />
              <div className="av3-hl-copy">
                <span className="av3-score-t">{p.report?.meta?.title || pathOf(p.url)}</span>
                <a className="av3-lk av3-url" href={p.url} target="_blank" rel="noopener noreferrer">{pathOf(p.url)}</a>
                <span className="av3-hl-sub">{p.score == null ? (p.status > 0 ? `The page answered HTTP ${p.status}, so it has no score.` : 'The page did not load, so it has no score.') : `Checked ${shortDate(r.data!.checkedAt)} in the site audit.`}</span>
              </div>
            </div>
          </section>
          <section className="v3-card av3-list v3-rise" aria-label="Found by the site audit" data-testid="page-issues">
            <h2 className="v3-card-title">Found by the site audit</h2>
            {p.issues.length === 0 ? <p className="av3-none">The site audit found no error or warning on this page.</p> : (
              <ul className="sa3-pissues">
                {p.issues.map(i => (
                  <li key={i.checkId}>
                    <span className="sa3-pissue-top"><StatusPill status={i.status} /><b>{i.label}</b></span>
                    <span className="sa3-pissue-note">{i.note}</span>
                    <span className="sa3-pissue-fix">How to fix: {i.fix}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {p.report && (
            <>
              <section id="what-to-fix" className="v3-card av3-list v3-rise" aria-label="What to fix">
                <h2 className="v3-card-title">What to fix</h2>
                <p className="v3-card-sub">From the Page check, the same scoring as the Page check tab.</p>
                {p.report.recommendations.length === 0 ? <p className="av3-none">Nothing big to fix on this page.</p>
                  : <ol className="av3-fixes">{p.report.recommendations.map((x, i) => <li key={i}>{x}</li>)}</ol>}
              </section>
              {p.report.categories.length > 0 && (
                <section className="v3-card av3-list v3-rise" aria-label="Scores by area">
                  <h2 className="v3-card-title">Scores by area</h2>
                  <ul className="av3-areas">
                    {p.report.categories.map(c => (
                      <li key={c.name}>
                        <span className="av3-area-top"><span>{c.name}</span><b className="v3-num">{c.score}</b></span>
                        <span className="v3-bar"><i style={{ width: `${Math.max(0, Math.min(100, c.score))}%` }} /></span>
                        {c.findings?.length > 0 && <span className="av3-area-p">{c.findings.slice(0, 3).join('. ')}.</span>}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
