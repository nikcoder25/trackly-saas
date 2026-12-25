'use client';
/**
 * Settings > Plan and usage. Account-wide.
 *
 * One "Current plan" card from lib/plan-card (the plan config), one
 * "Manage plan" button that opens plan change, annual billing, cancel and
 * the customer portal together. Usage meters and "Usage by client" come
 * from /api/settings/usage (stored rows only).
 */

import * as React from 'react';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { BILLING_PORTAL_URL } from '@/lib/constants';
import { planCard } from '@/lib/plan-card';
import { getPlanSwitchDirection, hasActivePaidSubscription, scheduledCancellation } from '@/lib/plan-rank';
import { parsePlanIntent, takePlanIntent } from '@/lib/plan-intent';
import { requestPlanChange, planChangeSummary, finishPlanChange } from '@/lib/plan-change-client';
import ComparePlansGrid from '@/components/dashboard/billing/ComparePlansGrid';
import { sendJson, Confirm, Dialog, ErrorCard, useNote, useScopedJson } from '../pa/common';
import { SectionHead, SkeletonCards, fmtDay } from './ui';

interface Usage {
  plan: string;
  period: { endsAt: string; daysLeft: number };
  ai: { used: number; cap: number | null };
  rank: { used: number; allowance: number };
  byClient: Array<{ brandId: string; name: string; ai: number; rank: number }>;
  notTied: { ai: number; rank: number };
}
interface HistoryRow { date: string; event: string; amount: string }

const EVENT_LABEL: Record<string, string> = {
  plan_upgraded: 'Plan upgraded', plan_downgraded: 'Plan downgraded', plan_cancelled: 'Subscription cancelled',
  plan_renewed: 'Subscription renewed', subscription_on_hold: 'Subscription on hold', subscription_paused: 'Subscription paused', subscription_past_due: 'Payment overdue',
  superseded_sub_cancelled: 'Old subscription cancelled', payment_succeeded: 'Payment received', payment_refunded: 'Payment refunded', payment_failed: 'Payment failed',
};
const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

function historyRow(h: Record<string, unknown>): HistoryRow {
  const t = typeof h.event_type === 'string' ? h.event_type : '';
  const to = typeof h.to_plan === 'string' ? h.to_plan : '';
  const from = typeof h.from_plan === 'string' ? h.from_plan : '';
  let event = EVENT_LABEL[t] || (t ? cap(t.replace(/_/g, ' ')) : 'Billing activity');
  if (from && to && from !== to) event += `, ${cap(from)} to ${cap(to)}`;
  else if (to) event += `, ${cap(to)}`;
  return { date: String(h.date || h.processed_at || h.created_at || ''), event, amount: typeof h.amount === 'string' ? h.amount : '' };
}

function Meter({ label, used, total, testid }: { label: string; used: number; total: number | null; testid: string }) {
  const pct = total ? Math.min(100, Math.round((used / total) * 100)) : 0;
  // Any use shows at least a 2px sliver, so a small amount never reads as none.
  const width = used > 0 && total ? `max(2px, ${pct}%)` : `${pct}%`;
  const said = used > 0 && pct === 0 ? 'less than 1 percent used' : `${pct} percent used`;
  return (
    <div className="st-meter" data-testid={testid}>
      <div className="st-meter-top">
        <b>{label}</b>
        <span>{total == null ? `${used.toLocaleString('en-US')} used, no monthly cap` : `${used.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`}</span>
      </div>
      {total != null && (
        <div className={'st-meter-bar' + (pct >= 90 ? ' warn' : '')} role="img" aria-label={`${label}: ${said}`}><i style={{ width }} /></div>
      )}
    </div>
  );
}

