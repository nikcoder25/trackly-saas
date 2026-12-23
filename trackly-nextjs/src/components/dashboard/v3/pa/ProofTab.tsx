'use client';
// Proof tab: the quotes from one scan that name the selected client, ready
// to copy or add to the client's report.

import { points } from '@/lib/plural';
import * as React from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { answerState, answerTone, formatShortDate, nameList, quoteFor, pickFeatured, quoteStrength, toneCounts, PA_TABS } from '@/lib/prompts-answers';
import { EngineIcon } from './EngineIcon';
import { PageHeader, Seg, SelectBox, TabSkeleton, ErrorCard, EmptyCard, usePaging, Pager, sendJson, useNote, downloadCsv, fileSlug, useClient } from './common';
import { useAnswers, ScanPicker, ResultChip, ToneDot, Highlighted, type Answer } from './AnswersTab';

/** Full sentences before list items and long titles; heading fragments last. */
const STRENGTH = { full: 0, short: 1, fragment: 2 } as const;

/** Best first: recommended, then positive, then neutral; then full sentences, shorter first. */
function rank(a: Answer): number {
  const s = answerState(a);
  const t = answerTone(a);
  return (s === 'recommended' ? 0 : 10) + (t === 'positive' ? 0 : t === 'neutral' ? 1 : 2);
}

