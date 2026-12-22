'use client';
// Hidden searches tab (was Fan-out, Beta): the searches engines ran behind
// the scenes while answering the selected client's prompts.

import * as React from 'react';
import { promptKey, PA_TABS } from '@/lib/prompts-answers';
import type { FanoutSummary } from '@/lib/fanout';
import { EngineIcon } from './EngineIcon';
import { PageHeader, Seg, SearchBox, TabSkeleton, ErrorCard, EmptyCard, usePaging, Pager, useScopedJson, sendJson, useNote, useClient } from './common';

type Days = '7' | '30' | '90';
interface Tracked { prompts: string[]; canEdit: boolean }

export default function HiddenTab() {
  const selectedBrand = useClient();
  const brandId = selectedBrand.id;
  const enc = brandId ? encodeURIComponent(brandId) : '';
  const [days, setDays] = React.useState<Days>('30');
  const [q, setQ] = React.useState('');
  const [busy, setBusy] = React.useState<string | null>(null);
  const [added, setAdded] = React.useState<Set<string>>(new Set());
  const note = useNote();
  React.useEffect(() => { setQ(''); setAdded(new Set()); }, [brandId]);

  const fan = useScopedJson<FanoutSummary & { days: number }>(brandId ? `/api/brands/${enc}/fanout?days=${days}` : null);
  const tracked = useScopedJson<Tracked>(brandId ? `/api/brands/${enc}/tracked-prompts` : null);
  const trackedKeys = React.useMemo(() => new Set((tracked.data?.prompts ?? []).map(promptKey)), [tracked.data]);

  const rows = React.useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (fan.data?.aggregates ?? []).filter(a => !needle || a.query.toLowerCase().includes(needle));
  }, [fan.data, q]);
  const max = Math.max(1, ...rows.map(r => r.timesSeen));
  const paging = usePaging(rows.length, `${brandId}|${days}|${q}`);

  const track = async (query: string) => {
    if (!brandId || busy) return;
    setBusy(query);
    try {
      const r = await sendJson<{ added: string[] }>(`/api/brands/${enc}/tracked-prompts`, 'POST', { prompts: [query] });
      setAdded(s => new Set(s).add(promptKey(query)));
      note.show(r.added.length ? `Now tracked for ${selectedBrand.name}. The next scan checks it.` : 'Already tracked.');
      tracked.reload();
    } catch (e) {
      note.show((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  const d = fan.data;
  const label = `${days} days`;
  const loading = fan.loading || tracked.loading;

  return (
    <div className="v3-page pa-page" data-tab="hidden">
      <PageHeader title="Hidden searches" badge="Beta" blurb={PA_TABS[3].blurb} actions={
        <Seg label="Window" value={days} onChange={setDays} options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }]} />
      } />
      {note.el}

      {loading ? <TabSkeleton label="Loading hidden searches" cards={3} /> : fan.error ? <ErrorCard message={fan.error} onRetry={fan.reload} /> : !d ? null : (
        <>
          <div className="pa-cards pa-cards-3">
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Found, {label}</span>
              <span className="pa-kpi-v"><b>{d.distinctQueries.toLocaleString('en-US')}</b><small>searches</small></span>
            </div>
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Seen, {label}</span>
              <span className="pa-kpi-v"><b>{d.totalObservations.toLocaleString('en-US')}</b><small>times</small></span>
            </div>
            <div className="v3-card pa-kpi">
              <span className="pa-kpi-k">Reporting, {label}</span>
              <span className="pa-kpi-v"><b>{d.reportingPlatforms.length}</b><small>engine{d.reportingPlatforms.length === 1 ? '' : 's'}</small></span>
              <span className="pa-kpi-s">{d.reportingPlatforms.join(', ') || 'None yet'}</span>
            </div>
          </div>

          <div className="pa-toolbar">
            <SearchBox label="Filter searches" value={q} onChange={setQ} />
          </div>

          <div className="v3-card pa-tcard">
            {(d.aggregates.length === 0) ? (
              <EmptyCard title="No hidden searches in this window" body="Only some engines report the searches they run. They show here after a scan that reports them." />
            ) : rows.length === 0 ? (
              <p className="pa-none">No searches match this filter.</p>
            ) : (
              <table className="v3-table pa-t pa-t-hidden">
                <thead>
                  <tr>
                    <th scope="col" className="pa-c-prompt">Search</th>
                    <th scope="col" className="pa-c-seen">Seen</th>
                    <th scope="col" className="pa-c-eng">Engine</th>
                    <th scope="col" className="pa-c-from">From your prompt</th>
                    {tracked.data?.canEdit && <th scope="col" className="pa-c-act"><span className="v3-sr">Actions</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(paging.from, paging.to).map(a => {
                    const k = promptKey(a.query);
                    const isTracked = trackedKeys.has(k) || added.has(k);
                    return (
                      <tr key={a.query} className="pa-hover-row">
                        <td className="pa-c-prompt">{a.query}</td>
                        <td className="pa-c-seen">
                          <span className="pa-seen"><b className="v3-num">{a.timesSeen}</b><span className="pa-seen-bar" aria-hidden="true"><i style={{ width: `${(a.timesSeen / max) * 100}%` }} /></span></span>
                        </td>
                        <td className="pa-c-eng"><span className="pa-etiles">{a.platforms.map(p => <span key={p} title={p}><EngineIcon name={p} size={22} /><span className="v3-sr">{p}</span></span>)}</span></td>
                        <td className="pa-c-from">
                          {a.prompts[0] || ''}
                          {a.prompts.length > 1 && <span className="pa-dim" title={a.prompts.slice(1).join('\n')}> + {a.prompts.length - 1} more</span>}
                        </td>
                        {tracked.data?.canEdit && (
                          <td className="pa-c-act">
                            {isTracked ? <span className="pa-dim">Tracked</span> : (
                              <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm pa-hover-btn" disabled={busy === a.query} onClick={() => track(a.query)}>
                                {busy === a.query ? 'Adding' : 'Track this as a prompt'}
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {rows.length > 0 && <Pager total={rows.length} p={paging} noun="searches" />}
          </div>
        </>
      )}
    </div>
  );
}
