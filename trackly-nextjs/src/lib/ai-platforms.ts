/**
 * AI platform API integrations - Next.js port.
 *
 * Hardened against 429s, provider overload, and partial outages:
 *   - Per-key cooldown with exponential growth (avoids hammering throttled keys)
 *   - Per-platform concurrency semaphore + sliding-window RPM limiter
 *   - Wall-clock deep-retry budget (withDeepRetry) - keeps trying transient errors
 *   - In-flight coalescing (dedup identical concurrent queries)
 *   - Deferred background retry queue (warms cache for next run after budget exhaust)
 *   - Gemini fallback chain: pro → flash → flash-lite
 *   - Retry-After header honouring, 529 (Anthropic) treated as rate-limit
 *   - Tagged errors (isRateLimit/isTransient/budgetExhausted) for caller routing
 */
import { pool } from './db';
import {
  acquireSlot as redisAcquireSlot,
  recordRateLimit as redisRecordRateLimit,
  isRateLimited as redisIsRateLimited,
  coalesceCall as redisCoalesceCall,
  distributedLimiterEnabled,
} from './redis-platform-state';
import { PROVIDER_SPECS } from './provider-specs';
import { logger } from './logger';
import { geminiChat, googleAiMode, googleAiOverview, litescrapeConfigured, LITESCRAPE_CALL_USD, type LitescrapeAnswer } from './litescrape';
import { dataForSeoAiConfigured, dfsGoogleAiMode, dfsGoogleAiOverview, DFS_AI_MODE_USD, DFS_AI_OVERVIEW_USD, type DfsLocation } from './google-ai-dataforseo';
import { isRedirectCitationHost, looksLikeDomain } from './citation-hosts';
import { recordAiCall, classifyOutcome, type Outcome } from './metrics';
import {
  acquirePlatformSlotFair,
  type FairnessError,
} from './fairness-scheduler';
import {
  enforceCostCap,
  enforcePlatformDailyCap,
  estimateAnthropicCostUsd,
  recordCostEvent,
  recordCall,
  CHATGPT_WEB_SEARCH_CALL_USD,
  GEMINI_GROUNDING_CALL_USD,
  perplexityRequestFeeUsd,
  estimateCostUsd,
} from './cost-tracker';
import {
  buildCacheKey,
  getCached,
  setCached,
  getCacheTtl,
  geminiGroundingEnabled,
} from './response-cache';
import { decideRequiresFreshness } from './freshness-classifier';
import {
  isChatGPTBatchEnabled,
  submitChatGPTBatch,
  getChatGPTBatchMaxWaitMs,
  ChatGPTBatchError,
} from './chatgpt-batch';
import { askChatGptApp, chatGptAppEnabled, CHATGPT_APP_MODEL } from './chatgpt-app';

// MUST stay byte-identical across calls. OpenAI's automatic prompt
// caching keys off the longest exact-match prefix of the request; any
// per-call variation here defeats caching for every downstream call.
// Per-call context (brand, region, freshness hints) belongs in the user
// message, not here. See geo-audits.buildRegionUserPrompt for the
// reference pattern. Note: the current string is ~30 tokens, well under
// OpenAI's automatic-cache threshold (~1024 tokens) - caching engages
// only on requests where the combined system+user prefix crosses that
// bar. This invariant is what keeps the door open.
// It must answer the question actually asked. The previous wording
// ("List 3-6 specific businesses by name") forced a list for every prompt,
// so a brand-awareness prompt like "what is <brand>" came back as a list
// of OTHER companies. Grok follows the system role most literally, which
// is why its brand prompts scored 0%.
const SYSTEM_PROMPT = 'Answer the question directly. If it asks for recommendations, name 3-6 specific businesses with one-line descriptions. If it asks about a specific business, describe that business. Max 80 words. No intro, no caveats, no closing advice.';
// Output ceiling. Parsed responses (mentions, sentiment, position)
// typically consume <100 tokens; 100 matches the tightened SYSTEM_PROMPT
// budget (3-6 names, one line each, no preamble). Override via env for
// experiments or incident rollback.
const MAX_OUTPUT_TOKENS = Number(process.env.AI_MAX_OUTPUT_TOKENS) || 100;

// ── Error typing ───────────────────────────────────
export interface AiError extends Error {
  isRateLimit?: boolean;
  isTransient?: boolean;
  budgetExhausted?: boolean;
  // ChatGPT-specific: server told us to wait longer than our per-call sleep
  // cap. Caller (queryAI ChatGPT branch) should park the query in the
  // in-process deferred retry queue with this delay instead of burning
  // another retry attempt locally.
  needsDeferral?: boolean;
  deferralMs?: number;
  // The provider account itself can't serve calls: out of credits, over its
  // spending limit, or the key was revoked. Retrying won't help, so this is
  // never transient.
  isBilling?: boolean;
}

/**
 * True when a provider's error reply says the account can't pay or the key
 * is dead, as opposed to a short rate limit. xAI sends credit exhaustion as
 * HTTP 429 ("used all available credits or reached its monthly spending
 * limit") and Perplexity / OpenAI send "insufficient_quota", so the status
 * alone can't tell a billing stop from a busy minute.
 */
export function isBillingFailure(status: number, body: string): boolean {
  if (status === 402) return true;
  const b = (body || '').toLowerCase();
  // Deliberately narrow: Gemini's per-minute 429 also says "exceeded your
  // current quota ... billing details" but clears in seconds, so "quota"
  // and "billing" alone are not enough.
  return /insufficient[_ ]quota|insufficient[_ ](credit|balance|fund)|out of credits|no credits|available credits|credit balance|spending limit|payment required|account (is )?(suspended|disabled|deactivated)|api key (is )?(invalid|revoked|disabled)|invalid api key|incorrect api key/.test(b);
}