export default function ProofTab() {
  const selectedBrand = useClient();
  const brandId = selectedBrand.id;
  const [runId, setRunId] = React.useState('');
  const [engine, setEngine] = React.useState('');
  const [result, setResult] = React.useState('');
  const [view, setView] = React.useState<'prompt' | 'all'>('prompt');
  const [added, setAdded] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);
  const note = useNote();
  React.useEffect(() => { setRunId(''); setEngine(''); setResult(''); setAdded(new Set()); }, [brandId]);
  // Deep link from a fix's Proof link: ?run=<scan>&engine=<name>.
  const sp = useSearchParams();
  React.useEffect(() => {
    const r = sp?.get('run'); const en = sp?.get('engine');
    if (r) setRunId(r);
    if (en) setEngine(en);
  }, [sp]);

  const { data, loading, error, reload } = useAnswers(brandId, runId);
  const names = React.useMemo(() => nameList(data?.brand.name || '', data?.brand.aliases), [data]);
  const answers = React.useMemo(() => data?.answers ?? [], [data]);
  const engines = React.useMemo(() => [...new Set(answers.map(a => a.platform))], [answers]);
  const named = React.useMemo(() => answers
    .filter(a => { const s = answerState(a); return s === 'named' || s === 'recommended'; })
    .map(a => ({ a, quote: quoteFor(a.text, names) }))
    .filter((x): x is { a: Answer; quote: string } => !!x.quote)
    .sort((x, y) => rank(x.a) - rank(y.a) || STRENGTH[quoteStrength(x.quote)] - STRENGTH[quoteStrength(y.quote)] || x.quote.length - y.quote.length), [answers, names]);

  const shown = React.useMemo(() => {
    const list = named.filter(x => (!engine || x.a.platform === engine) && (!result || (result === 'recommended' ? answerState(x.a) === 'recommended' : true)));
    if (view === 'all') return list;
    const seen = new Set<string>();
    return list.filter(x => (seen.has(x.a.query) ? false : (seen.add(x.a.query), true)));
  }, [named, engine, result, view]);
  // The featured quote is the best full sentence, else the next best quote of
  // the scan. A fragment under 6 words (a heading such as "Acme Customer
  // Experience.") is never featured: the card shows its empty state.
  const featuredAt = React.useMemo(() => pickFeatured(shown.map(x => x.quote)), [shown]);
  const featured = featuredAt >= 0 ? shown[featuredAt] : null;
  const rest = React.useMemo(() => shown.filter((_, i) => i !== featuredAt), [shown, featuredAt]);
  const paging = usePaging(rest.length, `${brandId}|${runId}|${engine}|${result}|${view}`);

  const tones = React.useMemo(() => toneCounts(answers), [answers]);
  const toneTotal = tones.positive + tones.neutral + tones.negative;
  const score = data?.score;
  const prev = data?.prevScore;
  const change = score?.sov != null && prev?.sov != null ? score.sov - prev.sov : null;
  const scanTime = formatShortDate(data?.run?.time);

  const keyOf = (a: Answer) => `${data?.run?.id}|${a.i}`;
  const addToReport = async (a: Answer, quote: string) => {
    if (!data || busy) return;
    setBusy(true);
    try {
      const r = await sendJson<{ duplicate?: boolean }>(`/api/brands/${encodeURIComponent(data.brand.id)}/report/items`, 'POST', {
        kind: 'mention',
        payload: { platform: a.platform, query: a.query, quote, sentiment: answerTone(a), recommended: answerState(a) === 'recommended', scanAt: data.run?.time || null, runId: data.run?.id || null },
      });
      setAdded(s => new Set(s).add(keyOf(a)));
      note.show(r.duplicate ? 'Already in the report.' : `Added to ${data.brand.name}'s report.`);
    } catch (e) {
      note.show((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const copy = async (quote: string) => {
    try { await navigator.clipboard.writeText(quote); note.show('Quote copied.'); } catch { note.show('Copy did not work in this browser.', true); }
  };
  const exportCsv = () => {
    if (!data) return;
    downloadCsv(`${fileSlug(data.brand.name)}-proof.csv`, [
      ['Client', 'Scan', 'Engine', 'Prompt', 'Result', 'Tone', 'Quote'],
      ...shown.map(x => [data.brand.name, scanTime, x.a.platform, x.a.query, answerState(x.a) === 'recommended' ? 'Named + Recommended' : 'Named', answerTone(x.a) || '', x.quote]),
    ]);
  };
  const openHref = (a: Answer) => `/dashboard/mentions?open=${a.i}${runId ? `&run=${encodeURIComponent(runId)}` : ''}${brandId ? `&brand=${encodeURIComponent(brandId)}` : ''}`;

  return (
    <div className="v3-page pa-page" data-tab="proof">
      <PageHeader title="Proof" blurb={PA_TABS[2].blurb} actions={data && data.scans.length > 0 ? (
        <>
          <ScanPicker scans={data.scans} value={runId} onChange={setRunId} />
          <button type="button" className="v3-btn pa-quiet" onClick={exportCsv}>Export CSV</button>
        </>
      ) : undefined} />
      {note.el}

      {loading ? <TabSkeleton label="Loading proof" /> : error ? <ErrorCard message={error} onRetry={reload} /> : !data?.run ? (
        <EmptyCard title="No quotes yet" body="Quotes show here after this client's first scan." />
      ) : (
        <>
          <div className="pa-cards">
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Named in, this scan</span>
              <span className="pa-kpi-v"><b>{score?.sov != null ? `${score.sov}%` : 'No answers'}</b><small>of answers</small></span>
              <span className={'pa-kpi-s' + (change && change > 0 ? ' good' : change && change < 0 ? ' bad' : '')}>
                {change == null ? 'First scan' : change === 0 ? 'Same as last scan' : `${change > 0 ? 'Up' : 'Down'} ${points(change)} since last scan`}
              </span>
            </div>
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Answers with your name</span>
              <span className="pa-kpi-v"><b>{score?.found ?? 0}</b><small>of {score?.answered ?? 0} answers</small></span>
              {score && score.failed > 0 && <span className="pa-kpi-s">{score.failed} failed, not counted</span>}
            </div>
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Scan size</span>
              <span className="pa-kpi-v"><b>{engines.length}</b><small>engines</small></span>
              <span className="pa-kpi-s">{data.run.prompts} prompts, {scanTime}</span>
            </div>
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Tone</span>
              <div className="pa-tonebar" role="img" aria-label={`Tone: ${tones.positive} positive, ${tones.neutral} neutral, ${tones.negative} negative`}>
                {toneTotal > 0 && (['positive', 'neutral', 'negative'] as const).map(t => tones[t] > 0 && (
                  <i key={t} className={`pa-tb-${t}`} style={{ width: `${(tones[t] / toneTotal) * 100}%` }} />
                ))}
              </div>
              <span className="pa-tonelegend">
                <span className="pa-tone pa-tone-positive">{tones.positive} positive</span>
                <span className="pa-tone pa-tone-neutral">{tones.neutral} neutral</span>
                <span className="pa-tone pa-tone-negative">{tones.negative} negative</span>
              </span>
            </div>
          </div>

          <div className="pa-toolbar">
            <div className="pa-tools">
              <SelectBox label="Engine" value={engine} onChange={setEngine}>
                <option value="">All engines</option>
                {engines.map(e => <option key={e} value={e}>{e}</option>)}
              </SelectBox>
              <SelectBox label="Result" value={result} onChange={setResult}>
                <option value="">All results</option>
                <option value="recommended">Named + Recommended</option>
              </SelectBox>
            </div>
            <Seg label="View" value={view} onChange={setView} options={[{ value: 'prompt', label: 'By prompt' }, { value: 'all', label: 'All rows' }]} />
          </div>

          {shown.length === 0 ? (
            <EmptyCard title="No quotes in this scan" body="No answer in this scan named this client. Pick an earlier scan, or check the Answers tab." />
          ) : (
            <>
              {!featured ? (
                <div data-testid="pa-featured-none">
                  <EmptyCard title="No full quote in this scan" body="The answers in this scan name this client only in a heading or a short label. Open an answer below to read it in full, or pick an earlier scan." />
                </div>
              ) : (
              <section className="v3-card pa-featured" aria-label="Featured quote">
                <div className="pa-featured-q">
                  <span className="pa-kpi-k">Featured quote</span>
                  <blockquote className="pa-quote"><Highlighted text={featured.quote} names={names} /></blockquote>
                </div>
                <div className="pa-featured-side">
                  <div className="pa-meta">
                    <span className="pa-eng"><EngineIcon name={featured.a.platform} />{featured.a.platform}</span>
                    <span className="pa-meta-row"><span className="pa-meta-k">Prompt</span><span>{featured.a.query}</span></span>
                    <span className="pa-meta-row"><span className="pa-meta-k">Result</span><ResultChip state={answerState(featured.a)} /></span>
                    <span className="pa-meta-row"><span className="pa-meta-k">Scan</span><span>{scanTime}</span></span>
                  </div>
                  <div className="pa-featured-actions">
                    <button type="button" className="v3-btn v3-btn-secondary" onClick={() => copy(featured.quote)}>Copy quote</button>
                    {data.brand.canEdit && (
                      <button type="button" className="v3-btn v3-btn-primary" disabled={busy || added.has(keyOf(featured.a))} onClick={() => addToReport(featured.a, featured.quote)}>
                        {added.has(keyOf(featured.a)) ? 'In the report' : 'Add to report'}
                      </button>
                    )}
                  </div>
                </div>
              </section>
              )}

              {rest.length > 0 && (
                <section className="v3-card pa-tcard" aria-labelledby="pa-more-t">
                  <h2 className="v3-card-title pa-tcard-title" id="pa-more-t">{featured ? 'More quotes from this scan' : 'Mentions in this scan'}</h2>
                  <table className="v3-table pa-t pa-t-proof">
                    <thead>
                      <tr>
                        <th scope="col" className="pa-c-eng">Engine</th>
                        <th scope="col" className="pa-c-prompt">Prompt and quote</th>
                        <th scope="col" className="pa-c-res">Result</th>
                        <th scope="col" className="pa-c-tone">Tone</th>
                        <th scope="col" className="pa-c-act"><span className="v3-sr">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {rest.slice(paging.from, paging.to).map(x => (
                        <tr key={x.a.i}>
                          <td className="pa-c-eng"><span className="pa-eng"><EngineIcon name={x.a.platform} />{x.a.platform}</span></td>
                          <td className="pa-c-prompt"><span className="pa-pq-p">{x.a.query}</span><span className="pa-pq-q"><Highlighted text={x.quote} names={names} /></span></td>
                          <td className="pa-c-res"><ResultChip state={answerState(x.a)} /></td>
                          <td className="pa-c-tone"><ToneDot a={x.a} /></td>
                          <td className="pa-c-act">
                            <span className="pa-row-acts">
                              {data.brand.canEdit && (
                                <button type="button" className="pa-link-quiet" disabled={busy || added.has(keyOf(x.a))} onClick={() => addToReport(x.a, x.quote)}>
                                  {added.has(keyOf(x.a)) ? 'In the report' : 'Add to report'}
                                </button>
                              )}
                              <Link className="pa-link-quiet" href={openHref(x.a)}>Open</Link>
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <Pager total={rest.length} p={paging} noun="quotes" />
                </section>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
