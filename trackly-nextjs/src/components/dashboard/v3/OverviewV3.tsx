'use client';
// v3 Overview. Every figure comes from useOverviewData (the same hook the
// classic Overview uses), the open and done recommendations, and the brand's
// own settings; nothing here is invented. Sections that have no backing data
// show a short empty state.

import * as React from 'react';
import Link from 'next/link';
import { useOverviewData, downloadBrandReport, type OverviewFilters } from '@/app/dashboard-v2/pages/overview';
import { useBrands } from '@/contexts/BrandContext';
import { useAuth } from '@/contexts/AuthContext';
import { useRun } from '@/contexts/RunContext';
import { useToast } from '@/components/dashboard/Toast';
import { getPlanPlatforms, PLATFORM_COLORS } from '@/lib/constants';
import { V3Icon } from './icons';
import { useOpenRecommendations, RECS_UPDATED_EVENT } from './hooks';
import { leadsRivals } from '@/lib/rival-standing';
import { failedAnswersNote } from '@/lib/run-sov';
import { promptStatus, WINNING_RATE } from '@/lib/prompt-status';
import {
  ALL_ENGINES, applyEngineAccess, bestEngine, engineStateLabel, trackedEngines, weakestEngine,
  type EngineSummary,
} from '@/lib/engine-status';
import {
  type Range, type HistoryPoint, type MoveRec,
  pointsInRange, sinceLine, streakOf, yAxis, fmtDay, cleanDomain, rivalLabel, todaysMoves, listShort,
} from './overview-model';

const FILTERS: OverviewFilters = { range: '90d', engine: 'all', intent: 'all', competitorView: 'all' };
const QUESTIONS_SHOWN = 7;

function pts(n: number) { return `${n} point${Math.abs(n) === 1 ? '' : 's'}`; }
function plural(n: number, word: string) { return `${n} ${word}${n === 1 ? '' : 's'}`; }

/* ─────────────────────────── motion ─────────────────────────── */

// The score counts up once per visit, not on every brand switch or re-mount.
let countedThisVisit = false;

function useCountUp(target: number, ms = 800): number {
  const [v, setV] = React.useState(() => (countedThisVisit ? target : 0));
  React.useEffect(() => {
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (countedThisVisit || reduced || typeof requestAnimationFrame === 'undefined') {
      countedThisVisit = true;
      setV(target);
      return;
    }
    countedThisVisit = true;
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      setV(Math.round(target * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); setV(target); };
  }, [target, ms]);
  return v;
}

/* ─────────────────────────── small parts ─────────────────────────── */

/** Change since the last scan: up green, down red, flat grey. */
function Delta({ v, first, sm }: { v: number; first?: boolean; sm?: boolean }) {
  if (first) return <span className={'v3-delta' + (sm ? ' sm' : '')}>First scan</span>;
  const dir = v > 0 ? 'up' : v < 0 ? 'down' : '';
  return (
    <span className={`v3-delta ${dir}${sm ? ' sm' : ''}`} title="Change since your last scan">
      {v > 0 && <V3Icon name="arrow-up" size={sm ? 11 : 13} />}
      {v < 0 && <V3Icon name="arrow-down" size={sm ? 11 : 13} />}
      {v === 0 ? 'No change' : pts(Math.abs(v))}
    </span>
  );
}

function deltaText(e: EngineSummary): string {
  if (!e.hasPrev) return 'First scan';
  if (e.delta === 0) return 'No change';
  return `${e.delta > 0 ? 'Up' : 'Down'} ${pts(Math.abs(e.delta))}`;
}

/** Engine chip: the live app's brand-coloured mark. */
function EngineMark({ name, size = 24, muted }: { name: string; size?: number; muted?: boolean }) {
  const color = PLATFORM_COLORS[name] || 'var(--v3-ink)';
  return (
    <span className={'v3-emark' + (muted ? ' muted' : '')} style={{ width: size, height: size, background: muted ? undefined : color }} aria-hidden="true">
      {name.charAt(0)}
    </span>
  );
}

/** Real per-scan trend for an engine card, full card width. */
function Spark({ data }: { data: number[] }) {
  if (data.length < 2) return <div className="v3-espark" aria-hidden="true" />;
  const lo = Math.max(0, Math.min(...data) - 5);
  const hi = Math.min(100, Math.max(...data) + 5);
  const span = Math.max(1, hi - lo);
  const d = data.map((v, i) => `${i ? 'L' : 'M'}${((i / (data.length - 1)) * 120).toFixed(1)} ${(26 - ((v - lo) / span) * 24).toFixed(1)}`).join('');
  return (
    <svg className="v3-espark" viewBox="0 0 120 28" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} fill="none" stroke="var(--v3-accent)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/* ─────────────────────────── "See why" popover ─────────────────────────── */

export type WhyItem = { engine: string; text: string; detail?: string };

/**
 * Small popover with the real reason an engine has no answers. Fixed
 * position so it never widens the page on a phone.
 */
export function WhyPopover({ items, label = 'See why', showDetail }: { items: WhyItem[]; label?: string; showDetail: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [pos, setPos] = React.useState<{ left: number; top: number; width: number } | null>(null);
  const btn = React.useRef<HTMLButtonElement>(null);
  const pop = React.useRef<HTMLDivElement>(null);
  const id = React.useId();

  const place = React.useCallback(() => {
    const b = btn.current?.getBoundingClientRect();
    if (!b) return;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const width = Math.min(340, vw - 32);
    const left = Math.max(16, Math.min(b.left, vw - width - 16));
    const below = b.bottom + 8;
    const top = below + 220 > vh && b.top > 240 ? Math.max(16, b.top - 8 - (pop.current?.offsetHeight || 200)) : below;
    setPos({ left, top, width });
  }, []);

  React.useLayoutEffect(() => { if (open) place(); }, [open, place]);
  React.useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return;
      if (e.type === 'pointerdown' && (pop.current?.contains(e.target as Node) || btn.current?.contains(e.target as Node))) return;
      setOpen(false);
      if (e.type === 'keydown') btn.current?.focus();
    };
    const move = () => place();
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', close);
    window.addEventListener('resize', move);
    window.addEventListener('scroll', move, true);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', close);
      window.removeEventListener('resize', move);
      window.removeEventListener('scroll', move, true);
    };
  }, [open, place]);

  return (
    <>
      <button ref={btn} type="button" className="v3-link-btn v3-why-btn" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(o => !o); }}>
        {label}
      </button>
      {open && (
        <div ref={pop} id={id} role="dialog" aria-label="Why there are no answers" className="v3-why-pop"
          style={pos ? { left: pos.left, top: pos.top, width: pos.width } : { visibility: 'hidden' }}>
          {items.map(it => (
            <div key={it.engine} className="v3-why-item">
              <div className="v3-why-head"><EngineMark name={it.engine} size={20} />{it.engine}</div>
              <p>{it.text}</p>
              {showDetail && it.detail && <p className="v3-why-detail"><span>Provider said:</span> {it.detail}</p>}
            </div>
          ))}
          <p className="v3-why-foot">Failed answers are not counted in your score. They count again once the engine answers.</p>
          <Link href="/dashboard/competitors/engines" className="v3-link">Engine details <V3Icon name="chevron-right" size={14} /></Link>
        </div>
      )}
    </>
  );
}

