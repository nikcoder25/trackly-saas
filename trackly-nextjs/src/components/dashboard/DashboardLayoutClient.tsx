'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { BrandProvider, useBrands } from '@/contexts/BrandContext';
import { RunProvider, useRun, markPendingFirstRun, markBrandAutoRan, getAutoRanBrandIds, PENDING_FIRST_RUN_KEY, resolveAutoFirstScan, type AutoScanBrand } from '@/contexts/RunContext';
import { CreditsProvider, useCredits } from '@/contexts/CreditsContext';
import { PLAN_LIMITS } from '@/lib/constants';
import { planEnginesLabel, TRACKED_ENGINE_COUNT } from '@/lib/plan-limits';
import LvxShell from '@/components/dashboard/LvxShell';
import ShellV3 from '@/components/dashboard/v3/ShellV3';
import { UiFlagProvider, useUiFlag } from '@/contexts/UiFlagContext';
import { DEFAULT_UI, type UiVersion } from '@/lib/ui-flag';
import LockedBrandBanner from '@/components/dashboard/LockedBrandBanner';
import PaymentSuccessBanner from '@/components/dashboard/PaymentSuccessBanner';
import GlobalRunProgress from '@/components/dashboard/GlobalRunProgress';
import GlobalLiveToasts from '@/components/dashboard/GlobalLiveToasts';
import OnboardingChecklist from '@/components/dashboard/OnboardingChecklist';
import LowBalanceBanner from '@/components/dashboard/LowBalanceBanner';
import CreditMigrationBanner from '@/components/dashboard/CreditMigrationBanner';
import { ToastProvider } from '@/components/dashboard/Toast';
import { SkeletonStyles } from '@/components/dashboard/Skeleton';
import AddBrandModal from '@/components/dashboard/AddBrandModal';
import Link from 'next/link';
import { appPagePath, loginPathFor } from '@/lib/session-resume';

function OnboardingModal() {
  const { brands, sharedBrands, loading, error, setSelectedBrand, refreshBrands } = useBrands();
  const { user } = useAuth();
  const [dismissed, setDismissed] = useState(false);
  // Show the AddBrandModal when user has zero brands (first-time onboarding).
  // Not when the brand list failed to load (429, network, expired session):
  // an empty list then means "unknown", and the modal would cover the page
  // of a user who has clients.
  if (loading || error || brands.length > 0 || sharedBrands.length > 0 || dismissed) return null;

  return (
    <AddBrandModal
      onClose={() => setDismissed(true)}
      onCreated={(brand) => {
        setSelectedBrand(brand);
        // Flag the brand-new brand for an automatic first scan, then refresh.
        // <AutoFirstRun> below actually dispatches the run once the brand
        // lands in context - this survives the modal unmounting on create.
        markPendingFirstRun(brand.id);
        refreshBrands();
      }}
    />
  );
}

/**
 * Dispatches the automatic first scan so the user never has to click "Run".
 *
 * Two triggers, in order of precedence:
 *   1. The explicit creation flag (markPendingFirstRun) set by "Create Brand &
 *      Run" - the fast path right after onboarding.
 *   2. A durable fallback: whenever the brand the user is looking at has
 *      tracked prompts but no results yet and has never been auto-scanned, the
 *      scan starts on its own. This rescues every case where the creation flag
 *      was lost - a refresh, a new tab, the email-verification redirect, or an
 *      earlier dispatch that errored - which is what left brands stranded on
 *      "Run your first scan" despite repeated fixes to the flag path alone.
 *
 * Mounted persistently under the providers so it fires regardless of which
 * modal created the brand. The per-brand localStorage guard (markBrandAutoRan)
 * plus the in-memory firedRef keep it to exactly one automatic attempt per
 * brand, so it never loops or burns credits twice - across reloads and tabs.
 */
