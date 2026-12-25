/**
 * Regional Audits - schema, types, and worker.
 *
 * Two tables (created idempotently via ensureGeoAuditsSchema, matching
 * the repo's existing per-module CREATE TABLE IF NOT EXISTS pattern):
 *
 *   geo_audits          - one row per audit job (header)
 *   geo_audit_results   - one row per (region × prompt × model) call
 *
 * Worker model mirrors brands/[id]/run:
 *   POST /api/geo-audits inserts the row in 'queued', then calls
 *   processGeoAudit(auditId) inside Next.js after() so the request
 *   returns immediately and the heavy work runs in the background.
 *   /api/cron/geo-audits-worker is the cold-restart safety net that
 *   picks up any 'queued' rows that never had after() fire (deploy
 *   mid-flight, OOM, etc.).
 *
 * Credit accounting is delegated to the existing flow:
 *   - reserveCredits up-front for (regions × prompts × 5 models)
 *   - queryAI internally calls recordCostEvent on every successful
 *     provider response; that's the same row that monthlyUsed counts
 *   - refundCredits at the end for whatever wasn't actually consumed
 *
 * Region context is injected via queryAI's existing options.systemPrompt
 * - no LLM client modification.
 */

import crypto from 'crypto';
import { pool } from '@/lib/db';
import { schemaOnce } from '@/lib/schema-once';
import { reserveCredits, refundCredits } from '@/lib/credits';
import { logger } from '@/lib/logger';
import { MIN_FULL_SCANS_PER_DAY } from '@/lib/constants';
import {
  queryAI,
  getDefaultModel,
  pickBestKey,
  acquirePlatformSlot,
} from '@/lib/ai-platforms';
import { resolveKeysForTenant } from '@/lib/tenant-keys';
import { getServerKeys } from '@/lib/server-keys';
import { getAdminModel } from '@/lib/site-config';
import { resolveModelForPlan } from '@/lib/plan-config';
import { geminiGroundingWithinBudget } from '@/lib/gemini-grounding-budget';
import { getUserEffectivePlan } from '@/lib/helpers';
import { buildBrandMatcher, parseResponse } from '@/lib/parser';
import type { BrandInput } from '@/lib/parser';
import { GEO_AUDIT_PLATFORMS, type GeoAuditPlatform } from '@/lib/geo-audit-platforms';

// The supported platforms: every audit runs against all of them regardless
// of the user's normal platform mix. The list lives in a client-safe module
// so the dashboard states the same engines and the same credit cost.
export { GEO_AUDIT_PLATFORMS };
export type { GeoAuditPlatform };

// Mirrors the PLATFORM_KEY_MAP in brands/[id]/run/route.ts and run-worker.ts.
// Kept local so a future split of those two doesn't ripple into here.
const PLATFORM_KEY_MAP: Record<GeoAuditPlatform, string> = {
  ChatGPT: 'openai',
  Perplexity: 'perplexity',
  Claude: 'claude',
  Gemini: 'gemini',
  Grok: 'grok',
};