function ManagePlan({ plan, canCancel, onClose }: { plan: string; canCancel: boolean; onClose: () => void }) {
  const [annual, setAnnual] = React.useState(false);
  const [annualAvailable, setAnnualAvailable] = React.useState<Record<string, boolean>>({});
  const [currentBilling, setCurrentBilling] = React.useState<'monthly' | 'annual' | null>(null);
  const [switching, setSwitching] = React.useState('');
  const [err, setErr] = React.useState<string | null>(null);
  const [cancelling, setCancelling] = React.useState(false);
  // An existing subscriber sees the prorated charge before the card is charged.
  const [pending, setPending] = React.useState<{ plan: string; label: string; billing: 'monthly' | 'annual'; amountDue: number; currency: string } | null>(null);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    fetch('/api/payments/checkout', { credentials: 'include' }).then(r => (r.ok ? r.json() : null)).then(d => {
      if (!d) return;
      const av = d.annual && typeof d.annual === 'object' ? d.annual : {};
      setAnnualAvailable(av);
      setCurrentBilling(d.currentBilling === 'annual' || d.currentBilling === 'monthly' ? d.currentBilling : null);
      const intent = parsePlanIntent(window.location.search) ?? takePlanIntent();
      if (intent?.billing === 'annual' && av[intent.plan]) setAnnual(true);
    }).catch(() => {});
  }, []);
  React.useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !cancelling) onClose(); };
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('keydown', esc); prev?.focus?.(); };
  }, [onClose, cancelling]);

  const switchPlan = async (targetPlan: string) => {
    const target = targetPlan.toLowerCase();
    const direction = getPlanSwitchDirection(plan, target);
    const billing: 'monthly' | 'annual' = annual && annualAvailable[target] ? 'annual' : 'monthly';
    const isAnnualSwitch = direction === 'current' && billing === 'annual' && currentBilling !== 'annual';
    setErr(null);
    if (direction === 'unavailable') return;
    if (direction === 'current' && !isAnnualSwitch) return;
    if (target === 'free') {
      if (!canCancel) { setErr(plan === 'trial' ? 'Your trial moves to the Free plan when it ends. There is nothing to cancel.' : 'There is no active subscription to cancel.'); return; }
      setCancelling(true); return;
    }
    if (!isAnnualSwitch && direction === 'downgrade') { setErr('To move to a smaller plan, cancel first or use the customer portal.'); return; }
    setSwitching(target);
    try {
      const step = await requestPlanChange(target, billing);
      if (step.kind === 'redirect') window.location.href = step.url;
      else if (step.kind === 'preview') { setPending({ plan: target, label: targetPlan, billing, amountDue: step.amountDue, currency: step.currency }); setSwitching(''); }
      else await finishPlanChange();
    } catch (e) { setErr((e as Error).message); setSwitching(''); }
  };
  const confirmChange = async () => {
    if (!pending) return;
    setSwitching(pending.plan); setErr(null);
    try {
      const step = await requestPlanChange(pending.plan, pending.billing, true);
      if (step.kind === 'redirect') window.location.href = step.url; else await finishPlanChange();
    } catch (e) { setErr((e as Error).message); setSwitching(''); }
  };

  return (
    <div className="pa-dialog-wrap" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pa-dialog" role="dialog" aria-modal="true" aria-labelledby="st-plan-t" ref={ref} style={{ maxWidth: 1040 }}>
        <h2 id="st-plan-t" className="pa-dialog-title">Manage plan</h2>
        <div className="st-table-wrap">
          <ComparePlansGrid currentPlan={plan} annualBilling={annual} onAnnualToggle={setAnnual} annualAvailable={annualAvailable}
            currentBilling={currentBilling} onSwitchPlan={switchPlan} planSwitching={switching} />
        </div>
        {err && <p className="pa-err" role="alert">{err}</p>}
        <div className="pa-dialog-actions" style={{ justifyContent: 'space-between' }}>
          <span className="st-row">
            {plan !== 'free' && plan !== 'owner' && <a className="v3-btn v3-btn-secondary" href={BILLING_PORTAL_URL} target="_blank" rel="noopener">Customer portal</a>}
            {canCancel && <button type="button" className="v3-btn st-btn-danger" onClick={() => setCancelling(true)}>Cancel plan</button>}
          </span>
          <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
      {pending && (
        <Confirm title="Change your plan?" confirmLabel="Change plan" busy={switching === pending.plan} error={err}
          body={<p>{planChangeSummary(pending.label, pending.billing, pending.amountDue, pending.currency)}</p>}
          onClose={() => { setPending(null); setErr(null); }}
          onConfirm={confirmChange} />
      )}
      {cancelling && (
        <Confirm title="Cancel your subscription?" danger confirmLabel="Cancel subscription" busy={switching === 'free'} error={err}
          body={<p>Your plan stays active until the end of the period you have paid for. After that you move to the Free plan and are not charged again. You can undo this any time before then.</p>}
          onClose={() => setCancelling(false)}
          onConfirm={async () => {
            setSwitching('free'); setErr(null);
            try { await sendJson('/api/payments/cancel', 'POST'); window.location.reload(); }
            catch (e) { setErr((e as Error).message); setSwitching(''); }
          }} />
      )}
    </div>
  );
}