/* ─────────────────────────── hero ─────────────────────────── */

/** goal 0 means the brand has no goal: no tick, no key. */
function ScoreRing({ sov, goal, mentions, total }: { sov: number; goal: number; mentions: number; total: number }) {
  const r = 62, c = 2 * Math.PI * r;
  const frac = Math.max(0, Math.min(1, sov / 100));
  const a = (Math.max(0, Math.min(100, goal)) / 100) * 2 * Math.PI;
  const p = (rad: number) => `${(78 + rad * Math.sin(a)).toFixed(1)} ${(78 - rad * Math.cos(a)).toFixed(1)}`;
  return (
    <div className="v3-score-ring">
      <div className="v3-score-ring-box">
        <svg width={156} height={156} viewBox="0 0 156 156" role="img" aria-label={`Ring chart: ${sov}% visibility${goal > 0 ? `, goal ${goal}%` : ''}`}>
          <circle cx={78} cy={78} r={r} fill="none" stroke="var(--v3-track)" strokeWidth={14} />
          {frac > 0 && (
            <circle className="v3-ring-arc" cx={78} cy={78} r={r} fill="none" stroke="var(--v3-accent)" strokeWidth={14} strokeLinecap="round"
              strokeDasharray={`${(frac * c).toFixed(1)} ${c.toFixed(1)}`} transform="rotate(-90 78 78)"
              style={{ ['--v3-ring-c' as string]: c.toFixed(1) } as React.CSSProperties} />
          )}
          {goal > 0 && <path className="v3-ring-goal" d={`M${p(53)}L${p(72)}`} stroke="var(--v3-ink)" strokeWidth={3} strokeLinecap="round" />}
        </svg>
        <div className="v3-score-ring-c"><b>{mentions}</b><span>of {total} answers</span></div>
      </div>
      {goal > 0 && <div className="v3-score-ring-k"><i aria-hidden="true" />Goal {goal}%</div>}
    </div>
  );
}

function GoalBar({ sov, goal, toGo, onEdit }: { sov: number; goal: number; toGo: number; onEdit: () => void }) {
  const now = Math.max(0, Math.min(100, sov));
  const g = Math.max(0, Math.min(100, goal));
  // Labels that would collide with the flag drop under the bar.
  const nowBelow = Math.abs(g - now) < 16 || now < 12;
  const goalLeft = g > 80;
  return (
    <div className="v3-goal2">
      <div className="v3-goal2-top">
        <span className="v3-goal2-txt">{toGo > 0 ? `${pts(toGo)} to your ${goal}% goal` : <span className="v3-good">Goal of {goal}% reached</span>}</span>
        <button type="button" className="v3-link-btn" onClick={onEdit}>Edit goal</button>
      </div>
      <div className={'v3-goal2-track' + (nowBelow ? ' now-below' : '')} role="img" aria-label={`${sov}% filled, goal flag at ${goal}%`}>
        <div className="v3-goal2-rail"><i className="v3-fill" style={{ width: `${now}%` }} /></div>
        <svg className="v3-goal2-flag" width={16} height={32} viewBox="0 0 16 32" aria-hidden="true" style={{ left: `${g}%` }}>
          <path d="M1 1v30" stroke="var(--v3-ink)" strokeWidth={2} strokeLinecap="round" />
          <path d="M2 2h12l-3.5 4.5L14 11H2z" fill="var(--v3-ink)" />
        </svg>
        <span className={'v3-goal2-g' + (goalLeft ? ' left' : '')} style={goalLeft ? { right: `calc(${100 - g}% + 6px)` } : { left: `calc(${g}% + 20px)` }} aria-hidden="true">Goal {goal}%</span>
        <span className="v3-goal2-now" style={now >= 12 ? { left: `${now}%` } : { left: 0 }} data-start={now < 12 ? '' : undefined} aria-hidden="true">{sov}% now</span>
      </div>
    </div>
  );
}

