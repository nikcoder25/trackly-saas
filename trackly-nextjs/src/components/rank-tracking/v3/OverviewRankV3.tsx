'use client';
/** Rank tracking, Overview tab (v3): movement tiles, gainers and losers, weekly position bands and recent alerts for the picked client. */
import React from 'react';
import Link from 'next/link';
import type { MoverDto, RankOverview } from '@/lib/rank-tracking/types';
import {
  useRankBrand, useScopedLoad, RankHeader, NoClient, ErrorCard, Skeleton, RankBadge, ChangePill, ActivityList, winsDrops, fmtDay, plural,
} from './common';

const TITLE = 'Overview';
const LEDE = 'Google rankings and AI mentions for this client.';
type Period = 'last' | '30' | '90';
const PERIODS: [Period, string][] = [['last', 'Last check'], ['30', 'Month'], ['90', '3 months']];
const BANDS = ['1 to 3', '4 to 10', '11 to 20', '21 to 100'];

function Movers({ title, rows, empty }: { title: string; rows: MoverDto[]; empty: string }) {
  return (
    <section className="v3-card v3-rise" aria-label={title}>
      <div className="v3-card-head"><div><h2 className="v3-card-title">{title}</h2></div></div>
      {rows.length ? (
        <ul className="rk-list">
          {rows.map((m) => (
            <li key={m.keywordId}>
              <span className="grow"><b>{m.keyword}</b></span>
              <RankBadge rank={m.rank} />
              <ChangePill v={m.change} sm />
            </li>
          ))}
        </ul>
      ) : <p className="rk-empty-line">{empty}</p>}
    </section>
  );
}

