'use client';
/** Rank tracking, Alerts tab (v3): alert rules on the picked client's website and its recent alerts. */
import { PlanLockNote } from '@/components/PlanLockNote';
import React from 'react';
import {
  useRankBrand, useScopedLoad, rtFetch, RankHeader, NoClient, ErrorCard, Skeleton, ActivityList, fmtDay,
} from './common';

const TITLE = 'Alerts';
const LEDE = 'Get an email or Slack message when a ranking or AI mention moves the way you care about.';

type RuleType = 'changes_by' | 'enters_top' | 'leaves_top' | 'gains' | 'loses' | 'new_best' | 'new_worst' | 'ai_mentioned';
const RULES: { type: RuleType; label: string; n: string | null; def: number }[] = [
  { type: 'changes_by', label: 'Changes by more than', n: 'Positions', def: 5 },
  { type: 'enters_top', label: 'Enters the top', n: 'Top', def: 10 },
  { type: 'leaves_top', label: 'Leaves the top', n: 'Top', def: 10 },
  { type: 'gains', label: 'Gains more than', n: 'Positions', def: 5 },
  { type: 'loses', label: 'Loses more than', n: 'Positions', def: 5 },
  { type: 'new_best', label: 'Reaches a new best', n: null, def: 0 },
  { type: 'new_worst', label: 'Reaches a new worst', n: null, def: 0 },
  { type: 'ai_mentioned', label: 'Gets mentioned by AI', n: null, def: 0 },
];
const CHANNELS: [string, string][] = [['email', 'Email'], ['slack', 'Slack'], ['client', 'Client too']];

interface Rule { id: string; type: RuleType; threshold: number | null; groupName: string | null; starredOnly: boolean; channels: string[]; label: string; createdAt: string }
interface LogRow { id: string; message: string; kind: string; createdAt: string }
interface AlertsResp { rules: Rule[]; log: LogRow[]; slackConnected: boolean; planLock?: string }
interface SitesResp { websites: { id: string; domain: string }[]; groups: { id: string; name: string; websiteId: string }[] }