function HeroCard({
  sov, delta, first, noAnswers, mentions, total, failed, failItems, failEngines, accuracy, positive, history, since,
  brandId, brandGoal, onSaved, showDetail,
}: {
  sov: number; delta: number; first: boolean; noAnswers: boolean; mentions: number; total: number; failed: number;
  failItems: WhyItem[]; failEngines: string[]; accuracy: number | null; positive: number | null; history: HistoryPoint[];
  since: ReturnType<typeof sinceLine>; brandId?: string; brandGoal: number; onSaved: () => void | Promise<void>; showDetail: boolean;
}) {
  // The brand's own "SOV goal (%)" from Brand Setup. No goal set: no bar,
  // no flag, no ring tick, no chart line. Never a made-up default.
  const goal = brandGoal > 0 ? brandGoal : 0;
  const hasGoal = goal > 0;
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState<string>(hasGoal ? String(goal) : '');
  const [saving, setSaving] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const toGo = Math.max(0, Math.round(goal - sov));
  const streak = streakOf(history);
  const shown = useCountUp(sov);

  const save = async () => {
    const v = Math.round(Number(draft));
    if (!Number.isFinite(v) || v < 1 || v > 100) { setErr('Enter a goal from 1 to 100'); return; }
    const n = v;
    setErr(null);
    if (brandId) {
      setSaving(true);
      try {
        const res = await fetch(`/api/brands/${brandId}`, {
          method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: n }),
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || `HTTP ${res.status}`);
        await onSaved();
      } catch (e) {
        setErr((e as Error).message || 'Could not save goal');
        setSaving(false);
        return;
      }
      setSaving(false);
    }
    setEditing(false);
  };

  return (
    <section className="v3-card v3-hero2 v3-rise" aria-labelledby="v3-hero-t">
      <div className="v3-hero2-main">
        <div className="v3-hero2-copy">
          <div className="v3-hero2-k">
            <h2 id="v3-hero-t" className="v3-card-title">AI visibility</h2>
            {streak >= 2 && (
              <span className="v3-streak" title="Scans in a row where your score held or rose">
                <V3Icon name="flame" size={14} />{streak} scans without a drop
                <span className="v3-streak-dots" aria-hidden="true">{Array.from({ length: Math.min(streak, 7) }, (_, i) => <i key={i} />)}</span>
              </span>
            )}
          </div>
          <div className="v3-hero-num">
            {noAnswers
              ? <b className="v3-hero-none" data-testid="v3-hero-score">No answers in this scan</b>
              : <b aria-label={`${sov}%`} data-testid="v3-hero-score">{shown}<small>%</small></b>}
            {!noAnswers && <Delta v={delta} first={first} />}
          </div>
          <div className="v3-hero2-lines">
            <p className="v3-hero-line">
              {noAnswers ? 'Every answer in your last scan failed, so there is no score.' : <>AI names you in <strong>{mentions} of {total}</strong> answers that came back.</>}
            </p>
            {failed > 0 && (
              <p className="v3-hero-fail" data-testid="v3-hero-failed">
                {failedAnswersNote({ failed })}{failEngines.length > 0 && ` (${listShort(failEngines)})`}.
                {failItems.length > 0
                  ? <WhyPopover items={failItems} showDetail={showDetail} />
                  : <Link href="/dashboard/competitors/engines" className="v3-link">See why</Link>}
              </p>
            )}
          </div>
          {editing ? (
            <form className="v3-goal-edit" onSubmit={e => { e.preventDefault(); save(); }}>
              <label htmlFor="v3-goal-in">Goal (%)</label>
              <input id="v3-goal-in" type="number" min={1} max={100} value={draft} onChange={e => setDraft(e.target.value)} autoFocus className="v3-input" />
              <button type="submit" className="v3-btn v3-btn-primary v3-btn-sm" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
              <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={() => { setEditing(false); setErr(null); }} disabled={saving}>Cancel</button>
              {err && <p className="v3-err">{err}</p>}
            </form>
          ) : hasGoal && !noAnswers ? (
            <GoalBar sov={sov} goal={goal} toGo={toGo} onEdit={() => { setDraft(String(goal)); setEditing(true); }} />
          ) : brandId && !hasGoal && (
            <p className="v3-goal-none">No goal set. <button type="button" className="v3-link-btn" onClick={() => { setDraft(''); setEditing(true); }}>Set a goal</button></p>
          )}
          {since && (
            <p className={`v3-since ${since.dir}`}>
              {since.dir !== 'flat' && <V3Icon name={since.dir === 'up' ? 'arrow-up' : 'arrow-down'} size={14} />}{since.text}
            </p>
          )}
        </div>
        {!noAnswers && <ScoreRing sov={sov} goal={goal} mentions={mentions} total={total} />}
      </div>
      <dl className="v3-hero2-stats">
        <div><dt>Visibility</dt><dd>{noAnswers ? <small>No answers</small> : <>{sov}%{hasGoal && <> <small>of {goal}%</small></>}</>}</dd></div>
        <div><dt>Facts right</dt><dd>{accuracy != null ? `${Math.round(accuracy)}%` : <small>Not checked</small>}</dd></div>
        <div><dt>Positive tone</dt><dd>{positive != null ? `${positive}%` : <small>No data</small>}</dd></div>
      </dl>
    </section>
  );
}

/* ─────────────────────────── today's moves ─────────────────────────── */

/** Fixes marked done, so a ticked move stays in today's list. */
function useDoneRecs(brandId?: string) {
  const [done, setDone] = React.useState<MoveRec[]>([]);
  // The moves list and its "N of 3 done" wait for this, so the count does not
  // show 0 and then jump once the done list arrives.
  const [loaded, setLoaded] = React.useState(false);
  const load = React.useCallback(async (signal?: AbortSignal) => {
    if (!brandId) { setLoaded(true); return; }
    try {
      const res = await fetch(`/api/brands/${brandId}/recommendations?status=done`, { credentials: 'include', cache: 'no-store', signal });
      if (signal?.aborted) return;
      if (res.ok) {
        const data = await res.json();
        if (signal?.aborted) return;
        setDone(Array.isArray(data?.recommendations) ? data.recommendations : []);
      }
      setLoaded(true);
    } catch {
      // Offline: keep the last list and show the open moves anyway.
      if (!signal?.aborted) setLoaded(true);
    }
  }, [brandId]);
  React.useEffect(() => {
    const ac = new AbortController();
    setDone([]);
    setLoaded(false);
    load(ac.signal);
    const h = () => load();
    window.addEventListener(RECS_UPDATED_EVENT, h);
    window.addEventListener('livesov:run-complete', h);
    return () => { ac.abort(); window.removeEventListener(RECS_UPDATED_EVENT, h); window.removeEventListener('livesov:run-complete', h); };
  }, [load]);
  return { done, loaded, reload: load };
}