/** Keywords per position band at each of the last 12 weeks, from stored checks only. */
function WeeksChart({ weeks }: { weeks: RankOverview['weeks'] }) {
  const totals = weeks.map((w) => w.spread.reduce((s, x) => s + x, 0));
  const max = Math.max(10, ...totals);
  const step = Math.ceil(max / 3 / 5) * 5 || 5;
  const top = step * 3;
  const withData = weeks.map((w, i) => ({ w, i })).filter(({ i }) => totals[i] > 0);
  const first = withData[0], lastW = withData[withData.length - 1];
  const page1 = (i: number) => weeks[i].spread[0] + weeks[i].spread[1];
  return (
    <section className="v3-card v3-rise" aria-labelledby="rk-weeks">
      <div className="v3-card-head">
        <div>
          <h2 id="rk-weeks" className="v3-card-title">Keywords by position, last 12 weeks</h2>
          <p className="v3-card-sub">Each bar is every keyword&apos;s latest check in that week.</p>
        </div>
        {first && lastW && first.i !== lastW.i && (
          <span className={'v3-pill ' + (page1(lastW.i) >= page1(first.i) ? 'good' : 'bad')}>
            {page1(lastW.i) >= page1(first.i) ? '▲' : '▼'} Page 1: {plural(page1(first.i), 'keyword')} in the top 10 on {fmtDay(first.w.end)}, {page1(lastW.i)} on {fmtDay(lastW.w.end)}.
          </span>
        )}
      </div>
      <div className="rk-legend" style={{ marginBottom: 14 }}>
        {BANDS.map((b, i) => <span key={b}><i className={`b${i + 1}`} aria-hidden="true" />{b}</span>)}
      </div>
      <div className="rk-chart" role="img" aria-label={`Keywords by position band per week. ${weeks.map((w, i) => `${fmtDay(w.end)}: ${totals[i] ? `${page1(i)} in the top 10 of ${totals[i]}` : 'no check'}`).join('. ')}`}>
        <div className="rk-yaxis" aria-hidden="true"><span>{top}</span><span>{step * 2}</span><span>{step}</span><span>0</span></div>
        <div className="rk-bars" aria-hidden="true">
          {weeks.map((w, i) => (
            <div key={w.end} className="rk-bar-col">
              {totals[i] ? <span className="rk-bar-total">{totals[i]}</span> : <span className="rk-bar-none">No check</span>}
              <div className="rk-bar-stack" style={{ height: `${(totals[i] / top) * 178}px` }}>
                {w.spread.map((n, b) => (n ? <i key={b} className={`b${b + 1}`} style={{ height: `${(n / Math.max(1, totals[i])) * 100}%` }} /> : null))}
              </div>
              <span className="rk-bar-x">{fmtDay(w.end)}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export default function OverviewRankV3() {
  const { ready, brand, api } = useRankBrand();
  const [period, setPeriod] = React.useState<Period>('last');
  const q = useScopedLoad<RankOverview>(ready && brand ? api(`/api/rank-tracking/overview?period=${period}`) : null, [brand?.id, period]);
  if (ready && !brand) return <NoClient title={TITLE} lede={LEDE} />;
  if (q.error && /client not found/i.test(q.error)) return <NoClient title={TITLE} lede={LEDE} shared />;
  const d = q.data;
  const s = d?.stats;
  const wd = winsDrops(d?.activity || []);
  const next: { text: string; href: string }[] = [];
  if (s?.notRanking) next.push({ text: `${plural(s.notRanking, 'keyword is', 'keywords are')} not ranking yet`, href: '/dashboard/rank-tracking' });
  if (s?.droppedOut) next.push({ text: `${plural(s.droppedOut, 'keyword')} dropped out of the top 30`, href: '/dashboard/rank-tracking' });
  if (s?.stale) next.push({ text: `${plural(s.stale, 'keyword has', 'keywords have')} not been rechecked`, href: '/dashboard/rank-tracking' });

  return (
    <div className="v3-page v3-ov" data-testid="rk-overview">
      <RankHeader title={TITLE} brand={brand} lede={brand?.own ? 'Google rankings for this website: what moved, and where it stands.' : LEDE}
        actions={<>
          <div className="v3-seg" role="radiogroup" aria-label="Compare with">
            {PERIODS.map(([p, label]) => (
              <button key={p} type="button" role="radio" aria-checked={period === p} className={period === p ? 'on' : ''} onClick={() => setPeriod(p)}>{label}</button>
            ))}
          </div>
          {s && s.total > 0 && <Link href="/dashboard/rank-tracking" className="v3-btn v3-btn-primary">See keywords</Link>}
        </>} />
      {q.error && <ErrorCard text={q.error} onRetry={q.reload} />}
      {!d && !q.error && <Skeleton rows={3} />}
      {d && s && !s.total && (
        <section className="v3-card" style={{ textAlign: 'center', padding: '40px 24px' }}>
          <h2 className="v3-card-title">No rankings for this client yet</h2>
          <p className="v3-card-sub" style={{ marginTop: 8 }}>Add this client&apos;s website and keywords on the Websites tab. The overview fills in after the first check.</p>
          <Link href="/dashboard/rank-tracking" className="v3-btn v3-btn-primary" style={{ marginTop: 16 }}>Open Websites</Link>
        </section>
      )}
      {d && s && s.total > 0 && (
        <>
          <p className="rk-empty-line">
            {d.comparison.comparedTo ? `Changes compared with the check on ${fmtDay(d.comparison.comparedTo, true)}.` : 'Changes show after the second check.'}
            {d.comparison.limited ? ` The history is ${plural(d.comparison.historyDays, 'day')} long, so this compares with the oldest check.` : ''}
            {s.stale ? ` ${plural(s.stale, 'keyword was', 'keywords were')} not rechecked and count as no change.` : ''}
          </p>
          <div className="rk-tiles v3-rise" data-testid="rk-tiles">
            <div className="v3-tile"><div className="v3-tile-k">Moved up</div><div className="v3-tile-v good">▲ {s.up}</div><p>{s.up ? `Avg gain ${s.upAvg} positions` : 'No gains this period'}</p></div>
            <div className="v3-tile"><div className="v3-tile-k">In top 10</div><div className="v3-tile-v">{s.top10}</div><p>Keywords on page 1</p></div>
            <div className="v3-tile"><div className="v3-tile-k">Ranking</div><div className="v3-tile-v">{s.ranking}<small>/{s.total}</small></div><p>{s.total - s.ranking ? `${s.total - s.ranking} not ranking yet` : 'All keywords ranking'}</p></div>
            <div className="v3-tile"><div className="v3-tile-k">AI share of voice</div><div className="v3-tile-v">{s.sov != null ? `${s.sov}%` : '-'}</div><p>{s.sov != null ? 'Across AI answers' : 'No AI scan yet'}</p></div>
            <div className="v3-tile"><div className="v3-tile-k">Moved down</div><div className="v3-tile-v bad">▼ {s.down}</div><p>{s.down ? `Avg loss ${s.downAvg} positions` : 'No losses this period'}</p></div>
          </div>
          <div className="rk-cols" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
            <Movers title="Top gainers" rows={d.gainers} empty="No keyword moved up in this period." />
            <Movers title="Top losers" rows={d.losers} empty="No keyword moved down in this period." />
          </div>
          <WeeksChart weeks={d.weeks} />
          <div className="rk-cols">
            <section className="v3-card v3-rise" aria-labelledby="rk-next">
              <div className="v3-card-head"><div><h2 id="rk-next" className="v3-card-title">Next action</h2></div></div>
              {next.length ? (
                <ul className="rk-list">
                  {next.map((n) => (
                    <li key={n.text}><span className="grow"><b>{n.text}</b></span><Link href={n.href} className="v3-link">See keywords</Link></li>
                  ))}
                </ul>
              ) : <p className="rk-empty-line">Nothing needs attention: every keyword ranks and was checked on time.</p>}
            </section>
            <section className="v3-card v3-rise" aria-labelledby="rk-recent">
              <div className="v3-card-head">
                <div><h2 id="rk-recent" className="v3-card-title">Recent alerts</h2></div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  {wd.wins > 0 && <span className="v3-pill good">▲ {plural(wd.wins, 'win')}</span>}
                  {wd.drops > 0 && <span className="v3-pill bad">▼ {plural(wd.drops, 'drop')}</span>}
                  <Link href="/dashboard/rank-tracking/alerts" className="v3-link">All alerts</Link>
                </div>
              </div>
              <ActivityList rows={d.activity.slice(0, 6)} empty="No alerts yet. Moves into the top 3, out of the top 10 and new bests show here." />
            </section>
          </div>
        </>
      )}
    </div>
  );
}