export default function AlertsV3() {
  const { ready, brand, api } = useRankBrand();
  const q = useScopedLoad<AlertsResp>(ready && brand ? api('/api/rank-tracking/alerts?activity=1') : null, [brand?.id]);
  const sq = useScopedLoad<SitesResp>(ready && brand ? api('/api/rank-tracking/websites') : null, [brand?.id]);
  const [type, setType] = React.useState<RuleType>('enters_top');
  const [n, setN] = React.useState('10');
  const [groupId, setGroupId] = React.useState('');
  const [starred, setStarred] = React.useState(false);
  const [channels, setChannels] = React.useState<Record<string, boolean>>({ email: true, slack: false, client: false });
  const [saving, setSaving] = React.useState(false);
  const [msg, setMsg] = React.useState<{ text: string; bad?: boolean } | null>(null);
  const [deleting, setDeleting] = React.useState<string | null>(null);

  React.useEffect(() => { setGroupId(''); setMsg(null); }, [brand?.id]);

  if (ready && !brand) return <NoClient title={TITLE} lede={LEDE} />;
  if (q.error && /client not found/i.test(q.error)) return <NoClient title={TITLE} lede={LEDE} shared />;
  const rule = RULES.find((r) => r.type === type)!;
  const hasSite = !!sq.data?.websites.length;

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    const ch = Object.keys(channels).filter((c) => channels[c]);
    if (!ch.length) { setMsg({ text: 'Pick at least one place to send it.', bad: true }); return; }
    if (rule.n && !(Number(n) >= 1 && Number(n) <= 100)) { setMsg({ text: 'Enter a number from 1 to 100.', bad: true }); return; }
    setSaving(true);
    try {
      await rtFetch(api('/api/rank-tracking/alerts'), 'POST', { type, threshold: rule.n ? Number(n) : null, groupId: groupId || null, starredOnly: starred, channels: ch });
      setMsg({ text: 'Rule added.' });
      q.reload();
    } catch (err) {
      setMsg({ text: (err as Error).message || 'Could not add the rule.', bad: true });
    } finally {
      setSaving(false);
    }
  }

  async function remove(r: Rule) {
    setDeleting(r.id);
    try {
      await rtFetch(api(`/api/rank-tracking/alerts/${encodeURIComponent(r.id)}`), 'DELETE');
      q.reload();
    } catch (err) {
      setMsg({ text: (err as Error).message || 'Could not delete the rule.', bad: true });
    } finally {
      setDeleting(null);
    }
  }

  return (
    <div className="v3-page v3-ov" data-testid="rk-alerts">
      <RankHeader title={TITLE} brand={brand} lede={LEDE} />
      <PlanLockNote text={q.data?.planLock} />
      {q.error && <ErrorCard text={q.error} onRetry={q.reload} />}
      {!q.data && !q.error && <Skeleton />}
      {q.data && (
        <div className="rk-cols">
          <form className="v3-card v3-rise" onSubmit={add} aria-labelledby="rk-new-rule" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <h2 id="rk-new-rule" className="v3-card-title">New alert rule</h2>
            {!hasSite && sq.data && <p className="rk-msg bad" style={{ background: 'var(--v3-warn-bg)', color: 'var(--v3-warn-text)' }}>Add this client&apos;s website on the Websites tab first. Rules watch its keywords.</p>}
            <div className="rk-field">
              When a keyword
              <div className="rk-chips" role="radiogroup" aria-label="When a keyword">
                {RULES.map((r) => (
                  <button key={r.type} type="button" role="radio" aria-checked={type === r.type} className={'rk-fchip' + (type === r.type ? ' on' : '')}
                    onClick={() => { setType(r.type); if (r.n) setN(String(r.def)); }}>{r.label}</button>
                ))}
              </div>
            </div>
            <div className="rk-form-row">
              {rule.n && (
                <label className="rk-field">{rule.n}
                  <input className="rk-input" type="number" min={1} max={100} value={n} onChange={(e) => setN(e.target.value)} />
                </label>
              )}
              <label className="rk-field">Group
                <select className="rk-select" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                  <option value="">All groups</option>
                  {(sq.data?.groups || []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>
              </label>
            </div>
            <label className="rk-check"><input type="checkbox" checked={starred} onChange={(e) => setStarred(e.target.checked)} />Starred keywords only</label>
            <div className="rk-field">
              Send to
              <div className="rk-chips" role="group" aria-label="Send to">
                {CHANNELS.map(([c, label]) => (
                  <button key={c} type="button" aria-pressed={!!channels[c]} className={'rk-fchip' + (channels[c] ? ' on' : '')}
                    onClick={() => setChannels((s) => ({ ...s, [c]: !s[c] }))}>{label}</button>
                ))}
              </div>
              {channels.slack && !q.data.slackConnected && <small>Add a Slack webhook under Branding on the Client access tab to get Slack messages.</small>}
            </div>
            {msg && <p role={msg.bad ? 'alert' : 'status'} className={'rk-msg ' + (msg.bad ? 'bad' : 'good')}>{msg.text}</p>}
            <div><button type="submit" className="v3-btn v3-btn-primary" disabled={saving || !hasSite}>{saving ? 'Adding...' : 'Add rule'}</button></div>
          </form>
          <div className="rk-stack">
            <section className="v3-card v3-rise" aria-labelledby="rk-rules">
              <div className="v3-card-head"><div><h2 id="rk-rules" className="v3-card-title">Alert rules</h2></div></div>
              {q.data.rules.length ? (
                <ul className="rk-list">
                  {q.data.rules.map((r) => (
                    <li key={r.id}>
                      <span className="grow">
                        <b>{r.label}</b>
                        <small>{[r.groupName || 'All groups', r.starredOnly ? 'Starred only' : '', r.channels.map((c) => CHANNELS.find((x) => x[0] === c)?.[1] || c).join(', '), `Added ${fmtDay(r.createdAt)}`].filter(Boolean).join(' · ')}</small>
                      </span>
                      <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={() => remove(r)} disabled={deleting === r.id} aria-label={`Delete rule ${r.label}`}>Delete</button>
                    </li>
                  ))}
                </ul>
              ) : <p className="rk-empty-line">No rules yet. Pick what to watch for and press Add rule.</p>}
            </section>
            <section className="v3-card v3-rise" aria-labelledby="rk-alert-log">
              <div className="v3-card-head"><div><h2 id="rk-alert-log" className="v3-card-title">Recent alerts</h2></div></div>
              <ActivityList rows={q.data.log.slice(0, 12).map((l) => ({ message: l.message, kind: l.kind, at: l.createdAt }))} empty="No alerts yet for this client." />
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