function Moves({ brandId, readOnly }: { brandId?: string; readOnly: boolean }) {
  const { recs, loaded, failed, available, reload } = useOpenRecommendations();
  const { done, loaded: doneLoaded, reload: reloadDone } = useDoneRecs(brandId);
  const { toast } = useToast();
  // Optimistic ticks while the save is in flight.
  const [pending, setPending] = React.useState<Record<string, 'done' | 'open'>>({});
  const base = todaysMoves(recs as MoveRec[], done);
  const moves = base.map(m => (pending[m.id] ? { ...m, status: pending[m.id] } : m));
  const doneCount = moves.filter(m => m.status === 'done').length;

  const toggle = async (m: MoveRec) => {
    if (!brandId || readOnly) return;
    const next = m.status === 'done' ? 'open' : 'done';
    setPending(p => ({ ...p, [m.id]: next }));
    try {
      const res = await fetch(`/api/brands/${brandId}/recommendations`, {
        method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: m.id, status: next }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || `HTTP ${res.status}`);
      await Promise.all([reload(), reloadDone()]);
      window.dispatchEvent(new Event(RECS_UPDATED_EVENT));
    } catch (e) {
      toast((e as Error).message || 'Could not update this fix', 'error');
    } finally {
      setPending(p => { const c = { ...p }; delete c[m.id]; return c; });
    }
  };

  const sevLabel = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)} impact`;
  const firstOpen = moves.find(m => m.status !== 'done');

  return (
    <section className="v3-card v3-moves v3-rise" aria-labelledby="v3-next-t">
      <div className="v3-moves-head">
        <h2 id="v3-next-t" className="v3-card-title">Today&apos;s {moves.length > 0 ? moves.length : 3} moves</h2>
        {available && loaded && doneLoaded && moves.length > 0 && <span className="v3-moves-count">{doneCount} of {moves.length} done</span>}
      </div>
      {available && loaded && doneLoaded && moves.length > 0 && (
        <div className="v3-moves-bar" role="progressbar" aria-label="Moves done" aria-valuemin={0} aria-valuemax={moves.length} aria-valuenow={doneCount}>
          <i style={{ width: `${(doneCount / moves.length) * 100}%` }} />
        </div>
      )}
      {!available ? (
        <div className="v3-fixes-empty"><p>Fix suggestions come with the Starter plan and up.</p></div>
      ) : !loaded || !doneLoaded ? (
        <p className="v3-empty" aria-busy="true">Loading your fixes…</p>
      ) : failed && moves.length === 0 ? (
        <div className="v3-fixes-empty">
          <p>We could not load your fixes.</p>
          <button type="button" className="v3-link-btn" onClick={() => reload()}>Try again</button>
        </div>
      ) : moves.length === 0 ? (
        <div className="v3-fixes-empty">
          <span className="v3-done-ico"><V3Icon name="check" size={24} /></span>
          <p><b>All clear.</b> New fixes show up after each scan.</p>
        </div>
      ) : (
        <ol className="v3-move-list">
          {moves.map((m, i) => {
            const isDone = m.status === 'done';
            const lead = m === firstOpen;
            return (
              <li key={m.id} className={(isDone ? 'done' : '') + (lead ? ' lead' : '')}>
                <button type="button" className="v3-move-check" aria-pressed={isDone} disabled={readOnly || !!pending[m.id]}
                  aria-label={isDone ? `Mark move ${i + 1} not done` : `Mark move ${i + 1} done`} onClick={() => toggle(m)}>
                  <span>{isDone && <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path className="v3-tick" d="M5 12.5l4.5 4.5L19 7.5" /></svg>}</span>
                </button>
                <Link href={`/dashboard/recommendations#rec-${m.id}`} className="v3-move-link">
                  <span className="v3-move-txt">
                    <span className="v3-move-title">{m.title}</span>
                    <span className="v3-move-tags">
                      {lead && <span className="v3-tag accent">Start here</span>}
                      <span className={`v3-tag sev-${m.severity}`}>{sevLabel(m.severity)}</span>
                    </span>
                  </span>
                  <V3Icon name="chevron-right" size={16} />
                </Link>
              </li>
            );
          })}
        </ol>
      )}
      <Link href={available ? '/dashboard/recommendations' : '/dashboard/settings/plan'} className="v3-btn v3-btn-secondary v3-btn-block">
        {available ? (recs.length > moves.length ? `Open all ${recs.length} fixes` : 'Open fixes') : 'See plans'}
      </Link>
    </section>
  );
}

/* ─────────────────────────── engines ─────────────────────────── */

function EngineCards({ engines, showDetail }: { engines: EngineSummary[]; showDetail: boolean }) {
  const best = bestEngine(engines);
  return (
    <section aria-labelledby="v3-eng-t" className="v3-block">
      <div className="v3-block-head">
        <h2 id="v3-eng-t" className="v3-card-title">By AI engine</h2>
        <Link href="/dashboard/competitors/engines" className="v3-link">Engine details <V3Icon name="chevron-right" size={14} /></Link>
      </div>
      <div className="v3-engines2" data-testid="engine-cards">
        {engines.map(e => {
          if (e.state !== 'ok') {
            return (
              <div key={e.name} className="v3-ecard none" data-engine={e.name} data-state={e.state}>
                <div className="v3-ecard-top"><EngineMark name={e.name} muted /><span className="v3-ecard-name">{e.name}</span></div>
                <div className="v3-ecard-none">{engineStateLabel(e.state)}</div>
                <WhyPopover items={[{ engine: e.name, text: e.failure?.text || '', detail: e.failure?.detail }]} showDetail={showDetail} />
              </div>
            );
          }
          const isBest = best?.name === e.name;
          return (
            <Link key={e.name} href="/dashboard/competitors/engines" prefetch={false} className={'v3-ecard' + (isBest ? ' best' : '')} data-engine={e.name} data-state="ok">
              {isBest && <span className="v3-ecard-best">Best engine</span>}
              <div className="v3-ecard-top"><EngineMark name={e.name} /><span className="v3-ecard-name">{e.name}</span></div>
              <div className="v3-ecard-v">{e.sov}%</div>
              <div className={'v3-ecard-d' + (e.hasPrev && e.delta > 0 ? ' up' : e.hasPrev && e.delta < 0 ? ' down' : '')}>{deltaText(e)}</div>
              <Spark data={e.spark} />
            </Link>
          );
        })}
      </div>
    </section>
  );
}