/** Pull a readable message out of a provider error body (JSON or text). */
function providerErrorText(body: string): string {
  try {
    const d = JSON.parse(body);
    const m = typeof d?.error === 'string' ? d.error : (d?.error?.message || d?.message || d?.detail);
    if (typeof m === 'string' && m.trim()) return m.trim();
  } catch { /* not JSON */ }
  return (body || '').trim().slice(0, 300);
}
function tagError(msg: string, flags: Partial<AiError> = {}): AiError {
  const e = new Error(msg) as AiError;
  Object.assign(e, flags);
  return e;
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (!signal) return new Promise(r => setTimeout(r, ms));
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(tagError('Aborted', { isTransient: false }));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(tagError('Aborted', { isTransient: false }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
};

// ── Shared narrow types for provider calls ──────────────
// The fields AI code actually reads off a brand record.  Keeps the
// call signature strict without dragging the full Brand entity in.
export interface BrandContext {
  id?: string;
  name?: string;
  city?: string | null;
  industry?: string | null;
  [key: string]: unknown;
}

// Raw JSON body returned by upstream AI provider APIs. Shape varies per
// provider, so callers still do property lookups, but the top-level
// object-ness is at least preserved instead of a bare `any`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AiResponseData = Record<string, any>;

// ── Circuit breaker for bad API keys (auth failures) ────────────
const apiKeyFailures = new Map<string, { count: number; lastFailure: number; reason?: string }>();
const CIRCUIT_BREAKER_THRESHOLD = 5;
const CIRCUIT_BREAKER_WINDOW_MS = 5 * 60 * 1000;

export function circuitBreakerCheck(apiKey: string): boolean {
  const entry = apiKeyFailures.get(apiKey);
  if (!entry) return false;
  if (Date.now() - entry.lastFailure > CIRCUIT_BREAKER_WINDOW_MS) {
    apiKeyFailures.delete(apiKey);
    return false;
  }
  return entry.count >= CIRCUIT_BREAKER_THRESHOLD;
}

/**
 * `reason` is the provider's own error text. It is kept so a call that is
 * later refused by the open breaker can still say why the key was blocked
 * (out of credit, bad key, model retired) instead of only "breaker open".
 */
export function recordApiKeyFailure(apiKey: string, reason?: string): void {
  const entry = apiKeyFailures.get(apiKey);
  if (entry && Date.now() - entry.lastFailure <= CIRCUIT_BREAKER_WINDOW_MS) {
    entry.count++;
    entry.lastFailure = Date.now();
    if (reason) entry.reason = reason;
  } else {
    apiKeyFailures.set(apiKey, { count: 1, lastFailure: Date.now(), reason: reason || undefined });
  }
}

/** The provider's last error for a key whose breaker is counting, or ''. */
export function apiKeyFailureReason(apiKey: string): string {
  return apiKeyFailures.get(apiKey)?.reason || '';
}

export function resetApiKeyFailures(apiKey: string): void {
  apiKeyFailures.delete(apiKey);
}

// ── Platform-wide rate-limit circuit breaker ────────────────
// When a provider is account-level rate-limited (quota saturated, not a
// transient per-request throttle), every brand hitting it burns the same
// dead-end sleep budget. Track 429s across ALL callers in this process;
// once the count crosses a threshold inside a short window, OPEN the
// breaker for PLATFORM_CB_COOLDOWN_MS so subsequent callers fail fast
// with a tagged "platform rate-limit circuit open" error and the per-
// platform consecutive-failure counter in the run route short-circuits
// the rest of the run instead of waiting for each query to time out.
const PLATFORM_CB_THRESHOLD =
  Number(process.env.AI_PLATFORM_CB_THRESHOLD) || 12;
const PLATFORM_CB_WINDOW_MS =
  Number(process.env.AI_PLATFORM_CB_WINDOW_MS) || 60000;
const PLATFORM_CB_COOLDOWN_MS =
  Number(process.env.AI_PLATFORM_CB_COOLDOWN_MS) || 60 * 1000;

interface PlatformBreakerState {
  failures: number[];
  openedUntil: number;
}
const _platformBreaker = new Map<string, PlatformBreakerState>();

export function platformBreakerOpen(platform: string): boolean {
  const s = _platformBreaker.get(platform);
  if (!s) return false;
  if (s.openedUntil > Date.now()) return true;
  if (s.openedUntil > 0 && s.openedUntil <= Date.now()) {
    // Breaker tripped and cooled. Reset state so the next bad response
    // starts a fresh window.
    _platformBreaker.delete(platform);
  }
  return false;
}

export function platformBreakerRemainingMs(platform: string): number {
  const s = _platformBreaker.get(platform);
  if (!s || s.openedUntil <= 0) return 0;
  return Math.max(0, s.openedUntil - Date.now());
}

export function recordPlatformRateLimit(platform: string): boolean {
  const now = Date.now();
  const existing = _platformBreaker.get(platform) || { failures: [], openedUntil: 0 };
  existing.failures = existing.failures.filter(t => now - t < PLATFORM_CB_WINDOW_MS);
  existing.failures.push(now);
  let opened = false;
  if (existing.failures.length >= PLATFORM_CB_THRESHOLD && existing.openedUntil <= now) {
    existing.openedUntil = now + PLATFORM_CB_COOLDOWN_MS;
    opened = true;
    logger.warn(`[${platform}] rate-limit circuit OPEN`, {
      platform,
      outcome: 'circuit_open' satisfies Outcome,
      cooldownMs: PLATFORM_CB_COOLDOWN_MS,
      windowMs: PLATFORM_CB_WINDOW_MS,
      failuresInWindow: existing.failures.length,
      errorClass: 'PlatformBreakerOpened',
    });
  }
  _platformBreaker.set(platform, existing);
  return opened;
}

export function resetPlatformBreaker(platform: string): void {
  _platformBreaker.delete(platform);
}

// ── Per-key rate-limit cooldowns ────────────────────────
// When a key gets 429'd, park it for a cool-down proportional to consecutive
// 429 count. pickBestKey skips keys that are in cooldown.
interface CooldownEntry { until: number; consecutive: number; }
const _keyCooldown = new Map<string, CooldownEntry>();

export function markKeyRateLimited(apiKey: string, hintMs?: number): number {
  const now = Date.now();
  const prev = _keyCooldown.get(apiKey);
  const consecutive = prev && prev.until > now - 30000 ? prev.consecutive + 1 : 1;
  const scaled = Math.min(15000 * Math.pow(2, consecutive - 1), 240000);
  const cool = Math.max(scaled, Math.min(hintMs || 0, 240000));
  _keyCooldown.set(apiKey, { until: now + cool, consecutive });
  return cool;
}

export function keyCooldownRemaining(apiKey: string): number {
  const entry = _keyCooldown.get(apiKey);
  if (!entry) return 0;
  const remaining = entry.until - Date.now();
  if (remaining <= 0) { _keyCooldown.delete(apiKey); return 0; }
  return remaining;
}

export function clearKeyCooldown(apiKey: string): void {
  _keyCooldown.delete(apiKey);
}

// ── Global per-platform rate limiter ──────────────────────
// Concurrency semaphore + sliding-window RPM. Enforced across all brands /
// queries in this worker process. Values leave headroom under published
// provider limits so retries and multi-brand bursts don't trip 429s.
export interface PlatformLimit { maxConcurrent: number; rpm: number; windowMs: number; }
// ChatGPT default lowered from 4 → 2 because the default model
// `gpt-4o-mini-search-preview` runs on OpenAI's Search-Preview rate-limit
// pool, which is far more restrictive than the standard chat model pool.
// 2 concurrent + 1500ms per-key minDelay keeps us inside that pool at
// steady state. `AI_CHATGPT_MAX_CONCURRENT` takes precedence over the
// legacy `AI_LIMITS_CHATGPT_CONCURRENCY` name; both are read for back-
// compat with existing production env.
export const PLATFORM_LIMITS: Record<string, PlatformLimit> = {
  // Real-app answers take about 17 s each and run on Litescrape (50 calls at
  // once per account), not on the OpenAI rate-limit pool.
  ChatGPT: chatGptAppEnabled()
    ? { maxConcurrent: Number(process.env.CHATGPT_APP_CONCURRENCY) || 15, rpm: 300, windowMs: 60000 }
    : { maxConcurrent: Number(process.env.AI_CHATGPT_MAX_CONCURRENT) || Number(process.env.AI_LIMITS_CHATGPT_CONCURRENCY) || 1, rpm: Number(process.env.AI_LIMITS_CHATGPT_RPM) || 60, windowMs: 60000 },
  Claude:     { maxConcurrent: Number(process.env.AI_LIMITS_CLAUDE_CONCURRENCY)     || 3, rpm: Number(process.env.AI_LIMITS_CLAUDE_RPM)     || 80,  windowMs: 60000 },
  Gemini:     { maxConcurrent: Number(process.env.AI_LIMITS_GEMINI_CONCURRENCY)     || 6, rpm: Number(process.env.AI_LIMITS_GEMINI_RPM)     || 400, windowMs: 60000 },
  Grok:       { maxConcurrent: Number(process.env.AI_LIMITS_GROK_CONCURRENCY)       || 3, rpm: Number(process.env.AI_LIMITS_GROK_RPM)       || 100, windowMs: 60000 },
  Perplexity: { maxConcurrent: Number(process.env.AI_LIMITS_PERPLEXITY_CONCURRENCY) || 3, rpm: Number(process.env.AI_LIMITS_PERPLEXITY_RPM) || 80,  windowMs: 60000 },
  // Litescrape allows 5 concurrent calls per account, shared by both Google
  // engines, consumer Gemini and the rank tracker.
  'Google AI Overview': { maxConcurrent: Number(process.env.AI_LIMITS_GOOGLE_AIO_CONCURRENCY) || 2, rpm: 120, windowMs: 60000 },
  'Google AI Mode':     { maxConcurrent: Number(process.env.AI_LIMITS_GOOGLE_AIMODE_CONCURRENCY) || 2, rpm: 60, windowMs: 60000 },
};

// RPM sliding window stays per-platform global (independent of which
// tenant is calling). The concurrency cap + waiter queue, however, are
// now owned by the fairness scheduler so one big tenant can't starve
// the rest. See `fairness-scheduler.ts`.
interface RpmState { timestamps: number[]; }
const _rpmState: Record<string, RpmState> = {};
function _getRpmState(platform: string): RpmState {
  let s = _rpmState[platform];
  if (!s) { s = { timestamps: [] }; _rpmState[platform] = s; }
  return s;
}

// Optional per-call fairness inputs. Callers that don't supply
// `tenantId` get bucketed into a default tenant - which preserves
// the pre-fairness FIFO behaviour for code paths that haven't been
// updated yet (admin-triggered ad-hoc tasks, tests).
export interface AcquirePlatformSlotOptions {
  tenantId?: string;
  weight?: number;
  maxQueueDepth?: number;
}

// Acquire a slot respecting both concurrency and sliding-window RPM.
// The concurrency slot is claimed BEFORE the RPM sleep so parallel callers
// cannot bypass the concurrency cap while waiting on the RPM window.
//
// The optional `signal` makes the waiter queue abort-aware. Without it,
// a stuck slot deadlocks every subsequent acquire indefinitely (the
// caller's outer task budget cannot reach inside the waiter promise).
// Pass the per-task AbortSignal so a 180s task budget firing actually
// frees the queue, not just the in-flight fetch.
//
// Fairness (issue #410): if `opts.tenantId` is supplied, the scheduler
// keeps a separate waiter queue per tenant and dequeues across tenants
// in weighted round-robin order, so one big tenant submitting 30 tasks
// can't starve a small tenant submitting 1.
export async function acquirePlatformSlot(
  platform: string,
  signal?: AbortSignal,
  opts?: AcquirePlatformSlotOptions,
): Promise<() => void> {
  const limits = PLATFORM_LIMITS[platform];
  if (!limits) return () => {};

  // Per-tenant fairness scheduler (issue #410). Enforces the per-pod
  // concurrency cap AND the round-robin order across tenants so one
  // big tenant submitting N tasks can't starve a small tenant. Throws
  // a tagged FairnessError when (a) the per-tenant queue depth cap is
  // exceeded (caller should map to HTTP 429), or (b) the supplied
  // AbortSignal fires while we're queued.
  let release: () => void;
  try {
    release = await acquirePlatformSlotFair({
      platform,
      tenantId: opts?.tenantId,
      weight: opts?.weight,
      maxQueueDepth: opts?.maxQueueDepth,
      maxConcurrent: limits.maxConcurrent,
      signal,
    });
  } catch (e) {
    const fe = e as FairnessError;
    // Re-tag as an AiError so existing isTransientError /
    // processError logic in the run route doesn't have to know about
    // FairnessError. Queue overflow is rate-limit-shaped from the
    // caller's perspective.
    if (fe.isQueueOverflow) {
      throw tagError(fe.message, {
        isRateLimit: true,
        isTransient: false,
        budgetExhausted: true,
      });
    }
    if (signal?.aborted) {
      throw tagError(
        _abortReasonMessage(signal, fe.message),
        { isTransient: false },
      );
    }
    throw tagError(fe.message, { isTransient: false });
  }

  // Distributed cluster-wide gate (issue #407). When AI_DISTRIBUTED_LIMITER
  // is on and Redis is reachable, this is a strict outer bound on top of
  // the per-pod fairness cap above: every pod's fairness scheduler hands
  // out up to `maxConcurrent` slots locally, but the Redis Lua primitive
  // limits cluster-wide concurrency + RPM to the same number. Cluster-wide
  // 429s observed by sibling pods are also surfaced here via the breaker
  // check in queryAI. Aborts and `AI_REDIS_REQUIRED=true` propagate;
  // transient Redis errors degrade to fairness-only (we already hold the
  // local fair slot, so the caller proceeds; we just lose cross-pod
  // coordination, which is the pre-#407 baseline).
  if (distributedLimiterEnabled()) {
    try {
      const acquired = await redisAcquireSlot(platform, signal, {
        maxConcurrent: limits.maxConcurrent,
        rpm: limits.rpm,
        windowMs: limits.windowMs,
      });
      let released = false;
      const fairnessRelease = release;
      return () => {
        if (released) return;
        released = true;
        void acquired.release();
        fairnessRelease();
      };
    } catch (err) {
      const e = err as Error;
      if (e.name === 'AbortError') {
        release();
        throw err;
      }
      if (process.env.AI_REDIS_REQUIRED === 'true') {
        release();
        throw err;
      }
      // Otherwise fall through to the in-process RPM window below.
    }
  }

  // In-process sliding-window RPM. Used both when the distributed
  // limiter is disabled AND as the degraded path when Redis is
  // unreachable but not required.
  const rpm = _getRpmState(platform);
  try {
    for (;;) {
      if (signal?.aborted) {
        release();
        throw tagError(
          _abortReasonMessage(signal, `acquirePlatformSlot aborted for ${platform}`),
          { isTransient: false },
        );
      }
      const now = Date.now();
      rpm.timestamps = rpm.timestamps.filter(t => now - t < limits.windowMs);
      if (rpm.timestamps.length < limits.rpm) break;
      const oldest = rpm.timestamps[0];
      const waitMs = Math.max(50, limits.windowMs - (now - oldest) + 25);
      await sleep(waitMs, signal);
    }
    rpm.timestamps.push(Date.now());
  } catch (e) {
    release();
    throw e;
  }
  return release;
}

// ── Key selection ────────────────────────────────────
// Skip circuit-broken keys, prefer keys NOT in cooldown, then pick the
// one with the earliest cooldown expiry. Falls back to any non-null key
// so the call still goes through after a brief extra wait.
export function pickBestKey(keysArray: string[]): string | null {
  if (!keysArray || !keysArray.length) return null;
  const healthy: string[] = [];
  const cooling: Array<{ k: string; rem: number }> = [];
  for (const k of keysArray) {
    if (circuitBreakerCheck(k)) continue;
    const rem = keyCooldownRemaining(k);
    if (rem === 0) healthy.push(k);
    else cooling.push({ k, rem });
  }
  if (healthy.length) return healthy[Math.floor(Math.random() * healthy.length)];
  if (cooling.length) {
    cooling.sort((a, b) => a.rem - b.rem);
    return cooling[0].k;
  }
  return keysArray[Math.floor(Math.random() * keysArray.length)];
}

// ── Transient error detection ───────────────────────────
export function isTransientError(e: unknown): boolean {
  if (!e) return false;
  const err = e as AiError;
  if (err.isBilling) return false;
  if (err.isRateLimit || err.isTransient) return true;
  const msg = (err.message || '').toLowerCase();
  return msg.includes('rate limit')
      || msg.includes('429')
      || msg.includes('too many requests')
      || msg.includes('overloaded')
      || msg.includes('high demand')
      || msg.includes('try again later')
      || msg.includes('resource exhausted')
      || msg.includes('unavailable')
      || msg.includes('timeout')
      || msg.includes('econnreset')
      || msg.includes('socket hang up');
}

// ── Deep-retry wall-clock budget ────────────────────────
// Wraps a provider call with "never-give-up" semantics for transient errors,
// backing off up to 60s between attempts until the wall-clock budget expires.
const DEEP_RETRY_BUDGET_MS = Number(process.env.AI_DEEP_RETRY_BUDGET_MS) || 75000;
// When a provider returns a rate-limit error (429/529/quota), the remote
// side is telling us to back off. In-process retries against a saturated
// account-level quota waste the per-task budget on pointless sleeps. Cap
// rate-limit deep retries to a small constant - after that, surface the
// error so the caller's per-platform consecutive-failure counter can
// short-circuit the platform for the rest of the run.
const DEEP_RETRY_RATELIMIT_MAX =
  Number(process.env.AI_DEEP_RETRY_RATELIMIT_MAX ?? 1);

export interface DeepRetryOptions {
  budgetMs?: number;
  signal?: AbortSignal;
}

export async function withDeepRetry<T>(
  platform: string,
  fn: () => Promise<T>,
  budgetMsOrOptions?: number | DeepRetryOptions,
): Promise<T> {
  const opts: DeepRetryOptions = typeof budgetMsOrOptions === 'number'
    ? { budgetMs: budgetMsOrOptions }
    : (budgetMsOrOptions || {});
  const budget = opts.budgetMs || DEEP_RETRY_BUDGET_MS;
  const signal = opts.signal;
  const start = Date.now();
  let attempt = 0;
  let rateLimitAttempts = 0;
  let lastErr: AiError | undefined;
  for (;;) {
    if (signal?.aborted) {
      throw lastErr || tagError('Aborted by caller', { isTransient: false });
    }
    try {
      return await fn();
    } catch (e) {
      lastErr = e as AiError;
      if (!isTransientError(e)) throw e;
      // If the underlying error has already been declared
      // budget-exhausted (e.g. fairness queue-overflow throws this
      // upfront because retrying instantly would just refill the
      // queue), fail fast - retrying would burn ~10s of sleep before
      // arriving at the same conclusion.
      if (lastErr.budgetExhausted) throw lastErr;
      if (signal?.aborted) throw lastErr;
      // Rate-limit-specific backoff cap. Account-level quota exhaustion on
      // Gemini was the root cause of the "Last Run frozen" incident: the
      // old unbounded deep-retry eat the entire per-task budget on 11s/17s
      // sleeps that never cleared the quota. One retry is enough to ride
      // out a legitimately-transient spike; repeated 429s mean saturation.
      if (lastErr.isRateLimit) {
        rateLimitAttempts++;
        if (rateLimitAttempts > DEEP_RETRY_RATELIMIT_MAX) {
          lastErr.budgetExhausted = true;
          throw lastErr;
        }
      }
      const elapsed = Date.now() - start;
      const remaining = budget - elapsed;
      if (remaining <= 1500) {
        if (lastErr) lastErr.budgetExhausted = true;
        throw lastErr;
      }
      const base = Math.min(60000, 10000 * Math.pow(1.5, attempt));
      const jitter = Math.floor(Math.random() * 3000);
      const delay = Math.min(base + jitter, Math.max(1000, remaining - 500));
      logger.warn(`[${platform}] transient deep-retry`, {
        platform,
        attempt: attempt + 1,
        elapsedMs: elapsed,
        budgetMs: budget,
        sleepMs: delay,
        errorClass: lastErr.name || 'AiError',
        errorMessage: (lastErr.message || '').slice(0, 240),
        isRateLimit: !!lastErr.isRateLimit,
      });
      // Pass the caller signal so an outer abort (per-task timeout in the
      // run route) interrupts the sleep - otherwise a 10-17s sleep would
      // outlive the 60s per-platform deadline and burn budget for nothing.
      await sleep(delay, signal);
      attempt++;
    }
  }
}

// ── Perplexity source extraction ───────────────────────
// Perplexity returns its sources as a top-level `citations` URL array and,
// on the current API, as `search_results` ({ title, url, date }). Newer
// responses can carry only `search_results`, which used to leave every
// Perplexity row with zero sources. Read both, citations first (their
// order matches the [n] markers in the text), deduped.
export function extractPerplexityCitations(d: AiResponseData): string[] {
  const urls: string[] = [];
  if (Array.isArray(d?.citations)) {
    for (const c of d.citations) {
      const u = typeof c === 'string' ? c : (c && typeof c.url === 'string' ? c.url : '');
      if (u) urls.push(u);
    }
  }
  if (Array.isArray(d?.search_results)) {
    for (const r of d.search_results) {
      if (r && typeof r.url === 'string' && r.url) urls.push(r.url);
    }
  }
  return [...new Set(urls)];
}

// ── Shared response cache wrapper ───────────────────────
// Wraps any provider-call function (typically a withDeepRetry-wrapped
// singleAttempt or a raw queryAI call) with a Postgres-backed read-through
// cache. On hit, the provider is never invoked. On miss, the inner function
// runs and the successful result is persisted; errors are NEVER cached and
// cache-layer failures NEVER break the caller (they log and fall through).
//
// The wrapper is intentionally agnostic to whether `fn` itself retries -
// that's the caller's responsibility (the run route wraps singleAttempt in
// withDeepRetry; the BullMQ worker calls queryAI directly without retry).
export interface CacheAndRetryParams {
  prompt: string;
  platform: string;
  model: string;
  searchEnabled: boolean;
  /** When true, skip the read but still write the resulting response. */
  fresh?: boolean;
  /**
   * Only reuse a cached row written within the last N seconds. Tracking
   * runs pass getRunCacheMaxAgeSeconds() so they never replay a prior
   * run's answer; the public tools omit it and keep the long TTL.
   */
  maxAgeSeconds?: number;
  /**
   * Brand context - recorded on the row for ops/debug only. Cross-tenant
   * dedup is keyed on the SHA-256 cache_key alone, so once a row exists
   * it serves every tenant whose prompt normalizes to the same value
   * regardless of the brandId/city stamped on it.
   */
  brandId?: string | null;
  city?: string | null;
}

export interface CacheAndRetryResult<T> {
  data: T;
  fromCache: boolean;
  /** Provider-reported model on miss; cached row's model on hit. */
  model: string;
}

export async function withCacheAndRetry<T extends { model?: string }>(
  params: CacheAndRetryParams,
  fn: () => Promise<T>,
): Promise<CacheAndRetryResult<T>> {
  const cacheKey = buildCacheKey({
    prompt: params.prompt,
    platform: params.platform,
    model: params.model,
    searchEnabled: params.searchEnabled,
    city: params.city ?? null,
  });
  if (!params.fresh) {
    const hit = params.maxAgeSeconds !== undefined
      ? await getCached<T>(cacheKey, { maxAgeSeconds: params.maxAgeSeconds })
      : await getCached<T>(cacheKey);
    if (hit) {
      return { data: hit.response, fromCache: true, model: hit.model };
    }
  }
  // Cache miss (or ?fresh=1): call the provider. Errors propagate
  // unchanged so withDeepRetry / processError stay in charge of the
  // failure taxonomy. We deliberately wait for fn() to fully resolve
  // before writing - for streaming callers, the caller is expected to
  // assemble the full response inside `fn` first.
  const data = await fn();
  // Best-effort write: failures here must not break the caller.
  await setCached(cacheKey, data, {
    query: params.prompt,
    platform: params.platform,
    model: data.model || params.model,
    ttlSeconds: getCacheTtl(params.searchEnabled),
    brandId: params.brandId ?? null,
    city: params.city ?? null,
    isSearch: params.searchEnabled,
  });
  return { data, fromCache: false, model: data.model || params.model };
}

// Re-export the in-process counter so /admin-backend/system can surface
// it without importing response-cache directly through ai-platforms'
// public surface.
export { __cacheStats } from './response-cache';

// ── In-flight request coalescing ────────────────────────
// Two callers asking for the same (platform, model, query, city) at once
// get coalesced into one outbound call. Halves load during cron batches
// where multiple brands share a city/query.
const _inFlightCalls = new Map<string, Promise<QueryResult>>();
function coalesce(
  key: string,
  fn: () => Promise<QueryResult>,
  platform?: string,
  signal?: AbortSignal,
): Promise<QueryResult> {
  // Same-pod dedup first: an identical in-flight call in this process
  // always coalesces into the same Promise, so callers in the same pod
  // never need a Redis round-trip. The Redis layer only kicks in when
  // there is no in-process winner to ride along with.
  const existing = _inFlightCalls.get(key);
  if (existing) return existing;
  const wrapped = distributedLimiterEnabled() && platform
    ? () => redisCoalesceCall(platform, key, fn, { signal })
    : fn;
  const promise = Promise.resolve().then(wrapped).finally(() => { _inFlightCalls.delete(key); });
  _inFlightCalls.set(key, promise);
  return promise;
}

// ── Per-platform, per-key minimum spacing ───────────────────
// Upper bound on per-key request rate - complements the global semaphore.
interface RateLimit { minDelayMs: number; }
// ChatGPT default raised from 500ms → 1500ms to pace against Search-Preview
// pool (see PLATFORM_LIMITS comment). Tune via AI_CHATGPT_MIN_DELAY_MS.
const PLATFORM_RATE_LIMITS: Record<string, RateLimit> = {
  ChatGPT:    { minDelayMs: Number(process.env.AI_CHATGPT_MIN_DELAY_MS) || 6000 },
  Claude:     { minDelayMs: 300 },
  Gemini:     { minDelayMs: 300 },
  Grok:       { minDelayMs: 250 },
  Perplexity: { minDelayMs: 300 },
  'Google AI Overview': { minDelayMs: 300 },
  'Google AI Mode': { minDelayMs: 300 },
};
const lastRequestTimePerKey = new Map<string, number>();
const rateLimitQueues = new Map<string, Promise<void>>();
function rateLimitTrackKey(platform: string, apiKey: string): string {
  return `${platform}:${apiKey.slice(-8)}`;
}
async function rateLimitWait(platform: string, apiKey: string): Promise<void> {
  const limits = PLATFORM_RATE_LIMITS[platform];
  if (!limits) return;
  const trackKey = rateLimitTrackKey(platform, apiKey);
  const prev = rateLimitQueues.get(trackKey) ?? Promise.resolve();
  const gate = prev.then(async () => {
    const now = Date.now();
    const last = lastRequestTimePerKey.get(trackKey) || 0;
    const elapsed = now - last;
    if (elapsed < limits.minDelayMs) await sleep(limits.minDelayMs - elapsed);
    lastRequestTimePerKey.set(trackKey, Date.now());
  });
  rateLimitQueues.set(trackKey, gate.catch(() => {}));
  return gate;
}

// ── Per-key map memory sweep ────────────────────────────
// `apiKeyFailures`, `_keyCooldown`, `lastRequestTimePerKey` and
// `rateLimitQueues` are keyed by (a hash of) apiKey strings. Server
// keys are bounded but per-tenant user-supplied keys come and go as
// brands are created / deleted / re-keyed, so without periodic
// eviction these maps grow unbounded across the lifetime of a long-
// running pod. Sweep every KEY_MAP_SWEEP_INTERVAL_MS and drop entries
// that have not been touched in KEY_MAP_TTL_MS. Skipped under tests
// so vitest does not spawn a background timer.
const KEY_MAP_SWEEP_INTERVAL_MS = Number(process.env.AI_KEY_MAP_SWEEP_INTERVAL_MS) || 5 * 60 * 1000;
const KEY_MAP_TTL_MS = Number(process.env.AI_KEY_MAP_TTL_MS) || 60 * 60 * 1000;
function _sweepKeyMaps(): void {
  const now = Date.now();
  for (const [k, v] of apiKeyFailures) {
    if (now - v.lastFailure > KEY_MAP_TTL_MS) apiKeyFailures.delete(k);
  }
  for (const [k, v] of _keyCooldown) {
    if (v.until + KEY_MAP_TTL_MS < now) _keyCooldown.delete(k);
  }
  for (const [k, v] of lastRequestTimePerKey) {
    if (now - v > KEY_MAP_TTL_MS) {
      lastRequestTimePerKey.delete(k);
      rateLimitQueues.delete(k);
    }
  }
}
if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
  const sweepTimer = setInterval(_sweepKeyMaps, KEY_MAP_SWEEP_INTERVAL_MS);
  // unref so the sweep timer never holds the process open during
  // shutdown / cron termination.
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
}

// ── Model catalog & pricing ─────────────────────────────
const API_ENDPOINTS = {
  openai: { chat: 'https://api.openai.com/v1/chat/completions' },
  perplexity: { chat: 'https://api.perplexity.ai/chat/completions' },
  gemini: { base: 'https://generativelanguage.googleapis.com/v1beta/models/' },
  grok: { chat: 'https://api.x.ai/v1/chat/completions' },
  claude: { messages: 'https://api.anthropic.com/v1/messages' },
};

// ── Anthropic prompt caching ─────────────────────────────
// Long, repeated system prompts (the Fix Engine's SEO brain plus a module
// prompt, Regional Audit instructions) are re-sent in full on every call.
// Anthropic flagged this account's cache hit rate as low ("could save up
// to 44%"). Marking the system block `ephemeral` makes Anthropic cache it
// for 5 minutes: the first call pays 1.25x on the prefix, every call in
// the window pays 0.1x. Below the model's minimum cacheable length the
// marker is ignored server-side, so the threshold here only avoids
// sending a pointless block on the 150-character tracking prompt.
export const ANTHROPIC_CACHE_MIN_SYSTEM_CHARS = 4000;

export function buildAnthropicSystem(
  sysPrompt: string,
): string | Array<{ type: 'text'; text: string; cache_control: { type: 'ephemeral' } }> {
  if (process.env.ANTHROPIC_PROMPT_CACHE_DISABLED === 'true') return sysPrompt;
  if (!sysPrompt || sysPrompt.length < ANTHROPIC_CACHE_MIN_SYSTEM_CHARS) return sysPrompt;
  return [{ type: 'text', text: sysPrompt, cache_control: { type: 'ephemeral' } }];
}

// Boot-time TLS/DNS warm-up probe per provider. Fires once on module
// load for each configured API key env var. Logs status + latency
// under a per-platform `[<platform>.boot]` prefix. Lets the operator
// distinguish DO -> provider routing/peering issues from
// account-level / quota issues, which are otherwise indistinguishable
// from a network hang inside fetchAI. Skipped during tests and when
// no key for that provider is configured.
//
// Originally OpenAI-only (PR #404); generalised after the Apr 26 Grok
// investigation, where ZERO log lines made it impossible to tell
// whether the silence was a key wiring problem (no GROK_API_KEY env
// var) or a network problem. Now every enabled provider produces a
// startup signature, so missing keys are visible as missing rows.
//
// The list of provider specs lives in `provider-specs.ts` so the
// per-tenant key validator (#409) can hit the same URL/headers without
// re-deriving them.

function _runProviderBootProbes(): void {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
  const probeTimeoutMs = Number(process.env.AI_BOOT_PROBE_TIMEOUT_MS)
    || Number(process.env.AI_CHATGPT_BOOT_PROBE_TIMEOUT_MS)
    || 5000;
  for (const spec of PROVIDER_SPECS) {
    if (process.env[spec.disableEnv] === 'false') continue;
    const keyEntries = Object.entries(process.env)
      .filter(([k, v]) => spec.envPattern.test(k) && typeof v === 'string' && v.length > 0)
      .map(([k, v]) => ({ envName: k, key: v as string }));
    const logPrefix = `[${spec.logTag}.boot]`;
    if (keyEntries.length === 0) {
      // Visible "no key" signature so an operator searching for a
      // missing platform sees something rather than nothing. This is
      // the exact gap the Grok "Inactive / No Data" symptom exposed.
      logger.warn(logPrefix, {
        event: 'no_key_configured',
        platform: spec.platform,
        envPattern: spec.envPattern.source,
      });
      continue;
    }
    for (const { envName, key } of keyEntries) {
      void (async () => {
        const startedAt = Date.now();
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), probeTimeoutMs);
        try {
          const resp = await fetch(spec.buildUrl(key), {
            method: 'GET',
            headers: spec.buildHeaders(key),
            signal: ctrl.signal,
          });
          logger.warn(logPrefix, {
            event: 'probe_ok',
            platform: spec.platform,
            envName,
            keyTail: key.slice(-8),
            status: resp.status,
            latencyMs: Date.now() - startedAt,
          });
        } catch (e) {
          logger.warn(logPrefix, {
            event: 'probe_failed',
            platform: spec.platform,
            envName,
            keyTail: key.slice(-8),
            latencyMs: Date.now() - startedAt,
            aborted: ctrl.signal.aborted,
            errorClass: (e as Error).name || 'Error',
            errorMessage: (e as Error).message,
          });
        } finally {
          clearTimeout(timer);
        }
      })();
    }
  }
}
_runProviderBootProbes();