function AutoFirstRun() {
  const { brands, loading, selectedBrand, selectedBrandLocked } = useBrands();
  const { startRun, live } = useRun();
  const firedRef = useRef(false);

  useEffect(() => {
    if (loading || firedRef.current) return;
    // A locked brand (over plan limit) can't run; don't auto-dispatch - the
    // server would just reject it and we'd waste the one-shot guard.
    if (selectedBrandLocked) return;

    let pendingId: string | null = null;
    try { pendingId = sessionStorage.getItem(PENDING_FIRST_RUN_KEY); } catch { /* storage unavailable */ }

    const decision = resolveAutoFirstScan(
      pendingId,
      (selectedBrand as AutoScanBrand | null) ?? null,
      brands as AutoScanBrand[],
      live.running,
      getAutoRanBrandIds(),
    );
    if (decision.action === 'clear') {
      try { sessionStorage.removeItem(PENDING_FIRST_RUN_KEY); } catch {}
      return;
    }
    if (decision.action !== 'run') return; // idle or wait - nothing to do yet

    firedRef.current = true;
    markBrandAutoRan(decision.brandId);
    try { sessionStorage.removeItem(PENDING_FIRST_RUN_KEY); } catch {}
    // Visible breadcrumb for onboarding QA: open DevTools → Console and you'll
    // see this line the moment the first scan kicks off on its own. If you
    // create a brand and this never logs, the auto-start didn't reach the
    // dispatch and we have a concrete signal to chase. Cheap and safe to keep
    // - it only ever fires on the single automatic first scan per brand.
    // eslint-disable-next-line no-console
    console.info('[livesov] auto-first-scan: starting first scan automatically for brand', decision.brandId);
    startRun(false, { auto: true, brandId: decision.brandId });
  }, [loading, brands, selectedBrand, selectedBrandLocked, live.running, startRun]);

  return null;
}

function TrialBanner() {
  const { user } = useAuth();
  const { status } = useCredits();
  if (!user || user.plan !== 'trial' || !user.trialEndsAt) return null;
  const endMs = new Date(user.trialEndsAt).getTime();
  if (isNaN(endMs)) return null;
  const msLeft = endMs - Date.now();
  if (msLeft <= 0) return null;
  const daysLeft = Math.ceil(msLeft / (24 * 60 * 60 * 1000));
  const hoursLeft = Math.ceil(msLeft / (60 * 60 * 1000));
  const label = daysLeft > 1 ? `${daysLeft} days` : `${hoursLeft} hour${hoursLeft === 1 ? '' : 's'}`;

  // One user-facing unit everywhere: a "scan" = one prompt checked on one AI
  // engine, which maps 1:1 to an internal credit. We surface the trial's
  // monthly scan allowance (the credit cap) rather than a soup of
  // prompts/credits/runs so the banner can't contradict the run dialog.
  const scansIncluded = status && status.monthlyCap > 0 ? status.monthlyCap : null;
  const platformsCopy = planEnginesLabel('trial').replace(/^All/, 'all');

  // Until the email is verified the trial is the short provisional window
  // (~24h). Rather than look like a bug ("24 hours" vs "7 days"), say so and
  // point the user at verification to unlock the full 7 days.
  const unverified = !user.emailVerified;

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', marginBottom: 10,
      background: 'rgba(16,185,129,.06)', border: '1px solid rgba(16,185,129,.25)',
      borderRadius: 'var(--radius-xs)', fontSize: 12, color: 'var(--text)',
    }}>
      <span className="lvx-banner-ico" style={{ fontSize: 14, color: 'var(--green)' }}>★</span>
      <div style={{ flex: 1 }}>
        <strong>Trial</strong>
        <span style={{ margin: '0 6px', opacity: 0.5 }}>-</span>
        <span>{label} left{scansIncluded != null ? ` · ${scansIncluded.toLocaleString()} scans included` : ''} &middot; {platformsCopy}</span>
        {unverified && (
          <span style={{ color: 'var(--muted)' }}> &middot; verify your email to unlock the full 7-day trial</span>
        )}
      </div>
      <Link href="/dashboard/account" style={{
        fontSize: 11, fontWeight: 700, color: 'var(--primary)', textDecoration: 'none',
      }}>Upgrade →</Link>
    </div>
  );
}