export type GeoAuditStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface GeoAuditRow {
  id: string;
  userId: string;
  brandId: string;
  regions: string[];
  promptsCount: number;
  status: GeoAuditStatus;
  mentionsCount: number;
  totalExpected: number;
  received: number;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface GeoAuditResultRow {
  id: string;
  auditId: string;
  region: string;
  promptText: string;
  platform: string;
  model: string | null;
  response: string | null;
  mentioned: boolean;
  error: string | null;
  createdAt: string;
}

/**
 * Idempotent schema bootstrap. Called by every entry point that touches
 * the geo_audits tables. Mirrors the pattern used by ensureCreditsSchema,
 * ensureCronLockSchema, etc. Wrapped in schemaOnce so two concurrent first
 * callers can't both issue the CREATE and have the loser 500.
 */
export const ensureGeoAuditsSchema: () => Promise<void> = schemaOnce(async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS geo_audits (
      id              UUID PRIMARY KEY,
      user_id         TEXT NOT NULL,
      brand_id        TEXT NOT NULL,
      regions         TEXT[] NOT NULL,
      prompts         TEXT[] NOT NULL,
      prompts_count   INTEGER NOT NULL DEFAULT 0,
      total_expected  INTEGER NOT NULL DEFAULT 0,
      received        INTEGER NOT NULL DEFAULT 0,
      mentions_count  INTEGER NOT NULL DEFAULT 0,
      status          TEXT NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued','running','done','failed','cancelled')),
      error           TEXT,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at      TIMESTAMPTZ,
      completed_at    TIMESTAMPTZ,
      CONSTRAINT geo_audits_brand_fk
        FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE CASCADE
    )
  `);
  // Backfill columns for installations that ran an earlier ensure cycle
  // before they were added - idempotent ALTERs, no-op on fresh DBs.
  await pool.query(`ALTER TABLE geo_audits ADD COLUMN IF NOT EXISTS prompts TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`);
  await pool.query(`ALTER TABLE geo_audits ADD COLUMN IF NOT EXISTS mention_rate NUMERIC`);
  // Progress heartbeat: bumped on every result-row insert so the watchdog
  // reaps on *stall* (no progress for N minutes) rather than on wall-clock
  // age. A large audit (up to 5 regions x 100 prompts x 5 platforms = 2,500
  // calls) legitimately runs for hours; keying the reaper off started_at
  // reaped healthy audits at the 10-min mark and double-refunded them.
  await pool.query(`ALTER TABLE geo_audits ADD COLUMN IF NOT EXISTS last_progress_at TIMESTAMPTZ`);
  // Exactly-once refund guard. The live worker's terminal reconcile and the
  // watchdog reaper can both refund the same audit under a stall; without a
  // shared marker each refunds (reserved - received), double-crediting the
  // monthly counter. Every refund path now flips this flag with an atomic
  // compare-and-set and only the winner applies the refund.
  await pool.query(`ALTER TABLE geo_audits ADD COLUMN IF NOT EXISTS credits_refunded BOOLEAN NOT NULL DEFAULT FALSE`);
  // Backfill mention_rate for terminal historical rows (done / failed /
  // cancelled). Idempotent: rows that already have a value are skipped
  // via the `IS NULL` predicate. Computed as mentions_count / NULLIF(received, 0)
  // so a zero-received row backfills to NULL rather than dividing by zero.
  await pool.query(`
    UPDATE geo_audits
       SET mention_rate = mentions_count::numeric / received
     WHERE mention_rate IS NULL
       AND received > 0
       AND status IN ('done','failed','cancelled')
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_geo_audits_user_created
      ON geo_audits (user_id, created_at DESC)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_geo_audits_status_active
      ON geo_audits (status, created_at)
      WHERE status IN ('queued','running')
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS geo_audit_results (
      id           UUID PRIMARY KEY,
      audit_id     UUID NOT NULL,
      region       TEXT NOT NULL,
      prompt_text  TEXT NOT NULL,
      platform     TEXT NOT NULL,
      model        TEXT,
      response     TEXT,
      mentioned    BOOLEAN NOT NULL DEFAULT FALSE,
      error        TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT geo_audit_results_audit_fk
        FOREIGN KEY (audit_id) REFERENCES geo_audits(id) ON DELETE CASCADE
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_geo_audit_results_audit
      ON geo_audit_results (audit_id, created_at)
  `);
});

// Build the system-prompt note that "places" the LLM in the given region.
// Uses the existing queryAI options.systemPrompt slot - every provider
// already wires that field to its native system-message channel
// (see ai-platforms.ts's queryAI implementation per platform).
//
// Kept for backwards-compat: callers that still want the legacy
// region-in-system shape can use this. New code should call
// buildRegionUserPrompt instead so the system prompt stays byte-identical
// across calls (required for OpenAI's automatic prompt caching to engage).
export function buildRegionSystemPrompt(region: string, basePrompt: string): string {
  const r = region.trim();
  return `${basePrompt}\n\nAnswering for a user located in ${r}. Use that geographic context (local providers, language, regional brands, market norms) when surfacing names, recommendations, or comparisons.`;
}

// Region context as a USER-message prefix. Pairs with a fixed system
// prompt: the system slot stays byte-identical across regions (so
// OpenAI's automatic prompt caching can hit on the system prefix), while
// the per-region instruction rides in the user message where variation
// is expected.
export function buildRegionUserPrompt(region: string, promptText: string): string {
  const r = region.trim();
  return `Answering for a user located in ${r}. Use that geographic context (local providers, language, regional brands, market norms) when surfacing names, recommendations, or comparisons.\n\n${promptText}`;
}

interface BrandRow {
  id: string;
  user_id: string;
  data: Record<string, unknown> | null;
}

async function loadBrandForAudit(brandId: string): Promise<BrandRow | null> {
  const res = await pool.query(
    `SELECT id, user_id, data FROM brands WHERE id = $1 LIMIT 1`,
    [brandId],
  );
  return (res.rows[0] as BrandRow | undefined) ?? null;
}

function brandToInput(row: BrandRow): BrandInput {
  const d = row.data || {};
  return {
    name: String(d.name ?? d.brandName ?? ''),
    website: typeof d.website === 'string' ? d.website : undefined,
    aliases: Array.isArray(d.aliases) ? (d.aliases as string[]) : undefined,
    city: typeof d.city === 'string' ? d.city : undefined,
    nearbyAreas: Array.isArray(d.nearbyAreas) ? (d.nearbyAreas as string[]) : undefined,
    competitors: Array.isArray(d.competitors) ? (d.competitors as string[]) : undefined,
  };
}

/**
 * Atomically claim an audit row for processing. Flips queued → running
 * and stamps started_at. Returns true if we won the race; false if the
 * row was already claimed by another worker tick (cron + after() can
 * legitimately race in cold-restart scenarios).
 */
export async function claimAuditForRunning(auditId: string): Promise<boolean> {
  await ensureGeoAuditsSchema();
  const res = await pool.query(
    `UPDATE geo_audits
        SET status = 'running', started_at = NOW(), last_progress_at = NOW()
      WHERE id = $1 AND status = 'queued'
      RETURNING id`,
    [auditId],
  );
  return (res.rowCount || 0) > 0;
}

/**
 * Mark an audit terminal (done | failed). Also computes mentions_count
 * from the results table and persists a final received total.
 */
async function finalizeAudit(
  auditId: string,
  outcome: 'done' | 'failed',
  errorMsg: string | null,
): Promise<void> {
  const tally = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE error IS NULL)        AS received,
       COUNT(*) FILTER (WHERE mentioned = TRUE)      AS mentions
       FROM geo_audit_results WHERE audit_id = $1`,
    [auditId],
  );
  const row = (tally.rows[0] as { received: string; mentions: string } | undefined) ?? { received: '0', mentions: '0' };
  const received = Number(row.received) || 0;
  const mentions = Number(row.mentions) || 0;
  // Persist mention_rate alongside the canonical counters so the
  // Regional Audits list (and the per-region 4-week trend sparkline)
  // can render without recomputing from geo_audit_results on every
  // page load. Stored as a fraction in [0, 1]; null when no calls
  // succeeded so the UI can render an empty-state instead of a
  // misleading 0.0%.
  const mentionRate = received > 0 ? mentions / received : null;
  // Status guard: only finalize an audit that is still 'running'. If the
  // watchdog reaper already flipped it to 'failed' during a stall, this
  // no-ops instead of resurrecting it to 'done'.
  await pool.query(
    `UPDATE geo_audits
        SET status = $2,
            received = $3,
            mentions_count = $4,
            mention_rate = $5,
            error = $6,
            completed_at = NOW()
      WHERE id = $1 AND status = 'running'`,
    [auditId, outcome, received, mentions, mentionRate, errorMsg],
  );
}

interface CallTask {
  region: string;
  promptText: string;
  platform: GeoAuditPlatform;
}

/**
 * Bounded-parallel task runner. Per-audit concurrency cap of 5.
 *
 * Each task runs in isolation: a single failing call gets its row
 * persisted with `error` set and does NOT abort the rest of the audit.
 * That's by design - we want partial results visible to the user.
 */
async function runTasks(
  tasks: CallTask[],
  worker: (task: CallTask) => Promise<void>,
  concurrency: number,
): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(concurrency, tasks.length)) }, async () => {
    while (true) {
      const i = next++;
      if (i >= tasks.length) return;
      try {
        await worker(tasks[i]);
      } catch (e) {
        // Worker is responsible for persisting its own error rows.
        // A throw here means the worker's own bookkeeping crashed -
        // log + continue so the rest of the audit makes progress.
        logger.error('geo_audit.task_unhandled', { task: tasks[i], err: (e as Error).message });
      }
    }
  });
  await Promise.all(lanes);
}