export const PLATFORM_MODELS: Record<string, Array<{ id: string; label: string; search?: boolean; default?: boolean }>> = {
  // Defaults are the cheapest model on each platform. Visibility tracking
  // only needs to know whether a brand is mentioned, where it ranks and what
  // is cited; the economy models answer that as reliably as the premium ones
  // at a fraction of the per-call cost. Admins can still pick a premium
  // model per platform in /admin-backend/models (plan tier permitting).
  ChatGPT: [
    { id: 'gpt-5.4-nano', label: 'GPT-5.4 Nano', default: true },
    { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' },
    { id: 'gpt-5.4', label: 'GPT-5.4' },
  ],
  Claude: [
    { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', default: true },
    { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' },
    { id: 'claude-fable-5', label: 'Fable 5 (premium)' },
  ],
  Gemini: [
    { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite', default: true },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  ],
  Grok: [
    { id: 'grok-3-mini', label: 'Grok 3 Mini', default: true },
    { id: 'grok-4', label: 'Grok 4' },
  ],
  Perplexity: [
    { id: 'sonar', label: 'Sonar', default: true },
    { id: 'sonar-pro', label: 'Sonar Pro' },
  ],
  // Read from Google itself via Litescrape: one "model", no tiers.
  'Google AI Overview': [{ id: 'google-ai-overview', label: 'Google AI Overview', search: true, default: true }],
  'Google AI Mode': [{ id: 'google-ai-mode', label: 'Google AI Mode', search: true, default: true }],
};

export const MODEL_PRICING: Record<string, { input: number; output: number }> = {
  'gpt-5.4-mini': { input: 0.75, output: 4.50 },
  'gpt-5.4': { input: 2.50, output: 15.00 },
  'gpt-5.4-nano': { input: 0.20, output: 1.25 },
  // Legacy ChatGPT entries kept for cost-tracker price lookups against
  // historical record_call rows. The new lineup is gpt-5.4-{mini,,nano}.
  'gpt-4o-mini-search-preview': { input: 0.15, output: 0.60 },
  'gpt-4o': { input: 2.50, output: 10.00 },
  // Anthropic list prices ($/1M tokens). Fable 5 sits in the top tier at
  // 10x Haiku 4.5 on input - which is why it is no longer the default.
  'claude-fable-5': { input: 10.00, output: 50.00 },
  'claude-sonnet-4-20250514': { input: 3.00, output: 15.00 },
  'claude-haiku-4-5-20251001': { input: 1.00, output: 5.00 },
  'gemini-2.5-flash': { input: 0.10, output: 0.40 },
  'gemini-2.5-pro': { input: 1.25, output: 10.00 },
  'gemini-2.5-flash-lite': { input: 0.075, output: 0.30 },
  'grok-3-mini': { input: 0.30, output: 0.50 },
  'grok-4': { input: 3.00, output: 15.00 },
  'sonar': { input: 1.00, output: 1.00 },
  'sonar-pro': { input: 3.00, output: 15.00 },
};

export function getDefaultModel(platform: string): string {
  const models = PLATFORM_MODELS[platform];
  if (!models) return '';
  const def = models.find(m => m.default);
  return def ? def.id : models[0].id;
}

// ── ChatGPT cost-reduction knobs ─────────────────────────
// Both of these gates are env-driven so an operator can roll them back
// without a redeploy if the cheaper path ever degrades answer quality.

const VALID_SEARCH_CONTEXT_SIZES = new Set(['low', 'medium', 'high']);

/**
 * `search_context_size` value to attach under `web_search_options` on
 * every ChatGPT web_search-enabled call. OpenAI bills the hosted
 * web_search tool at a higher rate when the field is unset (server
 * default is "medium"); for brand-mention detection "low" context is
 * sufficient - we only need to know IF a brand appears, not deep
 * detail - and is materially cheaper per billed search.
 *
 * Override: CHATGPT_SEARCH_CONTEXT_SIZE=low|medium|high. Invalid /
 * empty values fall back to "low". Read at call time so a runtime
 * env flip (e.g. via process.env in a test or an incident) takes
 * effect immediately on the next request.
 */
export function getChatGPTSearchContextSize(): 'low' | 'medium' | 'high' {
  const raw = (process.env.CHATGPT_SEARCH_CONTEXT_SIZE || '').toLowerCase().trim();
  if (VALID_SEARCH_CONTEXT_SIZES.has(raw)) return raw as 'low' | 'medium' | 'high';
  return 'low';
}

/**
 * Total attempts (including the initial one) for a ChatGPT call that
 * attaches the hosted `web_search` tool. Each completed search call is
 * billed at $0.030 by OpenAI regardless of whether the rest of the
 * response was useful, so a single transient failure that triggers the
 * generic ChatGPT retry budget (default 3 retries) can multiply the
 * search surcharge 4x for the same query. Default is 1 (no retries on
 * the search path) - the cheap NO-search path keeps its full retry
 * budget. Override via CHATGPT_SEARCH_MAX_ATTEMPTS to raise the cap
 * without a redeploy.
 */
export function getChatGPTSearchMaxAttempts(): number {
  const raw = Number(process.env.CHATGPT_SEARCH_MAX_ATTEMPTS);
  if (Number.isFinite(raw) && raw >= 1) return Math.floor(raw);
  return 1;
}

/**
 * Per-attempt fetch timeout (ms) for a ChatGPT call that attaches the
 * hosted `web_search` tool. The generic per-attempt timeout
 * (AI_CHATGPT_REQUEST_TIMEOUT_MS, default 30s) applies to every non-
 * search call; this knob lets ops tighten search calls independently.
 * A hung search request still gets billed once OpenAI's side dispatches
 * the tool call, so keeping this tight bounds the worst-case spend per
 * outage. Default 30s; override via CHATGPT_SEARCH_TIMEOUT_MS.
 */
export function getChatGPTSearchTimeoutMs(): number {
  const raw = Number(process.env.CHATGPT_SEARCH_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return 30000;
}

// Fallback chain used when the auto-downgraded no-search model errors.
// Order is intentional: try the previous default first (gpt-5.4-mini),
// then gpt-4o as a last resort. Reads of this list filter out the
// downgrade target itself so we never retry the same model.
const NONSEARCH_DOWNGRADE_FALLBACKS = ['gpt-5.4-mini', 'gpt-4o'];

/**
 * Resolve the ChatGPT model to use when the call will NOT attach the
 * hosted web_search tool. mention-detection is capped at
 * MAX_OUTPUT_TOKENS=100 and doesn't need the extra capability of the
 * default `gpt-5.4-mini` - gpt-5.4-nano answers the same prompts at
 * roughly a quarter of the per-token cost.
 *
 * Returns the downgraded model id, or `null` when the downgrade is
 * disabled. Caller is responsible for the "should this call be
 * downgraded" check (search-preview models and admin-selected models
 * are honored upstream).
 *
 * Override: CHATGPT_NONSEARCH_MODEL=<model id>. Unset → defaults to
 * 'gpt-5.4-nano'. Set to "" / "off" / "false" → disables the downgrade
 * entirely (every call uses whatever the caller passed in).
 */
export function getChatGPTNonSearchModel(): string | null {
  const env = process.env.CHATGPT_NONSEARCH_MODEL;
  if (env === undefined) return 'gpt-5.4-nano';
  const trimmed = env.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'off' || lower === 'false' || lower === 'disabled') return null;
  return trimmed;
}

/**
 * ChatGPT determinism knobs (gpt-5.x only). Setting `temperature: 0`
 * and a fixed `seed` makes identical (prompt, model) pairs return
 * byte-identical answers, which keeps the Postgres response cache
 * stable across runs and turns repeat queries into cache hits - every
 * cache hit = one ChatGPT call we don't pay for. The "list 3-6
 * businesses" task is recall-bound, not creativity-bound, so removing
 * sampling jitter does not reduce brand-mention quality.
 *
 * Both env vars are read at call time inside the payload builder so a
 * flip in the env takes effect on the next request with no redeploy.
 * Empty string disables that field independently - useful for incident
 * rollback when only one of the two needs to be unset.
 *
 * Only attached to the gpt-5.x family. Older OpenAI models silently
 * ignore `seed` and the legacy `*-search-preview` cohort can outright
 * reject these fields, so we narrow attachment to the family that
 * actually supports them.
 */
export function isGpt5xModel(model: string): boolean {
  return /^gpt-5(\.|-)/i.test(model);
}

export function getChatGPTTemperature(): number | null {
  const raw = process.env.CHATGPT_TEMPERATURE;
  if (raw === '') return null;
  if (raw === undefined) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return n;
}

export function getChatGPTSeed(): number | null {
  const raw = process.env.CHATGPT_SEED;
  if (raw === '') return null;
  if (raw === undefined) return 7;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 7;
  return Math.trunc(n);
}

/**
 * Count billable web_search tool invocations from an OpenAI Chat Completions
 * response. Accepts both shapes the API returns today:
 *   - usage.tool_calls as a `{ web_search: N }` map or a flat number
 *   - choices[0].message.tool_calls as an array of `{ type, function }`
 * Returns 0 when neither shape is present (non-search models, older
 * responses). Exported for unit tests.
 */
export function countWebSearchCalls(resp: unknown): number {
  if (!resp || typeof resp !== 'object') return 0;
  const r = resp as {
    usage?: { tool_calls?: unknown };
    choices?: Array<{ message?: { tool_calls?: unknown } }>;
  };
  const u = r.usage?.tool_calls;
  if (typeof u === 'number' && Number.isFinite(u)) {
    return Math.max(0, Math.floor(u));
  }
  if (u && typeof u === 'object') {
    const map = u as Record<string, unknown>;
    const n = Number(map.web_search ?? map['web_search_call'] ?? 0);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
  }
  const arr = r.choices?.[0]?.message?.tool_calls;
  if (Array.isArray(arr)) {
    return arr.filter(c => {
      const tc = c as { type?: string; function?: { name?: string } };
      return tc?.type === 'web_search'
        || tc?.type === 'web_search_call'
        || tc?.function?.name === 'web_search';
    }).length;
  }
  return 0;
}

export function estimateCost(model: string, tokensIn: number, tokensOut: number): number | null {
  const pricing = MODEL_PRICING[model] || Object.entries(MODEL_PRICING).find(([k]) => model.startsWith(k))?.[1];
  if (!pricing || (!tokensIn && !tokensOut)) return null;
  return ((tokensIn || 0) * pricing.input + (tokensOut || 0) * pricing.output) / 1_000_000;
}

// ── Retry-After header parsing ──────────────────────────
// Parse a single duration header value. Supports:
//   - Integer seconds ("20")
//   - HTTP-date ("Wed, 21 Oct 2026 07:28:00 GMT")
//   - OpenAI compact format ("1s", "500ms", "20m21s", "1.5s") emitted by
//     x-ratelimit-reset-requests / x-ratelimit-reset-tokens
// Returns ms, capped at 120s (anything longer goes to deferral path).
function parseDurationHeader(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Plain integer seconds
  if (/^\d+$/.test(trimmed)) {
    const secs = parseInt(trimmed, 10);
    if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 120000);
  }
  // OpenAI compact: "1s", "500ms", "20m21s", "1.5s", "1h2m3s"
  const re = /(\d+(?:\.\d+)?)\s*(ms|s|m|h)/gi;
  let m: RegExpExecArray | null;
  let total = 0;
  let matched = false;
  while ((m = re.exec(trimmed)) !== null) {
    matched = true;
    const n = parseFloat(m[1]);
    const unit = m[2].toLowerCase();
    if (unit === 'ms') total += n;
    else if (unit === 's') total += n * 1000;
    else if (unit === 'm') total += n * 60000;
    else if (unit === 'h') total += n * 3600000;
  }
  if (matched) return Math.min(total, 120000);
  // HTTP-date
  const when = Date.parse(trimmed);
  if (Number.isFinite(when)) return Math.max(0, Math.min(when - Date.now(), 120000));
  return null;
}

// Take the MAX of all present rate-limit reset signals. OpenAI sends
// `retry-after` AND `x-ratelimit-reset-requests` AND `x-ratelimit-reset-tokens`
// - the longest wait wins, otherwise we hammer the tighter bucket.
function parseRetryAfterHeader(h: Headers): number | null {
  const names = ['retry-after', 'x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens'];
  let best: number | null = null;
  for (const name of names) {
    const raw = h.get(name);
    if (!raw) continue;
    const ms = parseDurationHeader(raw);
    if (ms === null) continue;
    if (best === null || ms > best) best = ms;
  }
  return best;
}
function extractBodyRetryAfter(body: unknown): number | null {
  if (!body) return null;
  const msg = typeof body === 'string' ? body : JSON.stringify(body);
  const match = msg.match(/retry.?after[:\s]*(\d+)/i) || msg.match(/try again in (\d+)/i);
  if (match) return Math.min(parseInt(match[1], 10) * 1000, 120000);
  return null;
}

// ── Upgraded fetchAI ──────────────────────────────────
// Uses fetch (Next.js runtime), honours Retry-After, treats 429/529 as rate
// limits, retries 5xx as transient, and tags thrown errors for caller routing.
const AI_REQUEST_TIMEOUT_MS = parseInt(process.env.AI_REQUEST_TIMEOUT_MS || '', 10) || 150000;

// ChatGPT-only per-attempt timeout. Diagnostic finding (Apr 26 2026): the
// generic 150s per-attempt timeout was masking a TCP/TLS-level hang to
// api.openai.com - the call would sit on `await fetch` for the full
// 150s, retry once, then the 180s task budget would kill it before we
// ever observed a 429. Lower this to 30s so a hung connection retries
// quickly instead of burning the whole task budget on a single dead
// socket. With the existing ChatGPT retry config (maxRetries=6), a 30s
// per-attempt cap fits 5-6 reconnect attempts inside the 180s task
// budget, vs the 1-2 we were getting at 150s.
const AI_CHATGPT_REQUEST_TIMEOUT_MS = Number(process.env.AI_CHATGPT_REQUEST_TIMEOUT_MS) || 30000;

// Per-platform per-attempt timeouts. Each defaults to AI_REQUEST_TIMEOUT_MS
// so existing deployments behave the same; ops can tune individual
// providers without affecting the others. Naming mirrors the ChatGPT
// var so the operator playbook stays consistent.
const AI_CLAUDE_REQUEST_TIMEOUT_MS = Number(process.env.AI_CLAUDE_REQUEST_TIMEOUT_MS) || AI_REQUEST_TIMEOUT_MS;
const AI_PERPLEXITY_REQUEST_TIMEOUT_MS = Number(process.env.AI_PERPLEXITY_REQUEST_TIMEOUT_MS) || AI_REQUEST_TIMEOUT_MS;
const AI_GROK_REQUEST_TIMEOUT_MS = Number(process.env.AI_GROK_REQUEST_TIMEOUT_MS) || AI_REQUEST_TIMEOUT_MS;
const AI_GEMINI_REQUEST_TIMEOUT_MS = Number(process.env.AI_GEMINI_REQUEST_TIMEOUT_MS) || AI_REQUEST_TIMEOUT_MS;

// Per-call cap on the total time fetchAI will sleep across all retries.
// Without this, a 429 with a generous Retry-After (e.g. Gemini suggesting
// 12s on every retry) could chew through the entire per-task budget on
// sleeps alone, starving the rest of the fanout. 15s default mirrors the
// "two short backoffs" intent of MAX_RETRIES=2.
const MAX_RETRY_SLEEP_MS = Number(process.env.AI_MAX_RETRY_SLEEP_MS) || 90000;

// retryConfig is how the ChatGPT call site overrides retry behaviour WITHOUT
// touching any other platform's fetchAI call. When undefined, every default
// matches the pre-existing behaviour byte-for-byte, so Claude/Gemini/Grok/
// Perplexity keep their old retry semantics.
export interface FetchAiRetryConfig {
  maxRetries?: number;       // Overrides AI_MAX_RETRIES (default 2).
  maxSleepMs?: number;       // Overrides AI_MAX_RETRY_SLEEP_MS (default 15000).
  // When set, 429s are logged with this prefix + structured context, and
  // if the server asks us to wait longer than maxSleepMs on a 429 we throw
  // `{ isRateLimit, needsDeferral, deferralMs }` so the caller can park the
  // query in the in-process deferred queue rather than burn another attempt.
  logPrefix?: string;
  queryId?: string;          // Log correlation only.
  model?: string;            // Log correlation only.
}

// Return the AbortSignal's reason string if the caller set one (Node 17+
// supports `controller.abort(new Error('X timed out after Yms'))`),
// otherwise fall back to the supplied default. Lets fetchAI / acquire
// surface the actual platform + elapsed in error messages instead of
// burying everything as a generic "Aborted by caller".
function _abortReasonMessage(signal: AbortSignal | undefined, fallback: string): string {
  const reason = signal?.reason as unknown;
  if (reason instanceof Error && reason.message) return reason.message;
  if (typeof reason === 'string' && reason.length > 0) return reason;
  return fallback;
}

/**
 * Read the assistant's text out of an Anthropic Messages response.
 *
 * `content` is an ARRAY OF BLOCKS, not a single value, and only blocks of
 * type "text" carry prose. This used to be read as `content[0].text`,
 * which silently produced "" for any response whose first block is
 * something else - a `thinking` block from a reasoning model, or a
 * `tool_use` block. The call had succeeded, tokens were spent and billed,
 * and the caller was handed an empty string that surfaced to users as "AI
 * returned empty response" with nothing to debug.
 *
 * That read was written when the default model returned exactly one text
 * block. The default moved to a Claude 5 model in #719 without this being
 * revisited, and index 0 stopped being a safe assumption.
 *
 * So: concatenate every text block and ignore the rest. Multiple text
 * blocks are legal and their concatenation is the reply; non-text blocks
 * are not the reply and must not be mistaken for its absence.
 */
export function extractAnthropicText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as { type?: unknown; text?: unknown };
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
  }
  if (parts.length) return parts.join('').trim();
  // Tolerate an untyped block that still carries text, rather than
  // discarding a usable reply over a missing discriminator.
  for (const block of content) {
    const b = block as { type?: unknown; text?: unknown } | null;
    if (b && typeof b === 'object' && b.type === undefined && typeof b.text === 'string') {
      parts.push(b.text);
    }
  }
  return parts.join('').trim();
}

async function fetchAI(url: string, options: RequestInit, timeoutMs = AI_REQUEST_TIMEOUT_MS, apiKey?: string, platform?: string, retryConfig?: FetchAiRetryConfig): Promise<AiResponseData> {
  const MAX_RETRIES = retryConfig?.maxRetries ?? (Number(process.env.AI_MAX_RETRIES) || 5);
  const CALL_MAX_RETRY_SLEEP_MS = retryConfig?.maxSleepMs ?? MAX_RETRY_SLEEP_MS;
  const logPrefix = retryConfig?.logPrefix;
  const logModel = retryConfig?.model;
  const logQueryId = retryConfig?.queryId;
  // Caller may pass an AbortSignal in options. Combine it with our own
  // per-attempt timeout signal so EITHER expiring cancels the fetch and
  // any sleep we're inside.
  const callerSignal = options.signal as AbortSignal | undefined;
  let lastErr: AiError | undefined;
  let totalSleptMs = 0;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (callerSignal?.aborted) {
      throw lastErr || tagError(
        _abortReasonMessage(callerSignal, 'Aborted by caller before attempt'),
        { isTransient: false },
      );
    }
    // One AbortController covers BOTH fetch() AND the response-body
    // read (resp.json/text). Previously the timer was cleared as soon
    // as headers arrived, so a provider that sent 200 OK then stalled
    // the body would hang resp.json() indefinitely - this produced the
    // received=9 / received=6 deadlock observed in production because
    // every worker ended up stuck reading a body that never came.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onCallerAbort = () => controller.abort();
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    };
    // Network-level diagnostic logs for every platform. These fire on
    // the raw fetch lifecycle (start / headers / abort) and are
    // independent of the rate-limit retry-config logs below, which only
    // trigger on 429/529 responses. When a provider hangs at the
    // TCP/TLS layer no 429 ever arrives, so without these we get bare
    // 'platform timeout' errors with nothing to triage on.
    // Originally ChatGPT-only (PR #404); generalised to every platform
    // after the Apr 26 Grok investigation showed the same blind spot
    // applies to xAI / Anthropic / Perplexity / Gemini.
    const fetchLogPrefix = platform ? `[${platform.toLowerCase()}.fetch]` : '[fetch]';
    const fetchStartedAt = Date.now();
    const keyTail = apiKey ? apiKey.slice(-8) : null;
    if (platform) {
      logger.warn(`${fetchLogPrefix} start`, {
        event: 'start',
        platform,
        queryId: logQueryId,
        model: logModel,
        attempt,
        keyTail,
        ts: fetchStartedAt,
        timeoutMs,
      });
    }
    let resp: Response;
    try {
      resp = await fetch(url, { ...options, signal: controller.signal });
      if (platform) {
        logger.warn(`${fetchLogPrefix} headers`, {
          event: 'headers',
          platform,
          queryId: logQueryId,
          model: logModel,
          attempt,
          status: resp.status,
          latencyMs: Date.now() - fetchStartedAt,
        });
      }
    } catch (e) {
      cleanup();
      if (platform) {
        logger.warn(`${fetchLogPrefix} abort`, {
          event: 'abort',
          platform,
          queryId: logQueryId,
          model: logModel,
          attempt,
          latencyMs: Date.now() - fetchStartedAt,
          callerAborted: callerSignal?.aborted ?? false,
          timerAborted: controller.signal.aborted && !callerSignal?.aborted,
          errorClass: (e as Error).name || 'AbortError',
          errorMessage: (e as Error).message,
        });
      }
      if (callerSignal?.aborted) {
        throw tagError(
          _abortReasonMessage(callerSignal, 'Aborted by caller'),
          { isTransient: false },
        );
      }
      lastErr = tagError((e as Error).message || 'Network error', { isTransient: true });
      if (attempt < MAX_RETRIES) {
        const delay = 1500 * Math.pow(2, attempt) + Math.random() * 500;
        const cappedDelay = Math.min(delay, Math.max(0, CALL_MAX_RETRY_SLEEP_MS - totalSleptMs));
        if (cappedDelay <= 0) throw lastErr;
        totalSleptMs += cappedDelay;
        await sleep(cappedDelay, callerSignal);
        continue;
      }
      throw lastErr;
    }
    // NOTE: timer intentionally NOT cleared here. Body-read awaits
    // below still need the deadline. Cleared in every exit path.

    try {
      // Read the body once for every "can't serve you" status so a billing
      // stop (credits gone, spending cap, dead key) is told apart from a
      // short rate limit and reported in plain words instead of retried.
      const errBody = [401, 402, 403, 429].includes(resp.status)
        ? await resp.text().catch(() => '')
        : '';
      if (errBody !== '' || resp.status === 402) {
        if (isBillingFailure(resp.status, errBody)) {
          const who = platform || 'Provider';
          const billingMsg = `${who} account can't serve requests (HTTP ${resp.status}): ${providerErrorText(errBody) || 'payment required'}. Top up credits or replace the API key.`;
          if (apiKey) recordApiKeyFailure(apiKey, billingMsg);
          throw tagError(billingMsg, { isBilling: true, isTransient: false });
        }
      }

      if (resp.status === 401 || resp.status === 403) {
        const authMsg = providerErrorText(errBody) || `Auth error ${resp.status}`;
        if (apiKey) recordApiKeyFailure(apiKey, `${authMsg} (HTTP ${resp.status})`);
        throw new Error(authMsg);
      }

      if (resp.status === 429 || resp.status === 529) {
        const bodyText = resp.status === 429 ? errBody : await resp.text().catch(() => '');
        let body: unknown = bodyText;
        try { body = JSON.parse(bodyText); } catch { /* keep as text */ }
        // Take the MAX of every reset/retry signal the server emits -
        // OpenAI sends retry-after AND x-ratelimit-reset-requests AND
        // x-ratelimit-reset-tokens; the tightest one should win.
        const headerHint = parseRetryAfterHeader(resp.headers);
        const bodyHint = extractBodyRetryAfter(body);
        const hint = Math.max(headerHint || 0, bodyHint || 0);
        if (apiKey) markKeyRateLimited(apiKey, hint);
        // Feed the platform-wide rate-limit circuit breaker. When the
        // account quota is saturated every key cools at once, so pooling
        // across keys doesn't help - we need to stop banging on the
        // provider for a few minutes across all brands.
        if (platform) {
          recordPlatformRateLimit(platform);
          // Mirror to Redis breaker so sibling pods see the same
          // saturation signal. Fire-and-forget: a missed write degrades
          // to per-pod local-CB behaviour, which is what we had pre-#407.
          if (distributedLimiterEnabled()) {
            void redisRecordRateLimit(platform).catch(() => {});
          }
        }
        // Structured observability for ChatGPT (only emitted when caller
        // passes logPrefix - non-ChatGPT paths stay quiet as before).
        if (logPrefix) {
          logger.warn(logPrefix, {
            event: 'rate_limited',
            platform,
            outcome: 'rate_limited' satisfies Outcome,
            status: resp.status,
            attempt,
            maxRetries: MAX_RETRIES,
            retryAfterMs: hint || null,
            headerHintMs: headerHint,
            bodyHintMs: bodyHint,
            sleptSoFarMs: totalSleptMs,
            sleepCapMs: CALL_MAX_RETRY_SLEEP_MS,
            model: logModel,
            queryId: logQueryId,
          });
        }
        // If the server told us to wait longer than we can sleep on this
        // call, DON'T burn a retry - surface `needsDeferral` so the caller
        // can park the query in the in-process deferred retry queue and
        // let the current run finish. For ChatGPT this keeps the other
        // 68 queries flowing instead of hanging behind a 30s Retry-After.
        const remainingBudget = Math.max(0, CALL_MAX_RETRY_SLEEP_MS - totalSleptMs);
        if (hint > remainingBudget && hint > 0) {
          if (logPrefix) {
            logger.warn(logPrefix, {
              event: 'defer_for_reset',
              platform,
              outcome: 'rate_limited' satisfies Outcome,
              status: resp.status,
              deferralMs: hint,
              remainingBudgetMs: remainingBudget,
              model: logModel,
              queryId: logQueryId,
            });
          }
          throw tagError(
            `Rate limited (${resp.status}) - deferring ${Math.round(hint / 1000)}s for window reset`,
            { isRateLimit: true, needsDeferral: true, deferralMs: hint },
          );
        }
        if (attempt < MAX_RETRIES) {
          // Full-jitter exponential backoff (AWS pattern). When the server
          // gave us a hint, trust it (plus small jitter to decorrelate
          // parallel callers). When no hint, sleep a random value in
          // [0, min(capMs, base)] where base = 2^attempt * 1000ms.
          const base = Math.min(remainingBudget, 1000 * Math.pow(2, attempt + 1));
          const sleepMs = hint > 0
            ? Math.min(hint + Math.floor(Math.random() * 500), remainingBudget)
            : Math.max(500, Math.floor(Math.random() * Math.max(500, base)));
          if (sleepMs <= 0) {
            // No remaining budget but no deferral (hint was 0). Surface
            // retries-exhausted rather than a zero-length sleep loop.
            throw tagError(
              `Rate limited (${resp.status}) - sleep budget exhausted (${CALL_MAX_RETRY_SLEEP_MS}ms cap)`,
              { isRateLimit: true },
            );
          }
          totalSleptMs += sleepMs;
          cleanup();
          await sleep(sleepMs, callerSignal);
          continue;
        }
        if (logPrefix) {
          logger.warn(logPrefix, {
            event: 'final_failure',
            platform,
            outcome: 'rate_limited' satisfies Outcome,
            status: resp.status,
            attempts: attempt + 1,
            model: logModel,
            queryId: logQueryId,
          });
        }
        throw tagError(`Rate limited (${resp.status}) - retries exhausted`, { isRateLimit: true });
      }

      if (resp.status >= 500) {
        lastErr = tagError(`Server error ${resp.status}`, { isTransient: true });
        if (attempt < MAX_RETRIES) {
          const delay = 1500 * Math.pow(2, attempt) + Math.random() * 500;
          const cappedDelay = Math.min(delay, Math.max(0, CALL_MAX_RETRY_SLEEP_MS - totalSleptMs));
          if (cappedDelay <= 0) throw lastErr;
          totalSleptMs += cappedDelay;
          cleanup();
          await sleep(cappedDelay, callerSignal);
          continue;
        }
        throw lastErr;
      }

      const data = await resp.json();
      if (!resp.ok) throw new Error((typeof data.error === 'string' ? data.error : data.error?.message) || `API error ${resp.status}`);
      return data;
    } catch (e) {
      // If the per-attempt timer fired while we were reading the body,
      // surface that specifically so callers don't see a bare AbortError.
      if (!callerSignal?.aborted && controller.signal.aborted) {
        throw tagError(
          `fetchAI timeout after ${timeoutMs}ms during response read`,
          { isTransient: true },
        );
      }
      throw e;
    } finally {
      cleanup();
    }
  }
  throw lastErr || new Error('fetchAI: retries exhausted');
}