function TrialEndedBanner() {
  const { user } = useAuth();
  const [dismissed, setDismissed] = useState(false);

  const trialEndsAtISO = user?.trialEndsAt || null;
  const storageKey = trialEndsAtISO ? `livesov_trial_ended_seen_v1:${trialEndsAtISO}` : null;

  useEffect(() => {
    if (!storageKey) return;
    try {
      if (window.localStorage.getItem(storageKey) === '1') setDismissed(true);
    } catch {
      // localStorage unavailable - banner will simply re-show next mount
    }
  }, [storageKey]);

  // Post-trial state: either the DB row still says 'trial' (expired, but the
  // hourly trial-expiry sweep hasn't run yet) or the sweep already moved it
  // to 'free' and stamped settings.trialExpiredAt.
  const expiredTrial = user?.rawPlan === 'trial'
    || (user?.rawPlan === 'free' && !!user?.settings?.trialExpiredAt);
  if (!user || !expiredTrial || user.plan !== 'free' || !trialEndsAtISO) return null;
  const endMs = new Date(trialEndsAtISO).getTime();
  if (isNaN(endMs) || endMs > Date.now()) return null;
  if (dismissed) return null;

  const handleDismiss = () => {
    setDismissed(true);
    if (storageKey) {
      try { window.localStorage.setItem(storageKey, '1'); } catch { /* ignore */ }
    }
  };

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', marginBottom: 10,
      background: 'rgba(245,158,11,.06)', border: '1px solid rgba(245,158,11,.25)',
      borderRadius: 'var(--radius-xs)', fontSize: 12, color: 'var(--text)',
    }}>
      <span className="lvx-banner-ico" style={{ fontSize: 14, color: '#f59e0b' }}>⏱</span>
      <div style={{ flex: 1 }}>
        <strong>Your free trial has ended.</strong>
        <span style={{ margin: '0 6px', opacity: 0.5 }}>-</span>
        <span>You&apos;re now on the Free plan with reduced limits. Upgrade to restore all {TRACKED_ENGINE_COUNT} AI engines, {PLAN_LIMITS.trial.trackedPromptsPerAccount} tracked prompts, and more scans per month.</span>
      </div>
      <Link href="/dashboard/account" style={{
        fontSize: 11, fontWeight: 700, color: '#fff', background: 'var(--primary)',
        padding: '5px 10px', borderRadius: 4, textDecoration: 'none', whiteSpace: 'nowrap',
      }}>Upgrade →</Link>
      <button onClick={handleDismiss} style={{
        background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer',
        fontSize: 14, padding: 0, lineHeight: 1, opacity: 0.5,
      }} aria-label="Dismiss">×</button>
    </div>
  );
}

function EmailVerificationBanner() {
  const { user, refreshUser } = useAuth();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  if (!user || user.emailVerified) return null;

  const handleResend = async () => {
    setSending(true);
    setError('');
    setSent(false);
    try {
      let res = await fetch('/api/auth/resend-verification', {
        method: 'POST',
        credentials: 'include',
      });

      // If token expired, refresh and retry once
      if (res.status === 401) {
        try {
          const refreshRes = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
          if (refreshRes.ok) {
            res = await fetch('/api/auth/resend-verification', {
              method: 'POST',
              credentials: 'include',
            });
          }
        } catch {
          // Refresh failed - fall through with original 401 response
        }
      }

      let data;
      try {
        data = await res.json();
      } catch {
        throw new Error('Server error - please try again later.');
      }
      if (!res.ok) throw new Error(data.error || 'Failed to send verification email');

      // Backend says already verified - refresh user state to hide the banner
      if (data.message === 'Email already verified') {
        await refreshUser();
        return;
      }

      setSent(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 12, padding: '10px 16px', marginBottom: 14,
      background: 'rgba(239,68,68,.06)', border: '1px solid rgba(239,68,68,.2)',
      borderRadius: 'var(--radius-xs)', fontSize: 12, color: '#ef4444',
    }}>
      <span className="lvx-banner-ico" style={{ fontSize: 16 }}>&#9993;</span>
      <div style={{ flex: 1 }}>
        <strong>Email not verified.</strong> Please check your inbox for a verification link.
        {sent && !error
          ? <span style={{ color: '#10b981', fontWeight: 600, marginLeft: 8 }}>Verification email sent! Check your inbox.</span>
          : (
            <button
              onClick={handleResend}
              disabled={sending}
              style={{
                background: 'none', border: 'none', color: 'var(--primary)', cursor: sending ? 'default' : 'pointer',
                fontWeight: 700, fontSize: 12, marginLeft: 8, textDecoration: 'underline', textUnderlineOffset: 2, padding: 0,
              }}
            >{sending ? 'Sending...' : 'Resend verification email'}</button>
          )}
        {error && <span style={{ color: '#ef4444', marginLeft: 8 }}>Failed: {error}</span>}
      </div>
    </div>
  );
}

