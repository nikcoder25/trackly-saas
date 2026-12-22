'use client';
/**
 * Settings > Alerts, for the client picked top-left only.
 *
 * Rules are checked after every finished scan of this client (lib/ai-alerts)
 * and sent by email or to the client's Slack webhook. A new rule starts off;
 * only rules turned on here send anything.
 *
 * Reads and writes /api/brands/:id/alerts and /api/brands/:id/alerts/:ruleId,
 * which refuse a rule that belongs to another client.
 */

import * as React from 'react';
import Link from 'next/link';
import { useScopedJson, useClient, sendJson, Dialog, Confirm, ErrorCard, useNote, SelectBox } from '../pa/common';
import { SectionHead, Switch, MoreMenu, SkeletonCards } from './ui';

type Condition = 'visibility_drop' | 'sov_below' | 'brand_disappeared' | 'negative_sentiment' | 'new_competitor';
type Channel = 'email' | 'slack' | 'in_app';
interface Rule { id: string; name: string; condition: Condition; threshold: number; cooldown: number; enabled: boolean; channels: Channel[] }

const CONDITIONS: Array<{ value: Condition; label: string; unit?: string; def?: number }> = [
  { value: 'visibility_drop', label: 'Visibility drops by', unit: 'points', def: 10 },
  { value: 'sov_below', label: 'Visibility falls below', unit: '%', def: 30 },
  { value: 'brand_disappeared', label: 'Not named in any answer' },
  { value: 'negative_sentiment', label: 'Negative answers reach', unit: '%', def: 20 },
  { value: 'new_competitor', label: 'A new rival is named' },
];
const CHANNEL_LABEL: Record<Channel, string> = { email: 'Email', slack: 'Slack', in_app: 'In the app' };

function ruleText(r: Pick<Rule, 'condition' | 'threshold'>): string {
  const c = CONDITIONS.find(x => x.value === r.condition);
  if (!c) return r.condition;
  if (!c.unit) return c.label;
  return c.unit === '%' ? `${c.label} ${r.threshold}%` : `${c.label} ${r.threshold} ${c.unit}`;
}

function AddAlert({ hasSlack, onClose, onSave }: { hasSlack: boolean; onClose: () => void; onSave: (b: Record<string, unknown>) => Promise<string | null> }) {
  const [cond, setCond] = React.useState<Condition>('visibility_drop');
  const def = CONDITIONS.find(c => c.value === cond)!;
  const [threshold, setThreshold] = React.useState(String(def.def ?? ''));
  const [email, setEmail] = React.useState(true);
  const [slack, setSlack] = React.useState(false);
  const [cooldown, setCooldown] = React.useState('24');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const t = Number(threshold);
  const needT = !!def.unit;
  const tBad = needT && (!Number.isFinite(t) || t < 1 || t > 100);
  const cd = Number(cooldown);
  const cdBad = !Number.isInteger(cd) || cd < 1 || cd > 168;
  const channels: Channel[] = [...(email ? ['email' as const] : []), ...(slack ? ['slack' as const] : [])];
  return (
    <Dialog title="Add alert" onClose={onClose}>
      <div className="pa-dialog-body">
        <label className="st-field">When
          <SelectBox label="When" value={cond} onChange={v => { const c = v as Condition; setCond(c); setThreshold(String(CONDITIONS.find(x => x.value === c)?.def ?? '')); }}>
            {CONDITIONS.map(c => <option key={c.value} value={c.value}>{c.label}{c.unit ? ' ...' : ''}</option>)}
          </SelectBox>
        </label>
        {needT && (
          <label className="st-field">{def.unit === '%' ? 'Percent' : 'Points'}
            <input className="st-in short" inputMode="numeric" value={threshold} onChange={e => setThreshold(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))} aria-label="Threshold" />
          </label>
        )}
        <fieldset className="st-field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ marginBottom: 6 }}>Send to</legend>
          <label className="st-check" style={{ borderBottom: 0, padding: '4px 0' }}><input type="checkbox" checked={email} onChange={e => setEmail(e.target.checked)} /><span>Email, to your sign-in address</span></label>
          <label className="st-check" style={{ borderBottom: 0, padding: '4px 0' }}><input type="checkbox" checked={slack} onChange={e => setSlack(e.target.checked)} /><span>Slack{hasSlack ? '' : ' (add a Slack webhook below first)'}</span></label>
        </fieldset>
        <label className="st-field">At most once every (hours)
          <input className="st-in short" inputMode="numeric" value={cooldown} onChange={e => setCooldown(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))} aria-label="Hours between alerts" />
        </label>
        <p className="pa-dim">The alert starts off. Turn it on to get messages after each scan.</p>
      </div>
      {(err || tBad || cdBad || !channels.length) && (
        <p className="pa-err" role="alert">{err || (tBad ? 'Use a number from 1 to 100.' : cdBad ? 'Use 1 to 168 hours.' : 'Pick at least one place to send it.')}</p>
      )}
      <div className="pa-dialog-actions">
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="v3-btn v3-btn-primary pa-dialog-primary" disabled={busy || tBad || cdBad || !channels.length}
          onClick={async () => {
            setBusy(true); setErr(null);
            const e = await onSave({
              name: ruleText({ condition: cond, threshold: t }), condition: cond, threshold: needT ? t : undefined,
              action: channels.includes('email') ? 'email' : 'webhook', channels, cooldown: cd,
            });
            setBusy(false);
            if (e) setErr(e);
          }}>{busy ? 'Adding' : 'Add alert'}</button>
      </div>
    </Dialog>
  );
}

