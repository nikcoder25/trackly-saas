'use client';
// Answers tab (was Mentions + Results): every answer of one scan for the
// selected client, with the exact words one click away.

import * as React from 'react';
import { useSearchParams } from 'next/navigation';
import { useRun } from '@/contexts/RunContext';
import {
  ANSWER_STATE_LABEL, answerState, answerTone, failedByEngine, formatShortDate, hasPositions, highlightParts,
  nameList, plainAnswer, PA_TABS, type AnswerState,
} from '@/lib/prompts-answers';
import type { ScanScore } from '@/lib/run-sov';
import { V3Icon } from '../icons';
import { EngineIcon } from './EngineIcon';
import {
  PageHeader, Pager, SearchBox, SelectBox, TabSkeleton, ErrorCard, EmptyCard, usePaging, useScopedJson,
  downloadCsv, fileSlug, useNote, useClient,
} from './common';

export interface Answer {
  i: number; query: string; platform: string; mentioned: boolean; recommended: boolean;
  sentiment: string | null; position: number | null; error?: boolean; errorMessage?: string; status?: string; text: string;
}
export interface AnswersPayload {
  brand: { id: string; name: string; aliases: string[]; canEdit: boolean };
  scans: Array<{ id: string; time: string }>;
  run: { id: string; time: string; prompts: number } | null;
  answers: Answer[];
  score: ScanScore;
  prevScore: ScanScore | null;
}

export function useAnswers(brandId: string | undefined, runId: string) {
  const url = brandId ? `/api/brands/${encodeURIComponent(brandId)}/answers${runId ? `?run=${encodeURIComponent(runId)}` : ''}` : null;
  return useScopedJson<AnswersPayload>(url);
}

/** Scan picker: "Dec 22, 3:44 PM, latest scan". */
export function ScanPicker({ scans, value, onChange }: { scans: AnswersPayload['scans']; value: string; onChange: (id: string) => void }) {
  if (!scans.length) return null;
  return (
    <span className="pa-select pa-scan">
      <V3Icon name="clock" size={16} />
      <select aria-label="Scan" value={value || scans[0].id} onChange={e => onChange(e.target.value === scans[0].id ? '' : e.target.value)}>
        {scans.map((s, i) => (
          <option key={s.id} value={s.id}>{formatShortDate(s.time) || 'Scan'}{i === 0 ? ', latest scan' : ''}</option>
        ))}
      </select>
      <V3Icon name="chevron-down" size={16} />
    </span>
  );
}

export function ResultChip({ state }: { state: AnswerState }) {
  return (
    <span className={`pa-chip pa-chip-${state}`}>
      {state === 'recommended' && <V3Icon name="check" size={12} />}
      {ANSWER_STATE_LABEL[state]}
    </span>
  );
}

export function ToneDot({ a }: { a: Answer }) {
  const t = answerTone(a);
  if (!t) return null;
  return <span className={`pa-tone pa-tone-${t}`}>{t === 'positive' ? 'Positive' : t === 'negative' ? 'Negative' : 'Neutral'}</span>;
}

export function Highlighted({ text, names }: { text: string; names: string[] }) {
  return <>{highlightParts(text, names).map((p, i) => p.hit ? <mark key={i} className="pa-mark">{p.t}</mark> : <React.Fragment key={i}>{p.t}</React.Fragment>)}</>;
}

type Filter = 'all' | 'named' | 'not_named' | 'recommended' | 'failed';
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' }, { id: 'named', label: 'Named' }, { id: 'not_named', label: 'Not named' },
  { id: 'recommended', label: 'Recommended' }, { id: 'failed', label: 'Failed' },
];

function matches(f: Filter, s: AnswerState) {
  if (f === 'all') return true;
  if (f === 'named') return s === 'named' || s === 'recommended';
  return s === f;
}