function UsageLimitBanner() {
  const { user } = useAuth();
  const { brands, selectedBrand, plan, brandLimit, overLimit, loading: brandsLoading } = useBrands();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [runsUsed, setRunsUsed] = useState(0);
  const [runsLoaded, setRunsLoaded] = useState(false);

  const currentPlan = plan || user?.plan || 'free';
  const limits = PLAN_LIMITS[currentPlan] || PLAN_LIMITS.free;

  // Fetch monthly run count
  useEffect(() => {
    if (brandsLoading || !brands.length) return;
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    let count = 0;
    for (const brand of brands) {
      const b = brand as Record<string, unknown>;
      for (const run of ((b.runs || []) as Array<{ time?: string; date?: string }>)) {
        const t = new Date(run.time || run.date || 0).getTime();
        if (t >= thirtyDaysAgo) count++;
      }
    }
    setRunsUsed(count);
    setRunsLoaded(true);
  }, [brandsLoading, brands]);

  // Re-check after a run completes
  useEffect(() => {
    const handler = () => {
      setDismissed(null); // Un-dismiss so new limits show
      const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
      let count = 0;
      for (const brand of brands) {
        const b = brand as Record<string, unknown>;
        for (const run of ((b.runs || []) as Array<{ time?: string; date?: string }>)) {
          const t = new Date(run.time || run.date || 0).getTime();
          if (t >= thirtyDaysAgo) count++;
        }
      }
      setRunsUsed(count);
    };
    window.addEventListener('livesov:run-complete', handler);
    return () => window.removeEventListener('livesov:run-complete', handler);
  }, [brands]);

  if (brandsLoading || !runsLoaded) return null;

  // Compute which limits are hit
  const b = selectedBrand as Record<string, unknown> | null;
  const competitorCount = b?.competitors ? (b.competitors as string[]).length : 0;
  // Account-wide tracked prompts (v3 spec): sum across every brand
  // the user owns, since the cap is no longer per-brand.
  let accountPromptCount = 0;
  for (const brand of brands) {
    const br = brand as Record<string, unknown>;
    if (Array.isArray(br?.queries)) accountPromptCount += (br.queries as string[]).length;
  }

  interface LimitAlert {
    key: string;
    icon: string;
    label: string;
    used: number;
    max: number;
    severity: 'danger' | 'warning';
    message: string;
  }

  const alerts: LimitAlert[] = [];

  // Brand limit
  if (brands.length >= brandLimit && brandLimit < 9999) {
    alerts.push({
      key: 'brands', icon: '◆', label: 'Brands', used: brands.length, max: brandLimit,
      severity: brands.length > brandLimit ? 'danger' : 'warning',
      message: brands.length > brandLimit
        ? `You have ${brands.length} brands but your plan allows ${brandLimit}. Excess brands are locked.`
        : `You've reached your brand limit (${brandLimit}). Delete a brand or upgrade to add more.`,
    });
  }

  // Run limit
  if (limits.runsPerMonth < 9999) {
    const runPct = limits.runsPerMonth > 0 ? (runsUsed / limits.runsPerMonth) * 100 : 0;
    if (runPct >= 80) {
      alerts.push({
        key: 'runs', icon: '▶', label: 'Runs', used: runsUsed, max: limits.runsPerMonth,
        severity: runPct >= 100 ? 'danger' : 'warning',
        message: runPct >= 100
          ? `Monthly run limit reached (${runsUsed}/${limits.runsPerMonth}). You can't run queries until the limit resets.`
          : `You've used ${runsUsed} of ${limits.runsPerMonth} monthly runs (${Math.round(runPct)}%). Consider upgrading if you need more.`,
      });
    }
  }

  // Account-wide tracked-prompt limit (v3 spec). The cap is shared
  // across every brand the user owns; we surface remaining slots
  // rather than a per-brand count so the alert reflects the actual
  // gating math the server enforces.
  if (limits.trackedPromptsPerAccount < 9999 && accountPromptCount >= limits.trackedPromptsPerAccount) {
    alerts.push({
      key: 'trackedPrompts', icon: '⚡', label: 'Tracked prompts', used: accountPromptCount, max: limits.trackedPromptsPerAccount,
      severity: accountPromptCount > limits.trackedPromptsPerAccount ? 'danger' : 'warning',
      message: `You're using ${accountPromptCount}/${limits.trackedPromptsPerAccount} tracked prompts (account-wide). Remove some or upgrade to add more.`,
    });
  }

  // Competitor limit
  if (limits.competitors > 0 && limits.competitors < 9999 && competitorCount >= limits.competitors) {
    alerts.push({
      key: 'competitors', icon: '⊘', label: 'Competitors', used: competitorCount, max: limits.competitors,
      severity: 'warning',
      message: `Competitor tracking limit reached (${competitorCount}/${limits.competitors}).`,
    });
  }

  if (alerts.length === 0) return null;

  // Allow dismiss - but key it to the current alert state so it re-appears when limits change
  const alertKey = alerts.map(a => a.key).sort().join(',');
  if (dismissed === alertKey) return null;

  const hasDanger = alerts.some(a => a.severity === 'danger');
  const accentColor = hasDanger ? '#ef4444' : '#f59e0b';

  // Build a concise summary of what hit the limit, e.g. "Brands 1/1, Runs 50/50"
  const limitSummary = alerts.map(a => `${a.label} ${a.used}/${a.max >= 9999 ? '∞' : a.max}`).join(', ');

  // Surface a "Manage prompts" CTA when the tracked-prompt cap is the
  // alert that's firing - that page lets the user trim prompts back
  // into limit instead of forcing a plan upgrade.
  const promptsAlert = alerts.find(a => a.key === 'trackedPrompts');

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', marginBottom: 8,
      background: hasDanger ? 'rgba(239,68,68,.05)' : 'rgba(245,158,11,.05)',
      border: `1px solid ${hasDanger ? 'rgba(239,68,68,.15)' : 'rgba(245,158,11,.15)'}`,
      borderRadius: 'var(--radius-xs)', fontSize: 11, lineHeight: 1.4,
    }}>
      <span style={{ color: accentColor, fontSize: 12, flexShrink: 0 }}>●</span>
      <span style={{ flex: 1, minWidth: 0, color: 'var(--muted)' }}>
        <span style={{ fontWeight: 600, color: accentColor }}>
          {hasDanger ? 'Limit reached' : 'Nearing limit'}
        </span>
        <span style={{ margin: '0 4px', opacity: 0.4 }}>-</span>
        <span style={{ fontFamily: 'var(--mono)', fontSize: 10, fontWeight: 500 }}>{limitSummary}</span>
      </span>
      {promptsAlert && (
        <Link href="/dashboard/prompts" style={{
          fontSize: 10, fontWeight: 700, color: accentColor, textDecoration: 'none',
          whiteSpace: 'nowrap', flexShrink: 0,
          padding: '3px 8px', borderRadius: 4,
          border: `1px solid ${accentColor}`,
        }}>
          Manage prompts
        </Link>
      )}
      <Link href="/dashboard/billing" style={{
        fontSize: 10, color: 'var(--muted)', textDecoration: 'underline', whiteSpace: 'nowrap', flexShrink: 0,
      }}>
        View usage
      </Link>
      <Link href="/dashboard/account" style={{
        fontSize: 10, fontWeight: 600, color: 'var(--primary)', textDecoration: 'none',
        whiteSpace: 'nowrap', flexShrink: 0,
      }}>
        Upgrade →
      </Link>
      <button onClick={() => setDismissed(alertKey)} style={{
        background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer',
        fontSize: 13, padding: 0, lineHeight: 1, flexShrink: 0, opacity: 0.4,
      }} aria-label="Dismiss">×</button>
    </div>
  );
}