interface BrandHooks { brandId: string; webhookUrl: string; canEdit: boolean }

export default function AlertsSection() {
  const client = useClient();
  const enc = client.id ? encodeURIComponent(client.id) : null;
  const rules = useScopedJson<{ rules: Rule[] }>(enc ? `/api/brands/${enc}/alerts` : null);
  const brand = useScopedJson<BrandHooks>(enc ? `/api/brands/${enc}/settings` : null);
  const report = useScopedJson<{ frequency: 'off' | 'weekly' | 'monthly' }>(enc ? `/api/brands/${enc}/report/schedule` : null);
  const [adding, setAdding] = React.useState(false);
  const [deleting, setDeleting] = React.useState<Rule | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [hook, setHook] = React.useState<{ id: string; v: string } | null>(null);
  const note = useNote();

  const head = <SectionHead title="Alerts" lede="Messages about this client only." client={client.name} />;
  if (rules.error) return <>{head}<ErrorCard message={rules.error} onRetry={rules.reload} /></>;
  if (!rules.data || !enc) return <>{head}<SkeletonCards label="Loading alerts" n={2} /></>;

  const list = rules.data.rules || [];
  const canEdit = brand.data?.canEdit !== false;
  const savedHook = brand.data?.webhookUrl || '';
  const hookVal = hook && hook.id === client.id ? hook.v : savedHook;
  const hasSlack = !!savedHook;
  const onCount = (c: Channel) => list.filter(r => r.enabled && r.channels.includes(c)).length;

  const create = async (body: Record<string, unknown>) => {
    try { await sendJson(`/api/brands/${enc}/alerts`, 'POST', body); rules.reload(); setAdding(false); note.show('Alert added. It is off until you turn it on.'); return null; }
    catch (e) { return (e as Error).message; }
  };
  const update = async (r: Rule, body: Record<string, unknown>, msg: string) => {
    try { await sendJson(`/api/brands/${enc}/alerts/${encodeURIComponent(r.id)}`, 'PUT', body); rules.reload(); note.show(msg); }
    catch (e) { note.show((e as Error).message, true); }
  };
  const remove = async () => {
    if (!deleting) return;
    setBusy(true); setErr(null);
    try { await sendJson(`/api/brands/${enc}/alerts/${encodeURIComponent(deleting.id)}`, 'DELETE'); rules.reload(); setDeleting(null); note.show('Alert deleted.'); }
    catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  const saveHook = async () => {
    try {
      await sendJson(`/api/brands/${enc}`, 'PUT', { webhookUrl: hookVal.trim() });
      brand.reload(); setHook(null); note.show(hookVal.trim() ? 'Slack webhook saved.' : 'Slack webhook removed.');
    } catch (e) { note.show((e as Error).message, true); }
  };
  const saveReport = async (frequency: string) => {
    try { await sendJson(`/api/brands/${enc}/report/schedule`, 'PUT', { frequency }); report.reload(); note.show('Report schedule saved.'); }
    catch (e) { note.show((e as Error).message, true); }
  };

  return (
    <>
      {head}
      <section className="st-card" aria-label="Alert rules">
        <div className="st-card-head">
          <h3>Alert rules</h3>
          {list.length > 0 && canEdit && <button type="button" className="v3-btn v3-btn-primary st-btn-sm st-right" onClick={() => setAdding(true)}>Add alert</button>}
        </div>
        {list.length === 0 ? (
          <div className="st-empty" data-testid="st-alerts-empty">
            <p className="st-empty-t">No alerts yet.</p>
            <p className="st-help">Get an email when this client’s AI visibility drops. Alerts are checked after each scan.</p>
            {canEdit && <button type="button" className="v3-btn v3-btn-primary" onClick={() => setAdding(true)}>Add alert</button>}
          </div>
        ) : (
          <ul className="st-list" data-testid="st-alert-list">
            {list.map(r => (
              <li key={r.id}>
                <div className="st-list-main">
                  <b>When {ruleText(r).charAt(0).toLowerCase() + ruleText(r).slice(1)}</b>
                  <span className="st-list-sub">Send to {r.channels.map(c => CHANNEL_LABEL[c]).join(' and ') || 'nowhere'} · at most once every {r.cooldown} h{r.enabled ? '' : ' · Off'}</span>
                </div>
                <Switch checked={r.enabled} label={`Alert: ${ruleText(r)}`} disabled={!canEdit}
                  onChange={v => update(r, { enabled: v }, v ? 'Alert on. It is checked after the next scan.' : 'Alert off.')} />
                {canEdit && <MoreMenu label={`More for alert ${ruleText(r)}`} items={[{ label: 'Delete', danger: true, onSelect: () => { setErr(null); setDeleting(r); } }]} />}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="st-card" aria-label="Channels">
        <h3>Channels</h3>
        <ul className="st-list">
          <li>
            <div className="st-list-main"><b>Email</b><span className="st-list-sub">To your sign-in email address.</span></div>
            <span className={'st-badge' + (onCount('email') ? ' good' : '')}>{onCount('email') ? `On for ${onCount('email')}` : 'Off'}</span>
          </li>
          <li style={{ flexWrap: 'wrap' }}>
            <div className="st-list-main"><b>Slack</b><span className="st-list-sub">{hasSlack ? 'Posts to this client’s Slack webhook.' : 'Add an incoming webhook to post alerts to Slack.'}</span></div>
            <span className={'st-badge' + (hasSlack && onCount('slack') ? ' good' : '')}>{hasSlack && onCount('slack') ? `On for ${onCount('slack')}` : 'Off'}</span>
            {canEdit && (
              <div className="st-row" style={{ flexBasis: '100%' }}>
                <input className="st-in" style={{ flex: '1 1 240px' }} type="url" aria-label="Slack webhook URL" placeholder="https://hooks.slack.com/services/..."
                  value={hookVal} onChange={e => setHook({ id: client.id || '', v: e.target.value })} />
                <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" onClick={saveHook} disabled={hookVal.trim() === savedHook}>Save webhook</button>
              </div>
            )}
          </li>
        </ul>
      </section>

      <section className="st-card" aria-label="Email report">
        <div className="st-card-head">
          <h3>Email report</h3>
          {report.data && canEdit && (
            <span className="st-right">
              <SelectBox label="Email report" value={report.data.frequency} onChange={saveReport}>
                <option value="off">Off</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </SelectBox>
            </span>
          )}
        </div>
        <p className="st-help">A PDF report on this client, emailed to you. Pro plan and up.</p>
      </section>

      <p className="st-help">Google rank alerts live in <Link href="/dashboard/rank-tracking/alerts" className="st-link">Rank tracking</Link>.</p>

      {adding && <AddAlert hasSlack={hasSlack} onClose={() => setAdding(false)} onSave={create} />}
      {deleting && (
        <Confirm title="Delete this alert?" danger confirmLabel="Delete alert" busy={busy} error={err}
          body={<p>“{ruleText(deleting)}” for {client.name || 'this client'} stops for good.</p>}
          onConfirm={remove} onClose={() => setDeleting(null)} />
      )}
      {note.el}
    </>
  );
}