export default function AnswersTab() {
  const selectedBrand = useClient();
  const { startRun, live } = useRun();
  const sp = useSearchParams();
  const brandId = selectedBrand.id;
  const [runId, setRunId] = React.useState('');
  const [filter, setFilter] = React.useState<Filter>('all');
  const [prompt, setPrompt] = React.useState('');
  const [engine, setEngine] = React.useState('');
  const [q, setQ] = React.useState('');
  const [open, setOpen] = React.useState<number | null>(null);
  const note = useNote();

  // A new client starts clean: no filter or open row carries over.
  React.useEffect(() => { setRunId(''); setFilter('all'); setPrompt(''); setEngine(''); setQ(''); setOpen(null); }, [brandId]);
  // Deep link from Proof: ?open=<row>&run=<scan>.
  React.useEffect(() => {
    const o = sp?.get('open'); const r = sp?.get('run'); const pr = sp?.get('prompt');
    // From a fix's Proof link: ?engine=<name>&filter=not_named|failed|...
    const en = sp?.get('engine'); const fl = sp?.get('filter');
    if (r) setRunId(r);
    if (en) setEngine(en);
    if (fl && FILTERS.some(f => f.id === fl)) setFilter(fl as Filter);
    // From a live-run toast ("see the answers for this prompt").
    if (pr) setPrompt(pr);
    if (o && /^\d+$/.test(o)) setOpen(Number(o));
  }, [sp]);

  const { data, loading, error, reload } = useAnswers(brandId, runId);
  const answers = React.useMemo(() => data?.answers ?? [], [data]);
  const names = React.useMemo(() => nameList(data?.brand.name || '', data?.brand.aliases), [data]);

  const engines = React.useMemo(() => [...new Set(answers.map(a => a.platform))], [answers]);
  const prompts = React.useMemo(() => [...new Set(answers.map(a => a.query))], [answers]);
  const counts = React.useMemo(() => {
    const c: Record<Filter, number> = { all: answers.length, named: 0, not_named: 0, recommended: 0, failed: 0 };
    for (const a of answers) { const s = answerState(a); for (const f of FILTERS) if (f.id !== 'all' && matches(f.id, s)) c[f.id]++; }
    return c;
  }, [answers]);

  const rows = React.useMemo(() => {
    const needle = q.trim().toLowerCase();
    return answers.filter(a => matches(filter, answerState(a))
      && (!prompt || a.query === prompt) && (!engine || a.platform === engine)
      && (!needle || a.query.toLowerCase().includes(needle) || a.platform.toLowerCase().includes(needle) || a.text.toLowerCase().includes(needle)));
  }, [answers, filter, prompt, engine, q]);
  const paging = usePaging(rows.length, `${brandId}|${runId}|${filter}|${prompt}|${engine}|${q}`);
  const pageRows = rows.slice(paging.from, paging.to);
  const showPos = hasPositions(answers);

  // Open a deep-linked row on its page.
  React.useEffect(() => {
    if (open == null) return;
    const idx = rows.findIndex(r => r.i === open);
    if (idx >= 0) paging.setPage(Math.floor(idx / paging.size) + 1);
  }, [open, rows.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const failed = React.useMemo(() => failedByEngine(answers), [answers]);
  const failedPairs = React.useMemo(() => answers.filter(a => answerState(a) === 'failed').map(a => ({ platform: a.platform, query: a.query })), [answers]);
  const isLatest = !runId || runId === data?.scans[0]?.id;

  const retryFailed = () => {
    if (!data?.run || !failedPairs.length || live.running) return;
    // startRun shows the credit check first (cost = one credit per answer)
    // and does nothing unless the user confirms there.
    startRun(false, { pairs: failedPairs, mergeIntoRunId: data.run.id, brandId: data.brand.id });
  };

  const exportCsv = () => {
    if (!data) return;
    downloadCsv(`${fileSlug(data.brand.name)}-answers.csv`, [
      ['Client', 'Scan', 'Engine', 'Prompt', 'Result', 'Tone', 'Position', 'Answer'],
      ...rows.map(a => [data.brand.name, formatShortDate(data.run?.time), a.platform, a.query, ANSWER_STATE_LABEL[answerState(a)],
        answerTone(a) || '', a.position ?? '', answerState(a) === 'failed' ? (a.errorMessage || 'Failed') : plainAnswer(a.text)]),
    ]);
  };
  const exportPdf = async () => {
    if (!data) return;
    const res = await fetch(`/api/brands/${encodeURIComponent(data.brand.id)}/report/pdf`, { credentials: 'include' });
    if (!res.ok) { const b = await res.json().catch(() => ({})); note.show((b as { error?: string }).error || 'The PDF could not be made.', true); return; }
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${fileSlug(data.brand.name)}-ai-visibility.pdf`;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  };

  const tab = PA_TABS[1];
  const score = data?.score;
  const recommended = answers.filter(a => answerState(a) === 'recommended').length;

  return (
    <div className="v3-page pa-page" data-tab="answers">
      <PageHeader title="Answers" blurb={tab.blurb} actions={data && data.scans.length > 0 ? (
        <>
          <ScanPicker scans={data.scans} value={runId} onChange={id => { setRunId(id); setOpen(null); }} />
          <button type="button" className="v3-btn pa-quiet" onClick={exportCsv}>Export CSV</button>
          <button type="button" className="v3-btn pa-quiet" onClick={exportPdf}>Export PDF</button>
        </>
      ) : undefined} />
      {note.el}

      {loading ? <TabSkeleton label="Loading answers" /> : error ? <ErrorCard message={error} onRetry={reload} /> : !data?.run ? (
        <EmptyCard title="No answers yet" body="Answers show here after this client's first scan." />
      ) : (
        <>
          <div className="pa-cards" aria-label="This scan">
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Named in</span>
              <span className="pa-kpi-v"><b>{score?.found ?? 0}</b><small>of {score?.answered ?? 0} answers</small></span>
              <span className="pa-kpi-s good">{score?.sov != null ? `${score.sov}%` : 'No answers in this scan'}{score && score.failed > 0 ? <span className="pa-dim">, failed not counted</span> : null}</span>
            </div>
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Recommended</span>
              <span className="pa-kpi-v"><b>{score && score.answered > 0 ? `${Math.round((recommended / score.answered) * 100)}%` : '0%'}</b></span>
              <span className="pa-kpi-s">{recommended} of {score?.answered ?? 0} answers</span>
            </div>
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Engines asked</span>
              <span className="pa-kpi-v"><b>{engines.length}</b></span>
              <span className="pa-kpi-s">{data.run.prompts} prompt{data.run.prompts === 1 ? '' : 's'} each</span>
            </div>
            {score && score.failed > 0 ? (
              <div className="pa-kpi pa-kpi-warn" data-testid="pa-failed-card">
                <span className="pa-kpi-k">Failed</span>
                <span className="pa-kpi-v"><b>{score.failed}</b><small>answer{score.failed === 1 ? '' : 's'} failed</small></span>
                <span className="pa-kpi-s pa-fail-row">
                  <span>{failed.map(([e, n]) => `${e} ${n}`).join(', ')}</span>
                  {isLatest && data.brand.canEdit && (
                    <button type="button" data-owner-only="" className="pa-link-quiet" onClick={retryFailed} disabled={live.running}>Retry failed</button>
                  )}
                </span>
              </div>
            ) : (
              <div className="v3-card pa-kpi">
                <span className="pa-kpi-k">Failed</span>
                <span className="pa-kpi-v"><b>0</b><small>answers failed</small></span>
                <span className="pa-kpi-s">Every engine answered</span>
              </div>
            )}
          </div>

          <div className="pa-toolbar">
            <div className="pa-pills" role="group" aria-label="Show">
              {FILTERS.map(f => (
                <button key={f.id} type="button" className={'pa-pill' + (filter === f.id ? ' on' : '')} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                  {f.label}{f.id === 'all' ? ` ${counts.all}` : counts[f.id] ? ` ${counts[f.id]}` : ''}
                </button>
              ))}
            </div>
            <div className="pa-tools">
              <SelectBox label="Prompt" value={prompt} onChange={setPrompt}>
                <option value="">All prompts</option>
                {prompts.map(p => <option key={p} value={p}>{p}</option>)}
              </SelectBox>
              <SelectBox label="Engine" value={engine} onChange={setEngine}>
                <option value="">All engines</option>
                {engines.map(e => <option key={e} value={e}>{e}</option>)}
              </SelectBox>
              <SearchBox label="Search answers" value={q} onChange={setQ} />
            </div>
          </div>

          <div className="v3-card pa-tcard">
            {rows.length === 0 ? (
              <p className="pa-none">No answers match these filters.</p>
            ) : (
              <table className="v3-table pa-t pa-t-answers">
                <thead>
                  <tr>
                    <th scope="col" className="pa-c-eng">Engine</th>
                    <th scope="col" className="pa-c-prompt">Prompt</th>
                    <th scope="col" className="pa-c-res">Result</th>
                    <th scope="col" className="pa-c-tone">Tone</th>
                    {showPos && <th scope="col" className="pa-c-pos">Position</th>}
                    <th scope="col" className="pa-c-date">Date</th>
                    <th scope="col" className="pa-c-x"><span className="v3-sr">Full answer</span></th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map(a => {
                    const s = answerState(a);
                    const isOpen = open === a.i;
                    const detailId = `pa-ans-${a.i}`;
                    return (
                      <React.Fragment key={a.i}>
                        <tr className={isOpen ? 'open' : ''} onClick={() => setOpen(isOpen ? null : a.i)}>
                          <td className="pa-c-eng"><span className="pa-eng"><EngineIcon name={a.platform} />{a.platform}</span></td>
                          <td className="pa-c-prompt">{a.query}</td>
                          <td className="pa-c-res"><ResultChip state={s} /></td>
                          <td className="pa-c-tone"><ToneDot a={a} /></td>
                          {showPos && <td className="pa-c-pos v3-num">{a.position ?? ''}</td>}
                          <td className="pa-c-date">{formatShortDate(data.run?.time)}</td>
                          <td className="pa-c-x">
                            <button type="button" className="pa-xp" aria-expanded={isOpen} aria-controls={detailId}
                              aria-label={isOpen ? 'Hide full answer' : 'Show full answer'}
                              onClick={e => { e.stopPropagation(); setOpen(isOpen ? null : a.i); }}>
                              <V3Icon name="chevron-down" size={18} className={isOpen ? 'pa-rot' : ''} />
                            </button>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="pa-detail-row">
                            <td colSpan={showPos ? 7 : 6} id={detailId}>
                              <div className="pa-answer" data-testid="pa-answer">
                                {s === 'failed' ? (
                                  <>
                                    <span className="pa-answer-k">Why it failed</span>
                                    <p className="pa-answer-t">{a.platform} did not answer{a.errorMessage ? `: ${a.errorMessage}` : '.'} This answer is not counted in the score.</p>
                                  </>
                                ) : (
                                  <>
                                    <span className="pa-answer-k">Full answer</span>
                                    <div className="pa-answer-t">
                                      {plainAnswer(a.text).split(/\n+/).map((para, i) => <p key={i}><Highlighted text={para} names={names} /></p>)}
                                      {!a.text && <p className="pa-dim">The engine answered but the text was not saved for this scan.</p>}
                                    </div>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
            <Pager total={rows.length} p={paging} noun="answers" />
          </div>
        </>
      )}
    </div>
  );
}