/**
 * Polls for background/scheduled run completions every 60s.
 * When a cron/scheduled run finishes while the user has the dashboard open,
 * this detects the new run and refreshes brand data across all pages.
 */
function BackgroundRunPoller() {
  const { brands, refreshBrands } = useBrands();
  const { live } = useRun();
  const lastRunCountRef = useRef<number | null>(null);
  // Read brands through a ref so the 60s interval survives refreshBrands()
  // (which replaces the array and used to reset the timer every tick).
  const brandsRef = useRef(brands);
  brandsRef.current = brands;

  useEffect(() => {
    // Don't poll while a user-triggered run is active (RunContext handles that)
    if (live.running) return;

    // Track current run count on mount
    if (lastRunCountRef.current === null) {
      let count = 0;
      for (const brand of brandsRef.current) {
        const b = brand as Record<string, unknown>;
        count += ((b.runs || []) as unknown[]).length;
      }
      lastRunCountRef.current = count;
    }

    const interval = setInterval(async () => {
      // Skip if a run started while we were waiting
      if (live.running) return;

      try {
        await refreshBrands();
      } catch {
        // Silently ignore - will retry next interval
      }
    }, 60000); // Poll every 60 seconds

    return () => clearInterval(interval);
  }, [live.running, refreshBrands]);

  // Detect new runs after refreshBrands updates brands
  useEffect(() => {
    if (lastRunCountRef.current === null) return;

    let count = 0;
    for (const brand of brands) {
      const b = brand as Record<string, unknown>;
      count += ((b.runs || []) as unknown[]).length;
    }

    if (count > lastRunCountRef.current) {
      // A new run was detected (likely from a scheduled/cron run)
      window.dispatchEvent(new CustomEvent('livesov:run-complete'));
    }
    lastRunCountRef.current = count;
  }, [brands]);

  return null;
}