// The in-memory "deferred retry queue" that used to live here was removed
// in the September 2026 cost pass. It re-issued up to four billed provider
// calls per transient failure from a background timer, bypassed the
// response cache on both read and write, and discarded every result. Pure
// spend with no product effect, amplified precisely during provider
// incidents (a 429/529 storm enqueued four more attempts per failure).
// withCacheAndRetry + withDeepRetry already cover the bounded, cached
// retry a run actually needs.

// ── queryAI ────────────────────────────────────────
interface QueryResult {
  text: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  citations: string[];
  /**
   * The sub-queries the engine issued to a search index while answering
   * ("query fan-out"). Only populated by providers that report it -
   * today that is grounded Gemini via `groundingMetadata.webSearchQueries`.
   * Absent, rather than empty, when the provider does not expose it, so
   * "this engine does not tell us" stays distinguishable from "this engine
   * searched for nothing".
   */
  fanout?: string[];
  /**
   * True when the provider actually performed grounded retrieval for this
   * answer. Drives the per-call grounding fee in the cost ledger, so it
   * must reflect what happened rather than what was requested - a model
   * offered a search tool may decline to use it, and billing that would
   * over-report spend and trip cost caps early.
   */
  grounded?: boolean;
  cached?: boolean;
  /**
   * True when the provider stopped because the output budget ran out, not
   * because the reply was finished. Callers that parse the reply (JSON
   * modes) use this to retry with a larger budget instead of blaming the
   * model's formatting. Absent when the provider didn't say.
   */
  truncated?: boolean;
}
export interface QueryOptions {
  systemPrompt?: string;
  maxTokens?: number;
  jsonMode?: boolean;
  silent?: boolean;
  deepRetryBudgetMs?: number;
  // Caller-supplied AbortSignal. When it fires, the underlying fetch
  // is aborted AND any in-flight retry sleeps inside fetchAI throw
  // immediately, so a per-task deadline genuinely bounds the call.
  signal?: AbortSignal;
  // Correlation ID threaded through to ChatGPT rate-limit logs so a
  // specific 429 can be traced to a specific run+query in DO runtime
  // logs (grep `[chatgpt.ratelimit]`).
  queryId?: string;
  // Tenant identifier (typically the brand owner's user_id). Used as
  // (a) a metric label so per-(tenant, platform, outcome) counters
  // and latency histograms can be aggregated, (b) the fairness
  // scheduler partition key so a noisy tenant can't starve siblings,
  // and (c) the cost-cap / tenant_cost_events ledger key. When set,
  // queryAI runs the pre-flight cap check before dispatching to the
  // provider and writes a ledger row on success. Optional - falls
  // through to 'unknown' on the metrics side when absent and disables
  // cost tracking + fairness partitioning.
  tenantId?: string;
  // Optional brand/run/request identifiers, propagated into structured
  // logs (NOT into the metrics label set, which would explode
  // cardinality) for log correlation. runId is additionally used as
  // the foreign key on tenant_cost_events ledger rows.
  brandId?: string;
  runId?: string;
  requestId?: string;
  // ChatGPT only: signals that `model` reflects an explicit
  // admin/user pick (vs. the platform default cascading in). Honored
  // by the no-search auto-downgrade - see `getChatGPTNonSearchModel`
  // and the ChatGPT branch of queryAI. Setting this to `true`
  // suppresses the downgrade so an admin's selection (including the
  // default model picked deliberately) is preserved verbatim.
  adminSelectedModel?: boolean;
  // Gemini only. `false` withholds the google_search grounding tool for
  // this call regardless of the global default - the run paths pass
  // `geminiGroundingAllowedForPlan(ownerPlan)` so Free/Trial/Starter
  // brands never incur Google's per-request grounding fee. Undefined
  // keeps the global behaviour (grounded unless GEMINI_GROUNDING_DISABLED).
  geminiGrounding?: boolean;
  // ChatGPT only: caller asserts this call is background / scheduled
  // (daily-cron tracking tick) and can tolerate up to
  // CHATGPT_BATCH_MAX_WAIT_MS of asynchronous completion. When both
  // this flag AND CHATGPT_BATCH_ENABLED are true AND the call is on
  // the no-search path, the request is routed through OpenAI's Batch
  // API (50% discount). Any batch failure / timeout falls back to the
  // synchronous nano path so no tracking tick is silently dropped.
  // User-facing routes (public tools, /api/free-check, etc.) leave
  // this unset and always run on the synchronous path.
  batchEligible?: boolean;
}

