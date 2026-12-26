import { rivalRulesKey } from '@/lib/rival-compare';
import crypto from 'crypto';
import { compactRuns } from '@/lib/run-history';
import { pool, auditLog, ensureColumns } from '@/lib/db';
import { isRedirectCitationHost } from '@/lib/citation-hosts';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandWithAccess, uid, decryptApiKeys, loadTenantFairnessSettings } from '@/lib/helpers';
import { setTenantFairness } from '@/lib/fairness-scheduler';
import { getPlanLimits, getEffectivePlan, capPlatformsForPlan, GOOGLE_AI_ENGINES, MIN_FULL_SCANS_PER_DAY, isGoogleAiEngine } from '@/lib/constants';
import { breakerMessage } from '@/lib/engine-failure';
import { countTrackedPromptsForOwner } from '@/lib/prompt-quota';
import { reserveTrialPromptBudget, releaseTrialPromptBudget } from '@/lib/anti-abuse';
import { queryAI, getDefaultModel, estimateCost, circuitBreakerCheck, apiKeyFailureReason, resetApiKeyFailures, pickBestKey, withDeepRetry, withCacheAndRetry, isTransientError, acquirePlatformSlot, resolveChatGPTModel } from '@/lib/ai-platforms';
import { isSearchEnabled, getRunCacheMaxAgeSeconds } from '@/lib/response-cache';
import { chatGptAppEnabled, CHATGPT_APP_MODEL } from '@/lib/chatgpt-app';
import { resolveSearchModelWithBudget } from '@/lib/search-budget';
import { reconcileStaleRuns } from '@/lib/run-reconciler';
import { computeSovFromResults } from '@/lib/run-sov';
import { evaluateAiAlertsAfterScan } from '@/lib/ai-alerts';
import { reportEngineOutages } from '@/lib/engine-outage';
import { getAdminModel } from '@/lib/site-config';
import { parseResponse, buildBrandMatcher, detectCompetitors, aggregateCompetitorCounts } from '@/lib/parser';
import { mergeCitations, persistCitations, type CitationBatchRow } from '@/lib/citations';
import { persistFanout, type FanoutBatchRow } from '@/lib/fanout';
import { refreshRecommendationsAfterRun } from '@/lib/recommendations-engine';
import { after } from 'next/server';
import { mergeRetryIntoRun, stillFailedPairs } from '@/lib/run-merge';

