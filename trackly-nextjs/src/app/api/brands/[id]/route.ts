import { after } from 'next/server';
import { autoAuditBrand, sameWebsite } from '@/lib/site-audit/auto';
import { pool, safeConnect, ensureColumns } from '@/lib/db';
import { verifyRequestAuth, requireVerifiedAuth } from '@/lib/auth';
import { getBrandWithAccess } from '@/lib/helpers';
import { getPlanLimits, getEffectivePlan, GOOGLE_AI_ENGINES } from '@/lib/constants';
import { countTrackedPromptsForOwnerExcluding } from '@/lib/prompt-quota';
import { logError, serverError } from '@/lib/api-error';
import { normalizeBrandRunScores } from '@/lib/run-sov';
import { logger } from '@/lib/logger';
import { classifyPrompts, selectImportantPages } from '@/lib/prompt-map';
import {
  ensurePromptMetaSchema,
  getPromptMeta,
  normalizePromptKey,
  prunePromptMeta,
  upsertPromptMeta,
} from '@/lib/prompt-meta';
import { ensureFanoutSchema } from '@/lib/fanout';
import { ensureDiscoverySchema } from '@/lib/prompt-discovery';
import { sanitizeRivalNames, sanitizeHostOverrides } from '@/lib/rivals';

// GET /api/brands/:id
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;

  const { id } = await params;
  try {
    const access = await getBrandWithAccess(id, user.id);
    if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
    // Scores are rebuilt on read with the shared rule (run-sov): named / answers that came back.
    return Response.json({ brand: normalizeBrandRunScores(access.brand) });
  } catch (e) {
    logError('brands.get_failed', e, { brand_id: id });
    return serverError();
  }
}