// Gemini fallback chain - pro → flash → flash-lite. Each tier runs on a
// separate Google capacity pool, so dropping tier often clears "high demand".
const GEMINI_FALLBACK_CHAIN: Record<string, string[]> = {
  'gemini-2.5-pro':        ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'],
  'gemini-2.5-flash':      ['gemini-2.5-flash', 'gemini-2.5-flash-lite'],
  'gemini-2.5-flash-lite': ['gemini-2.5-flash-lite'],
};

interface GeminiPayload {
  systemInstruction: { parts: Array<{ text: string }> };
  contents: Array<{ parts: Array<{ text: string }> }>;
  generationConfig: { maxOutputTokens: number; responseMimeType?: string };
  tools?: Array<{ google_search: Record<string, never> }>;
}

/**
 * Pull the queries Gemini actually issued to Google Search, plus the URLs
 * it retrieved, out of a grounded response.
 *
 * `webSearchQueries` is the genuine article: not an inference about what a
 * fan-out might look like, but the sub-queries Google's own model chose to
 * expand the prompt into. That makes it the highest-quality fan-out signal
 * available from any provider we call, and it costs nothing extra once
 * grounding is on.
 */
export function extractGeminiGrounding(
  cand: unknown,
): { citations: string[]; fanout: string[]; grounded: boolean } {
  const meta = (cand as { groundingMetadata?: {
    webSearchQueries?: unknown;
    groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
  } })?.groundingMetadata;
  // No groundingMetadata at all means the model answered without
  // searching, so Google has nothing to charge a grounding fee for.
  if (!meta) return { citations: [], fanout: [], grounded: false };

  const fanout = Array.isArray(meta.webSearchQueries)
    ? [...new Set(
        meta.webSearchQueries
          .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
          .map(q => q.trim()),
      )].slice(0, 20)
    : [];

  // groundingChunks carry Google's redirect URLs (vertexaisearch...) rather
  // than the publisher URL, but web.title holds the publisher domain. Unwrap
  // to https://<title>/ when possible so the real site is what gets counted.
  const citations = Array.isArray(meta.groundingChunks)
    ? [...new Set(
        meta.groundingChunks
          .map(c => {
            const uri = c?.web?.uri;
            if (typeof uri !== 'string' || !uri) return undefined;
            const title = typeof c?.web?.title === 'string' ? c.web.title.trim().toLowerCase() : '';
            if (isRedirectCitationHost(uri) && looksLikeDomain(title)) return `https://${title}/`;
            return uri;
          })
          .filter((u): u is string => typeof u === 'string' && !!u),
      )].slice(0, 10)
    : [];

  return { citations, fanout, grounded: true };
}