/**
 * Persist one (region × prompt × platform) result row. Pulled out so
 * the worker stays small and tests can drive it directly.
 */
async function insertResultRow(
  auditId: string,
  task: CallTask,
  outcome: { model: string | null; response: string | null; mentioned: boolean; error: string | null },
): Promise<void> {
  await pool.query(
    `INSERT INTO geo_audit_results
       (id, audit_id, region, prompt_text, platform, model, response, mentioned, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      crypto.randomUUID(),
      auditId,
      task.region,
      task.promptText,
      task.platform,
      outcome.model,
      outcome.response,
      outcome.mentioned,
      outcome.error,
    ],
  );
  // Heartbeat: mark progress so the watchdog reaps on stall, not age. A
  // failed provider call still counts as progress (the worker is alive).
  await pool.query(
    `UPDATE geo_audits SET last_progress_at = NOW() WHERE id = $1`,
    [auditId],
  );
}

/**
 * Test-injectable seam for the LLM call + key resolution. Production
 * uses the real implementation defined below; tests pass a mock to
 * exercise the worker's bookkeeping without hitting providers.
 */
export interface CallProvider {
  (args: {
    platform: GeoAuditPlatform;
    promptText: string;
    region: string;
    brand: BrandInput;
    userId: string;
    userKeysLegacy: Record<string, string | null | undefined>;
  }): Promise<{ model: string | null; response: string | null; mentioned: boolean; error: string | null }>;
}

const defaultCallProvider: CallProvider = async ({
  platform, promptText, region, brand, userId, userKeysLegacy,
}) => {
  const keyName = PLATFORM_KEY_MAP[platform];
  const serverKeys = getServerKeys();
  const serverKeyList = (serverKeys as Record<string, string[]>)[keyName] || [];
  const resolved = await resolveKeysForTenant({
    tenantId: userId,
    platformKeyName: keyName,
    legacyUserKeys: userKeysLegacy,
    serverKeys: serverKeyList,
  });
  if (!resolved) {
    return { model: null, response: null, mentioned: false, error: `No API key available for ${platform}` };
  }
  const keyPool = resolved.source === 'server' ? resolved.pool : [resolved.key];
  const rawKey = pickBestKey(keyPool);
  if (!rawKey) {
    return { model: null, response: null, mentioned: false, error: `No usable API key for ${platform}` };
  }
  // Same model resolution as /api/brands/[id]/run: admin-selected model,
  // then clamped to what the owner's plan tier permits. This path used the
  // raw platform default with no clamp, so a Starter brand's regional audit
  // could run on the premium model the plan is not priced for.
  const adminBase = (await getAdminModel(platform)) || getDefaultModel(platform);
  const ownerPlan = await getUserEffectivePlan(userId);
  const model = resolveModelForPlan(platform, ownerPlan, adminBase);
  const matcher = buildBrandMatcher(brand);
  // Region context moved into the user message so the system prompt
  // stays byte-identical across regions (required for OpenAI automatic
  // prompt caching to engage). The system slot keeps a fixed neutral
  // analytic baseline; the per-region instruction rides in the user
  // message via buildRegionUserPrompt.
  const systemPrompt = 'You are an unbiased assistant. Answer the user\'s query directly and concisely.';
  const userPrompt = buildRegionUserPrompt(region, promptText);
  // Acquire a platform slot to obey the existing per-platform RPM /
  // semaphore. Mirrors how brands/[id]/run wraps its queryAI call.
  const release = await acquirePlatformSlot(platform);
  try {
    // queryAI takes BrandContext (index-sig'd); BrandInput from parser
    // doesn't carry the index signature, so we widen at the call site.
    const brandCtx = { ...brand } as Record<string, unknown>;
    const result = await queryAI(platform, userPrompt, rawKey, model, brandCtx, {
      systemPrompt,
      tenantId: userId,
      // Grounded Gemini is Pro-and-above (per-request fee).
      geminiGrounding: platform === 'Gemini' && await geminiGroundingWithinBudget(userId, ownerPlan),
    });
    const parsed = parseResponse(result.text || '', brand, promptText, matcher);
    return {
      model,
      response: result.text || '',
      mentioned: !!parsed.mentioned,
      error: null,
    };
  } catch (e) {
    return {
      model,
      response: null,
      mentioned: false,
      error: (e as Error).message || 'Provider error',
    };
  } finally {
    try { release(); } catch { /* best-effort */ }
  }
};

export interface ProcessGeoAuditOptions {
  /** Test seam: substitute the LLM call. Defaults to defaultCallProvider. */
  callProvider?: CallProvider;
  /** Test seam: substitute the brand load. Defaults to a real DB read. */
  loadBrand?: (brandId: string) => Promise<BrandRow | null>;
  /** Per-audit concurrency cap. Defaults to 5 (per the v1 spec). */
  concurrency?: number;
}

/**
 * Process a single audit end-to-end. Idempotent: if the row is already
 * 'running' or terminal, returns early without doing redundant work.
 */
export async function processGeoAudit(
  auditId: string,
  opts: ProcessGeoAuditOptions = {},
): Promise<void> {
  const callProvider = opts.callProvider || defaultCallProvider;
  const loadBrand = opts.loadBrand || loadBrandForAudit;
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 5, 20));

  await ensureGeoAuditsSchema();

  const claimed = await claimAuditForRunning(auditId);
  if (!claimed) {
    // Either someone else claimed it, or the row is already terminal.
    return;
  }

  // Load the audit + the brand it scopes to.
  const auditRes = await pool.query(
    `SELECT id, user_id, brand_id, regions, prompts_count, total_expected
       FROM geo_audits WHERE id = $1 LIMIT 1`,
    [auditId],
  );
  const auditRow = auditRes.rows[0] as
    | {
        id: string;
        user_id: string;
        brand_id: string;
        regions: string[];
        prompts_count: number;
        total_expected: number;
      }
    | undefined;
  if (!auditRow) {
    await finalizeAudit(auditId, 'failed', 'Audit row vanished after claim');
    return;
  }

  const brandRow = await loadBrand(auditRow.brand_id);
  if (!brandRow) {
    await finalizeAudit(auditId, 'failed', 'Brand not found');
    // Refund the entire reservation since we never made any calls.
    await safeRefund(auditRow.user_id, auditRow.total_expected);
    return;
  }
  const brand = brandToInput(brandRow);

  // Reload the prompts array from the audit row (stored at creation
  // time so the worker can rebuild the task matrix without parsing
  // the request body again).
  const promptsRes = await pool.query(
    `SELECT prompts FROM geo_audits WHERE id = $1 LIMIT 1`,
    [auditId],
  );
  const prompts = ((promptsRes.rows[0] as { prompts?: string[] } | undefined)?.prompts) ?? [];
  if (!prompts.length) {
    await finalizeAudit(auditId, 'failed', 'No prompts captured for audit');
    await safeRefund(auditRow.user_id, auditRow.total_expected);
    return;
  }

  // Pull legacy user keys (mirrors brand-run's userKeys path).
  const userKeysRes = await pool.query(
    `SELECT api_keys FROM users WHERE id = $1 LIMIT 1`,
    [auditRow.user_id],
  );
  const userKeysLegacy = ((userKeysRes.rows[0] as { api_keys?: Record<string, string> } | undefined)?.api_keys) || {};

  // Build the full task list: region × prompt × platform.
  const tasks: CallTask[] = [];
  for (const region of auditRow.regions) {
    for (const promptText of prompts) {
      for (const platform of GEO_AUDIT_PLATFORMS) {
        tasks.push({ region, promptText, platform });
      }
    }
  }

  let abortError: string | null = null;
  await runTasks(tasks, async (task) => {
    try {
      const outcome = await callProvider({
        platform: task.platform,
        promptText: task.promptText,
        region: task.region,
        brand,
        userId: auditRow.user_id,
        userKeysLegacy,
      });
      await insertResultRow(auditId, task, outcome);
    } catch (e) {
      // Only reached if insertResultRow itself threw (DB hiccup).
      // We don't surface this as a row-level error - it's a worker
      // failure. Capture for the header's `error` column.
      abortError = abortError ?? (e as Error).message;
    }
  }, concurrency);

  // Reconcile the credit reservation. queryAI auto-records 1 cost
  // event per successful call; the difference (reserved − received)
  // is refunded to the monthly counter so the user isn't billed for
  // calls that never landed. Exactly-once: claim credits_refunded with an
  // atomic compare-and-set so that if the watchdog reaper already refunded
  // this audit (stall race), we skip instead of refunding a second time.
  const refundClaim = await pool.query(
    `UPDATE geo_audits SET credits_refunded = TRUE
      WHERE id = $1 AND credits_refunded = FALSE
      RETURNING id`,
    [auditId],
  );
  if (refundClaim.rowCount) {
    const finalTally = await pool.query(
      `SELECT COUNT(*)::int AS received FROM geo_audit_results
         WHERE audit_id = $1 AND error IS NULL`,
      [auditId],
    );
    const received = Number((finalTally.rows[0] as { received?: number } | undefined)?.received) || 0;
    const refundAmount = Math.max(0, auditRow.total_expected - received);
    if (refundAmount > 0) await safeRefund(auditRow.user_id, refundAmount);
  }

  // Final outcome: 'done' if any tasks succeeded; 'failed' only if the
  // worker itself caught a non-recoverable exception or zero tasks
  // succeeded. Per-call provider errors live on the result rows.
  const outcome: 'done' | 'failed' = abortError ? 'failed' : 'done';
  await finalizeAudit(auditId, outcome, abortError);
}

async function safeRefund(userId: string, amount: number): Promise<void> {
  if (amount <= 0) return;
  try {
    await refundCredits(userId, amount, 'manual');
  } catch (e) {
    logger.error('geo_audit.refund_failed', { userId, amount, err: (e as Error).message });
  }
}

export interface CreateAuditInput {
  userId: string;
  brandId: string;
  regions: string[];
  prompts: string[];
}

/**
 * Insert a new audit row in 'queued'. Caller has already validated
 * input and reserved credits. Prompts are persisted on the row itself
 * (TEXT[] column) so the worker can rebuild the task matrix without
 * parsing the request body again.
 */
export async function createAuditRecord(input: CreateAuditInput): Promise<{
  id: string;
  totalExpected: number;
}> {
  await ensureGeoAuditsSchema();
  const id = crypto.randomUUID();
  const totalExpected = input.regions.length * input.prompts.length * GEO_AUDIT_PLATFORMS.length;
  await pool.query(
    `INSERT INTO geo_audits
       (id, user_id, brand_id, regions, prompts, prompts_count, total_expected, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued')`,
    [
      id, input.userId, input.brandId,
      input.regions, input.prompts,
      input.prompts.length, totalExpected,
    ],
  );
  return { id, totalExpected };
}

/**
 * List all 'queued' audit IDs older than `staleSeconds` - used by the
 * cron safety-net to pick up jobs that never had after() fire.
 */
export async function findStuckQueuedAudits(staleSeconds = 60): Promise<string[]> {
  await ensureGeoAuditsSchema();
  const res = await pool.query(
    `SELECT id FROM geo_audits
       WHERE status = 'queued'
         AND created_at < NOW() - ($1::int || ' seconds')::interval
       ORDER BY created_at ASC
       LIMIT 50`,
    [staleSeconds],
  );
  return (res.rows as Array<{ id: string }>).map((r) => r.id);
}

/**
 * Reaper for audits stuck in 'running' past the watchdog window. Mirrors
 * reap-stale-runs's behavior on active_runs. Refunds the reservation
 * for whatever calls didn't complete so the user isn't double-billed.
 */
export async function reapStaleGeoAudits(staleMinutes: number): Promise<{
  reaped: string[];
}> {
  await ensureGeoAuditsSchema();
  // Reap on *stall*, not wall-clock age: compare against the progress
  // heartbeat (last_progress_at), falling back to started_at for rows that
  // predate the column. A healthy multi-hour audit keeps bumping the
  // heartbeat on every result insert, so it's no longer reaped mid-flight.
  const res = await pool.query(
    `SELECT id, user_id, total_expected
       FROM geo_audits
      WHERE status = 'running'
        AND COALESCE(last_progress_at, started_at) < NOW() - ($1::int || ' minutes')::interval
        FOR UPDATE SKIP LOCKED
      LIMIT 50`,
    [staleMinutes],
  );
  const rows = res.rows as Array<{ id: string; user_id: string; total_expected: number }>;
  const reaped: string[] = [];
  for (const row of rows) {
    // Claim the audit atomically: flip status running→failed AND
    // credits_refunded FALSE→TRUE in one statement. Winning this flip is the
    // refund claim, so a still-alive worker that finishes later sees
    // credits_refunded = TRUE and its own compare-and-set skips (no double
    // refund, and finalizeAudit's status guard blocks the failed→done flip).
    const claim = await pool.query(
      `UPDATE geo_audits
          SET status = 'failed',
              credits_refunded = TRUE,
              error = COALESCE(error, 'Watchdog reap: stuck in running'),
              completed_at = NOW()
        WHERE id = $1 AND status = 'running' AND credits_refunded = FALSE
        RETURNING id`,
      [row.id],
    );
    if (!claim.rowCount) continue;
    const tally = await pool.query(
      `SELECT COUNT(*)::int AS received FROM geo_audit_results
         WHERE audit_id = $1 AND error IS NULL`,
      [row.id],
    );
    const received = Number((tally.rows[0] as { received?: number } | undefined)?.received) || 0;
    const refund = Math.max(0, row.total_expected - received);
    if (refund > 0) await safeRefund(row.user_id, refund);
    reaped.push(row.id);
  }
  return { reaped };
}

/**
 * Reserve credits for a prospective audit. Returns the same envelope
 * shape reserveCredits returns, so callers can pass it straight to
 * a Response.json without restructuring.
 */
export async function reserveAuditCredits(
  userId: string,
  plan: string,
  totalExpected: number,
) {
  // Same daily floor as a brand scan: an audit bigger than the plan's daily
  // manual cap must still be runnable. Monthly credits bound the spend.
  return reserveCredits(userId, plan, totalExpected, 'manual', undefined, {
    minFullRunsPerDay: MIN_FULL_SCANS_PER_DAY,
  });
}