// PUT /api/brands/:id
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;

  const { id } = await params;
  try {
    const access = await getBrandWithAccess(id, user.id);
    if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
    if (access.role === 'viewer') return Response.json({ error: 'Viewers cannot edit brands.' }, { status: 403 });

    const brand = access.brand;
    let body: Record<string, unknown>;
    try { body = await request.json(); } catch {
      return Response.json({ error: 'Invalid request body' }, { status: 400 });
    }

    // Plan limit checks - check against the brand OWNER's plan and count.
    // Admins/owners bypass this so they can manage client brands without being
    // clamped by the client's tier.
    const ownerId = brand.userId || user.id;
    await ensureColumns();
    const callerRow = await pool.query('SELECT plan, role FROM users WHERE id = $1', [user.id]);
    const callerIsAdminOrOwner = callerRow.rows[0]?.plan === 'owner' || callerRow.rows[0]?.role === 'admin';
    const planResult = await pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [ownerId]);
    const ownerPlan = getEffectivePlan(planResult.rows[0]?.plan, planResult.rows[0]?.trial_ends_at);
    const plan = callerIsAdminOrOwner ? 'owner' : ownerPlan;
    const limits = getPlanLimits(plan);

    // Check if this brand is beyond the owner's plan limit (soft-locked after downgrade)
    const countResult = await pool.query(
      `SELECT id FROM brands WHERE user_id = $1 ORDER BY created_at, id`,
      [ownerId]
    );
    const brandIds = countResult.rows.map((r: { id: string }) => r.id);
    const brandIndex = brandIds.indexOf(id);
    if (brandIndex >= limits.brands) {
      return Response.json({
        error: `This brand is locked because the ${plan} plan allows up to ${limits.brands} brand(s). Upgrade the plan or delete unused brands to edit.`,
        planLimit: true,
      }, { status: 403 });
    }

    const allowedFields = ['name', 'industry', 'website', 'description', 'queries', 'platforms', 'competitors', 'aliases', 'locations', 'schedule', 'city', 'country', 'goal', 'nearbyAreas', 'webhookUrl', 'competitorNames', 'rivalHostOverrides'];
    const safeBody: Record<string, unknown> = {};
    for (const key of allowedFields) {
      if (body[key] !== undefined) safeBody[key] = body[key];
    }

    if (safeBody.name !== undefined && typeof safeBody.name !== 'string') {
      return Response.json({ error: 'Brand name must be a string' }, { status: 400 });
    }
    if (safeBody.name !== undefined && !(safeBody.name as string).trim()) {
      return Response.json({ error: 'Brand name cannot be empty' }, { status: 400 });
    }

    // String field validation
    const strLimits: Record<string, number> = { name: 100, industry: 100, website: 500, description: 1000, city: 100, country: 100, webhookUrl: 500 };
    for (const [field, maxLen] of Object.entries(strLimits)) {
      if (safeBody[field] && (typeof safeBody[field] !== 'string' || (safeBody[field] as string).length > maxLen)) {
        return Response.json({ error: `${field} must be ${maxLen} characters or less` }, { status: 400 });
      }
    }

    // Validate webhookUrl is a valid HTTPS URL (prevent SSRF via javascript: or internal URLs)
    if (safeBody.webhookUrl && typeof safeBody.webhookUrl === 'string') {
      try {
        const parsed = new URL(safeBody.webhookUrl as string);
        if (parsed.protocol !== 'https:') {
          return Response.json({ error: 'Webhook URL must use HTTPS' }, { status: 400 });
        }
        // Block private/internal hostnames (comprehensive SSRF protection)
        const host = parsed.hostname.toLowerCase();
        const isPrivate =
          host === 'localhost' ||
          host === '0.0.0.0' ||
          host === '::1' || host === '[::1]' ||
          /^127\.\d+\.\d+\.\d+$/.test(host) ||       // 127.0.0.0/8
          host.startsWith('10.') ||                     // 10.0.0.0/8
          host.startsWith('192.168.') ||                // 192.168.0.0/16
          /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||   // 172.16.0.0/12
          host.startsWith('169.254.') ||                // link-local
          host.startsWith('fc') || host.startsWith('fd') || // IPv6 private
          host.startsWith('fe80') ||                    // IPv6 link-local
          host.endsWith('.local') ||
          host.endsWith('.internal') ||
          host.endsWith('.localhost') ||
          /^0+\d/.test(host);                          // Octal notation
        if (isPrivate) {
          return Response.json({ error: 'Webhook URL must point to a public endpoint' }, { status: 400 });
        }
      } catch {
        return Response.json({ error: 'Webhook URL is not a valid URL' }, { status: 400 });
      }
    }

    // Validate array fields
    if (safeBody.aliases !== undefined) {
      if (!Array.isArray(safeBody.aliases)) return Response.json({ error: 'Aliases must be an array' }, { status: 400 });
      if (safeBody.aliases.length > 50) return Response.json({ error: 'Maximum 50 aliases allowed' }, { status: 400 });
      safeBody.aliases = (safeBody.aliases as string[]).filter((a: unknown) => typeof a === 'string' && (a as string).trim().length >= 2).map((a: string) => a.trim().slice(0, 200));
    }
    if (safeBody.locations !== undefined) {
      if (!Array.isArray(safeBody.locations)) return Response.json({ error: 'Locations must be an array' }, { status: 400 });
      if (safeBody.locations.length > 100) return Response.json({ error: 'Maximum 100 locations allowed' }, { status: 400 });
      safeBody.locations = (safeBody.locations as string[]).filter((l: unknown) => typeof l === 'string').map((l: string) => l.trim().slice(0, 200));
    }
    if (safeBody.goal !== undefined) {
      const goal = Number(safeBody.goal);
      if (isNaN(goal) || goal < 0 || goal > 100) return Response.json({ error: 'Goal must be a number between 0 and 100' }, { status: 400 });
      safeBody.goal = goal;
    }
    if (safeBody.platforms !== undefined) {
      if (!Array.isArray(safeBody.platforms)) return Response.json({ error: 'Platforms must be an array' }, { status: 400 });
      const ALLOWED_PLATFORMS = ['ChatGPT', 'Perplexity', 'Claude', 'Gemini', 'Grok', ...GOOGLE_AI_ENGINES];
      // Silently drop unknown platform values so old brand rows can still be saved.
      // Dedupe while preserving order so selection priority is kept for
      // plan-cap truncation.
      const cleaned = (safeBody.platforms as unknown[]).filter(
        (p): p is string => typeof p === 'string' && ALLOWED_PLATFORMS.includes(p)
      );
      safeBody.platforms = [...new Set(cleaned)];
    }

    // Stored as JSON arrays and read with jsonb_array_length / .map across the
    // app; a scalar here would break every prompt-quota query for the owner.
    for (const field of ['queries', 'competitors', 'nearbyAreas'] as const) {
      const v = safeBody[field];
      if (v !== undefined && (!Array.isArray(v) || v.some((x: unknown) => typeof x !== 'string'))) {
        return Response.json({ error: `${field} must be an array of strings` }, { status: 400 });
      }
    }

    // Deduplicate queries
    if (safeBody.queries && Array.isArray(safeBody.queries)) {
      const seen = new Set<string>();
      safeBody.queries = (safeBody.queries as string[]).filter((q) => {
        const lower = q.toLowerCase().trim();
        if (seen.has(lower)) return false;
        seen.add(lower);
        return true;
      });
    }

    // Account-wide tracked-prompt cap (v3 spec). The cap is the SUM
    // across every brand the owner has configured, so we add the
    // proposed query list to the rest-of-account total and reject if
    // it overflows. Excludes the current brand to avoid double-
    // counting its existing entries.
    if (safeBody.queries && limits.trackedPromptsPerAccount < 9999) {
      const otherBrandsPromptCount = await countTrackedPromptsForOwnerExcluding(ownerId, id);
      const proposedTotal = otherBrandsPromptCount + (safeBody.queries as string[]).length;
      if (proposedTotal > limits.trackedPromptsPerAccount) {
        const remaining = Math.max(0, limits.trackedPromptsPerAccount - otherBrandsPromptCount);
        return Response.json({
          error: `Your ${plan} plan allows up to ${limits.trackedPromptsPerAccount} tracked prompts across all brands. Other brands use ${otherBrandsPromptCount}, leaving ${remaining} for this brand. Upgrade for more.`,
          planLimit: true,
          trackedPromptsUsed: otherBrandsPromptCount,
          trackedPromptsLimit: limits.trackedPromptsPerAccount,
        }, { status: 403 });
      }
    }

    // Business name per tracked rival: answers are matched on it as well as
    // on the rival's web address. Only names for rivals the brand tracks
    // (after this save) are kept, so removing a rival drops its name.
    if (safeBody.competitorNames !== undefined || safeBody.competitors !== undefined) {
      const nextComps = (safeBody.competitors as string[] | undefined) ?? (Array.isArray(brand.competitors) ? brand.competitors as string[] : []);
      const names = sanitizeRivalNames(safeBody.competitorNames !== undefined ? safeBody.competitorNames : (brand as Record<string, unknown>).competitorNames, nextComps);
      if ('error' in names) return Response.json({ error: names.error }, { status: 400 });
      if (safeBody.competitorNames !== undefined || (brand as Record<string, unknown>).competitorNames !== undefined) safeBody.competitorNames = names;
    }
    if (safeBody.rivalHostOverrides !== undefined) {
      const ov = sanitizeHostOverrides(safeBody.rivalHostOverrides);
      if ('error' in ov) return Response.json({ error: ov.error }, { status: 400 });
      safeBody.rivalHostOverrides = ov;
    }

    if (safeBody.competitors && (safeBody.competitors as string[]).length > limits.competitors) {
      return Response.json({ error: limits.competitors === 0 ? 'Competitor tracking is available on Starter plans and above.' : `Your plan allows up to ${limits.competitors} competitors.`, planLimit: true }, { status: 403 });
    }

    // Validate schedule against plan limits
    if (safeBody.schedule !== undefined) {
      const scheduleHours = Number(safeBody.schedule);
      if (isNaN(scheduleHours) || scheduleHours < 1) {
        return Response.json({ error: 'Schedule must be a positive number of hours' }, { status: 400 });
      }
      if (!limits.scheduledRuns) {
        return Response.json({ error: 'Scheduled runs are not available on your plan. Upgrade to enable automatic scheduling.', planLimit: true }, { status: 403 });
      }
      if (scheduleHours < limits.minScheduleHours) {
        return Response.json({ error: `Your ${plan} plan allows a minimum schedule interval of ${limits.minScheduleHours} hours. Upgrade for more frequent runs.`, planLimit: true }, { status: 403 });
      }
    }

    const updated = { ...brand, ...safeBody, id: brand.id, userId: brand.userId };
    // shared/teamRole are per-viewer access flags added by getBrandWithAccess;
    // persisting them would make the owner's own brand read as "shared".
    const { id: _id, userId: _uid, createdAt: _ca, updatedAt: _ua, shared: _sh, teamRole: _tr, ...dataOnly } = updated as Record<string, unknown>;
    await pool.query('UPDATE brands SET data = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(dataOnly), id]);

    // The website address was added or changed: audit the new site by
    // itself. Never throws and never delays the save.
    if (safeBody.website !== undefined && updated.website && !sameWebsite(brand.website, updated.website)) {
      await autoAuditBrand(brand.userId || user.id, id, 'auto_changed');
    }

    // Keep the prompt map in step with the prompt list. Pruning is cheap
    // and runs inline; classification is an LLM call, so it goes to
    // after() - saving a prompt list must not wait on a model. Only the
    // prompts that are genuinely new get classified, which keeps the
    // common "added one prompt" edit down to a single small call.
    if (safeBody.queries !== undefined) {
      const nextQueries = (safeBody.queries as string[]) || [];
      after(async () => {
        try {
          await prunePromptMeta(id, nextQueries);
          const existing = await getPromptMeta(id);
          const fresh = nextQueries.filter(q => !existing.has(normalizePromptKey(q)));
          if (!fresh.length) return;
          const pages = await selectImportantPages(updated.website);
          const outcome = await classifyPrompts({
            tenantId: updated.userId || user.id,
            brandName: updated.name || 'the brand',
            industry: updated.industry,
            city: updated.city,
            queries: fresh,
            pages,
          });
          if (outcome.rows.length) await upsertPromptMeta(id, outcome.rows);
        } catch (e) {
          // A failed auto-classification leaves the prompts unclassified,
          // which the prompts page shows as "Ungrouped" with a rebuild
          // button. Never surface it as a brand-save failure.
          logger.warn('brands.prompt_map_sync_failed', {
            brandId: id,
            errorMessage: (e as Error).message,
          });
        }
      });
    }

    return Response.json({ brand: updated });
  } catch (e) {
    logError('brands.update_failed', e);
    return serverError({ message: 'Failed to update brand' });
  }
}