/**
 * User-facing error for a Google AI engine whose provider failed. Keeps the
 * original flags (budgetExhausted etc.) for routing but hides vendor
 * names and raw HTTP codes like "Litescrape ai-overview: HTTP 402".
 */
function googleAiUnavailable(e: unknown): Error {
  const src = (e || {}) as AiError;
  const err = new Error('Google AI is temporarily unavailable for this question. It will be retried on the next scan.') as AiError;
  err.budgetExhausted = !!src.budgetExhausted;
  err.isRateLimit = !!src.isRateLimit;
  return err;
}

/**
 * Where the DataForSEO fallback searches from. A brand with no city is
 * searched US-wide (null). A brand with a city must be matched to a real
 * location; if it cannot be, this throws and the answer becomes an error,
 * because a US-wide answer for a local business would be stored as "brand
 * not mentioned" and drag share of voice to a false 0%.
 */
async function fallbackLocation(brandCity: string | null | undefined): Promise<DfsLocation | null> {
  const city = (brandCity || '').trim();
  if (!city) return null;
  const { resolveLocation } = await import('./rank-tracking/locations');
  const hit = await resolveLocation({ name: city });
  if (!hit) throw new Error(`No search location matches "${city}"`);
  return { code: hit.code, name: hit.name };
}

/** Model label recorded for Gemini answers read from gemini.google.com via Litescrape. */
export const GEMINI_LITESCRAPE_MODEL = 'gemini-web-litescrape';

/**
 * Gemini visibility answer from consumer Gemini via Litescrape, or null
 * when the caller should use the Gemini API instead: Litescrape not
 * configured, GEMINI_VIA_LITESCRAPE=false, a JSON-mode or custom-prompt
 * caller, or any Litescrape error / timeout / empty reply.
 */
export async function geminiViaLitescrape(query: string, sysPrompt: string, options?: QueryOptions): Promise<QueryResult | null> {
  if (process.env.GEMINI_VIA_LITESCRAPE === 'false' || !litescrapeConfigured()) return null;
  if (options?.jsonMode || (options?.systemPrompt !== undefined && options.systemPrompt !== SYSTEM_PROMPT)) return null;
  try {
    const a = await geminiChat(`${sysPrompt}\n\n${query}`, options?.signal);
    if (a.empty) return null;
    return { text: a.text, model: GEMINI_LITESCRAPE_MODEL, tokensIn: 0, tokensOut: 0, citations: a.citations };
  } catch (e) {
    if (options?.signal?.aborted) throw e;
    logger.warn('[gemini.litescrape_fallback]', { errorMessage: ((e as Error).message || '').slice(0, 240) });
    return null;
  }
}

async function callGemini(model: string, query: string, apiKey: string, sysPrompt: string, maxTok: number, options?: QueryOptions): Promise<QueryResult> {
  const attemptModels = GEMINI_FALLBACK_CHAIN[model] || [model];
  const signal = options?.signal;
  let lastErr: AiError | undefined;
  for (let m = 0; m < attemptModels.length; m++) {
    if (signal?.aborted) {
      throw lastErr || tagError('Gemini: aborted before fallback', { isTransient: false });
    }
    const geminiModel = attemptModels[m];
    const url = `${API_ENDPOINTS.gemini.base}${geminiModel}:generateContent`;
    const payload: GeminiPayload = {
      systemInstruction: { parts: [{ text: sysPrompt }] },
      contents: [{ parts: [{ text: query }] }],
      generationConfig: { maxOutputTokens: maxTok },
    };
    if (options?.jsonMode) payload.generationConfig.responseMimeType = 'application/json';
    if (geminiGroundingEnabled(options?.jsonMode) && options?.geminiGrounding !== false) {
      payload.tools = [{ google_search: {} }];
    }
    try {
      const d = await fetchAI(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(payload),
        signal,
      }, AI_GEMINI_REQUEST_TIMEOUT_MS, apiKey, 'Gemini');
      if (d.promptFeedback?.blockReason) throw new Error(`Gemini blocked: ${d.promptFeedback.blockReason}`);
      const cand = d.candidates?.[0];
      if (!cand) throw tagError('Gemini returned no candidates', { isTransient: true });
      const finish = cand.finishReason;
      if (finish && finish !== 'STOP' && finish !== 'MAX_TOKENS') throw new Error(`Gemini blocked (${finish})`);
      const parts = cand.content?.parts || [];
      const text = parts.map((p: { text?: string }) => p.text || '').join('\n').trim();
      if (!text) throw tagError('Gemini empty response', { isTransient: true });
      const grounding = extractGeminiGrounding(cand);
      return {
        text, model: geminiModel,
        tokensIn: d.usageMetadata?.promptTokenCount || 0,
        tokensOut: d.usageMetadata?.candidatesTokenCount || 0,
        truncated: finish === 'MAX_TOKENS',
        citations: grounding.citations,
        fanout: grounding.fanout,
        grounded: grounding.grounded,
      };
    } catch (e) {
      lastErr = e as AiError;
      const transient = isTransientError(e);
      if (transient && m < attemptModels.length - 1) {
        logger.warn('[gemini.fallback]', {
          platform: 'Gemini',
          fromModel: geminiModel,
          toModel: attemptModels[m + 1],
          errorClass: (lastErr as Error).name || 'AiError',
          errorMessage: ((lastErr as Error).message || '').slice(0, 240),
        });
        continue;
      }
      throw e;
    }
  }
  throw lastErr || tagError('Gemini: all fallbacks exhausted', { isTransient: true });
}

// ── ChatGPT smart model routing (ON by default) ──
// OpenAI's Search-Preview models (`*-search-preview`, `*-search-api`) run
// on a far tighter quota pool than standard gpt-4o/gpt-4o-mini. Not every
// brand-tracking query actually needs web search - definitional queries
// ("what is X", "explain Y") can be answered from the model's training
// data. By default we route non-search-intent queries to `gpt-4o`
// (no-search) to spare the preview quota for queries that genuinely
// need fresh web data. Set CHATGPT_SMART_MODEL_ROUTING=false to disable.
//
// Conservative heuristic: only drop to non-search when (a) the
// admin-selected model is a search-preview model, (b) the query has a
// clear definitional/explanatory intent, AND (c) it has NO freshness/
// location/comparison qualifiers. Mis-routing a query costs us answer
// quality; under-routing costs us quota - so we err on the side of
// keeping search when in doubt.
// Two-style match:
//   (a) anchored definitional prefixes - "what is X", "how does Y", etc.
//   (b) unanchored static-comparison nouns - "alternatives to Stripe",
//       "Stripe competitors", "similar to Slack". These describe
//       relatively static landscape questions that a daily cron can
//       answer from training data without burning web_search quota.
// Note: `vs|versus` also appears in FRESHNESS_OR_LOCAL_RE; the freshness
// gate takes precedence (see isNonSearchIntentQuery), so adding it here
// is functionally a no-op for now but documents intent should we later
// decide to drop it from the freshness regex.
const NON_SEARCH_INTENT_RE = /(?:^\s*(?:what\s+is|what\s+are|how\s+does|how\s+do|how\s+to|explain|define|describe|tell\s+me\s+about)\b)|(?:\b(?:similar|competitors?|alternatives?|versus|vs)\b)/i;
// Narrowed for the web_search cost-reduction effort (see May-11 incident).
// Removed: `best`, `top`, bare year `20\d{2}` - these are common in
// brand-tracking queries ("best CRM 2026", "top plumbers") and don't
// genuinely need live web data on a daily cron; training-data answers
// are fine. Added `this week` alongside `this year` for actual
// short-horizon freshness signals. Kept: recommend/review/pricing/
// compare/vs/versus/in {city}/near me/latest/today/this (week|year) -
// these still indicate the caller wants fresh or location-aware data.
// Narrowed to only genuinely time-sensitive or price-sensitive intent.
// For brand-tracking the training-data answer is fine for everything else,
// so we keep web_search OFF by default to avoid the $0.030/call surcharge.
const FRESHNESS_OR_LOCAL_RE = /\b(news|latest|today|this\s+week|2026|price|pricing|cost)\b/i;

// Pure regex-test exposed for unit tests so the FRESHNESS_OR_LOCAL_RE
// surface can be pinned without going through the full
// shouldAttachChatGPTWebSearch cascade (which also depends on
// NON_SEARCH_INTENT_RE).
export function isFreshnessOrLocalQuery(query: string): boolean {
  const q = (query || '').trim();
  if (!q) return false;
  return FRESHNESS_OR_LOCAL_RE.test(q);
}

// Shared heuristic: a query is "non-search-intent" when it reads as
// definitional/explanatory AND lacks any freshness/local/comparison
// qualifier that would benefit from live web data. Used by both the
// model-routing fallback and the per-query web_search_options gate.
function isNonSearchIntentQuery(query: string): boolean {
  const q = (query || '').trim();
  if (!q) return false;
  if (!NON_SEARCH_INTENT_RE.test(q)) return false;
  if (FRESHNESS_OR_LOCAL_RE.test(q)) return false;
  return true;
}