export default function PlanSection() {
  const { user } = useAuth();
  const usage = useScopedJson<Usage>('/api/settings/usage');
  const [history, setHistory] = React.useState<HistoryRow[] | null>(null);
  const [billing, setBilling] = React.useState<'monthly' | 'annual' | null>(null);
  const [manage, setManage] = React.useState(false);
  // Next charge date from the payment provider, not worked out here.
  const [nextBillingAt, setNextBillingAt] = React.useState<string | null>(null);
  const [costs, setCosts] = React.useState<Array<[string, number]>>([]);
  const note = useNote();
  const plan = user?.plan || 'free';
  const isOwner = plan === 'owner';

  React.useEffect(() => {
    fetch('/api/payments/history', { credentials: 'include' }).then(r => (r.ok ? r.json() : null))
      .then(d => setHistory(((d?.history || []) as Record<string, unknown>[]).map(historyRow))).catch(() => setHistory([]));
    fetch('/api/payments/checkout', { credentials: 'include' }).then(r => (r.ok ? r.json() : null))
      .then(d => {
        setBilling(d?.currentBilling === 'annual' || d?.currentBilling === 'monthly' ? d.currentBilling : null);
        setNextBillingAt(typeof d?.nextBillingAt === 'string' ? d.nextBillingAt : null);
      }).catch(() => {});
    // /pricing links land here with ?plan=: open Manage plan straight away.
    if (parsePlanIntent(window.location.search)) setManage(true);
  }, []);
  React.useEffect(() => {
    if (!isOwner) return;
    fetch('/api/api-logs', { credentials: 'include' }).then(r => (r.ok ? r.json() : null)).then(d => {
      const m: Record<string, number> = {};
      for (const l of d?.logs || []) if (l.cost && l.platform) m[l.platform] = (m[l.platform] || 0) + Number(l.cost);
      setCosts(Object.entries(m).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]));
    }).catch(() => {});
  }, [isOwner]);

  const card = planCard(plan, billing);
  const ending = scheduledCancellation(plan, user?.settings);
  // Already set to end: offer "Keep my plan" instead of a second cancel.
  const canCancel = hasActivePaidSubscription(plan, user?.settings) && !ending;
  const [keeping, setKeeping] = React.useState(false);
  const [keepErr, setKeepErr] = React.useState<string | null>(null);
  const keepPlan = async () => {
    setKeeping(true); setKeepErr(null);
    try { await sendJson('/api/payments/cancel', 'POST', { resume: true }); window.location.reload(); }
    catch (e) { setKeepErr((e as Error).message); setKeeping(false); }
  };
  const u = usage.data;

  return (
    <>
      <SectionHead title="Plan and usage" lede="For your whole account, all clients." />

      <section className="st-card" aria-label="Current plan" data-testid="st-plan-card">
        <div className="st-plan">
          <div className="st-plan-main">
            <span className="st-badge acc" style={{ alignSelf: 'flex-start' }}>Current plan</span>
            <span className="st-plan-name" data-testid="st-plan-name">{card.name}</span>
            {card.price && <span className="st-plan-price" data-testid="st-plan-price">{card.price}</span>}
            {card.note && <span className="st-help">{card.note}</span>}
            {!ending && nextBillingAt && (
              <span className="st-help" data-testid="st-next-payment">Next payment {fmtDay(nextBillingAt)}</span>
            )}
            {ending && (
              <span className="st-help" role="status" data-testid="st-plan-ending">
                {ending.endsAt ? `Cancelled. Active until ${fmtDay(ending.endsAt)}, then moves to the Free plan.` : 'Cancelled. Active until the end of this billing period, then moves to the Free plan.'}
              </span>
            )}
            {keepErr && <span className="pa-err" role="alert">{keepErr}</span>}
          </div>
          <span className="st-row">
            {ending && <button type="button" className="v3-btn v3-btn-secondary" disabled={keeping} onClick={keepPlan}>{keeping ? 'Saving...' : 'Keep my plan'}</button>}
            {card.canChange && <button type="button" className="v3-btn v3-btn-primary" onClick={() => setManage(true)}>Manage plan</button>}
          </span>
        </div>
        {card.features.length > 0 && <ul className="st-feats">{card.features.map(f => <li key={f}>{f}</li>)}</ul>}
      </section>

      <section className="st-card" aria-label="Usage this period">
        <div className="st-card-head">
          <h3>Usage this period</h3>
          {u && <span className="st-help st-right" data-testid="st-days-left">{u.period.daysLeft} day{u.period.daysLeft === 1 ? '' : 's'} left in this period, credits reset {fmtDay(u.period.endsAt)}</span>}
        </div>
        {usage.error ? <ErrorCard message={usage.error} onRetry={usage.reload} /> : !u ? <SkeletonCards label="Loading usage" n={1} /> : (
          <>
            <Meter label="AI scan credits" used={u.ai.used} total={u.ai.cap} testid="st-meter-ai" />
            <Meter label="Rank check credits" used={u.rank.used} total={u.rank.allowance > 0 ? u.rank.allowance : null} testid="st-meter-rank" />
            <p className="st-help"><Link href="/dashboard/billing/ledger" className="st-link">See every credit added or used</Link></p>
          </>
        )}
      </section>

      {u && (
        <section className="st-card" aria-label="Usage by client">
          <h3>Usage by client</h3>
          <div className="st-table-wrap">
            <table className="st-table" data-testid="st-usage-table">
              <thead><tr><th>Client</th><th className="num">AI scan credits</th><th className="num">Rank check credits</th></tr></thead>
              <tbody>
                {u.byClient.map(r => (
                  <tr key={r.brandId}><td>{r.name}</td><td className="num">{r.ai.toLocaleString('en-US')}</td><td className="num">{r.rank.toLocaleString('en-US')}</td></tr>
                ))}
                {(u.notTied.ai > 0 || u.notTied.rank > 0) && (
                  <tr><td className="v3-dim">Not tied to a client</td><td className="num">{u.notTied.ai.toLocaleString('en-US')}</td><td className="num">{u.notTied.rank.toLocaleString('en-US')}</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="st-help">AI credits counted from scans this period. Not tied to a client covers work outside a scan, such as prompt suggestions, and rank websites not linked to a client.</p>
        </section>
      )}

      <section className="st-card" aria-label="Billing history">
        <h3>Billing history</h3>
        {history == null ? <SkeletonCards label="Loading billing history" n={1} /> : history.length === 0 ? <p className="st-help">No billing activity yet.</p> : (
          <ul className="st-list">
            {history.slice(0, 20).map((h, i) => (
              <li key={i}><div className="st-list-main"><b>{h.event}</b><span className="st-list-sub">{fmtDay(h.date)}</span></div>{h.amount && <span>{h.amount}</span>}</li>
            ))}
          </ul>
        )}
      </section>

      {isOwner && costs.length > 0 && (
        <section className="st-card" aria-label="Provider cost by engine">
          <h3>Provider cost by engine</h3>
          <p className="st-help">Owner only. From the recent API log.</p>
          <ul className="st-list">{costs.map(([p, c]) => <li key={p}><div className="st-list-main"><b>{p}</b></div><span>${c.toFixed(2)}</span></li>)}</ul>
        </section>
      )}

      {manage && <ManagePlan plan={plan} canCancel={canCancel} onClose={() => setManage(false)} />}
      {note.el}
    </>
  );
}