/* ─────────────────────────── SOV chart ─────────────────────────── */

function SovChart({ history, goal, range, setRange, sov }: { history: HistoryPoint[]; goal: number; range: Range; setRange: (r: Range) => void; sov: number }) {
  const boxRef = React.useRef<HTMLDivElement>(null);
  const [W, setW] = React.useState(640);
  React.useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = (w: number) => setW(Math.max(240, Math.round(w)));
    measure(el.clientWidth || 640);
    if (typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const ro = new ResizeObserver(([e]) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => measure(e.contentRect.width));
    });
    ro.observe(el);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [history.length]);
  const { pts: pts0, empty } = pointsInRange(history, range);
  const H = 260, padL = 44, padR = 16, padT = 16, padB = 28;
  const peak = Math.max(goal > 0 ? goal : 0, ...pts0.map(p => p.sov));
  const { max: maxY, ticks } = yAxis(peak);
  const n = pts0.length;
  const x = (i: number) => (n <= 1 ? (padL + W - padR) / 2 : padL + (i / (n - 1)) * (W - padL - padR));
  const y = (v: number) => padT + (1 - v / maxY) * (H - padT - padB);
  const line = pts0.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.sov).toFixed(1)}`).join(' ');
  const lowIdx = n > 2 ? pts0.reduce((b, p, i) => (p.sov < pts0[b].sov ? i : b), 0) : -1;
  const showLow = lowIdx >= 0 && lowIdx < n - 1 && pts0[lowIdx].sov < pts0[n - 1].sov;
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - padL - padR) / 72))));
  const isToday = n > 0 && new Date(pts0[n - 1].t).toDateString() === new Date().toDateString();
  const [hover, setHover] = React.useState<number | null>(null);
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (n === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    let best = 0;
    pts0.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
    setHover(best);
  };
  const hp = hover != null ? pts0[hover] : null;
  const last = n > 0 ? pts0[n - 1] : null;
  return (
    <section className="v3-card v3-chart-card v3-rise" aria-labelledby="v3-chart-t">
      <div className="v3-card-head">
        <div><h2 id="v3-chart-t" className="v3-card-title">Share of voice over time</h2></div>
        <div className="v3-seg" role="group" aria-label="Chart range">
          {(['7d', '21d', '90d'] as Range[]).map(r => (
            <button key={r} type="button" aria-pressed={range === r} className={range === r ? 'on' : ''} onClick={() => setRange(r)}>
              {r === '7d' ? '7 days' : r === '21d' ? '3 weeks' : '90 days'}
            </button>
          ))}
        </div>
      </div>
      {history.length === 0 ? (
        <p className="v3-empty">Your chart starts after the first scan.</p>
      ) : (
        <div ref={boxRef} className="v3-chart-box">
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="v3-chart" role="img"
            aria-label={`Share of voice, ${plural(n, 'scan')}, latest ${sov}%`} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
            {ticks.map(t => (
              <g key={t}>
                <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke="var(--v3-line-soft)" />
                <text x={padL - 10} y={y(t) + 4} textAnchor="end" className="v3-chart-tick" data-tick={t}>{t}%</text>
              </g>
            ))}
            {goal > 0 && <line className="v3-chart-goal-line" x1={padL} x2={W - padR} y1={y(goal)} y2={y(goal)} stroke="var(--v3-ink)" strokeDasharray="5 5" strokeWidth={1.25} opacity={0.55} />}
            {n > 1 && <path className="v3-chart-line" d={line} fill="none" stroke="var(--v3-accent)" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />}
            {pts0.map((p, i) => (i === n - 1 || (showLow && i === lowIdx) || n > 30) ? null
              : <circle key={`${p.t}-${i}`} cx={x(i)} cy={y(p.sov)} r={3.5} fill="var(--v3-accent)" />)}
            {showLow && <circle cx={x(lowIdx)} cy={y(pts0[lowIdx].sov)} r={4.5} fill="var(--v3-surface)" stroke="#8A8A9A" strokeWidth={2} />}
            {last && <circle cx={x(n - 1)} cy={y(last.sov)} r={5.5} fill="var(--v3-surface)" stroke="var(--v3-accent)" strokeWidth={3} />}
            {hp && <line x1={x(hover as number)} x2={x(hover as number)} y1={padT} y2={y(0)} stroke="var(--v3-line-btn)" />}
            {pts0.map((p, i) => (i % labelEvery === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= labelEvery)
              ? <text key={`x-${p.t}-${i}`} x={x(i)} y={H - 6} textAnchor={n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} className="v3-chart-tick">{fmtDay(p.t)}</text>
              : null)}
          </svg>
          {goal > 0 && <span className="v3-chart-goal" style={{ left: padL + 8, top: y(goal) }}>Goal {goal}%</span>}
          {showLow && <span className="v3-chart-low" style={{ left: x(lowIdx), top: y(pts0[lowIdx].sov) }}>Low {pts0[lowIdx].sov}%</span>}
          {last && <span className="v3-chart-today" style={{ right: Math.max(0, W - x(n - 1) - 12), top: y(last.sov) }}>{last.sov}% {isToday ? 'today' : 'latest'}</span>}
          {hp && <div className="v3-chart-hover" style={{ left: x(hover as number), top: y(hp.sov) - 14 }}><b>{hp.sov}%</b>{fmtDay(hp.t)}</div>}
          {empty && <p className="v3-chart-note">No scans in this range, showing the latest.</p>}
        </div>
      )}
    </section>
  );
}

/* ─────────────────────────── rank + sites ─────────────────────────── */

type RivalRowIn = { name: string; sov: number; d?: number; me?: boolean; raw?: string };

function RankCard({ rows, website }: { rows: RivalRowIn[]; website?: string }) {
  const max = Math.max(1, ...rows.map(r => r.sov));
  const meIdx = rows.findIndex(r => r.me);
  const ahead = meIdx > 0 ? rows[meIdx - 1] : null;
  const leading = leadsRivals(rows);
  const labeled = rows.map(r => (r.me ? { name: r.name, domain: cleanDomain(website) } : rivalLabel(r.raw || r.name, r.name)));
  return (
    <section className="v3-card v3-rise" aria-labelledby="v3-rivals-t">
      <div className="v3-block-head">
        <h2 id="v3-rivals-t" className="v3-card-title">Your rank</h2>
        <Link href="/dashboard/competitors" className="v3-link">Rivals <V3Icon name="chevron-right" size={14} /></Link>
      </div>
      {rows.length === 0 ? (
        <p className="v3-empty">No rivals tracked yet. Add competitors on the <Link href="/dashboard/competitors" className="v3-link">Competitors</Link> page.</p>
      ) : (
        <>
          {meIdx >= 0 && (
            <div className="v3-rank2-big">
              <b>#{meIdx + 1} of {rows.length}</b>
              <span>{ahead ? <><strong>{pts(Math.max(1, ahead.sov - rows[meIdx].sov))}</strong> to pass {labeled[meIdx - 1].name}.</> : leading ? 'You lead your tracked rivals.' : 'Tied with your tracked rivals.'}</span>
            </div>
          )}
          <ol className="v3-list2">
            {rows.map((r, i) => (
              <li key={`${r.name}-${i}`} className={r.me ? 'me' : ''}>
                <span className="v3-list2-n">{i + 1}</span>
                <span className="v3-list2-body">
                  <span className="v3-list2-name" title={labeled[i].name}>{labeled[i].name}{r.me && <span className="v3-pill-you">You</span>}</span>
                  {labeled[i].domain && <span className="v3-list2-sub">{labeled[i].domain}</span>}
                </span>
                <span className="v3-list2-bar" aria-hidden="true">{r.sov > 0 && <i className="v3-fill" style={{ width: `${(r.sov / max) * 100}%` }} />}</span>
                <span className="v3-list2-v">{r.sov}%</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

function TrustedSites({ sources, ownHost }: { sources: { d: string; n: number; share: number }[]; ownHost: string }) {
  const rows = sources.slice(0, 5);
  const max = Math.max(1, ...rows.map(r => r.n));
  return (
    <section className="v3-card v3-rise" aria-labelledby="v3-sites-t">
      <div className="v3-block-head v3-block-head-top">
        <div>
          <h2 id="v3-sites-t" className="v3-card-title">Sites AI trusts for your category</h2>
          <p className="v3-card-sub">The domains quoted most in your last scan.</p>
        </div>
        <Link href="/dashboard/citations" className="v3-link">All sources <V3Icon name="chevron-right" size={14} /></Link>
      </div>
      {rows.length === 0 ? (
        <p className="v3-empty">No cited sites in the last scan.</p>
      ) : (
        <ol className="v3-list2 v3-sites2">
          {rows.map((s, i) => {
            const own = !!ownHost && (s.d === ownHost || s.d.endsWith('.' + ownHost));
            return (
              <li key={s.d} className={own ? 'me' : ''}>
                <span className="v3-list2-n">{i + 1}</span>
                <span className="v3-list2-body"><span className="v3-list2-name" title={s.d}>{s.d}{own && <span className="v3-pill-you">You</span>}</span></span>
                <span className="v3-list2-bar" aria-hidden="true"><i className="v3-fill" style={{ width: `${(s.n / max) * 100}%` }} /></span>
                <span className="v3-list2-v wide">{s.n} cite{s.n === 1 ? '' : 's'}</span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/* ─────────────────────────── buyer questions ─────────────────────────── */

function BuyerQuestions({ grid, engineNames }: { grid: { q: string; engines: Record<string, boolean | null> }[]; engineNames: string[] }) {
  const [mode, setMode] = React.useState<'win' | 'miss'>('miss');
  const [all, setAll] = React.useState(false);
  // Columns: every engine in the score, in the app's order.
  const inGrid = new Set(grid.flatMap(g => Object.keys(g.engines)));
  const cols = ALL_ENGINES.filter(e => inGrid.has(e) || (inGrid.size === 0 && engineNames.includes(e)));
  const rows = grid.map(g => {
    const answered = cols.filter(e => g.engines[e] != null);
    const named = answered.filter(e => g.engines[e]).length;
    // Same rule as the Query Tracker's status column (see lib/prompt-status).
    return { ...g, named, answered: answered.length, winning: promptStatus(named, answered.length) === 'winning' };
  });
  const counts = { win: rows.filter(r => r.winning).length, miss: rows.filter(r => !r.winning).length };
  const list = rows.filter(r => (mode === 'win' ? r.winning : !r.winning))
    .sort((a, b) => (mode === 'win' ? b.named - a.named : a.named - b.named));
  const shown = all ? list : list.slice(0, QUESTIONS_SHOWN);
  const total = rows.length;
  return (
    <section className="v3-card v3-rise" aria-labelledby="v3-q-t">
      <div className="v3-card-head">
        <div>
          <h2 id="v3-q-t" className="v3-card-title">Buyer questions</h2>
          <p className="v3-card-sub">Winning means AI named you in at least {WINNING_RATE}% of answers in the last scan. <Link href="/dashboard/prompts" className="v3-link">Prompts</Link> shows the 30-day rate.</p>
        </div>
        <div className="v3-seg" role="group" aria-label="Question filter">
          <button type="button" aria-pressed={mode === 'win'} className={mode === 'win' ? 'on' : ''} onClick={() => { setMode('win'); setAll(false); }}>Winning {counts.win}</button>
          <button type="button" aria-pressed={mode === 'miss'} className={mode === 'miss' ? 'on' : ''} onClick={() => { setMode('miss'); setAll(false); }}>Missing {counts.miss}</button>
        </div>
      </div>
      {total > 0 && (
        <div className="v3-qsum" data-testid="questions-summary">
          <span className="v3-qsum-t">You win {counts.win} of {plural(total, 'buyer question')} in the last scan.{counts.miss > 0 ? ` ${counts.miss} to go.` : ''}</span>
          <span className="v3-qsum-bar" role="img" aria-label={`${counts.win} of ${total} buyer questions won`}><i className="v3-fill" style={{ width: `${(counts.win / total) * 100}%` }} /></span>
          <span className="v3-qsum-n">{counts.win}/{total}</span>
        </div>
      )}
      {list.length === 0 ? (
        <p className="v3-empty">{mode === 'win' ? 'No questions won yet. Start with the fixes list.' : 'You are winning every tracked question.'}</p>
      ) : (
        <div className="v3-table-scroll">
          <table className="v3-qtable">
            <thead>
              <tr>
                <th scope="col" className="q">Question</th>
                {cols.map(e => <th key={e} scope="col" className="c" title={e}><span className="v3-qth"><EngineMark name={e} size={20} /><span>{e}</span></span></th>)}
                <th scope="col" className="a"><span className="v3-sr">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map(r => (
                <tr key={r.q}>
                  <th scope="row" className="q">{r.q}</th>
                  {cols.map(e => {
                    const v = r.engines[e];
                    const label = v == null ? 'no answer' : v ? 'named you' : 'did not name you';
                    return (
                      <td key={e} className="c">
                        <span className={'v3-st ' + (v == null ? 'na' : v ? 'yes' : 'no')} role="img" aria-label={`${e}: ${label}`} title={`${e}: ${label}`}>
                          {v === true && <V3Icon name="check" size={14} />}{v === false && '×'}
                        </span>
                      </td>
                    );
                  })}
                  <td className="a">
                    <Link className="v3-link" href={`/dashboard/prompt-details?q=${encodeURIComponent(r.q)}`}>{mode === 'win' ? 'See answers' : 'How to win'}</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="v3-qfoot">
        <div className="v3-qlegend">
          <span><span className="v3-st yes" aria-hidden="true"><V3Icon name="check" size={14} /></span>Named you</span>
          <span><span className="v3-st no" aria-hidden="true">×</span>Did not name you</span>
          <span><span className="v3-st na" aria-hidden="true" />No answer</span>
          {list.length > 0 && <span>Showing {shown.length} of {list.length}</span>}
        </div>
        {list.length > QUESTIONS_SHOWN && (
          <button type="button" className="v3-btn v3-btn-secondary" onClick={() => setAll(a => !a)} aria-expanded={all}>
            {all ? 'Show fewer' : `Show all ${list.length}`}
          </button>
        )}
      </div>
    </section>
  );
}

/* ─────────────────────────── page ─────────────────────────── */

function Header({ date, children, sub, actions }: { date: string; children: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header className="v3-ov-head">
      <div className="v3-ov-head-copy">
        <p className="v3-ov-date">{date}</p>
        <h1 className="v3-large-title">{children}</h1>
        {sub && <p className="v3-ov-lede">{sub}</p>}
      </div>
      {actions && <div className="v3-ov-actions">{actions}</div>}
    </header>
  );
}

function greeting(name?: string | null) {
  const h = new Date().getHours();
  const part = h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const first = String(name || '').trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

function Wins({ items }: { items: { icon: 'trophy' | 'check-circle' | 'target' | 'arrow-up'; text: string }[] }) {
  if (items.length === 0) return null;
  return (
    <div className="v3-wins" aria-label="Wins">
      <span className="v3-wins-k">Wins</span>
      {items.map(w => <span key={w.text} className="v3-win"><V3Icon name={w.icon} size={16} />{w.text}</span>)}
    </div>
  );
}

export default function OverviewV3() {
  const { data, loading, error, retry } = useOverviewData(FILTERS);
  const { selectedBrand, selectedBrandLocked, refreshBrands, plan } = useBrands();
  const brandRec = selectedBrand as Record<string, unknown> | null;
  const brandPlatforms = brandRec?.platforms;
  const engineNames: string[] = Array.isArray(brandPlatforms) && brandPlatforms.length > 0
    ? (brandPlatforms as string[]).filter(p => ALL_ENGINES.includes(p))
    : getPlanPlatforms(plan);
  const engineList = listShort(engineNames.length > 0 ? engineNames : ALL_ENGINES, 9);
  const { live, startRun, pct } = useRun();
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);
  const [range, setRange] = React.useState<Range>('21d');
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const { user } = useAuth();
  const hello = greeting(user?.name);
  const isAdmin = user?.role === 'admin';
  const role = String((brandRec as { role?: unknown } | null)?.role || '');

  const download = async () => {
    setBusy(true);
    try { await downloadBrandReport(selectedBrand?.id, selectedBrand?.name, toast); } finally { setBusy(false); }
  };

  if (loading) {
    return (
      <div className="v3-page" aria-busy="true">
        <Header date={today}>{hello}</Header>
        <div className="v3-skel-grid"><div className="v3-skel" /><div className="v3-skel" /></div>
        <div className="v3-skel" style={{ height: 150 }} />
      </div>
    );
  }
  if (error) {
    return (
      <div className="v3-page">
        <Header date={today}>We could not load your data</Header>
        <div className="v3-card v3-empty-card">
          <p>{error}</p>
          <button type="button" className="v3-btn v3-btn-primary" onClick={() => retry()}>Try again</button>
        </div>
      </div>
    );
  }
  if (!data || !data.hasReal) {
    return (
      <div className="v3-page">
        <Header date={today} sub="Add your brand to see how often AI names you.">{hello}</Header>
        <div className="v3-card v3-empty-card">
          <p>We ask {engineList} about your category and show how often they name you.</p>
          <p className="v3-dim">Use &ldquo;Add brand&rdquo; in the brand menu to begin.</p>
        </div>
      </div>
    );
  }

  const d = data;
  const runBtn = (
    <button type="button" className="v3-btn v3-btn-primary" onClick={() => startRun(false)} disabled={live.running || selectedBrandLocked}>
      {live.running ? <>Scanning… {pct}%</> : <><V3Icon name="play" size={16} /> Run your first scan</>}
    </button>
  );
  if (d.noData) {
    return (
      <div className="v3-page">
        <Header date={today} sub={`We will ask ${engineList} your ${plural(d.promptCount, 'tracked question')} and show where ${d.brandName} shows up.`}>
          Run your first scan for {d.brandName}
        </Header>
        <div className="v3-card v3-empty-card">
          <p>A scan takes a few minutes. You can leave this page while it runs.</p>
          {runBtn}
        </div>
      </div>
    );
  }

  const engines = applyEngineAccess(d.engines || [], trackedEngines(brandPlatforms, plan));
  const best = bestEngine(engines);
  const weakest = weakestEngine(engines);
  const noAnswerEngines = engines.filter(e => e.state !== 'ok');
  const failEngines = engines.filter(e => e.failed > 0).map(e => e.name);
  const failItems: WhyItem[] = noAnswerEngines.map(e => ({ engine: e.name, text: e.failure?.text || '', detail: e.failure?.detail }));

  const hasPrev = d.hasPrev ?? d.runCount >= 2;
  // Shared score rule (run-sov): no answer came back means no score.
  const noAnswers = d.score ? d.score.sov == null && d.score.asked > 0 : d.answersOk === 0;
  const trendLine = noAnswers
    ? 'Your last scan returned no answers. Check Engine details and run it again.'
    : !hasPrev
    ? 'This is your first scan, so there is nothing to compare yet.'
    : d.sovDelta > 0 ? `Up ${pts(d.sovDelta)} since your last scan.`
    : d.sovDelta < 0 ? `Down ${pts(Math.abs(d.sovDelta))} since your last scan.`
    : 'Same as your last scan.';
  const bestLine = best ? ` ${best.name} names you in ${best.sov}% of answers.` : '';
  const weakLine = weakest ? ` ${weakest.name} is your weakest at ${weakest.sov}%.` : '';

  const history = d.history || [];
  const { pts: rangePts } = pointsInRange(history, range);
  const since = sinceLine(rangePts);

  const goal = Number(brandRec?.goal) || 0;

  // Wins: only things that are true in the last scan.
  const meIdx = d.competitors.findIndex(c => c.me);
  const grid = d.grid || [];
  const won = grid.filter(g => {
    const vals = Object.values(g.engines).filter(v => v != null);
    return promptStatus(vals.filter(Boolean).length, vals.length) === 'winning';
  }).length;
  const wins: { icon: 'trophy' | 'check-circle' | 'target' | 'arrow-up'; text: string }[] = [];
  if (meIdx === 0 && leadsRivals(d.competitors)) wins.push({ icon: 'trophy', text: `#1 of ${d.competitors.length} against your rivals` });
  if (won > 0) wins.push({ icon: 'check-circle', text: `${plural(won, 'buyer question')} won in the last scan` });
  if (d.accuracyRate != null && Math.round(d.accuracyRate) >= 90) wins.push({ icon: 'check-circle', text: `Facts right ${Math.round(d.accuracyRate)}%` });
  if (goal > 0 && !noAnswers && d.sov >= goal) wins.push({ icon: 'target', text: `Goal of ${goal}% hit` });

  return (
    <div className="v3-page v3-ov">
      <Header
        date={today}
        sub={<>{trendLine}{bestLine}{weakLine}</>}
        actions={<>
          <button type="button" className="v3-btn v3-btn-secondary" onClick={download} disabled={busy}>
            <V3Icon name="download" size={16} />{busy ? 'Preparing…' : 'Report'}
          </button>
          <Link href="/dashboard/recommendations" className="v3-btn v3-btn-primary">See what to fix</Link>
        </>}
      >
        {hello}
      </Header>

      <Wins items={wins} />

      {live.running && <p className="v3-note"><span className="v3-dot live" /> A scan is running. These numbers update as results come in.</p>}

      <div className="v3-ov-top">
        <HeroCard
          sov={d.sov}
          delta={d.sovDelta}
          first={!hasPrev}
          noAnswers={noAnswers}
          mentions={d.mentionsOk ?? d.totalM}
          total={d.answersTotal ?? d.totalQ}
          failed={d.answersFailed ?? 0}
          failEngines={failEngines}
          failItems={failItems}
          accuracy={d.accuracyRate}
          positive={d.positivePct ?? null}
          history={history}
          since={since}
          brandId={selectedBrand?.id}
          brandGoal={goal}
          onSaved={refreshBrands}
          showDetail={isAdmin}
        />
        <Moves brandId={selectedBrand?.id} readOnly={role === 'viewer'} />
      </div>

      {engines.length > 0 && <EngineCards engines={engines} showDetail={isAdmin} />}

      <SovChart history={history} goal={goal} range={range} setRange={setRange} sov={d.sov} />

      <div className="v3-ov-pair">
        <RankCard rows={d.competitors} website={d.website} />
        <TrustedSites sources={d.sources} ownHost={cleanDomain(d.website).split('/')[0]} />
      </div>

      <BuyerQuestions grid={grid} engineNames={engineNames} />
    </div>
  );
}