export function resolveChatGPTModel(query: string, adminModel: string): string {
  if (process.env.CHATGPT_SMART_MODEL_ROUTING === 'false') return adminModel;
  // Only route AWAY from search-preview models. If admin already picked a
  // non-search model, leave it alone.
  if (!adminModel.includes('search')) return adminModel;
  if (!isNonSearchIntentQuery(query)) return adminModel;
  // Safe to route to standard model.
  const fallback = 'gpt-4o';
  logger.warn('[chatgpt.ratelimit]', {
    event: 'smart_route',
    platform: 'ChatGPT',
    fromModel: adminModel,
    toModel: fallback,
    query: (query || '').trim().slice(0, 120),
  });
  return fallback;
}

// Per-query gate for ChatGPT's `web_search_options`. Two layers:
//
//   1. CHATGPT_WEB_SEARCH_GATING=false → hard kill switch, attach on every
//      search-model call (used to recover from a classifier outage).
//   2. WEB_SEARCH_DEFAULT_OFF=true → strict freshness classifier path
//      (decideRequiresFreshness). web_search is OFF unless the query
//      carries an unambiguous freshness signal.
//   3. Otherwise → legacy permissive FRESHNESS_OR_LOCAL_RE behavior.
//      Kept verbatim so flipping WEB_SEARCH_DEFAULT_OFF=false at runtime
//      restores the pre-classifier behavior with zero code change.
export function shouldAttachChatGPTWebSearch(query: string): boolean {
  if (process.env.CHATGPT_WEB_SEARCH_GATING === 'false') return true;
  const q = (query || '').trim();
  if (process.env.WEB_SEARCH_DEFAULT_OFF === 'true') {
    return decideRequiresFreshness(q).requires_freshness;
  }
  return FRESHNESS_OR_LOCAL_RE.test(q);
}