// runId -> id of the earlier scan a retry run should be merged into
// (Prompts & answers "Rerun" on failed rows). Retry runs always execute
// in-process, so a module-level map is enough to hand the target to the
// background job without widening executeRunBackground's signature.
const retryMergeTargets = new Map<string, string>();
// runId -> exact "platform\u0000query" pairs to run. Set by "Rerun all failed",
// which retries different prompts on different engines in one scan: running
// the full queries x platforms grid would re-ask (and bill) combos that
// already succeeded.
const retryPairTargets = new Map<string, Set<string>>();
const pairKey = (plat: string, q: string) => `${plat}\u0000${q}`;
import { isQueueAvailable, enqueueBrandRun } from '@/lib/job-queue';
import { getServerKeys } from '@/lib/server-keys';
import { resolveKeysForTenant, recordTenantKeyResult } from '@/lib/tenant-keys';
import { logger } from '@/lib/logger';
import { checkUserIpRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { checkCostCap } from '@/lib/cost-tracker';
import {
  reserveCredits,
  reserveManualWithCooldown,
  refundCredits,
  tryClaimLowBalanceNotify,
  tryClaimMonthlyResetNotify,
} from '@/lib/credits';
import { getPlanCredits, isLowBalance, resolveModelForPlan, applyChatGPTCohortOverride } from '@/lib/plan-config';
import { geminiGroundingWithinBudget } from '@/lib/gemini-grounding-budget';
import { billingTenantId, recordCacheHitCredit } from '@/lib/run-billing';
import { sendLowCreditsEmail, sendAutoSkipEmail, sendMonthlyResetEmail } from '@/lib/email';

const PLATFORM_KEY_MAP: Record<string, string> = {
  ChatGPT: 'openai', Perplexity: 'perplexity', Claude: 'claude',
  Gemini: 'gemini', Grok: 'grok',
  'Google AI Overview': 'litescrape', 'Google AI Mode': 'litescrape',
};
const PLATFORMS = ['ChatGPT', 'Perplexity', 'Claude', 'Gemini', 'Grok', ...GOOGLE_AI_ENGINES];
const PLAN_DEFAULT_PLATFORMS: Record<string, string[]> = {
  starter: ['ChatGPT', 'Claude'],
  free:    ['Gemini', 'Grok'],
};
const FAIL_THRESHOLD = 5;

// Auto-create the active_runs table if it doesn't exist, and
// additively add any diagnostic columns introduced later. Additive
// ALTERs are guarded by IF NOT EXISTS so restart-on-upgrade is safe.
async function ensureActiveRunsTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS active_runs (
      id TEXT PRIMARY KEY,
      brand_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      total_expected INT DEFAULT 0,
      received INT DEFAULT 0,
      found_count INT DEFAULT 0,
      error_count INT DEFAULT 0,
      results JSONB DEFAULT '[]'::jsonb,
      final_data JSONB,
      error TEXT,
      platforms JSONB DEFAULT '[]'::jsonb,
      queries JSONB DEFAULT '[]'::jsonb,
      started_at TIMESTAMPTZ DEFAULT NOW(),
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  // Track which task the worker is currently on. Written just before
  // each queryAI call; left populated if the worker hangs so ops can
  // see the suspect platform + query in /api/admin/diagnostic.
  await pool.query(`ALTER TABLE active_runs ADD COLUMN IF NOT EXISTS last_platform_attempted TEXT`);
  await pool.query(`ALTER TABLE active_runs ADD COLUMN IF NOT EXISTS last_query_attempted TEXT`);
  await pool.query(`ALTER TABLE active_runs ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ`);
  // Reservation kind ('auto' for cron, 'manual' for user-triggered). Read
  // by the watchdog reaper so a crashed run can refund credits against
  // the same counter slot reserveCredits() debited. Without this the
  // reaper has to guess, and a wrong guess on manual runs over-refunds
  // the daily counter.
  await pool.query(`ALTER TABLE active_runs ADD COLUMN IF NOT EXISTS kind TEXT`);

  // Exactly-once refund guard. Both the worker's terminal `finally` and the
  // watchdog reaper (run-reconciler) can finalize the same run under a hang;
  // without a shared marker they each refund `total_expected - chargeable`,
  // double-crediting the counter (and the drift sweeper only corrects upward
  // drift, so the over-refund sticks until month rollover). Every refund path
  // now flips this flag with an atomic compare-and-set and only the winner
  // applies the refund. DEFAULT FALSE so existing rows are refundable once.
  await pool.query(`ALTER TABLE active_runs ADD COLUMN IF NOT EXISTS credits_refunded BOOLEAN NOT NULL DEFAULT FALSE`);

  // Records the moment a brand's guaranteed first run is claimed. Used to
  // exempt exactly one run per brand from the daily manual cap (see the
  // "first-run exemption" block in POST). NULL = first run not yet taken.
  await pool.query(`ALTER TABLE brands ADD COLUMN IF NOT EXISTS first_run_at TIMESTAMPTZ`);

  // Clean up any pre-existing duplicate 'running' rows before the unique
  // index is created. Keep the most recent per brand; mark the rest as
  // error. Idempotent: a second run has nothing to clean up.
  await pool.query(`
    UPDATE active_runs
       SET status = 'error',
           error = COALESCE(error, 'reconciled: duplicate running row at migration time'),
           completed_at = NOW()
     WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY brand_id ORDER BY started_at DESC) AS rn
         FROM active_runs
         WHERE status = 'running'
       ) t
       WHERE rn > 1
     )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_active_runs_one_running_per_brand
      ON active_runs (brand_id) WHERE status = 'running'
  `);
  // Partial index for the watchdog scan and the new /api/runs/active
  // endpoint. `WHERE status='running'` keeps the index tiny (typically
  // < N_brands rows) so both queries become index-only scans on a
  // table that grows unbounded over time.
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_active_runs_running_updated_at
      ON active_runs (updated_at) WHERE status = 'running'
  `);
}

// Ensure table exists on first call (cached in globalThis)
const g = globalThis as unknown as { _activeRunsTableReady?: boolean };
async function initTable() {
  if (g._activeRunsTableReady) return;
  await ensureActiveRunsTable();
  g._activeRunsTableReady = true;
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  // Pull the request id stamped by the edge middleware. Threaded into the
  // background worker so /api/metrics, /api/admin/diagnostic, and Sentry
  // events all reference the same correlation key for this run.
  const requestId = request.headers.get('x-request-id') || undefined;
  // Allow internal cron calls authenticated via x-cron-secret header
  const cronSecret = process.env.CRON_SECRET;
  const cronHeader = request.headers.get('x-cron-secret');
  let user: { id: string; email?: string };
  let isCronCall = false;
  let callerIsAdminOrOwner = false;

  if (cronSecret && cronHeader && cronSecret.length === cronHeader.length &&
      crypto.timingSafeEqual(Buffer.from(cronSecret), Buffer.from(cronHeader))) {
    // Internal cron call - resolve brand owner from the brand record
    isCronCall = true;
    const { id: brandId } = await params;
    const brandRow = await pool.query('SELECT user_id FROM brands WHERE id = $1', [brandId]);
    if (!brandRow.rows.length) return Response.json({ error: 'Brand not found' }, { status: 404 });
    user = { id: brandRow.rows[0].user_id };
  } else {
    const authResult = await requireVerifiedAuth(request, pool);
    if (authResult instanceof Response) return authResult;
    user = authResult;

    // Load caller's plan/role for the admin/owner limit bypass further down.
    const roleResult = await pool.query('SELECT plan, role FROM users WHERE id = $1', [user.id]);
    const userPlan = roleResult.rows[0]?.plan || 'free';
    const userRole = roleResult.rows[0]?.role || '';
    callerIsAdminOrOwner = userPlan === 'owner' || userRole === 'admin';

    // Per-user cap on manual run triggers. Runs burn real AI provider spend,
    // so a tighter 10/15min ceiling stops an abusive client from blowing
    // through per-minute budgets even if they stay under the plan's monthly
    // run quota. Cron-triggered calls skip this (they already stage via
    // BATCH_SIZE/BRAND_STAGGER_MS).
    const rl = await checkUserIpRateLimit('brand_run', user.id, getClientIp(request), {
      user: { max: 10, windowMs: 15 * 60 * 1000 },
      ip: { max: 30, windowMs: 15 * 60 * 1000 },
    });
    if (!rl.allowed) return rateLimitResponse(rl.retryAfter);
  }

  const { id } = await params;
  const url = new URL(request.url);
  const forceRun = url.searchParams.get('force') === '1';
  // ?fresh=1 bypasses the response-cache READ but still WRITES the result,
  // so an admin can force a refresh and warm the cache for everyone else.
  const freshBypass = url.searchParams.get('fresh') === '1';

  // --- Validation ---
  const access = await getBrandWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
  if (access.role === 'viewer') return Response.json({ error: 'Viewers cannot run queries' }, { status: 403 });

  const brand = access.brand;
  const ownerId = brand.userId || user.id;
  // Use brand owner's plan for limits (not team member's plan).
  // Admins/owners bypass this and use the unlimited owner-plan limits so they
  // can manage client brands without being clamped by the client's tier.
  await ensureColumns();
  const planResult = await pool.query('SELECT u.plan, u.trial_ends_at, u.api_keys FROM users u JOIN brands b ON b.user_id = u.id WHERE b.id = $1', [id]);
  const ownerPlan = getEffectivePlan(planResult.rows[0]?.plan, planResult.rows[0]?.trial_ends_at);
  const effectivePlan = callerIsAdminOrOwner ? 'owner' : ownerPlan;
  const limits = getPlanLimits(effectivePlan);

  // Check if this brand is beyond the owner's plan limit (soft-locked after downgrade)
  const countResult = await pool.query(
    `SELECT id FROM brands WHERE user_id = $1 ORDER BY created_at, id`,
    [ownerId]
  );
  const brandIds = countResult.rows.map((r: { id: string }) => r.id);
  const brandIndex = brandIds.indexOf(id);
  if (brandIndex >= limits.brands) {
    return Response.json({
      error: `This brand is locked because the ${ownerPlan} plan allows up to ${limits.brands} brand(s). Upgrade the plan or delete unused brands to run queries.`,
      planLimit: true,
    }, { status: 403 });
  }

  // Support running only specific queries (e.g. newly added ones) via request body
  let body: { queries?: string[]; platforms?: string[]; mergeIntoRunId?: string; pairs?: Array<{ platform?: unknown; query?: unknown }> } = {};
  try { body = await request.json(); } catch { /* no body or invalid JSON is fine */ }
  // Exact (engine, prompt) pairs: derive the query and platform lists from
  // them; the task list is narrowed to the pairs further down.
  const rawPairs = Array.isArray(body.pairs)
    ? body.pairs.slice(0, 1000).filter(pr => pr && typeof pr.platform === 'string' && typeof pr.query === 'string') as Array<{ platform: string; query: string }>
    : [];
  if (rawPairs.length) {
    body.queries = Array.from(new Set(rawPairs.map(pr => pr.query)));
    body.platforms = Array.from(new Set(rawPairs.map(pr => pr.platform)));
  }
  const allQueries: string[] = brand.queries || [];
  // Mirror the case-insensitive dedup applied by PUT /api/brands/[id]
  // (route.ts:147-155). The PUT keeps only the first occurrence of any
  // lowercase+trim variant, so a client that passes "Best Plumbing" after
  // the brand stores "best plumbing" must still match - and downstream
  // parsers should see the single canonical brand-stored casing.
  const allQueriesByLower = new Map<string, string>(
    allQueries.map((q) => [q.toLowerCase().trim(), q])
  );
  const queries: string[] = (body.queries && Array.isArray(body.queries) && body.queries.length > 0)
    ? body.queries.flatMap((q: string) => {
        const canonical = allQueriesByLower.get(q.toLowerCase().trim());
        return canonical ? [canonical] : [];
      })
    : allQueries;
  if (!queries.length) return Response.json({ error: 'No queries configured. Add queries in Brand Setup.' }, { status: 400 });

  const userKeys = decryptApiKeys(planResult.rows[0]?.api_keys || {});
  const serverKeys = getServerKeys();

  // Canonicalize pairs against the brand's stored queries (same casing rule
  // as `queries` above). Unknown prompts are dropped.
  const requestedPairs = rawPairs.length
    ? Array.from(new Map(rawPairs.flatMap(pr => {
        const q = allQueriesByLower.get(pr.query.toLowerCase().trim());
        return q ? [[pairKey(pr.platform, q), { platform: pr.platform, query: q }] as const] : [];
      })).values())
    : null;

  const runnablePlatforms = PLATFORMS.filter(p => {
    const keyName = PLATFORM_KEY_MAP[p];
    return (serverKeys[keyName]?.length || userKeys[keyName]) ? true : false;
  });

  // User's saved selection (or an override in the request body) is authoritative -
  // plan defaults only apply when the user has not chosen anything.
  const requestedPlatforms: string[] | null = Array.isArray(body.platforms)
    ? (body.platforms as string[])
    : (Array.isArray(brand.platforms) ? (brand.platforms as string[]) : null);

  let activePlatforms: string[];
  if (requestedPlatforms && requestedPlatforms.length) {
    activePlatforms = capPlatformsForPlan(requestedPlatforms.filter(p => runnablePlatforms.includes(p)), limits.platforms);
    if (!activePlatforms.length) {
      return Response.json({ error: 'None of the selected AI platforms have API keys configured.' }, { status: 400 });
    }
  } else {
    const planDefaults = PLAN_DEFAULT_PLATFORMS[ownerPlan];
    let defaults = planDefaults
      ? planDefaults.filter(p => runnablePlatforms.includes(p))
      : runnablePlatforms.slice();
    if (!defaults.length) defaults = runnablePlatforms.slice();
    activePlatforms = capPlatformsForPlan(defaults, limits.platforms);
    if (!activePlatforms.length) return Response.json({ error: 'No API keys configured.' }, { status: 400 });
  }

  // --- Monthly run limit check (manual runs only) ---
  // Cron-triggered runs are exempt: their volume is a function of the
  // plan's auto-run cadence x brand count, and their spend is already
  // bounded by monthly credits. Counting them here would 429 scheduled
  // runs the moment a brand's auto-runs reach the (low) runsPerMonth cap
  // - e.g. Free's 4/month is one month of weekly auto-runs, which would
  // then freeze the dashboard. Only manual "Run" clicks consume this
  // quota, matched via kind='manual' so cron 'auto' rows never count.
  // NOTE: no FOR UPDATE here - Postgres rejects FOR UPDATE combined with
  // an aggregate (SQLSTATE 0A000), which made the previous version of
  // this query throw on every call; the bare catch swallowed the error
  // and the runsPerMonth plan limit was silently never enforced. A plain
  // COUNT is sufficient: two racing requests can at worst overshoot the
  // cap by one, which is acceptable for a monthly quota.
  if (!isCronCall) {
    try {
      const runsResult = await pool.query(
        `SELECT COUNT(*) as used FROM active_runs ar JOIN brands b ON ar.brand_id = b.id
         WHERE b.user_id = $1 AND ar.started_at >= NOW() - INTERVAL '30 days'
         AND ar.status IN ('done', 'running') AND ar.kind = 'manual'`,
        [ownerId]
      );
      const runsUsed = parseInt(runsResult.rows[0]?.used, 10) || 0;
      if (runsUsed >= limits.runsPerMonth) {
        return Response.json({
          error: `Monthly run limit reached (${runsUsed}/${limits.runsPerMonth} runs used). Upgrade your plan or wait for the monthly reset.`,
          planLimit: true,
          runsUsed,
          runsLimit: limits.runsPerMonth,
        }, { status: 429 });
      }
    } catch (e) {
      // Only skip the check when the active_runs table doesn't exist yet
      // (fresh install mid-migration). Any other DB error fails the request
      // rather than silently waiving the plan limit.
      if ((e as { code?: string }).code !== '42P01') {
        console.error('run.limit_check_failed', (e as Error).message);
        return Response.json({ error: 'Could not verify your plan limits. Please try again.' }, { status: 500 });
      }
    }
  }

  // --- Per-user concurrency limit ---
  // Cron-triggered runs are exempted: the cron scheduler already stages
  // brands via BATCH_SIZE + BRAND_STAGGER_MS in /api/cron/route.ts, and
  // a 3-per-user cap here would 429 legitimate overdue brands for any
  // account with more than 3 scheduled brands (agencies, owners). For
  // manual clicks the cap still applies, but scales with plan tier
  // instead of the old hard-coded 3.
  const PLAN_CONCURRENCY: Record<string, number> = {
    free: 1,
    trial: 3,
    starter: 3,
    pro: 10,
    agency: 20,
    enterprise: 50,
    owner: 100,
  };
  if (!isCronCall) {
    const concurrencyCap = PLAN_CONCURRENCY[effectivePlan] ?? PLAN_CONCURRENCY.free;
    try {
      const concurrentResult = await pool.query(
        `SELECT COUNT(*) as active FROM active_runs ar JOIN brands b ON ar.brand_id = b.id
         WHERE b.user_id = $1 AND ar.status = 'running' AND ar.started_at > NOW() - INTERVAL '15 minutes'`,
        [ownerId]
      );
      const activeRuns = parseInt(concurrentResult.rows[0]?.active, 10) || 0;
      if (activeRuns >= concurrencyCap) {
        return Response.json({
          error: `Too many concurrent runs (${activeRuns}/${concurrencyCap}). Please wait for a run to finish before starting another.`,
        }, { status: 429 });
      }
    } catch {
      // Skip if table doesn't exist
    }
  }

  // --- Account-wide tracked-prompt cap (v3 spec) ---
  // Defensive check: PUT /api/brands/[id] is the authoritative
  // gatekeeper, but this guards against runs against any brand whose
  // configured prompts already drift past the plan cap (e.g. after a
  // downgrade). Counts the SUM of `data.queries` across every brand
  // the owner has, not just this brand.
  if (limits.trackedPromptsPerAccount < 9999) {
    const accountPromptCount = await countTrackedPromptsForOwner(ownerId);
    if (accountPromptCount > limits.trackedPromptsPerAccount) {
      return Response.json({
        error: `Your ${ownerPlan} plan allows up to ${limits.trackedPromptsPerAccount} tracked prompts across all brands. You have ${accountPromptCount} configured. Remove some prompts or upgrade.`,
        planLimit: true,
        trackedPromptsUsed: accountPromptCount,
        trackedPromptsLimit: limits.trackedPromptsPerAccount,
      }, { status: 403 });
    }
  }

  // --- Per-tenant cost cap pre-flight (issue #411) ---
  // Daily/monthly USD ceiling on LLM spend. Reject the whole run with
  // 402 PaymentRequired when the brand owner is already at cap; the
  // ledger that drives this lives in `tenant_cost_events` and resets on
  // UTC day/month boundaries. queryAI itself runs the same check
  // per-call, so a mid-run cap crossing also stops further dispatch.
  try {
    const capStatus = await checkCostCap(ownerId);
    if (!capStatus.ok && capStatus.window) {
      const cap = capStatus.window === 'daily'
        ? capStatus.caps.dailyUsd
        : capStatus.caps.monthlyUsd;
      const spent = capStatus.window === 'daily'
        ? capStatus.totals.dailyUsd
        : capStatus.totals.monthlyUsd;
      return Response.json({
        error: `Tenant cost cap reached for the current UTC ${capStatus.window}. ` +
          `Spent $${spent.toFixed(4)} of $${cap.toFixed(2)}. ` +
          `Window resets ${capStatus.resetAt}.`,
        code: 'cost_cap.exceeded',
        window: capStatus.window,
        capUsd: cap,
        spentUsd: spent,
        resetAt: capStatus.resetAt,
      }, { status: 402 });
    }
  } catch (e) {
    logger.warn('run.cost_cap_check_failed', {
      brand_id: id, owner_id: ownerId, error: (e as Error).message,
    });
    // Fail open on unexpected DB errors here (the per-call enforcement
    // inside queryAI is the real safety net).
  }

  // --- Livesov v2 credit reservation ---
  // One LLM call = one credit. Reserve `queries × platforms` up front
  // so two concurrent clicks can't both pass the check and overspend
  // the monthly cap. Refunded in the worker's terminal handler if any
  // sub-tasks didn't actually dispatch (failed acquisition, breaker open).
  const activePairs = requestedPairs
    ? requestedPairs.filter(pr => activePlatforms.includes(pr.platform) && queries.includes(pr.query))
    : null;
  if (activePairs && !activePairs.length) {
    return Response.json({ error: 'Nothing to rerun: those engines or prompts are no longer active for this brand.' }, { status: 400 });
  }
  // Retry of failed rows: only rows the scan still shows as failed are run
  // (and charged). A duplicate request that lands after an earlier retry
  // already fixed them (double click, stale tab) is refused before any
  // credit is reserved. A duplicate that lands while the first retry is
  // still running is stopped by the per-brand run lock below.
  const retryTargetId = typeof body.mergeIntoRunId === 'string' && /^[a-z0-9_-]{1,64}$/i.test(body.mergeIntoRunId)
    ? body.mergeIntoRunId : null;
  const runPairs = activePairs && retryTargetId ? stillFailedPairs(brand.runs, retryTargetId, activePairs) : activePairs;
  if (runPairs && !runPairs.length) {
    return Response.json(
      { error: 'These answers were already retried. Nothing is left to retry.', code: 'retry.nothing_failed' },
      { status: 409 },
    );
  }
  const totalCredits = runPairs ? runPairs.length : queries.length * activePlatforms.length;
  const reserveKind: 'auto' | 'manual' = isCronCall ? 'auto' : 'manual';

  // --- First-run daily-cap exemption (onboarding "Create Brand & Run") ---
  // A freshly created brand auto-dispatches one run. On a brand-new trial that
  // single run (e.g. 6 prompts × 5 platforms = 30 credits) would otherwise be
  // rejected by the manual daily cap (10/day), leaving the account stuck at
  // "Daily manual cap reached (10/10)" with zero results. We atomically claim
  // a one-time per-brand exemption so this guaranteed first run always goes
  // through. Cron/auto runs and admin/owner runs don't need (or take) it.
  // The claim is reset below if the reservation still fails for another reason
  // (e.g. monthly credits exhausted), so the brand keeps its free first run.
  let firstRunExemptionClaimed = false;
  if (reserveKind === 'manual' && !callerIsAdminOrOwner) {
    try {
      const claim = await pool.query(
        `UPDATE brands SET first_run_at = NOW() WHERE id = $1 AND first_run_at IS NULL RETURNING id`,
        [id]
      );
      firstRunExemptionClaimed = claim.rowCount === 1;
    } catch (e) {
      // Non-fatal: if the claim fails we simply fall back to the normal cap.
      logger.warn('run.first_run_claim_failed', { brand_id: id, error: (e as Error).message });
    }
  }
  // Single-prompt manual runs gate on the per-prompt cooldown; bulk
  // brand runs (the typical Run-All path) skip it because the
  // monthly/daily caps already throttle bulk usage and a 30s cooldown
  // would block re-runs of common 25-prompt brands every time.
  const isSinglePromptManual = reserveKind === 'manual' && queries.length === 1;
  const reservation = isSinglePromptManual
    ? await reserveManualWithCooldown(ownerId, ownerPlan, queries[0], totalCredits, undefined, { bypassDailyCap: firstRunExemptionClaimed, minFullRunsPerDay: MIN_FULL_SCANS_PER_DAY })
    : await reserveCredits(ownerId, ownerPlan, totalCredits, reserveKind, undefined, { bypassDailyCap: firstRunExemptionClaimed, minFullRunsPerDay: MIN_FULL_SCANS_PER_DAY });
  if (!reservation.ok) {
    // Release the first-run exemption we just claimed so the brand doesn't
    // burn its one free uncapped run on a reservation that never dispatched.
    if (firstRunExemptionClaimed) {
      try { await pool.query('UPDATE brands SET first_run_at = NULL WHERE id = $1', [id]); }
      catch { /* best-effort; the cap simply applies normally next time */ }
    }
    const status = reservation.code === 'cooldown' ? 429
      : reservation.code === 'monthly_exhausted' ? 402
      : reservation.code === 'daily_cap_reached' ? 429
      : 403;
    logger.info('run.credits_blocked', {
      brand_id: id,
      owner_id: ownerId,
      plan: ownerPlan,
      kind: reserveKind,
      code: reservation.code,
      total_credits: totalCredits,
      remaining: reservation.remaining,
    });
    // Auto-skip notification: a cron tick that gets blocked by the
    // monthly cap is the user-facing "we couldn't run your scheduled
    // scan because you're out of credits" - fire one email per claim
    // to avoid spamming on every scheduled tick.
    if (isCronCall && reservation.code === 'monthly_exhausted') {
      try {
        const claimed = await tryClaimLowBalanceNotify(ownerId);
        if (claimed) {
          const u = await pool.query('SELECT email FROM users WHERE id = $1', [ownerId]);
          const email = u.rows[0]?.email;
          if (email) {
            await sendAutoSkipEmail(email, {
              brandName: brand.name || 'your brand',
              monthlyCap: reservation.monthlyCap,
              nextResetAt: reservation.nextResetAt,
            });
          }
        }
      } catch (e) {
        logger.warn('run.auto_skip_notify_failed', {
          owner_id: ownerId, error: (e as Error).message,
        });
      }
    }
    return Response.json({
      error: reservation.message,
      code: `credits.${reservation.code}`,
      remaining: reservation.remaining,
      monthlyCap: reservation.monthlyCap,
      manualRemainingToday: reservation.manualRemainingToday,
      manualDailyCap: reservation.manualDailyCap,
      nextResetAt: reservation.nextResetAt,
      cooldownRemainingSeconds: reservation.cooldownRemainingSeconds,
      planLimit: reservation.code === 'monthly_exhausted',
    }, { status });
  }

  // Monthly-reset confirmation email. Fires on the user's first
  // successful reservation after the UTC month rolls over, de-duped
  // via `usage_counters.last_reset_notify_at` so we don't send twice
  // if two clicks land in the same second.
  try {
    const claimed = await tryClaimMonthlyResetNotify(ownerId);
    if (claimed) {
      const u = await pool.query('SELECT email FROM users WHERE id = $1', [ownerId]);
      const email = u.rows[0]?.email;
      const cfg = getPlanCredits(ownerPlan);
      if (email) {
        await sendMonthlyResetEmail(email, {
          plan: cfg.label,
          monthlyCap: cfg.monthlyCredits,
          nextResetAt: reservation.nextResetAt,
        });
      }
    }
  } catch (e) {
    logger.warn('run.monthly_reset_notify_failed', {
      owner_id: ownerId, error: (e as Error).message,
    });
  }

  // Low-balance email at the 20% threshold. Fired post-reservation so
  // the math reflects the credits the caller is about to consume.
  if (reservation.ok && isLowBalance(reservation.remaining, reservation.monthlyCap)) {
    try {
      const claimed = await tryClaimLowBalanceNotify(ownerId);
      if (claimed) {
        const u = await pool.query('SELECT email FROM users WHERE id = $1', [ownerId]);
        const email = u.rows[0]?.email;
        if (email) {
          await sendLowCreditsEmail(email, {
            remaining: reservation.remaining,
            monthlyCap: reservation.monthlyCap,
            nextResetAt: reservation.nextResetAt,
          });
        }
      }
    } catch (e) {
      logger.warn('run.low_balance_notify_failed', {
        owner_id: ownerId, error: (e as Error).message,
      });
    }
  }

  // --- Check for existing active run (DB-based locking) ---
  await initTable();

  // Reap any stale 'running' row for this brand BEFORE attempting to
  // acquire the per-brand lock. The partial unique index on
  // (brand_id) WHERE status='running' otherwise rejects the next
  // legitimate trigger with HTTP 409 even when the prior run is
  // wedged past the watchdog threshold but still hasn't been touched
  // by the scheduled cron tick or the 5-min reap-stale-runs cron.
  // Scoped to this brand id so we don't
  // sweep the fleet on every manual click. Cheap when there's
  // nothing to reap (single indexed query).
  try {
    await reconcileStaleRuns({
      brandId: id,
      reason: 'reconciled at /run entry: stale running row blocked new trigger',
    });
  } catch {
    // Reconciler swallows its own errors; this catch is defense in
    // depth so a watchdog hiccup never blocks a legitimate run.
  }

  // Force: mark any existing runs as error
  if (forceRun) {
    await pool.query(
      `UPDATE active_runs SET status = 'error', error = 'Force-released by user', completed_at = NOW() WHERE brand_id = $1 AND status = 'running'`,
      [id]
    );
  }

  const runId = uid();
  const totalExpected = runPairs ? runPairs.length : queries.length * activePlatforms.length;

  // Unwind every reservation made above so a rejection AFTER `reserveCredits`
  // doesn't leak. Without this, a trial-budget block or a per-brand lock 409
  // leaves the reserved credits (and, on the lock path, the reserved trial
  // budget) debited with no run to spend them — a double-click phantom-
  // reserves credits that then wrongly pin the cap until month rollover.
  // Best-effort and idempotent-enough: each primitive clamps at zero.
  const unwindReservations = async (opts: { trialBudget: boolean }) => {
    try { await refundCredits(ownerId, totalCredits, reserveKind); }
    catch (e) { logger.warn('run.unwind_refund_failed', { brand_id: id, error: (e as Error).message }); }
    if (opts.trialBudget) {
      await releaseTrialPromptBudget(ownerId, ownerPlan, totalExpected);
    }
    if (firstRunExemptionClaimed) {
      try { await pool.query('UPDATE brands SET first_run_at = NULL WHERE id = $1', [id]); }
      catch { /* best-effort; the cap simply applies normally next time */ }
    }
  };

  // --- Trial prompt budgets (per-user daily + global daily) ---
  // Reserved against the brand owner so team runs still count against it.
  const budgetCheck = await reserveTrialPromptBudget(ownerId, ownerPlan, totalExpected, MIN_FULL_SCANS_PER_DAY);
  if (!budgetCheck.allowed) {
    // Trial budget rolled back its own tx on rejection, so only the credit
    // reservation (and first-run exemption) need unwinding here.
    await unwindReservations({ trialBudget: false });
    return Response.json(
      { error: budgetCheck.reason, planLimit: true, code: budgetCheck.code },
      { status: 429 }
    );
  }

  // --- Atomically check lock and create run record in DB ---
  // The partial unique index on (brand_id) WHERE status='running' is the
  // real concurrency barrier; the CTE is kept as a fast-path check so a
  // polite caller gets a 409 without even attempting an INSERT.
  let lockResult: { rows: Array<{ id: string }> };
  try {
    lockResult = await pool.query(
      `WITH lock_check AS (
        SELECT id FROM active_runs WHERE brand_id = $1 AND status = 'running' AND started_at > NOW() - INTERVAL '10 minutes'
      )
      INSERT INTO active_runs (id, brand_id, user_id, status, total_expected, platforms, queries, kind)
      SELECT $2, $1, $3, 'running', $4, $5, $6, $7
      WHERE NOT EXISTS (SELECT 1 FROM lock_check)
      RETURNING id`,
      [id, runId, user.id, totalExpected, JSON.stringify(activePlatforms), JSON.stringify(queries), reserveKind]
    );
  } catch (e) {
    // 23505 = unique_violation. Concurrent request won the race.
    if ((e as { code?: string }).code === '23505') {
      await unwindReservations({ trialBudget: true });
      return Response.json({ error: 'A run is already in progress for this brand. Please wait for it to finish.' }, { status: 409 });
    }
    throw e;
  }

  if (lockResult.rows.length === 0) {
    await unwindReservations({ trialBudget: true });
    return Response.json({ error: 'A run is already in progress for this brand. Please wait for it to finish.' }, { status: 409 });
  }

  // --- Return immediately, execute in background ---
  // Default policy: run in-process via Next.js after(), which is the
  // safest path because it doesn't depend on a separate worker dyno
  // being alive. Enqueue to BullMQ only when QUEUE_MODE=auto|always
  // explicitly opts in. See src/lib/job-queue.ts for mode semantics.
  //
  // ?sync=1 (admin/owner or cron-authenticated callers only): await
  // executeRunBackground inline and return its result. Used by the
  // /api/admin/force-run diagnostic tool to prove whether the inline
  // execution path itself works, independent of after() behavior on
  // the host. Only callable by trusted principals because it ties up
  // the HTTP connection for the duration of the scan.
  const syncMode = url.searchParams.get('sync') === '1';
  // Retry of failed rows: merge into the scan being retried, and keep the
  // job in-process so the merge target travels with it.
  const mergeIntoRunId = typeof body.mergeIntoRunId === 'string' && /^[a-z0-9_-]{1,64}$/i.test(body.mergeIntoRunId)
    && Array.isArray(brand.runs) && (brand.runs as Array<{ id?: string }>).some(r => r && r.id === body.mergeIntoRunId)
    ? body.mergeIntoRunId : null;
  if (mergeIntoRunId) retryMergeTargets.set(runId, mergeIntoRunId);
  if (runPairs) retryPairTargets.set(runId, new Set(runPairs.map(pr => pairKey(pr.platform, pr.query))));
  const shouldEnqueue = !mergeIntoRunId && !runPairs && await isQueueAvailable();
  const runInProcess = () => {
    after(async () => {
      await executeRunBackground(brand, id, user.id, runId, totalExpected, activePlatforms, queries, serverKeys, userKeys, requestId, ownerId, reserveKind, ownerPlan, freshBypass, isCronCall);
    });
  };
  if (syncMode && (isCronCall || callerIsAdminOrOwner)) {
    try {
      await executeRunBackground(brand, id, user.id, runId, totalExpected, activePlatforms, queries, serverKeys, userKeys, requestId, ownerId, reserveKind, ownerPlan, freshBypass, isCronCall);
      const resp = Response.json({ runId, totalExpected, platforms: activePlatforms, queries, syncCompleted: true });
      if (requestId) resp.headers.set('x-request-id', requestId);
      return resp;
    } catch (e) {
      return Response.json({
        runId, totalExpected, platforms: activePlatforms, queries,
        syncCompleted: false, error: (e as Error).message,
      }, { status: 500 });
    }
  }
  if (shouldEnqueue) {
    try {
      await enqueueBrandRun({ brandId: id, runId });
    } catch (e) {
      // Redis went down between the availability check and the enqueue.
      // Fall back to in-process so the run still completes this tick.
      logger.warn('run.enqueue_failed_falling_back', {
        brandId: id,
        runId,
        requestId,
        errorClass: (e as Error).name || 'Error',
        errorMessage: (e as Error).message,
      });
      runInProcess();
    }
  } else {
    // Not alarming under QUEUE_MODE=never (the default); only warn if
    // the operator opted into auto mode but no consumer is healthy.
    if (process.env.QUEUE_MODE === 'auto' && process.env.REDIS_URL) {
      logger.warn('run.queue_unhealthy_inprocess_fallback', {
        brandId: id,
        runId,
        requestId,
      });
    }
    runInProcess();
  }

  const resp = Response.json({ runId, totalExpected, platforms: activePlatforms, queries });
  if (requestId) resp.headers.set('x-request-id', requestId);
  return resp;
}

// --- Background execution: writes progress to DB as results come in ---
async function executeRunBackground(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  brand: any, brandId: string, userId: string, runId: string,
  totalExpected: number, activePlatforms: string[], queries: string[],
  serverKeys: Record<string, string[]>, userKeys: Record<string, string | null>,
  requestId?: string,
  creditOwnerId?: string,
  creditKind?: 'manual' | 'auto',
  ownerPlan?: string,
  freshBypass?: boolean,
  isCronCall?: boolean,
) {
  try {
    return await executeRunBackgroundInner(
      brand, brandId, userId, runId, totalExpected,
      activePlatforms, queries, serverKeys, userKeys, requestId, ownerPlan,
      freshBypass,
      isCronCall,
    );
  } finally {
    retryMergeTargets.delete(runId);
    retryPairTargets.delete(runId);
    // Belt-and-suspenders terminal-state guard. If executeRunBackgroundInner
    // returned without writing a 'done' or 'error' status (early return,
    // unhandled crash inside the catch block, etc.), the active_runs row
    // would stay 'running' until the cron reconciler reaped it - and in
    // the meantime the /run lock_check would 409 every retry. This UPDATE
    // is a no-op when the inner function did its job, and a safety valve
    // when it didn't.
    try {
      await pool.query(
        `UPDATE active_runs
         SET status = 'error',
             completed_at = NOW(),
             updated_at = NOW(),
             error = COALESCE(error, 'handler exited without completion')
         WHERE id = $1 AND status = 'running'`,
        [runId]
      );
    } catch (e) {
      logger.error('run.finally_guard_failed', {
        runId,
        brandId,
        requestId,
        errorClass: (e as Error).name || 'Error',
        errorMessage: (e as Error).message,
      });
    }

    // Refund unused + failed Livesov credits. We reserved `totalExpected`
    // up-front; the worker increments `received` once per finished sub-task
    // (regardless of success OR per-task error). We only charge for sub-tasks
    // that actually produced a usable AI response, so the refund covers two
    // buckets:
    //   - never-dispatched tasks (breaker open, crash, partial run): the gap
    //     between received and totalExpected, and
    //   - tasks that DID dispatch but the AI response failed (error_count):
    //     the user should never pay for a failed response.
    // Best-effort: a missed refund self-heals on month rollover.
    //
    // Exactly-once: claim the refund with an atomic compare-and-set on
    // `credits_refunded`. If the watchdog reaper already refunded this run,
    // the flag is TRUE and this UPDATE returns 0 rows, so we skip — no
    // double refund. Whoever flips FALSE→TRUE first owns the refund.
    if (creditOwnerId && creditKind) {
      try {
        const r = await pool.query(
          `UPDATE active_runs
             SET credits_refunded = TRUE
           WHERE id = $1 AND credits_refunded = FALSE
           RETURNING received, error_count`,
          [runId],
        );
        if (r.rowCount === 0) {
          // Watchdog reaper already claimed and refunded this run.
          logger.info('run.refund_already_claimed', { runId, brandId });
        } else {
          const received = Number(r.rows[0]?.received || 0);
          const errored = Number(r.rows[0]?.error_count || 0);
          // Chargeable = sub-tasks that finished successfully. Failed responses
          // (errored) are explicitly excluded so they don't burn credits.
          const chargeable = Math.max(0, received - errored);
          const unused = Math.max(0, totalExpected - chargeable);
          if (unused > 0) {
            await refundCredits(creditOwnerId, unused, creditKind);
            logger.info('run.credits_refunded', {
              runId, brandId, owner_id: creditOwnerId,
              kind: creditKind, refunded: unused,
              received, errored, total_expected: totalExpected,
            });
          }
        }
      } catch (e) {
        logger.warn('run.credit_refund_failed', {
          runId, brandId,
          errorMessage: (e as Error).message,
        });
      }
    }
  }
}

async function executeRunBackgroundInner(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  brand: any, brandId: string, userId: string, runId: string,
  totalExpected: number, activePlatforms: string[], queries: string[],
  serverKeys: Record<string, string[]>, userKeys: Record<string, string | null>,
  requestId?: string,
  ownerPlan?: string,
  freshBypass?: boolean,
  // True when the brand run was triggered by the daily cron (via the
  // x-cron-secret header on the POST handler). Threaded down here so
  // queryAI can opt the no-search ChatGPT calls into the OpenAI Batch
  // API (CHATGPT_BATCH_ENABLED). User-triggered runs leave this false
  // and stay on the synchronous path.
  isCronCall?: boolean,
) {
  const startTime = Date.now();
  const matcher = buildBrandMatcher(brand);
  // `userId` is the caller (kept for audit / triggered-by). Everything
  // billing-related (ledger rows, cost cap, grounded-Gemini budget) is
  // charged to the brand owner, who is the account the credits were
  // reserved against.
  const ownerTenantId = billingTenantId(brand, userId);
  // Child logger that auto-stamps tenantId / brandId / runId / requestId
  // onto every record. Downstream code uses `runLog.*` instead of the
  // bare `logger.*` so a single grep on runId reconstructs the run.
  const runLog = logger.child({
    tenantId: ownerTenantId,
    triggeredBy: userId,
    brandId,
    runId,
    requestId,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const allResults: any[] = [];
  const platFailCount: Record<string, number> = {};
  const platMentionCount: Record<string, number> = {};
  let totalQ = 0, totalM = 0, nextIdx = 0;
  let received = 0, foundCount = 0, errorCount = 0;

  // Pre-load admin-selected models for all platforms
  const adminModels: Record<string, string> = {};
  for (const plat of activePlatforms) {
    adminModels[plat] = await getAdminModel(plat);
    platFailCount[plat] = 0;
  }

  // Per-tenant fairness settings (issue #410). Loaded once at run
  // start so hot-path acquirePlatformSlot calls don't hit the DB.
  // The brand owner is the tenant - team-member runs count against
  // the owner's share.
  const fairnessTenantId = ownerTenantId;
  const fairnessSettings = await loadTenantFairnessSettings(fairnessTenantId);
  setTenantFairness(fairnessTenantId, fairnessSettings);

  // Build round-robin task list - cycle through platforms so concurrent
  // workers hit different platforms rather than hammering the same one
  const tasks: Array<{ plat: string; q: string }> = [];
  for (let qi = 0; qi < queries.length; qi++) {
    for (let pi = 0; pi < activePlatforms.length; pi++) {
      tasks.push({ plat: activePlatforms[pi], q: queries[qi] });
    }
  }
  const onlyPairs = retryPairTargets.get(runId);
  if (onlyPairs) {
    for (let i = tasks.length - 1; i >= 0; i--) {
      if (!onlyPairs.has(pairKey(tasks[i].plat, tasks[i].q))) tasks.splice(i, 1);
    }
  }

  // Batch DB progress updates (every 3 results or on completion)
  let pendingResults: unknown[] = [];
  async function flushProgress(force = false) {
    if (pendingResults.length === 0 && !force) return;
    try {
      await pool.query(
        // Append directly to the row's own current `results` rather than via a
        // self-subselect. Concurrent workers flush on separate connections;
        // the row lock serializes these UPDATEs, and a direct column reference
        // re-reads the just-committed value, so no concurrent append is lost.
        `UPDATE active_runs SET received = $1, found_count = $2, error_count = $3,
         results = COALESCE(results, '[]'::jsonb) || $5::jsonb,
         updated_at = NOW() WHERE id = $4`,
        [received, foundCount, errorCount, runId, JSON.stringify(pendingResults)]
      );
      pendingResults = [];
    } catch (e) {
      runLog.error('run.db_progress_update_failed', {
        errorClass: (e as Error).name || 'Error',
        errorMessage: (e as Error).message,
      });
    }
  }

  function processResult(plat: string, q: string, result: { text: string; model: string; tokensIn: number; tokensOut: number; citations?: string[]; fanout?: string[] }, fromCache = false) {
    const parsed = parseResponse(result.text, brand, q, matcher);
    const competitors = detectCompetitors(result.text, matcher);
    // Cache hits cost zero (no provider call happened) and emit no token
    // usage - analytics summaries that aggregate prompt_runs.cost should
    // attribute zero to the cached row even though tokensIn/Out from the
    // original call are part of the cached payload.
    const cost = fromCache ? 0 : estimateCost(result.model, result.tokensIn, result.tokensOut);
    const ctxLen = parsed.mentioned ? 300 : 150;
    // Engine-native citation lists (ChatGPT url annotations, Perplexity
    // citations) are the authoritative source URLs; the parser's regex
    // pass only catches URLs that survived into the response text.
    const citations = mergeCitations(result.citations, parsed.cites);
    const status = parsed.mentioned ? 'mentioned' : 'not_mentioned';
    const entry = {
      platform: plat, query: q, model: result.model,
      mentioned: parsed.mentioned, recommended: parsed.recommended,
      sentiment: parsed.sentiment, listPosition: parsed.listPosition,
      // The prompt itself names the brand: a mention here is only counted
      // when the answer describes the brand (see parser.isBrandedPrompt).
      branded: parsed.branded || undefined,
      citations, competitorMentions: competitors,
      // Reported by the engine, never inferred. Survives the response
      // cache because it is part of the cached QueryResult, so a cache
      // hit replays the same fan-out the live call saw.
      fanout: Array.isArray(result.fanout) ? result.fanout : undefined,
      context: result.text.substring(0, ctxLen),
      snippet: result.text.substring(0, 200),
      raw: result.text,
      tokensIn: result.tokensIn, tokensOut: result.tokensOut, cost,
      cacheHit: fromCache, status,
      // Google showed no AI answer for this question: a real result, not
      // a failure. Marked so the engine page can say so (engine-status).
      noAnswer: isGoogleAiEngine(plat) && !result.text.trim() ? true : undefined,
    };
    allResults.push(entry);
    totalQ++;
    if (parsed.mentioned) { totalM++; platMentionCount[plat] = (platMentionCount[plat] || 0) + 1; }
    received++;
    if (parsed.mentioned) foundCount++;
    // Queue for DB flush (strip heavy fields for the live results array)
    pendingResults.push({
      platform: plat, query: q, model: result.model,
      mentioned: parsed.mentioned, recommended: parsed.recommended,
      sentiment: parsed.sentiment, error: false, status,
      context: result.text.substring(0, 150),
    });
  }

  function processError(plat: string, q: string, err: Error) {
    // Transient errors (429, 503, capacity) don't count toward the
    // consecutive-failure threshold - the platform isn't broken, just
    // busy. EXCEPT:
    //   - timeouts: a platform that consistently times out IS broken
    //     for this run, and wasting 60s per remaining task hoping it
    //     recovers ends up blowing past the 5-min stale reconciler and
    //     getting the whole run reaped.
    //   - rate-limit retries-exhausted / breaker-open: the provider has
    //     told us to back off, so further calls in this run are dead
    //     weight. Root cause of the Apr 2026 "Last Run frozen" incident:
    //     Gemini quota saturation cascaded into every brand, but the old
    //     branch here skipped ALL transient errors so the per-platform
    //     fuse never blew and every run burned 5 min of budget.
    // Count both toward the threshold so after FAIL_THRESHOLD
    // consecutive ones the platform is short-circuited for the rest of
    // this run. A successful call later resets the counter.
    const msg = err.message || '';
    const isTimeout = msg.includes('timeout')
      || msg.includes('timed out')
      || msg.includes('sleep budget exhausted')
      || msg.includes('Aborted');
    const aiErr = err as { isRateLimit?: boolean; budgetExhausted?: boolean };
    const isRateLimitGiveUp = Boolean(aiErr.isRateLimit && aiErr.budgetExhausted)
      || msg.includes('retries exhausted')
      || msg.includes('circuit open');
    if (!isTransientError(err) || isTimeout || isRateLimitGiveUp) {
      platFailCount[plat] = (platFailCount[plat] || 0) + 1;
    }
    // Tag 429-driven failures distinctly so UI/telemetry can separate
    // "transient rate limit, parked for background retry" from
    // "genuine error" without string-matching errorMessage.
    const errorType = aiErr.isRateLimit ? 'rate_limited' : 'error';
    allResults.push({
      platform: plat, query: q, model: getDefaultModel(plat),
      mentioned: false, sentiment: 'neutral', recommended: false,
      citations: [], error: true, errorMessage: err.message, errorType,
      status: 'failed',
    });
    totalQ++;
    received++;
    errorCount++;
    pendingResults.push({
      platform: plat, query: q, model: getDefaultModel(plat),
      mentioned: false, error: true, errorMessage: err.message, errorType,
      status: 'failed',
    });
  }

  // Per-platform call budget. Independent of the cron's 120s fetch
  // timeout to /run; bounds how long any single provider call can hold
  // up the fanout. Default 180s: search-preview-class models routinely
  // exceed 60s end-to-end (web search + completion), so a tighter cap
  // produces premature 'platform timeout' failures even on healthy runs.
  // Override via env if a provider needs different headroom.
  const PER_PLATFORM_TIMEOUT_MS =
    Number(process.env.AI_PER_PLATFORM_TIMEOUT_MS) ||
    Number(process.env.RUN_PER_QUERY_TIMEOUT_MS) ||
    180000;

  async function runWorker() {
    while (nextIdx < tasks.length) {
      const idx = nextIdx++;
      if (idx >= tasks.length) return;
      const { plat, q } = tasks[idx];
      // One AbortController per task. Aborting it propagates into the
      // platform fetch (via fetchAI) AND into any retry sleeps inside
      // it, so the call can't quietly outlive its budget. The error
      // message embeds the platform name and elapsed ms so log readers
      // can tell which provider blew the budget without cross-referencing.
      const taskStartedAt = Date.now();
      const timeoutMessage = () =>
        `${plat} timed out after ${Date.now() - taskStartedAt}ms`;
      const taskController = new AbortController();
      const timeoutHandle = setTimeout(
        () => taskController.abort(new Error(timeoutMessage())),
        PER_PLATFORM_TIMEOUT_MS,
      );
      // Hard outer timeout. The AbortController alone is not sufficient:
      // acquirePlatformSlot's `while (inFlight >= maxConcurrent)` waiter
      // queue (ai-platforms.ts) does NOT check the signal, so a leaked
      // semaphore permit stalls the await indefinitely even though the
      // timer has fired. The Apr 2026 "Last Run frozen" incident matches
      // this signature: polling advances to ~15 results, then the next
      // task hangs on a saturated slot and the whole run never completes.
      // Promise.race guarantees outer progress regardless of whether the
      // inner code honors the signal.
      let hardTimeoutHandle: ReturnType<typeof setTimeout> | null = null;
      const hardTimeoutPromise = new Promise<never>((_, rej) => {
        hardTimeoutHandle = setTimeout(
          () => rej(new Error(timeoutMessage())),
          PER_PLATFORM_TIMEOUT_MS,
        );
      });
      runLog.info('run.task_start', {
        platform: plat, queryIndex: idx, query: q,
      });
      try {
        if (platFailCount[plat] >= FAIL_THRESHOLD) {
          throw new Error(`Skipped - ${plat} had ${FAIL_THRESHOLD} consecutive failures`);
        }

        // Build the per-attempt call: pick a healthy key (skips circuit-broken
        // and cooling keys), acquire a platform slot (semaphore + RPM window),
        // then call the provider. Wrapped in withDeepRetry so transient errors
        // keep retrying until the wall-clock budget expires.
        const keyName = PLATFORM_KEY_MAP[plat];
        const serverKeyList = serverKeys[keyName] || [];
        // Resolve order: tenant_api_keys (new) → users.api_keys (legacy)
        // → server env pool. resolveKeysForTenant skips a tenant key
        // beyond the failure threshold so a bad customer key doesn't
        // hard-block the run forever - falls through to server keys.
        const resolved = await resolveKeysForTenant({
          tenantId: brand.userId || null,
          platformKeyName: keyName,
          legacyUserKeys: userKeys as Record<string, string | null | undefined>,
          serverKeys: serverKeyList,
        });
        if (!resolved) throw new Error('No API key available for ' + plat);
        // Tenant + user sources contribute exactly one key each, so the
        // pickBestKey randomisation is meaningful only for the env pool.
        const keyPool: string[] = resolved.source === 'server' ? resolved.pool : [resolved.key];
        const keySource = resolved.source;

        const signal = taskController.signal;
        // Resolve the effective model ONCE per task so the cache key, the
        // provider call, and the budget-counter increment all agree.
        // Order: plan-clamp → smart-route → daily budget. Plan-clamping
        // first prevents budget consumption for queries that would have
        // been forced off the search tier anyway by the customer's plan.
        const adminBase = adminModels[plat] || getDefaultModel(plat);
        const planClampedModel = resolveModelForPlan(plat, ownerPlan, adminBase);
        // Premium-tier ChatGPT A/B cohort (CHATGPT_COHORT_MINI_PERCENT).
        // No-op for non-ChatGPT platforms and for non-premium models;
        // returns the input unchanged when the env var is 0/unset.
        const cohortDecision = plat === 'ChatGPT'
          ? applyChatGPTCohortOverride(planClampedModel, brandId)
          : { model: planClampedModel, inCohort: false, cohortPercent: 0, bucket: null };
        if (cohortDecision.inCohort) {
          logger.info('[chatgpt.cohort]', {
            event: 'cohort_routed',
            platform: 'ChatGPT',
            brandId,
            runId,
            fromModel: planClampedModel,
            toModel: cohortDecision.model,
            bucket: cohortDecision.bucket,
            cohortPercent: cohortDecision.cohortPercent,
          });
        }
        const smartRoutedModel = plat === 'ChatGPT'
          ? resolveChatGPTModel(q, cohortDecision.model)
          : cohortDecision.model;
        // Daily search-budget guard. See `search-budget.ts` for the
        // rationale - we share the quota across the API-driven path
        // (this route) and the BullMQ worker (run-worker.ts). The atomic
        // Redis Lua script means a race between this pod and the worker
        // pod cannot exceed the configured limit. Fail-open: if Redis is
        // unavailable the helper returns `allowed=true` so quota
        // telemetry never blocks paid traffic.
        // Grounded Gemini: plan-gated and capped per month (gemini-grounding-budget.ts).
        const geminiGroundingOk = plat === 'Gemini' && await geminiGroundingWithinBudget(ownerTenantId, ownerPlan);
        const budgetResolved = await resolveSearchModelWithBudget({
          platform: plat,
          model: smartRoutedModel,
          isSearch: isSearchEnabled(plat, smartRoutedModel, { geminiGrounding: geminiGroundingOk }),
        });
        // ChatGPT is read from the real app, not the offline API (chatgpt-app.ts).
        const viaChatGptApp = plat === 'ChatGPT' && chatGptAppEnabled();
        const effectiveModel = viaChatGptApp ? CHATGPT_APP_MODEL : budgetResolved.model;
        const singleAttempt = async () => {
          if (signal.aborted) throw new Error(timeoutMessage());
          const rawKey = pickBestKey(keyPool);
          if (!rawKey) throw new Error('No usable API key for ' + plat);
          // Only consult the global breaker for shared server keys;
          // tenant-supplied keys have an isolated (tenant, platform)
          // counter so a bad customer key doesn't pollute the global
          // breaker.
          if (keySource === 'server' && circuitBreakerCheck(rawKey)) {
            throw new Error(breakerMessage(apiKeyFailureReason(rawKey)));
          }
          // Diagnostic breadcrumb: record the exact platform + query we
          // are about to call BEFORE awaiting queryAI. If the call hangs,
          // /api/admin/diagnostic shows these fields on the stuck row
          // and the culprit platform is visible in one glance. Best-
          // effort - we don't want DB lag to slow the happy path.
          pool.query(
            `UPDATE active_runs SET last_platform_attempted = $1, last_query_attempted = $2, last_attempt_at = NOW(), updated_at = NOW() WHERE id = $3`,
            [plat, q, runId],
          ).catch(() => { /* best-effort breadcrumb */ });
          // Slot acquisition is single-sited and caller-owned. queryAI no
          // longer acquires its own slot internally (the duplicate was
          // the root cause of the Apr 26 ChatGPT deadlock at
          // maxConcurrent=1, see PR #405 and follow-up). The acquire is
          // abort-aware: passing the per-task signal lets the 180s outer
          // budget reach inside the waiter queue, so a stuck slot can no
          // longer hang every subsequent acquire indefinitely.
          // Tenant-scoped acquire: each tenant gets a fair share of the
          // platform slot pool via weighted round-robin (issue #410).
          // Without `tenantId`, all callers fall into a single FIFO and
          // a 30-task tenant blocks every other tenant for the duration.
          const release = await acquirePlatformSlot(plat, signal, {
            tenantId: fairnessTenantId,
            weight: fairnessSettings.weight,
            maxQueueDepth: fairnessSettings.maxQueueDepth,
          });
          try {
            // Effective model resolved once outside this closure so the
            // cache key, provider call, and budget counter agree. See
            // the comment block where `effectiveModel` is computed.
            runLog.info('run.query_ai_before', {
              platform: plat, queryIndex: idx, model: effectiveModel,
            });
            const r = await queryAI(
              plat, q, rawKey,
              effectiveModel,
              brand,
              {
                signal,
                queryId: `${runId}:${idx}`,
                tenantId: ownerTenantId,
                brandId,
                runId,
                requestId,
                // Grounded Gemini is Pro-and-above (per-request fee) AND
                // subject to the daily search budget: once the Gemini
                // grounding budget is spent, budgetResolved.searchEnabled
                // is false and the call goes out ungrounded.
                geminiGrounding: geminiGroundingOk && budgetResolved.searchEnabled,
                // ChatGPT batch path (CHATGPT_BATCH_ENABLED) opts in
                // only for cron-scheduled ticks. Manual user-clicked
                // runs stay synchronous so the dashboard isn't waiting
                // hours for a "Run now" result.
                batchEligible: isCronCall,
              },
            );
            runLog.info('run.query_ai_resolved', {
              platform: plat, queryIndex: idx,
              textLen: r?.text?.length || 0,
            });
            // Reset only the global breaker for env keys; tenant keys
            // own their own (tenant, platform) success counter.
            if (keySource === 'server') resetApiKeyFailures(rawKey);
            if (keySource === 'tenant' && brand.userId) {
              recordTenantKeyResult(brand.userId, keyName, { ok: true })
                .catch(() => { /* health is best-effort */ });
            }
            return r;
          } catch (err) {
            if (keySource === 'tenant' && brand.userId) {
              recordTenantKeyResult(brand.userId, keyName, {
                ok: false,
                error: (err as Error).message,
              }).catch(() => { /* health is best-effort */ });
            }
            throw err;
          } finally {
            release();
          }
        };

        // Plumb the task signal into withDeepRetry so an outer per-platform
        // timeout (AbortController above) also interrupts retry sleeps -
        // otherwise a 10-17s sleep could outlive the 60s task deadline
        // and let 429 retries burn the full per-run budget.
        const cached = await Promise.race([
          withCacheAndRetry(
            {
              prompt: q,
              platform: plat,
              model: effectiveModel,
              searchEnabled: viaChatGptApp || budgetResolved.searchEnabled,
              fresh: !!freshBypass,
              // A run must measure today's answer: only reuse a row
              // written in the last few minutes (same-run / double-click
              // dedup), never a prior run's answer.
              maxAgeSeconds: getRunCacheMaxAgeSeconds(),
              brandId: brand?.id ?? null,
              city: brand?.city ?? null,
            },
            () => withDeepRetry(plat, singleAttempt, { signal }),
          ),
          hardTimeoutPromise,
        ]);
        platFailCount[plat] = 0;
        if (cached.fromCache) {
          await recordCacheHitCredit({
            tenantId: ownerTenantId, runId, platform: plat,
            model: cached.data?.model || effectiveModel,
          });
        }
        processResult(plat, q, cached.data, cached.fromCache);
      } catch (err) {
        const e = err as Error;
        // Translate AbortError-shaped failures into the user-facing
        // platform-timeout message so processError + the diagnostic
        // logs are unambiguous. The message embeds platform + elapsed
        // ms, e.g. `ChatGPT timed out after 180000ms`, to match the
        // run.task_timeout log entries in production. When a real
        // provider error (e.g. "Server error 503") happened to coincide
        // with the budget firing, we still surface the timeout as the
        // primary message but keep the inner cause in the structured
        // log under inner_error for triage.
        const isHardTimeout = /\btimed out after \d+ms$/.test(e.message)
          || e.message === 'platform timeout'
          || e.name === 'AbortError'
          || taskController.signal.aborted;
        const innerMessage = e.message;
        const message = isHardTimeout ? timeoutMessage() : innerMessage;
        // Proactively abort so any in-flight fetch / sleep inside
        // singleAttempt stops holding resources after we've moved on.
        if (isHardTimeout && !taskController.signal.aborted) {
          try { taskController.abort(new Error(message)); } catch { /* ignore */ }
        }
        runLog.warn(isHardTimeout ? 'run.task_timeout' : 'run.task_rejected', {
          platform: plat, queryIndex: idx,
          outcome: isHardTimeout ? 'timeout' : 'server_error',
          errorClass: e.name || 'Error',
          errorMessage: message,
          innerError: isHardTimeout && innerMessage !== message ? innerMessage : undefined,
        });
        processError(plat, q, new Error(message));
      } finally {
        clearTimeout(timeoutHandle);
        if (hardTimeoutHandle) clearTimeout(hardTimeoutHandle);
      }
      // Flush to DB every 3 results
      if (pendingResults.length >= 3) await flushProgress();
    }
  }

  try {
    // Cap concurrency at 8 workers; platform-level semaphore in queryAI
    // further limits per-provider parallelism to avoid 429s.
    const CONCURRENCY = Math.min(activePlatforms.length, 8);
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, () => runWorker()));

    // Final flush
    await flushProgress(true);

    // Calculate SOV
    const platformStats: Record<string, { queries: number; mentions: number; sov: number; errors: number }> = {};
    for (const plat of activePlatforms) {
      const platTotal = tasks.filter(t => t.plat === plat).length;
      const platMentions = platMentionCount[plat] || 0;
      const platErrors = allResults.filter((r: { platform: string; error?: boolean }) => r.platform === plat && r.error).length;
      // Shared rule (run-sov): named / answers that came back; failed
      // answers are counted in `errors`, not in the score.
      platformStats[plat] = {
        queries: platTotal, mentions: platMentions,
        sov: computeSovFromResults(allResults.filter((r: { platform: string }) => r.platform === plat)),
        errors: platErrors,
      };
    }
    const overallSov = computeSovFromResults(allResults);
    const totalErrors = allResults.filter((r: { error?: boolean }) => r.error).length;
    const durationMs = Date.now() - startTime;
    const newMentions = allResults
      .filter((r: { mentioned?: boolean; error?: boolean }) => r.mentioned && !r.error)
      .map((r: { platform: string; query: string; context?: string; sentiment?: string; recommended?: boolean; citations?: string[]; model?: string }) => ({
        id: uid(), platform: r.platform, query: r.query,
        context: r.context || '', sentiment: r.sentiment,
        recommended: r.recommended, citations: r.citations,
        model: r.model, time: new Date().toISOString(),
      }));

    const finalResult = {
      totalQ, totalM, sov: overallSov,
      newMentions: newMentions.length,
      activePlatforms: activePlatforms.length,
      errorCount: totalErrors,
    };

    // Verify this run is still the active one before saving - prevents data
    // corruption if a newer run took over while this one was executing
    const activeCheck = await pool.query(
      'SELECT id FROM active_runs WHERE brand_id = $1 AND status = $2 ORDER BY started_at DESC LIMIT 1',
      [brandId, 'running']
    );
    if (activeCheck.rows.length > 0 && activeCheck.rows[0].id !== runId) {
      runLog.warn('run.superseded', {
        supersededBy: activeCheck.rows[0].id,
      });
      await pool.query(
        `UPDATE active_runs SET status = 'error', error = 'Superseded by newer run', completed_at = NOW() WHERE id = $1`,
        [runId]
      );
      return;
    }

    // Zombie guard: if the watchdog reaper already finalized THIS run (flipped
    // it out of 'running' after a >10-min progress stall) while the worker was
    // still alive, we must NOT resurrect it. The superseded check above only
    // catches a *different* running run; a reaped-then-finished run leaves no
    // running row, so it would otherwise fall through, append a duplicate
    // history entry, and flip 'error' back to 'done'. Bail here, and the
    // terminal UPDATE below is additionally guarded with AND status='running'.
    const selfStatus = await pool.query(
      'SELECT status FROM active_runs WHERE id = $1',
      [runId]
    );
    if (selfStatus.rows.length > 0 && selfStatus.rows[0].status !== 'running') {
      runLog.warn('run.already_finalized', { status: selfStatus.rows[0].status });
      return;
    }

    // Save to brand data FIRST - must complete before marking active_runs as
    // done, because the client polls active_runs status and immediately calls
    // refreshBrands() when it sees "done". If brand data isn't saved yet, the
    // dashboard shows stale "Last Run" data.
    // Re-read the brand from the database to get the LATEST data (user may have
    // added queries, competitors, etc. while the run was in progress). Only merge
    // run-specific fields (runs, sovHistory, mentions) to avoid overwriting user edits.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let brandData: any;
    try {
      const freshBrand = await pool.query('SELECT data FROM brands WHERE id = $1', [brandId]);
      brandData = freshBrand.rows[0]?.data || {};
      if (typeof brandData === 'string') brandData = JSON.parse(brandData);
    } catch {
      // Fallback to in-memory copy if re-read fails
      brandData = { ...brand } as any;
      delete brandData.id; delete brandData.userId; delete brandData.createdAt; delete brandData.updatedAt;
    }
    if (!brandData.runs) brandData.runs = [];
    // `fanout` is dropped here alongside the cost fields: it is already
    // normalized into prompt_fanout, and the brand JSON blob is trimmed
    // aggressively on every list read, so carrying a second copy of it
    // would cost payload weight for nothing.
    const lightResults = allResults.map(({ tokensIn, tokensOut, cost, fanout, ...rest }: Record<string, unknown>) => rest);

    // Aggregate citation URLs into domain counts for the dashboard
    const citationCounts: Record<string, number> = {};
    for (const r of allResults) {
      const cites = (r as { citations?: string[] }).citations || [];
      for (const url of cites) {
        try {
          const domain = new URL(url).hostname.replace(/^www\./, '');
          if (isRedirectCitationHost(domain)) continue;
          citationCounts[domain] = (citationCounts[domain] || 0) + 1;
        } catch { /* skip invalid URLs */ }
      }
    }

    const competitorCounts = aggregateCompetitorCounts(allResults);

    // Idempotent append: if the watchdog reaper already recorded this runId
    // (a partial 'watchdogReap' entry), don't add a second entry for the same
    // run. Pairs with the zombie guard above and the status-guarded UPDATE
    // below to keep watchdog-vs-worker races from duplicating history.
    const mergeTarget = retryMergeTargets.get(runId);
    const mergedRun = mergeTarget ? mergeRetryIntoRun(brandData.runs, mergeTarget, lightResults) : null;
    if (mergedRun) {
      runLog.info('run.retry_merged', { mergeTarget, rows: lightResults.length });
    } else if (!brandData.runs.some((r: { id?: string }) => r && r.id === runId)) {
      brandData.runs.push({
        id: runId, date: new Date().toISOString().split('T')[0],
        time: new Date().toISOString(), durationMs,
        sov: overallSov, totalQ, totalM, errorCount: totalErrors,
        platforms: platformStats, allResults: lightResults,
        queries: [...queries], activePlatforms: [...activePlatforms],
        citations: citationCounts, competitors: competitorCounts,
        // The rules rivals were counted with, so the next scan knows if a change is like for like.
        rivalRules: rivalRulesKey(brand),
      });
    }
    brandData.runs = compactRuns(brandData.runs);

    if (!brandData.sovHistory) brandData.sovHistory = [];
    const today = new Date().toISOString().split('T')[0];
    brandData.sovHistory = brandData.sovHistory.filter((h: { date: string }) => h.date !== today);
    // A merged retry updates the day's point from the whole merged scan, not
    // from the handful of re-run rows.
    const histSov = mergedRun ? Number(mergedRun.sov) || 0 : overallSov;
    const histPlatforms = mergedRun
      ? Object.fromEntries(Object.entries(mergedRun.platforms as Record<string, { sov: number }>).map(([k, v]) => [k, v.sov]))
      : Object.fromEntries(Object.entries(platformStats).map(([k, v]) => [k, v.sov]));
    brandData.sovHistory.push({ date: today, overall: histSov, platforms: histPlatforms });
    if (brandData.sovHistory.length > 90) brandData.sovHistory = brandData.sovHistory.slice(-90);

    if (!brandData.mentions) brandData.mentions = [];
    const existingKeys = new Set(brandData.mentions.map((m: { platform: string; query: string; time: string }) =>
      m.platform + '|' + m.query + '|' + m.time.split('T')[0]));
    const deduped = newMentions.filter(m => !existingKeys.has(m.platform + '|' + m.query + '|' + m.time.split('T')[0]));
    brandData.mentions = [...deduped, ...brandData.mentions].slice(0, 500);
    brandData.updatedAt = new Date().toISOString();

    await pool.query('UPDATE brands SET data = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(brandData), brandId]);

    // NOW mark run as done - client will see this and call refreshBrands(),
    // which will find the already-updated brand data above
    await pool.query(
      `UPDATE active_runs SET status = 'done', final_data = $1, received = $2,
       found_count = $3, error_count = $4, completed_at = NOW(), updated_at = NOW()
       WHERE id = $5 AND status = 'running'`,
      [JSON.stringify(finalResult), received, foundCount, errorCount, runId]
    );

    // Persist prompt_runs in batches
    for (let i = 0; i < allResults.length; i += 100) {
      const batch = allResults.slice(i, i + 100);
      const values: string[] = [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const p: any[] = [];
      const citationRows: CitationBatchRow[] = [];
      const fanoutRows: FanoutBatchRow[] = [];
      let pi = 1;
      for (const r of batch) {
        const prId = uid();
        const status = r.status || (r.error ? 'failed' : (r.mentioned ? 'mentioned' : 'not_mentioned'));
        values.push(`($${pi},$${pi+1},$${pi+2},$${pi+3},$${pi+4},$${pi+5},$${pi+6},$${pi+7},$${pi+8},$${pi+9},$${pi+10},$${pi+11},$${pi+12},$${pi+13},$${pi+14},$${pi+15},$${pi+16})`);
        p.push(prId, brandId, r.query, r.platform, r.model || null,
          r.mentioned || false, r.sentiment || 'neutral', r.recommended || false,
          r.listPosition || null, JSON.stringify(r.citations || []),
          JSON.stringify(r.competitorMentions || []), !r.error, runId,
          r.raw || null, r.cacheHit || false, status,
          // Provider error text, so a failing engine says why (auth, credits...).
          r.error ? String(r.errorMessage || 'unknown error').slice(0, 500) : null);
        pi += 17;
        if (Array.isArray(r.citations) && r.citations.length > 0) {
          citationRows.push({ promptRunId: prId, brandId, prompt: r.query, platform: r.platform, urls: r.citations });
        }
        if (Array.isArray(r.fanout) && r.fanout.length > 0) {
          fanoutRows.push({ promptRunId: prId, brandId, prompt: r.query, platform: r.platform, queries: r.fanout });
        }
      }
      try {
        await pool.query(
          `INSERT INTO prompt_runs (id, brand_id, prompt, platform, model, mentioned, sentiment, recommended, list_position, citations, competitor_mentions, success, batch_id, response_raw, cache_hit, status, error_message) VALUES ${values.join(',')}`, p,
        );
        // Citation Decoder normalized rows. Only written when the parent
        // prompt_runs batch landed so prompt_run_id always resolves.
        await persistCitations(citationRows);
        await persistFanout(fanoutRows);
      } catch (e) {
        runLog.error('run.persist_prompt_runs_failed', {
          errorClass: (e as Error).name || 'Error',
          errorMessage: (e as Error).message,
        });
      }
    }

    // Refresh open recommendations against the scan that just landed.
    // Runs inside after(), so it never delays the HTTP response.
    await refreshRecommendationsAfterRun(brandId);

    // An engine that failed every answer is almost always its provider
    // account (credits, spending cap, dead key): say so instead of silently
    // scoring it as zero.
    await reportEngineOutages({ userId: brand.userId || userId, brandId, brandName: brand.name, runId, results: allResults });

    // AI visibility alert rules the user turned on for this client.
    await evaluateAiAlertsAfterScan({ brandId, runId });

    auditLog(userId, 'run_queries', 'brand', brandId, { runId, queries: totalQ, mentions: totalM, sov: overallSov }, '');

  } catch (err) {
    // Mark run as error in DB
    try {
      await pool.query(
        `UPDATE active_runs SET status = 'error', error = $1, received = $2,
         found_count = $3, error_count = $4, completed_at = NOW(), updated_at = NOW()
         WHERE id = $5`,
        [(err as Error).message, received, foundCount, errorCount, runId]
      );
    } catch (e) {
      runLog.error('run.mark_error_failed', {
        errorClass: (e as Error).name || 'Error',
        errorMessage: (e as Error).message,
      });
    }

    // Emergency save partial results to brand data
    if (allResults.length > 0) {
      try {
        const emergSov = computeSovFromResults(allResults);
        const emergResults = allResults.map(({ tokensIn, tokensOut, cost, fanout, ...rest }: Record<string, unknown>) => rest);
        // Re-read the CURRENT brand data instead of writing back the run-start
        // in-memory snapshot. A multi-minute run can overlap user edits
        // (added queries/competitors/settings); persisting `{...brand}` here
        // silently reverted them. We only append the run entry and touch
        // updatedAt, leaving every other field as the DB has it now.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let brandData: any;
        try {
          const freshBrand = await pool.query('SELECT data FROM brands WHERE id = $1', [brandId]);
          brandData = freshBrand.rows[0]?.data || {};
          if (typeof brandData === 'string') brandData = JSON.parse(brandData);
        } catch {
          brandData = { ...brand } as any;
          delete brandData.id; delete brandData.userId; delete brandData.createdAt; delete brandData.updatedAt;
        }
        if (!brandData.runs) brandData.runs = [];
        // Idempotent: don't double-append if a terminal/reaper entry for this
        // runId already landed.
        if (!brandData.runs.some((r: { id?: string }) => r && r.id === runId)) {
          brandData.runs.push({
            id: runId, date: new Date().toISOString().split('T')[0],
            time: new Date().toISOString(), allResults: emergResults,
            sov: emergSov, totalQ, totalM, queries: brand.queries || [],
            activePlatforms: [], emergencySave: true, crashError: (err as Error).message,
            competitors: aggregateCompetitorCounts(allResults),
          });
        }
        brandData.runs = compactRuns(brandData.runs);
        brandData.updatedAt = new Date().toISOString();
        await pool.query('UPDATE brands SET data = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(brandData), brandId]);
      } catch (e) {
        runLog.error('run.emergency_save_failed', {
          errorClass: (e as Error).name || 'Error',
          errorMessage: (e as Error).message,
        });
      }
    }
    runLog.error('run.background_failed', {
      errorClass: (err as Error).name || 'Error',
      errorMessage: (err as Error).message,
    });
  }
}
