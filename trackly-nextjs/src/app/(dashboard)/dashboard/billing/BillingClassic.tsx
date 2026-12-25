'use client';

import { requestPlanChange, planChangeSummary, finishPlanChange } from '@/lib/plan-change-client';
import { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { PLAN_LIMITS, BILLING_PORTAL_URL, PRICING_PLANS } from '@/lib/constants';
import { PLAN_CREDITS } from '@/lib/plan-config';
import { getPlanSwitchDirection, hasActivePaidSubscription } from '@/lib/plan-rank';
import { useCredits } from '@/contexts/CreditsContext';
import { useBrands } from '@/contexts/BrandContext';
import UsageSection from '@/components/dashboard/billing/UsageSection';
import type { ActivityEntry } from '@/components/dashboard/billing/RecentActivityCard';
import type { UsageBreakdown } from '@/app/api/credits/usage/route';
import ComparePlansGrid from '@/components/dashboard/billing/ComparePlansGrid';
import { parsePlanIntent, takePlanIntent } from '@/lib/plan-intent';
import { Card, Badge, Bar, Pill, Donut, PageHead } from '@/app/dashboard-v2/ui';

const SURFACE = '#ffffff';
const SURFACE_BORDER = '#ececec';
const SURFACE_RADIUS = 14;
const TEXT_PRIMARY = '#161614';
const TEXT_SECONDARY = '#6b6b6b';

interface PeriodInfo {
  daysIntoMonth: number;
  daysRemainingInMonth: number;
}

function parsePriceUsd(price: string | undefined): number {
  if (!price) return 0;
  const m = price.match(/\$\s*([\d.]+)/);
  return m ? Number(m[1]) : 0;
}

function noChargeReasonFor(plan: string): 'free' | 'owner' | 'custom' | null {
  if (plan === 'free') return 'free';
  if (plan === 'owner') return 'owner';
  if (plan === 'enterprise') return 'custom';
  return null;
}

const HISTORY_EVENT_LABEL: Record<string, string> = {
  plan_upgraded: 'Plan upgraded',
  plan_downgraded: 'Plan downgraded',
  plan_cancelled: 'Subscription cancelled',
  plan_renewed: 'Subscription renewed',
  subscription_on_hold: 'Subscription on hold',
  subscription_paused: 'Subscription paused',
  subscription_past_due: 'Payment overdue',
  payment_refunded: 'Payment refunded',
  superseded_sub_cancelled: 'Old subscription cancelled',
  payment_succeeded: 'Payment received',
};

function titleCasePlan(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function mapHistoryRow(h: Record<string, unknown>): ActivityEntry {
  const eventType = typeof h.event_type === 'string' ? h.event_type : '';
  const fromPlan = typeof h.from_plan === 'string' ? h.from_plan : '';
  const toPlan = typeof h.to_plan === 'string' ? h.to_plan : '';
  const baseLabel = HISTORY_EVENT_LABEL[eventType]
    || (eventType ? eventType.replace(/_/g, ' ') : 'Activity');
  let event = baseLabel;
  if (fromPlan && toPlan && fromPlan !== toPlan) {
    event = `${baseLabel} · ${titleCasePlan(fromPlan)} → ${titleCasePlan(toPlan)}`;
  } else if (toPlan) {
    event = `${baseLabel} · ${titleCasePlan(toPlan)}`;
  } else if (fromPlan) {
    event = `${baseLabel} · ${titleCasePlan(fromPlan)}`;
  }
  return {
    date: (h.date as string) || (h.processed_at as string) || (h.created_at as string) || '',
    event,
    amount: (h.amount as string) || '',
    status: (h.status as string) || (eventType ? 'processed' : ''),
  };
}

function fmtBillDate(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function UsageMeter({ label, used, limit, unit = '', sub, unlimited }: any) {
  const pct = unlimited || !limit ? 0 : Math.min(100, Math.round((used / limit) * 100));
  const tone = unlimited ? 'ok' : pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'ok';
  const limitLabel = unlimited ? '∞' : (limit as number).toLocaleString();
  return (
    <div className="umeter">
      <div className="um-top">
        <span className="um-label">{label}</span>
        <span className="um-val mono"><b>{(used as number).toLocaleString()}</b><span className="dim"> / {limitLabel}{unit}</span></span>
      </div>
      <div className={'um-track um-' + tone}><i style={{ width: (unlimited ? 40 : pct) + '%' }} /></div>
      <div className="um-sub">{sub || (unlimited ? 'No limit' : `${pct}% used`)}{!unlimited && pct >= 90 && <span className="um-warn-tx"> · approaching limit</span>}</div>
    </div>
  );
}

export default function BillingPage() {
  const { user, loading: authLoading } = useAuth();
  const { brands, loading: brandsLoading } = useBrands();
  const { status: creditStatus, loading: creditsLoading } = useCredits();

  const currentPlan = user?.plan || 'free';
  const creditCfg = PLAN_CREDITS[currentPlan] || PLAN_CREDITS.free;
  const currentPlanPricing = PRICING_PLANS.find(
    (p) => p.name.toLowerCase() === currentPlan,
  );

  const [periodInfo, setPeriodInfo] = useState<PeriodInfo>({
    daysIntoMonth: 0,
    daysRemainingInMonth: 0,
  });
  const [billingHistory, setBillingHistory] = useState<ActivityEntry[]>([]);
  const [apiCosts, setApiCosts] = useState<Record<string, number>>({});
  const [usage, setUsage] = useState<UsageBreakdown | null>(null);
  const [usageLoaded, setUsageLoaded] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);

  // One /api/credits/usage fetch for the whole page (period summary for the
  // header plus the full breakdown handed to <UsageSection />), fired in
  // parallel with the billing history. UsageSection used to fetch usage a
  // second time plus a 200-row ledger page on mount.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/credits/usage', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        setUsage(d as UsageBreakdown);
        setPeriodInfo({
          daysIntoMonth: Number(d.daysIntoMonth) || 0,
          daysRemainingInMonth: Number(d.daysRemainingInMonth) || 0,
        });
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setUsageLoaded(true); });

    fetch('/api/payments/history', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        const rows: ActivityEntry[] = (d.history || []).map((h: Record<string, unknown>) =>
          mapHistoryRow(h),
        );
        setBillingHistory(rows);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setHistoryLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  // Owner-only API cost breakdown stays - admin operator view.
  useEffect(() => {
    if (currentPlan !== 'owner') return;
    fetch('/api/api-logs', { credentials: 'include' })
      .then((r) => r.json())
      .then((d) => {
        const costs: Record<string, number> = {};
        for (const log of d.logs || []) {
          if (log.cost && log.platform) {
            costs[log.platform] = (costs[log.platform] || 0) + Number(log.cost);
          }
        }
        setApiCosts(costs);
      })
      .catch(() => {});
  }, [currentPlan]);

  const canCancel = hasActivePaidSubscription(currentPlan, user?.settings);

  // Plan change state
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [planSwitching, setPlanSwitching] = useState('');
  const [annualBilling, setAnnualBilling] = useState(false);
  // Plans with a configured annual Dodo product, and the cycle the user is
  // on now. Empty until loaded, which keeps the annual toggle hidden.
  const [annualAvailable, setAnnualAvailable] = useState<Record<string, boolean>>({});
  const [currentBilling, setCurrentBilling] = useState<'monthly' | 'annual' | null>(null);
  const [nextBillingAt, setNextBillingAt] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/payments/checkout', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        const available: Record<string, boolean> = d.annual && typeof d.annual === 'object' ? d.annual : {};
        setAnnualAvailable(available);
        setCurrentBilling(d.currentBilling === 'annual' || d.currentBilling === 'monthly' ? d.currentBilling : null);
        setNextBillingAt(typeof d.nextBillingAt === 'string' ? d.nextBillingAt : null);
        // /pricing CTAs carry ?plan=pro&billing=annual (directly, or via
        // signup's stash). Preselect the cycle when annual is actually
        // sellable for that plan, and jump to the grid.
        const intent = parsePlanIntent(window.location.search) ?? takePlanIntent();
        if (!intent) return;
        if (intent.billing === 'annual' && available[intent.plan]) setAnnualBilling(true);
        document.getElementById('plan-comparison')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  async function switchPlan(targetPlan: string) {
    const target = targetPlan.toLowerCase();
    const direction = getPlanSwitchDirection(currentPlan, target);

    const billing: 'monthly' | 'annual' = annualBilling && annualAvailable[target] ? 'annual' : 'monthly';
    // Same plan is only a valid checkout as a monthly -> annual switch.
    const isAnnualSwitch = direction === 'current' && billing === 'annual' && currentBilling !== 'annual';
    if (direction === 'unavailable') return;
    if (direction === 'current' && !isAnnualSwitch) return;

    if (target === 'free') {
      // Nothing to cancel on trial or admin-granted plans.
      if (!canCancel) {
        alert(currentPlan === 'trial'
          ? 'Your trial moves to the Free plan automatically when it ends. There is nothing to cancel.'
          : 'There is no active subscription to cancel. Contact support if you want to change this plan.');
        return;
      }
      if (!confirm('Cancel your subscription? Your plan stays active until the end of the period you have paid for. After that you move to the Free plan and are not charged again.')) return;
      setPlanSwitching(target);
      try {
        const res = await fetch('/api/payments/cancel', { method: 'POST', credentials: 'include' });
        const data = await res.json();
        if (!res.ok) {
          alert(data.error || 'Failed to cancel subscription. Please try again or contact support.');
          setPlanSwitching('');
          return;
        }
        window.location.reload();
      } catch {
        alert('Failed to cancel subscription. Please try again.');
        setPlanSwitching('');
      }
      return;
    }

    if (!isAnnualSwitch && direction === 'downgrade') {
      alert('To downgrade, please cancel your current subscription first or manage billing via the customer portal.');
      return;
    }

    setPlanSwitching(target);
    try {
      let step = await requestPlanChange(target, billing);
      if (step.kind === 'preview') {
        if (!confirm(planChangeSummary(targetPlan, billing, step.amountDue, step.currency))) { setPlanSwitching(''); return; }
        step = await requestPlanChange(target, billing, true);
      }
      if (step.kind === 'redirect') window.location.href = step.url;
      else if (step.kind === 'changed') await finishPlanChange();
    } catch (e) {
      alert((e as Error).message || 'Failed to start checkout');
      setPlanSwitching('');
    }
  }

  // Derived values for sub-components ------------------------------------
  const planLabel = creditStatus?.label ?? (currentPlan.charAt(0).toUpperCase() + currentPlan.slice(1));
  const monthlyPriceLabel = currentPlanPricing
    ? currentPlanPricing.price === 'Custom'
      ? 'Custom'
      : `${currentPlanPricing.price}/mo`
    : '-';
  const cycleSuffix = currentPlan === 'free'
    ? 'free tier'
    : currentPlan === 'owner'
      ? 'owner account'
      : currentPlanPricing?.price === 'Custom'
        ? 'invoiced'
        : currentBilling === 'annual'
          ? 'billed yearly'
          : 'billed monthly';

  const noChargeReason = noChargeReasonFor(currentPlan);
  const onAnnual = currentBilling === 'annual' && !!currentPlanPricing && currentPlanPricing.price !== 'Custom';
  // Annual subscribers are invoiced the full year up front.
  const nextInvoiceUsd = onAnnual
    ? parsePriceUsd(currentPlanPricing?.annualPrice) * 12
    : parsePriceUsd(currentPlanPricing?.price);

  const handleManagePlan = () => {
    if (typeof window === 'undefined') return;
    const el = document.getElementById('plan-comparison');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else setShowPlanModal(true);
  };

  // Hide the Usage section + invoice/alerts row entirely for owner -
  // the credit caps are unlimited and the invoice is N/A. Owner still
  // sees their plan card and the API cost breakdown.
  const isOwner = currentPlan === 'owner';

  // ── Presentation-only derived values (no new fetches/handlers) ──
  const monthlyCap = creditStatus?.monthlyCap ?? creditCfg.monthlyCredits;
  const monthlyUsed = creditStatus?.monthlyUsed ?? 0;
  const isUnlimitedCredits = isOwner || monthlyCap >= 99999;
  const creditPct = isUnlimitedCredits || !monthlyCap
    ? 0
    : Math.min(100, Math.round((monthlyUsed / monthlyCap) * 100));
  const planFeatures = currentPlanPricing?.features ?? [];
  // NOTE: nextResetAt is the monthly CREDIT reset (1st of the next UTC month),
  // NOT the subscription's billing anniversary. Dodo charges on the anniversary
  // of the subscription start, which for anyone who didn't subscribe on the 1st
  // is a different date. We don't currently store Dodo's next_billing_date, so
  // this label describes the credit cycle truthfully rather than asserting a
  // charge date we can't compute. The charge date is `nextBillingAt`, which
  // comes from Dodo's next_billing_date.
  const renewLabel = fmtBillDate(creditStatus?.nextResetAt ?? null);
  const nextPaymentLabel = nextBillingAt ? fmtBillDate(nextBillingAt) : null;
  const daysRemaining = periodInfo.daysRemainingInMonth;
  // "Active" = anything above free (trial, paid, owner). Cancel is only
  // offered when there is a real paid subscription behind it.
  const planActive = currentPlan !== 'free';

  // Owner-only engine cost breakdown → "Queries by engine" card data.
  const engineCosts = Object.entries(apiCosts)
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1]);
  const maxEngineCost = engineCosts.length ? Math.max(...engineCosts.map(([, c]) => c)) : 0;

  // Until every source the page renders from has answered, show one neutral
  // placeholder instead of the half-loaded page (which flashed "$0", "No
  // billing activity yet" and zeroed meters before the real data arrived).
  const pageLoading = authLoading || brandsLoading || (creditsLoading && !creditStatus)
    || !usageLoaded || !historyLoaded;

  if (pageLoading) {
    return (
      <div className="lvx">
        <PageHead
          title="Billing & Usage"
          sub="Your plan, what you've used this cycle, and your billing activity - all in one place."
        />
        <div className="page-body">
          <div
            aria-busy="true"
            aria-live="polite"
            style={{
              background: SURFACE, border: `1px solid ${SURFACE_BORDER}`, borderRadius: SURFACE_RADIUS,
              minHeight: 320, display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: TEXT_SECONDARY, fontSize: 13,
            }}
          >
            Loading billing details…
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="lvx">
      <PageHead
        title="Billing & Usage"
        sub="Your plan, what you've used this cycle, and your billing activity - all in one place."
        actions={(
          <>
            <button className="btn-d" onClick={handleManagePlan}>Manage plan</button>
            {planActive && (
              <a className="btn-g" href={BILLING_PORTAL_URL} target="_blank" rel="noopener">⇣ Customer portal</a>
            )}
          </>
        )}
      />

      <div className="page-body">

        {/* Plan + spend header */}
        <section className="bill-head">
          <div className="bh-plan">
            <div className="eyebrow">Current plan</div>
            <div className="bh-name">
              {planLabel}{' '}
              <Badge tone={planActive ? 'pos' : 'neu'}>{planActive ? 'ACTIVE' : 'FREE'}</Badge>
            </div>
            <div className="bh-price">
              {currentPlanPricing?.price === 'Custom'
                ? <span className="mono">Custom</span>
                : onAnnual
                  ? <><span className="mono">{currentPlanPricing?.annualPrice}</span><i>/ month, billed yearly</i></>
                  : <><span className="mono">{currentPlanPricing?.price ?? monthlyPriceLabel}</span><i>/ month</i></>}
            </div>
            <div className="bh-renew">
              {cycleSuffix} · credits renew <b>{renewLabel}</b>{nextPaymentLabel && <> · next payment <b>{nextPaymentLabel}</b></>}
            </div>
            <div className="bh-actions">
              <button className="btn-p" onClick={handleManagePlan}>Change plan</button>
              {canCancel && (
                <button
                  className="btn-g"
                  onClick={() => switchPlan('free')}
                  disabled={planSwitching === 'free'}
                >
                  {planSwitching === 'free' ? 'Cancelling…' : 'Cancel plan'}
                </button>
              )}
            </div>
            {planFeatures.length > 0 && (
              <ul className="bh-feats">
                {planFeatures.map((f: any, i: number) => (
                  <li key={i}>{f}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="bh-spend">
            <div className="eyebrow" style={{ padding: '2px 0 2px' }}>Spend</div>
            <div className="bhs-row">
              <span className="bhs-label">{noChargeReason ? 'This billing period' : 'Next invoice'}</span>
              <span className="bhs-v mono">{noChargeReason ? 'No charge' : `$${nextInvoiceUsd.toFixed(2)}`}</span>
            </div>
            <div className="bhs-meta mono">
              {noChargeReason === 'free'
                ? 'free tier'
                : noChargeReason === 'owner'
                  ? 'owner account'
                  : noChargeReason === 'custom'
                    ? 'invoiced'
                    : onAnnual
                      ? 'billed yearly'
                      : 'billed monthly'}
            </div>
            <div className="bhs-row">
              <span className="bhs-label">Member since</span>
              <span className="bhs-v mono">{fmtBillDate(user?.createdAt ?? null)}</span>
            </div>
            <div className="bhs-meta mono">{daysRemaining} days left in period</div>
          </div>
        </section>

        {/* Usage this period */}
        {!isOwner && (
          <Card
            title="Usage this period"
            lede="How much of your plan you've used since the cycle began. Everything resets at renewal."
            right={<Pill tone="acc"><span className="pulse" /> resets in {daysRemaining} days</Pill>}
          >
            <div className="bill-usage">
              <div className="bu-ring">
                <Donut value={creditPct} size={150} label="Of monthly credits" color="var(--accent)" />
                <div className="bu-ring-sub">
                  <div className="mono">
                    <b>{monthlyUsed.toLocaleString()}</b> of {isUnlimitedCredits ? '∞' : monthlyCap.toLocaleString()} credits
                  </div>
                  <div className="dim mono" style={{ fontSize: 11, marginTop: 3 }}>renews {renewLabel}</div>
                </div>
              </div>
              <div className="bu-meters">
                <UsageMeter
                  label="Monthly credits"
                  used={monthlyUsed}
                  limit={monthlyCap}
                  unlimited={isUnlimitedCredits}
                />
                <UsageMeter
                  label="Brands tracked"
                  used={brands.length}
                  limit={creditCfg.brandsCap}
                  unlimited={creditCfg.brandsCap >= 99999}
                />
              </div>
            </div>
            <div style={{ marginTop: 18 }}>
              <UsageSection numBrandsFromPage={brands.length} usage={usage} />
            </div>
          </Card>
        )}

        {/* Queries by engine - owner-only, real API cost data */}
        {engineCosts.length > 0 && (
          <Card
            title="Queries by engine · this period"
            info="engine"
            lede="Where your query budget went - totals run against each AI engine this cycle."
            right={<span className="mono dim" style={{ fontSize: 11 }}>${engineCosts.reduce((a, [, c]) => a + c, 0).toFixed(2)} TOTAL</span>}
          >
            <div className="bill-engines">
              {engineCosts.map(([platform, cost]) => (
                <div key={platform} style={{ display: 'grid', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 13 }}>{platform}</span>
                    <span className="mono" style={{ fontSize: 12.5 }}><b>${cost.toFixed(2)}</b></span>
                  </div>
                  <Bar value={cost} max={maxEngineCost} />
                </div>
              ))}
            </div>
          </Card>
        )}

        {/* Billing activity / invoice history */}
        <Card
          title="Invoice history"
          info="audit"
          lede="Every charge and plan change on your account."
          padding={false}
        >
          {billingHistory.length === 0 ? (
            <div style={{ padding: '28px 24px', textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
              No billing activity yet.
            </div>
          ) : (
            <div className="tbl-wrap">
              <table className="tbl">
                <thead><tr><th>Date</th><th>Event</th><th className="right">Amount</th><th>Status</th></tr></thead>
                <tbody>
                  {billingHistory.map((row, i) => (
                    <tr key={i}>
                      <td className="num">{fmtBillDate(row.date)}</td>
                      <td><b>{row.event}</b></td>
                      <td className="right num">{row.amount || '-'}</td>
                      <td>
                        <Badge tone={/fail|declin|error/i.test(row.status) ? 'neg' : 'pos'}>
                          {(row.status || 'PROCESSED').toUpperCase()}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {/* Compare plans / change plan */}
        <div id="plan-comparison">
          <ComparePlansGrid
            currentPlan={currentPlan}
            annualBilling={annualBilling}
            onAnnualToggle={setAnnualBilling}
            annualAvailable={annualAvailable}
            currentBilling={currentBilling}
            onSwitchPlan={switchPlan}
            planSwitching={planSwitching}
          />
        </div>

        {/* Owner-only API cost breakdown stays as an admin view. */}
        {currentPlan === 'owner' && Object.keys(apiCosts).length > 0 && (
          <Card title="API cost breakdown" padding={false}>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead><tr><th>Platform</th><th className="right">Total cost</th></tr></thead>
                <tbody>
                  {Object.entries(apiCosts).sort((a, b) => b[1] - a[1]).map(([platform, cost]) => (
                    <tr key={platform}>
                      <td><b>{platform}</b></td>
                      <td className="right num">${cost.toFixed(2)}</td>
                    </tr>
                  ))}
                  <tr>
                    <td><b>Total</b></td>
                    <td className="right num"><b>${Object.values(apiCosts).reduce((a, b) => a + b, 0).toFixed(2)}</b></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>

      {/* Change-Plan modal - kept for any caller that still calls
          setShowPlanModal(true). The new design routes Manage plan to
          the in-page #plan-comparison anchor, but the modal stays as
          a fallback for any narrower viewport flow that needs it. */}
      {showPlanModal && (
        <div
          onClick={() => setShowPlanModal(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 9999,
            background: 'rgba(0,0,0,.5)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: SURFACE, borderRadius: SURFACE_RADIUS,
              padding: '24px 26px', maxWidth: 720, width: '100%',
              maxHeight: '85vh', overflowY: 'auto',
              boxShadow: '0 20px 60px rgba(0,0,0,.2)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 700, color: TEXT_PRIMARY }}>Change plan</div>
                <div style={{ fontSize: 12, color: TEXT_SECONDARY, marginTop: 2 }}>
                  Currently on <strong style={{ textTransform: 'capitalize' }}>{currentPlan}</strong>.
                </div>
              </div>
              <button
                onClick={() => setShowPlanModal(false)}
                aria-label="Close"
                style={{
                  width: 32, height: 32, borderRadius: '50%',
                  border: `1px solid ${SURFACE_BORDER}`, background: SURFACE,
                  cursor: 'pointer', fontSize: 18, color: TEXT_SECONDARY,
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                }}
              >×</button>
            </div>
            <div style={{ marginBottom: 12 }}>
              <ComparePlansGrid
                currentPlan={currentPlan}
                annualBilling={annualBilling}
                onAnnualToggle={setAnnualBilling}
                annualAvailable={annualAvailable}
                currentBilling={currentBilling}
                onSwitchPlan={switchPlan}
                planSwitching={planSwitching}
              />
            </div>
            {currentPlan !== 'free' && (
              <div style={{ textAlign: 'center', marginTop: 12 }}>
                <a
                  href={BILLING_PORTAL_URL}
                  target="_blank"
                  rel="noopener"
                  style={{ fontSize: 12, color: TEXT_SECONDARY, textDecoration: 'underline' }}
                >
                  Manage billing via customer portal
                </a>
              </div>
            )}
          </div>
        </div>
      )}

      <style>{`
        @media (max-width: 760px) {
          .billing-row-2col {
            grid-template-columns: 1fr !important;
          }
        }
      `}</style>
    </div>
  );
}

void PLAN_LIMITS;