export default function DashboardLayoutClient({ children, initialUi = DEFAULT_UI }: { children: React.ReactNode; initialUi?: UiVersion }) {
  return <UiFlagProvider initial={initialUi}><DashboardLayoutInner>{children}</DashboardLayoutInner></UiFlagProvider>;
}

function DashboardLayoutInner({ children }: { children: React.ReactNode }) {
  const { isV3 } = useUiFlag();
  const { user, loading } = useAuth();
  // A client login always gets the v3 shell in its read-only form: no
  // account banners, no first-scan or add-client flows.
  const clientLogin = !!user?.clientAccess;
  const Shell = isV3 || clientLogin ? ShellV3 : LvxShell;
  const router = useRouter();
  const pathname = usePathname();

  // Client-side auth guard. Middleware already redirects logged-out requests
  // server-side, but a session that lapses client-side (e.g. /api/auth/me
  // returns no user after the cookie expires) would otherwise leave the layout
  // rendering nothing - a blank white screen. Redirect to /login instead, and
  // keep showing the spinner (below) until the navigation lands.
  useEffect(() => {
    if (!loading && !user) {
      // Remember the page and its query (?brand=...) under the name the login
      // page reads. This used to send a "next" parameter, which login ignored, so a
      // session that lapsed in the tab always came back to the Overview.
      const here = typeof window !== 'undefined' ? window.location.pathname + window.location.search : pathname || '';
      router.replace(loginPathFor(here && here !== '/dashboard' ? appPagePath(here) : null));
    }
  }, [loading, user, pathname, router]);

  // Spinner while the auth check is in flight OR while we're redirecting an
  // unauthenticated visitor - never a blank screen.
  if (loading || !user) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)' }}>
        <div style={{ width: 32, height: 32, border: '2px solid var(--primary)', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
      </div>
    );
  }

  return (
    <BrandProvider>
    <CreditsProvider>
    <RunProvider>
    <ToastProvider>
    {!clientLogin && <OnboardingModal />}
    {!clientLogin && <AutoFirstRun />}
    <BackgroundRunPoller />
    <SkeletonStyles />
    <>
      <Shell
        banners={clientLogin ? undefined : <>
          <Suspense fallback={null}><PaymentSuccessBanner /></Suspense>
          <LockedBrandBanner />
          <TrialBanner />
          <TrialEndedBanner />
          <EmailVerificationBanner />
          <CreditMigrationBanner />
          <LowBalanceBanner />
          <UsageLimitBanner />
          <OnboardingChecklist />
          <GlobalRunProgress />
        </>}
      >
        {children}
      </Shell>
      {!clientLogin && <GlobalLiveToasts />}
    </>
    </ToastProvider>
    </RunProvider>
    </CreditsProvider>
    </BrandProvider>
  );
}
