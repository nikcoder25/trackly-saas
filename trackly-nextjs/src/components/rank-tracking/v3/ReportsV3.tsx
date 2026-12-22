'use client';
/** Rank tracking, Reports tab (v3): one-off and scheduled reports of the picked client's website. */
import React from 'react';
import { useRankBrand, useScopedLoad, rtFetch, RankHeader, NoClient, ErrorCard, Skeleton, fmtDay } from './common';

const TITLE = 'Reports';
const LEDE = 'PDF and CSV reports with your logo. One-off, or emailed to clients on a schedule.';

type Format = 'csv' | 'csv_changes' | 'html' | 'html_graphs' | 'pdf' | 'pdf_graphs';
const FORMATS: [Format, string][] = [['csv', 'CSV'], ['csv_changes', 'CSV (changes)'], ['html', 'HTML'], ['html_graphs', 'HTML (graphs)'], ['pdf', 'PDF'], ['pdf_graphs', 'PDF (graphs)']];

interface ReportDto {
  id: string; title: string; formatLabel: string; schedule: 'weekly' | 'monthly' | null; recipients: string[];
  group: string | null; start: string | null; end: string | null; lastSentAt: string | null; createdAt: string; downloadUrl: string;
}
interface ReportsResp { scheduled: ReportDto[]; saved: ReportDto[] }
interface SitesResp { websites: { id: string; domain: string }[]; groups: { id: string; name: string }[] }

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export default function ReportsV3() {
  const { ready, brand, api } = useRankBrand();
  const q = useScopedLoad<ReportsResp>(ready && brand ? api('/api/rank-tracking/reports') : null, [brand?.id]);
  const sq = useScopedLoad<SitesResp>(ready && brand ? api('/api/rank-tracking/websites') : null, [brand?.id]);
  const [mode, setMode] = React.useState<'once' | 'schedule'>('once');
  const [title, setTitle] = React.useState('Rankings report');
  const [format, setFormat] = React.useState<Format>('pdf_graphs');
  const [start, setStart] = React.useState(() => isoDay(new Date(Date.now() - 30 * 86400000)));
  const [end, setEnd] = React.useState(() => isoDay(new Date()));
  const [schedule, setSchedule] = React.useState<'weekly' | 'monthly'>('monthly');
  const [recipients, setRecipients] = React.useState('');
  const [groupId, setGroupId] = React.useState('');
  const [starred, setStarred] = React.useState(false);
  const [ai, setAi] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [msg, setMsg] = React.useState<{ text: string; url?: string; bad?: boolean } | null>(null);
  const [deleting, setDeleting] = React.useState<string | null>(null);
  const formRef = React.useRef<HTMLFormElement>(null);

  React.useEffect(() => { setGroupId(''); setMsg(null); }, [brand?.id]);

  if (ready && !brand) return <NoClient title={TITLE} lede={LEDE} />;
  if (q.error && /client not found/i.test(q.error)) return <NoClient title={TITLE} lede={LEDE} shared />;
  const hasSite = !!sq.data?.websites.length;

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (mode === 'once' && start > end) { setMsg({ text: 'The start date is after the end date.', bad: true }); return; }
    const to = recipients.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    if (mode === 'schedule' && !to.length) { setMsg({ text: 'Add an email address to send it to.', bad: true }); return; }
    setSaving(true);
    try {
      const r = await rtFetch<{ id: string; downloadUrl: string }>(api('/api/rank-tracking/reports'), 'POST', {
        title: title.trim() || 'Rankings report', format, groupId: groupId || null, starredOnly: starred, includeAi: ai,
        ...(mode === 'once' ? { start, end } : { schedule, recipients: to }),
      });
      setMsg(mode === 'once' ? { text: 'Report ready:', url: r.downloadUrl } : { text: `Schedule saved. It is emailed ${schedule === 'weekly' ? 'every week' : 'every month'}.` });
      q.reload();
    } catch (err) {
      setMsg({ text: (err as Error).message || 'Could not create the report.', bad: true });
    } finally {
      setSaving(false);
    }
  }

  async function remove(r: ReportDto) {
    setDeleting(r.id);
    try {
      await rtFetch(api(`/api/rank-tracking/reports/${encodeURIComponent(r.id)}`), 'DELETE');
      q.reload();
    } catch (err) {
      setMsg({ text: (err as Error).message || 'Could not delete the report.', bad: true });
    } finally {
      setDeleting(null);
    }
  }

  return (
    <div className="v3-page v3-ov" data-testid="rk-reports">
      <RankHeader title={TITLE} brand={brand} lede={LEDE} />
      {q.error && <ErrorCard text={q.error} onRetry={q.reload} />}
      {!q.data && !q.error && <Skeleton />}
      {q.data && (
        <div className="rk-cols">
          <form ref={formRef} className="v3-card v3-rise" onSubmit={create} aria-label="New report" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="v3-seg" role="radiogroup" aria-label="Report type" style={{ alignSelf: 'flex-start' }}>
              <button type="button" role="radio" aria-checked={mode === 'once'} className={mode === 'once' ? 'on' : ''} onClick={() => setMode('once')}>Create once</button>
              <button type="button" role="radio" aria-checked={mode === 'schedule'} className={mode === 'schedule' ? 'on' : ''} onClick={() => setMode('schedule')}>Schedule</button>
            </div>
            {!hasSite && sq.data && <p className="rk-msg" style={{ background: 'var(--v3-warn-bg)', color: 'var(--v3-warn-text)' }}>Add this client&apos;s website on the Websites tab first. Reports cover its keywords.</p>}
            <label className="rk-field">Title
              <input className="rk-input" value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <div className="rk-field">
              Format
              <div className="rk-chips" role="radiogroup" aria-label="Format">
                {FORMATS.map(([f, label]) => (
                  <button key={f} type="button" role="radio" aria-checked={format === f} className={'rk-fchip' + (format === f ? ' on' : '')} onClick={() => setFormat(f)}>{label}</button>
                ))}
              </div>
            </div>
            {mode === 'once' ? (
              <div className="rk-form-row">
                <label className="rk-field">Start date<input className="rk-input" type="date" value={start} max={end} onChange={(e) => setStart(e.target.value)} /></label>
                <label className="rk-field">End date<input className="rk-input" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} /></label>
              </div>
            ) : (
              <div className="rk-form-row">
                <label className="rk-field">How often
                  <select className="rk-select" value={schedule} onChange={(e) => setSchedule(e.target.value as 'weekly' | 'monthly')}>
                    <option value="weekly">Every week</option>
                    <option value="monthly">Every month</option>
                  </select>
                </label>
                <label className="rk-field">Send to
                  <input className="rk-input" type="text" inputMode="email" value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="owner@client.com" />
                </label>
              </div>
            )}
            <label className="rk-field">Group
              <select className="rk-select" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                <option value="">All groups</option>
                {(sq.data?.groups || []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </label>
            <label className="rk-check"><input type="checkbox" checked={starred} onChange={(e) => setStarred(e.target.checked)} />Starred keywords only</label>
            <label className="rk-check"><input type="checkbox" checked={ai} onChange={(e) => setAi(e.target.checked)} />Include AI visibility page</label>
            {msg && (
              <p role={msg.bad ? 'alert' : 'status'} className={'rk-msg ' + (msg.bad ? 'bad' : 'good')}>
                {msg.text} {msg.url && <a href={msg.url}>Download</a>}
              </p>
            )}
            <div><button type="submit" className="v3-btn v3-btn-primary" disabled={saving || !hasSite}>{saving ? 'Working...' : mode === 'once' ? 'Create report' : 'Save schedule'}</button></div>
          </form>
          <div className="rk-stack">
            <section className="v3-card v3-rise" aria-labelledby="rk-sched">
              <div className="v3-card-head"><div><h2 id="rk-sched" className="v3-card-title">Scheduled reports</h2></div></div>
              {q.data.scheduled.length ? (
                <ul className="rk-list">
                  {q.data.scheduled.map((r) => (
                    <li key={r.id}>
                      <span className="grow"><b>{r.title}</b><small>{r.formatLabel} · {r.schedule === 'weekly' ? 'Every week' : 'Every month'} to {r.recipients.join(', ')}{r.lastSentAt ? ` · Last sent ${fmtDay(r.lastSentAt)}` : ''}</small></span>
                      <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={() => remove(r)} disabled={deleting === r.id} aria-label={`Delete schedule ${r.title}`}>Delete</button>
                    </li>
                  ))}
                </ul>
              ) : (
                <>
                  <p className="rk-empty-line">No scheduled reports. Email a client their rankings every week or month.</p>
                  <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" style={{ marginTop: 12 }}
                    onClick={() => { setMode('schedule'); formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>Set up a schedule</button>
                </>
              )}
            </section>
            <section className="v3-card v3-rise" aria-labelledby="rk-saved">
              <div className="v3-card-head"><div><h2 id="rk-saved" className="v3-card-title">Saved reports</h2></div></div>
              {q.data.saved.length ? (
                <ul className="rk-list">
                  {q.data.saved.map((r) => (
                    <li key={r.id}>
                      <span className="grow"><b>{r.title}</b><small>{r.formatLabel}{r.start && r.end ? ` · ${fmtDay(r.start)} to ${fmtDay(r.end)}` : ''} · Created {fmtDay(r.createdAt)}</small></span>
                      <a className="v3-btn v3-btn-secondary v3-btn-sm" href={r.downloadUrl}>Download</a>
                      <button type="button" className="v3-icon-btn" onClick={() => remove(r)} disabled={deleting === r.id} aria-label={`Delete report ${r.title}`} title="Delete">×</button>
                    </li>
                  ))}
                </ul>
              ) : <p className="rk-empty-line">No saved reports yet. Pick a format and press Create report.</p>}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