// DELETE /api/brands/:id
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;

  const { id } = await params;
  try {
    // These three are created lazily by their own ensureSchema(), so a
    // brand deleted before any of those features ever ran would hit
    // "relation does not exist" mid-transaction - and in Postgres that
    // poisons every statement after it, not just its own. Create them up
    // front, outside the transaction, so the DELETEs below are guaranteed
    // to have something to delete from.
    await ensurePromptMetaSchema();
    await ensureFanoutSchema();
    await ensureDiscoverySchema();

    // Cascading delete in a transaction to clean up all related data
    const client = await safeConnect();
    try {
      await client.query('BEGIN');
      // Verify ownership first
      const check = await client.query('SELECT id FROM brands WHERE id = $1 AND user_id = $2', [id, user.id]);
      if (!check.rows.length) {
        await client.query('ROLLBACK');
        return Response.json({ error: 'Brand not found' }, { status: 404 });
      }
      await client.query('DELETE FROM accuracy_issues WHERE brand_id = $1', [id]);
      await client.query('DELETE FROM citations WHERE brand_id = $1', [id]);
      await client.query('DELETE FROM recommendations WHERE brand_id = $1', [id]);
      await client.query('DELETE FROM brand_facts WHERE brand_id = $1', [id]);
      await client.query('DELETE FROM prompt_runs WHERE brand_id = $1', [id]);
      await client.query('DELETE FROM prompt_meta WHERE brand_id = $1', [id]);
      await client.query('DELETE FROM prompt_fanout WHERE brand_id = $1', [id]);
      await client.query('DELETE FROM prompt_discovery_jobs WHERE brand_id = $1', [id]);
      await client.query('DELETE FROM active_runs WHERE brand_id = $1', [id]);
      await client.query('DELETE FROM alert_rules WHERE brand_id = $1', [id]);
      // Client access: people invited to this client lose their login with it.
      if ((await client.query(`SELECT to_regclass('client_access_users') AS t`)).rows[0]?.t) {
        await client.query(
          `DELETE FROM user_sessions WHERE to_jsonb(user_sessions)->>'client_access_id' IN (SELECT id FROM client_access_users WHERE brand_id = $1 AND owner_id = $2)`,
          [id, user.id],
        );
        await client.query('DELETE FROM client_access_users WHERE brand_id = $1 AND owner_id = $2', [id, user.id]);
      }
      // geo_audits (+ geo_audit_results), nap_audits and report_drafts/
      // items/history/schedules are removed automatically via ON DELETE
      // CASCADE FKs on brands(id). response_cache is a shared cross-tenant
      // cache and is intentionally left intact.
      await client.query('DELETE FROM brands WHERE id = $1 AND user_id = $2', [id, user.id]);
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }
    return Response.json({ success: true });
  } catch (e) {
    logError('brands.delete_failed', e);
    return serverError({ message: 'Failed to delete brand' });
  }
}