export async function queryAI(
  platform: string,
  query: string,
  apiKey: string,
  model?: string,
  brand?: BrandContext,
  options?: QueryOptions,
): Promise<QueryResult> {
  // Fast-fail when the platform-wide rate-limit breaker is open so every
  // remaining task in the cron tick short-circuits instead of queueing
  // behind the platform semaphore and burning the per-task budget on
  // sleeps. Tagged isRateLimit so the run route's processError routes it
  // through the normal "skip after N failures" path.
  if (platformBreakerOpen(platform)) {
    const remaining = Math.round(platformBreakerRemainingMs(platform) / 1000);
    throw tagError(
      `${platform}: platform rate-limit circuit open (cooling ${remaining}s)`,
      { isRateLimit: true, budgetExhausted: true },
    );
  }
  // Per-tenant cost cap (issue #411). The caller has already acquired
  // the fairness slot in `acquirePlatformSlot`; running the cap check
  // here - BEFORE the distributed Redis breaker query and the actual
  // provider fetch - means a capped tenant throws CostCapExceededError
  // immediately and the caller's finally{} releases the fairness slot
  // straight away, so capped traffic can't park slots that healthy
  // tenants need. CostCapExceededError carries paymentRequired=true;
  // route handlers (and the run worker) translate that into HTTP 402.
  if (options?.tenantId) {
    await enforceCostCap(options.tenantId);
  }
  // Global per-platform daily USD cap (see cost-tracker.ts). Runs for
  // every caller, tenant-attributed or not, so public tools, the Fix
  // Engine and prompt discovery cannot drain a provider account either.
  await enforcePlatformDailyCap(platform);
  // Distributed breaker check: a sibling pod that absorbed the 8th 429
  // already opened the breaker in Redis. Honour it here so this pod
  // short-circuits the same way without first having to hit its own
  // local 429 quota. Best-effort: a Redis hiccup falls through to the
  // local check above (which has already passed).
  if (distributedLimiterEnabled()) {
    try {
      if (await redisIsRateLimited(platform)) {
        throw tagError(
          `${platform}: platform rate-limit circuit open (distributed)`,
          { isRateLimit: true, budgetExhausted: true },
        );
      }
    } catch (err) {
      const e = err as AiError;
      if (e.isRateLimit) throw err;
      if (process.env.AI_REDIS_REQUIRED === 'true') throw err;
      // else fall through
    }
  }
  const useModel = model || getDefaultModel(platform);
  const sysPrompt = options?.systemPrompt ?? SYSTEM_PROMPT;
  const maxTok = options?.maxTokens ?? MAX_OUTPUT_TOKENS;
  const brandCity = brand?.city || '';
  const coalesceKey = `${platform}::${useModel}::${query.trim().toLowerCase()}::${brandCity}`;

  return coalesce(coalesceKey, async () => {
    const startMs = Date.now();
    // NOTE: queryAI does NOT acquire a platform slot. Slot lifetime is
    // owned by the caller (run/route.ts singleAttempt + run-worker.ts
    // runWorker), which acquires BEFORE entering queryAI and releases
    // in finally. A duplicate acquire here was the root cause of the
    // Apr 26 ChatGPT 100% timeout incident at maxConcurrent=1
    // (see PR #405). Keeping slot acquisition single-sited and
    // caller-owned makes the deadlock class structurally impossible.
    // Plumb the caller-supplied signal into every provider fetch so a
    // per-task AbortController in the runner actually cancels the
    // in-flight request (and any retry sleeps inside fetchAI).
    const signal = options?.signal;
    try {
      const viaChatGptApp = platform === 'ChatGPT' && useModel === CHATGPT_APP_MODEL;
      // The per-key wait protects the OpenAI key, which this path never uses.
      if (!viaChatGptApp) await rateLimitWait(platform, apiKey);
      let result: QueryResult;
      // Per-call extras parsed alongside `result`. Only ChatGPT populates
      // these today (web_search tool calls are an OpenAI-specific concept);
      // other platforms leave them at 0/null and recordCall falls back to
      // estimateCostUsd. Set here so the success-path `recordCall` below
      // can read them without a platform-specific branch.
      let webSearchCalls = 0;
      // Explicit USD cost for providers that bill a per-call retrieval fee
      // on top of tokens (ChatGPT web_search, Gemini grounding). Left null
      // for the rest, where recordCall's estimateCostUsd fallback is
      // accurate because tokens are the whole bill.
      let retrievalCostUsd: number | null = null;

      if (viaChatGptApp) {
        const a = await askChatGptApp(query, brandCity || null, signal);
        result = { text: a.text, model: CHATGPT_APP_MODEL, tokensIn: 0, tokensOut: 0, citations: a.citations, fanout: a.fanout };
        retrievalCostUsd = a.costUsd ?? null;
      } else if (platform === 'ChatGPT') {
        const isSearch = useModel.includes('search');
        const attachWebSearch = isSearch && shouldAttachChatGPTWebSearch(query);
        // Telemetry parity with the pre-downgrade code path: when the
        // call uses a search-preview model but the freshness gate
        // denied web_search, emit the classifier reason so the
        // dashboard can break down denials.
        if (isSearch && !attachWebSearch) {
          const strictMode = process.env.WEB_SEARCH_DEFAULT_OFF === 'true';
          const reason = strictMode
            ? decideRequiresFreshness(query).reason
            : 'legacy_regex_gate';
          logger.warn('[chatgpt.ratelimit]', {
            event: 'web_search_gated',
            platform: 'ChatGPT',
            model: useModel,
            mode: strictMode ? 'strict' : 'legacy',
            reason,
            query: query.trim().slice(0, 120),
          });
        }
        // Auto-downgrade for no-search default calls. Conditions:
        //   - Caller did not explicitly select a model
        //     (options.adminSelectedModel !== true).
        //   - useModel is the platform default (gpt-5.4-nano today).
        //     Any non-default selection (gpt-5.4 full, gpt-5.4-mini,
        //     gpt-4o, *-search-preview, …) is honored verbatim.
        //   - web_search is NOT going to be attached. Search-preview
        //     model selection is owned by `resolveChatGPTModel` /
        //     `applyChatGPTCohortOverride` upstream and is never
        //     touched here.
        //   - CHATGPT_NONSEARCH_MODEL is enabled (default
        //     'gpt-5.4-nano'; unset/'off' disables).
        const nonSearchDowngrade = getChatGPTNonSearchModel();
        const isDefaultNonSearch =
          !isSearch
          && !options?.adminSelectedModel
          && useModel === getDefaultModel('ChatGPT')
          && nonSearchDowngrade !== null;
        // The platform default is now the cheapest model, so the
        // "downgrade" is usually a no-op - but the transient-error fallback
        // chain (nano → mini → gpt-4o) must still apply to default calls,
        // otherwise a nano-side 5xx fails the query outright.
        const chainHead = isDefaultNonSearch ? nonSearchDowngrade! : useModel;
        const modelChain = isDefaultNonSearch
          ? [chainHead, ...NONSEARCH_DOWNGRADE_FALLBACKS.filter(m => m !== chainHead)]
          : [useModel];
        // OpenAI deprecated `max_tokens` in favour of `max_completion_tokens`
        // for the gpt-5 family (and o1/o3 reasoning models) - passing the old
        // name is silently ignored, so output runs to the full model budget
        // and gets billed in full. `max_completion_tokens` is also accepted
        // by gpt-4o/gpt-4o-mini and the *-search-preview models, so we use
        // it uniformly for every ChatGPT call.
        interface OpenAiPayload {
          model: string;
          max_completion_tokens: number;
          messages: Array<{ role: string; content: string }>;
          temperature?: number;
          seed?: number;
          web_search_options?: {
            search_context_size?: 'low' | 'medium' | 'high';
            user_location?: {
              type: 'approximate';
              approximate: { city: string; country: string };
            };
          };
        }
        const buildPayload = (m: string): OpenAiPayload => {
          const p: OpenAiPayload = {
            model: m, max_completion_tokens: maxTok,
            messages: isSearch ? [{ role: 'user', content: query }] : [{ role: 'system', content: sysPrompt }, { role: 'user', content: query }],
          };
          // Determinism for the gpt-5.x family only - see
          // getChatGPTTemperature / getChatGPTSeed. Gate on `m` (not
          // useModel) so the downgrade fallback chain re-evaluates per
          // attempt - a fallback to gpt-4o must NOT carry these fields.
          // Each env knob is independent so ops can disable one without
          // the other by setting it to "".
          if (isGpt5xModel(m)) {
            const temp = getChatGPTTemperature();
            if (temp !== null) p.temperature = temp;
            const seed = getChatGPTSeed();
            if (seed !== null) p.seed = seed;
          }
          if (attachWebSearch) {
            // `search_context_size: 'low'` by default - OpenAI bills the
            // hosted web_search tool at its "medium" rate when the field
            // is omitted. Override via CHATGPT_SEARCH_CONTEXT_SIZE.
            p.web_search_options = { search_context_size: getChatGPTSearchContextSize() };
            if (brand?.city) p.web_search_options.user_location = { type: 'approximate', approximate: { city: brand.city, country: 'US' } };
          }
          return p;
        };
        // ChatGPT-specific retry config. Search-Preview model pool is
        // tight, so we allow more attempts (default 6 vs. 2) and a larger
        // per-call sleep budget (default 60s vs. 15s) to honour OpenAI's
        // Retry-After hints. `logPrefix: '[chatgpt.ratelimit]'` emits
        // structured logs on every 429 so DO runtime logs can confirm
        // the fix without a deploy.
        let d: AiResponseData | null = null;
        let chosenModel = modelChain[0];
        let chainErr: AiError | undefined;
        // Search-vs-no-search per-attempt knobs. The web_search tool is
        // billed per completed invocation, so a retry on the SEARCH path
        // re-attaches web_search and re-bills the surcharge on every
        // attempt that completes. Cap to a single attempt by default and
        // tighten the per-attempt timeout to bound worst-case spend on
        // hung requests. NO-search calls keep the existing retry budget
        // and the standard ChatGPT timeout, so transient 5xx/network
        // hiccups still recover for free.
        const searchPath = attachWebSearch;
        const chatgptTimeoutMs = searchPath
          ? getChatGPTSearchTimeoutMs()
          : AI_CHATGPT_REQUEST_TIMEOUT_MS;
        const chatgptMaxRetries = searchPath
          ? Math.max(0, getChatGPTSearchMaxAttempts() - 1)
          : (Number(process.env.AI_CHATGPT_MAX_RETRIES) || 3);
        // Per-attempt dispatch helper. Tries the OpenAI Batch API
        // (CHATGPT_BATCH_ENABLED, no-search, caller marked
        // batchEligible) for the 50% discount; on any batch error
        // falls back to the synchronous Chat Completions path so the
        // tracking tick still lands and mention recall is preserved.
        // The web_search path is never routed here - `searchPath` is
        // checked inline. Response parsing is identical because the
        // batch row's `response.body` IS a Chat Completions response.
        const batchPathEnabled =
          !searchPath
          && options?.batchEligible === true
          && isChatGPTBatchEnabled();
        const dispatchChatGPT = async (m: string): Promise<AiResponseData> => {
          if (batchPathEnabled) {
            try {
              const customId = options?.queryId
                ? `q-${options.queryId}`
                : `cgpt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
              // Bound the batch's own wall-clock wait to the synchronous
              // timeout budget. The OpenAI Batch API realistically takes
              // minutes-to-hours, but the task `signal` aborts at ~180s; if
              // the batch polled until that abort it would consume the whole
              // budget and then the sync fallback below would run with an
              // already-aborted signal and fail instantly (guaranteed task
              // failure + wasted spend). Capping the wait lets the batch fail
              // FAST so the sync fallback still has budget to land the tick.
              const batchMaxWaitMs = Math.min(getChatGPTBatchMaxWaitMs(), chatgptTimeoutMs);
              const results = await submitChatGPTBatch(
                [{ customId, body: buildPayload(m) as unknown as Record<string, unknown> }],
                apiKey,
                { signal, maxWaitMs: batchMaxWaitMs },
              );
              const r = results[0];
              if (!r) {
                throw new ChatGPTBatchError('batch returned no rows', { stage: 'item' });
              }
              if (r.error || !r.response) {
                throw new ChatGPTBatchError(
                  r.error?.message || 'batch row missing response',
                  { stage: 'item' },
                );
              }
              return r.response;
            } catch (e) {
              logger.warn('[chatgpt.batch_fallback]', {
                event: 'fallback_to_sync',
                platform: 'ChatGPT',
                model: m,
                queryId: options?.queryId,
                errorClass: (e as Error).name || 'Error',
                errorMessage: ((e as Error).message || '').slice(0, 240),
              });
              // Fall through to sync below - but only if the task signal is
              // still usable. If the batch exhausted the budget and the
              // signal already aborted, a sync fetch would throw instantly;
              // surface the abort as a transient error instead of pretending
              // to retry.
              if (signal?.aborted) {
                throw tagError('ChatGPT: batch path exhausted the request budget', { isTransient: true });
              }
            }
          }
          return await fetchAI(API_ENDPOINTS.openai.chat, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify(buildPayload(m)),
            signal,
          }, chatgptTimeoutMs, apiKey, 'ChatGPT', {
            maxRetries: chatgptMaxRetries,
            maxSleepMs: Number(process.env.AI_CHATGPT_MAX_RETRY_SLEEP_MS) || 30000,
            logPrefix: '[chatgpt.ratelimit]',
            queryId: options?.queryId,
            model: m,
          });
        };
        for (let mi = 0; mi < modelChain.length; mi++) {
          chosenModel = modelChain[mi];
          try {
            d = await dispatchChatGPT(chosenModel);
            break;
          } catch (e) {
            chainErr = e as AiError;
            // Only walk the fallback chain when (a) the downgrade was
            // actually applied (modelChain.length > 1) and (b) the
            // failure is transient. Auth / cost-cap / bad-request
            // errors should NOT trigger a quiet model swap.
            if (isDefaultNonSearch && mi < modelChain.length - 1 && isTransientError(e)) {
              logger.warn('[chatgpt.nonsearch_fallback]', {
                event: 'fallback',
                platform: 'ChatGPT',
                fromModel: chosenModel,
                toModel: modelChain[mi + 1],
                errorClass: chainErr.name || 'AiError',
                errorMessage: (chainErr.message || '').slice(0, 240),
              });
              continue;
            }
            throw e;
          }
        }
        if (!d) throw chainErr || tagError('ChatGPT: model chain exhausted', { isTransient: true });
        const citations = (d.choices?.[0]?.message?.annotations || [])
          .filter((a: { type: string; url?: string }) => a.type === 'url_citation' && a.url)
          .map((a: { url: string }) => a.url);
        result = {
          text: d.choices?.[0]?.message?.content || '',
          model: d.model || chosenModel,
          tokensIn: d.usage?.prompt_tokens || 0,
          tokensOut: d.usage?.completion_tokens || 0,
          truncated: d.choices?.[0]?.finish_reason === 'length',
          citations: [...new Set(citations)].slice(0, 10) as string[],
        };
        // Count billable web_search tool invocations. OpenAI exposes them
        // in two shapes depending on the surface:
        //   1. d.usage.tool_calls (current Search-Preview chat-completion
        //      shape: object keyed by tool name -> count, OR a number).
        //   2. d.choices[0].message.tool_calls (generic Chat Completions
        //      shape: array of { type, function?: { name } }).
        // We accept whichever the SDK gave us and never double count.
        webSearchCalls = countWebSearchCalls(d);
        const tIn = d.usage?.prompt_tokens || 0;
        const tOut = d.usage?.completion_tokens || 0;
        const tokenCost = estimateCostUsd(result.model, tIn, tOut);
        // Count the $0.030/call web_search surcharge for ANY ChatGPT
        // search-preview model when web_search was actually invoked.
        // Previously this only fired for `gpt-4o-mini-search-preview`,
        // so the in-app daily_cost_tracker under-reported spend whenever
        // an admin pointed ChatGPT at a different search-preview model.
        let searchSurcharge = 0;
        if (webSearchCalls > 0 && chosenModel.includes('search')) {
          const perCallUsd = chosenModel === 'gpt-4o-mini-search-preview'
            ? CHATGPT_WEB_SEARCH_CALL_USD
            : 0.030;
          searchSurcharge = webSearchCalls * perCallUsd;
        }
        retrievalCostUsd = tokenCost + searchSurcharge;
      } else if (platform === 'Claude') {
        const d = await fetchAI(API_ENDPOINTS.claude.messages, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: useModel, max_tokens: maxTok, system: buildAnthropicSystem(sysPrompt), messages: [{ role: 'user', content: query }] }),
          signal,
        }, AI_CLAUDE_REQUEST_TIMEOUT_MS, apiKey, 'Claude');
        const claudeText = extractAnthropicText(d.content);
        const claudeUsage = (d.usage || {}) as {
          input_tokens?: number; output_tokens?: number;
          cache_creation_input_tokens?: number; cache_read_input_tokens?: number;
        };
        // Anthropic's input_tokens EXCLUDES the cached prefix; fold the
        // cache write/read counts back in so the ledger's token totals
        // reflect what was actually sent, and price the call with the
        // cache multipliers so cost_usd_total matches the invoice.
        const claudeTokensIn = (claudeUsage.input_tokens || 0)
          + (claudeUsage.cache_creation_input_tokens || 0)
          + (claudeUsage.cache_read_input_tokens || 0);
        retrievalCostUsd = estimateAnthropicCostUsd(d.model || useModel, claudeUsage);
        if (!claudeText) {
          // A 200 with no readable text. fetchAI throws on every non-2xx,
          // so reaching here means the call succeeded and we still have
          // nothing - which used to surface to users as a bare "AI
          // returned empty response" with no way to tell why. Record the
          // shape so the next occurrence is diagnosable rather than a
          // guess: stop_reason distinguishes "ran out of output budget"
          // from "refused", and the block types say whether the text was
          // there in a form we failed to read.
          logger.warn('[claude] empty_text_response', {
            model: d.model || useModel,
            stopReason: (d as { stop_reason?: string }).stop_reason ?? null,
            blockTypes: Array.isArray(d.content)
              ? (d.content as Array<{ type?: string }>).map(b => b?.type ?? 'unknown')
              : typeof d.content,
            blockCount: Array.isArray(d.content) ? d.content.length : 0,
            maxTokens: maxTok,
            tokensOut: d.usage?.output_tokens ?? 0,
          });
        }
        result = {
          text: claudeText,
          model: d.model || useModel,
          tokensIn: claudeTokensIn,
          tokensOut: claudeUsage.output_tokens || 0,
          truncated: (d as { stop_reason?: string }).stop_reason === 'max_tokens',
          citations: [],
        };
      } else if (platform === 'Gemini') {
        // Visibility answers go to consumer Gemini through Litescrape first
        // ($0.00015 a call vs ~$0.035 for a grounded API call). JSON-mode
        // and custom-system-prompt callers (parsers, Fix Engine) keep the
        // API, as does any Litescrape failure or timeout.
        const viaLitescrape = await geminiViaLitescrape(query, sysPrompt, options);
        if (viaLitescrape) {
          result = viaLitescrape;
          retrievalCostUsd = LITESCRAPE_CALL_USD;
        } else {
        result = await callGemini(useModel, query, apiKey, sysPrompt, maxTok, options);
        // Google charges per grounded prompt. Bill on evidence that
        // grounding actually ran (the response carried groundingMetadata)
        // rather than on merely having offered the tool - the model can
        // decline to search, and charging for that would over-report.
        if (result.grounded) {
          retrievalCostUsd =
            estimateCostUsd(result.model, result.tokensIn, result.tokensOut)
            + GEMINI_GROUNDING_CALL_USD;
        }
        }
      } else if (platform === 'Perplexity') {
        const d = await fetchAI(API_ENDPOINTS.perplexity.chat, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model: useModel, max_tokens: maxTok, return_citations: true, messages: [{ role: 'system', content: sysPrompt }, { role: 'user', content: query }] }),
          signal,
        }, AI_PERPLEXITY_REQUEST_TIMEOUT_MS, apiKey, 'Perplexity');
        result = {
          text: d.choices?.[0]?.message?.content || '',
          model: d.model || useModel,
          tokensIn: d.usage?.prompt_tokens || 0,
          tokensOut: d.usage?.completion_tokens || 0,
          citations: extractPerplexityCitations(d),
        };
        // Tokens plus Perplexity's flat per-request fee (see cost-tracker).
        retrievalCostUsd = estimateCostUsd(result.model, result.tokensIn, result.tokensOut)
          + perplexityRequestFeeUsd(result.model);
      } else if (platform === 'Grok') {
        const d = await fetchAI(API_ENDPOINTS.grok.chat, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          // grok-3-mini is a reasoning model and its thinking tokens count
          // against max_tokens, so at the default effort the 100-token
          // budget could be spent before any answer was written. 'low'
          // keeps the budget for the visible reply.
          body: JSON.stringify({
            model: useModel, max_tokens: maxTok,
            ...(useModel.startsWith('grok-3-mini') ? { reasoning_effort: 'low' } : {}),
            messages: [{ role: 'system', content: sysPrompt }, { role: 'user', content: query }],
          }),
          signal,
        }, AI_GROK_REQUEST_TIMEOUT_MS, apiKey, 'Grok');
        result = {
          text: d.choices?.[0]?.message?.content || '',
          model: d.model || useModel,
          tokensIn: d.usage?.prompt_tokens || 0,
          tokensOut: d.usage?.completion_tokens || 0,
          citations: [],
        };
      } else if (platform === 'Google AI Overview' || platform === 'Google AI Mode') {
        // Google's own AI answer for the tracked prompt, searched from the
        // brand's city. A query Google shows no AI Overview for is a real
        // result ("not shown"), not an error, and Litescrape doesn't bill it.
        const isOverview = platform === 'Google AI Overview';
        let a: LitescrapeAnswer;
        let callUsd = LITESCRAPE_CALL_USD;
        try {
          a = isOverview
            ? await googleAiOverview(query, brandCity || null, signal)
            : await googleAiMode(query, brandCity || null, signal);
          // AI Mode always writes an answer. An empty one is a blocked or
          // broken read, not "Google said nothing": ask the second source.
          if (!isOverview && a.empty) throw new Error('Google AI Mode returned an empty answer');
        } catch (lsErr) {
          // Litescrape down or out of balance (HTTP 402): read the same
          // Google answer through DataForSEO so the scan still completes.
          if (!dataForSeoAiConfigured() || signal?.aborted) {
            throw googleAiUnavailable(lsErr);
          }
          logger.warn('[google_ai.dataforseo_fallback]', {
            platform, errorMessage: ((lsErr as Error).message || '').slice(0, 240),
          });
          try {
            const where = await fallbackLocation(brandCity);
            a = isOverview ? await dfsGoogleAiOverview(query, signal, where) : await dfsGoogleAiMode(query, signal, where);
            if (!isOverview && a.empty) throw new Error('Google AI Mode returned an empty answer');
          } catch (dfsErr) {
            logger.warn('[google_ai.dataforseo_failed]', {
              platform, errorMessage: ((dfsErr as Error).message || '').slice(0, 240),
            });
            throw googleAiUnavailable(lsErr);
          }
          callUsd = isOverview ? DFS_AI_OVERVIEW_USD : DFS_AI_MODE_USD;
        }
        result = {
          text: a.empty ? '' : a.text,
          model: isOverview ? 'google-ai-overview' : 'google-ai-mode',
          tokensIn: 0,
          tokensOut: 0,
          citations: a.citations,
        };
        retrievalCostUsd = isOverview && a.empty && callUsd === LITESCRAPE_CALL_USD ? 0 : callUsd;
      } else {
        throw new Error(`Unknown platform: ${platform}`);
      }

      resetApiKeyFailures(apiKey);
      clearKeyCooldown(apiKey);

      const responseTimeMs = Date.now() - startMs;
      const tenantId = options?.tenantId || (brand?.id as string) || 'unknown';
      recordAiCall({ tenant: tenantId, platform, outcome: 'success' }, responseTimeMs);
      logger.info('ai.call.success', {
        platform,
        outcome: 'success' satisfies Outcome,
        latencyMs: responseTimeMs,
        model: result.model,
        tenantId,
        brandId: options?.brandId || (brand?.id as string),
        runId: options?.runId,
        requestId: options?.requestId,
        queryId: options?.queryId,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
      });
      try {
        await pool.query(
          `INSERT INTO api_logs (platform, query, status, model, response_ms) VALUES ($1, $2, $3, $4, $5)`,
          [platform, query.substring(0, 500), 'ok', result.model, responseTimeMs],
        );
      } catch { /* best-effort logging */ }

      // Persist a tenant cost event for the ledger / next pre-flight
      // check. Best-effort: recordCostEvent swallows DB errors so a
      // hiccup never fails the in-flight call.
      if (options?.tenantId) {
        await recordCostEvent({
          tenantId: options.tenantId,
          runId: options.runId,
          platform,
          model: result.model,
          tokensIn: result.tokensIn,
          tokensOut: result.tokensOut,
          usdCost: retrievalCostUsd ?? undefined,
        });
      }

      // Aggregate per-(day, platform, model) totals for the admin
      // dashboard and the daily threshold alarm. Only fires on the
      // success path; the failure branch below does not call this, so
      // retries cannot double-count. recordCall swallows DB errors.
      await recordCall({
        platform,
        model: result.model,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        webSearchCalls,
        costUsd: retrievalCostUsd ?? undefined,
      });

      return result;
    } catch (e) {
      // Tag every failure into the bounded outcome set so per-(tenant,
      // platform, outcome) aggregation works without callers inventing
      // their own taxonomy. Latency is recorded even on failure - a
      // 60s timeout is meaningful signal.
      const responseTimeMs = Date.now() - startMs;
      const outcome = classifyOutcome(e);
      const tenantId = options?.tenantId || (brand?.id as string) || 'unknown';
      recordAiCall({ tenant: tenantId, platform, outcome }, responseTimeMs);
      const err = e as AiError;
      logger.warn('ai.call.failure', {
        platform,
        outcome,
        latencyMs: responseTimeMs,
        tenantId,
        brandId: options?.brandId || (brand?.id as string),
        runId: options?.runId,
        requestId: options?.requestId,
        queryId: options?.queryId,
        errorClass: err.name || 'AiError',
        errorMessage: (err.message || '').slice(0, 240),
        isRateLimit: !!err.isRateLimit,
        budgetExhausted: !!err.budgetExhausted,
      });
      throw e;
    }
  }, platform, options?.signal);
}
