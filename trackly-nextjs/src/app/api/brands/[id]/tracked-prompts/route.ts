/**
 * The tracked prompts of ONE brand (the client picked in the sidebar).
 *
 *   GET    -> { prompts, used, limit }       this brand's prompts only
 *   POST   { prompts: string[] }             add to this brand only
 *   DELETE { prompts: string[] }             remove from this brand only
 *
 * The old Tracked Prompts page read every brand on the account through
 * GET /api/brands and wrote through /api/tracked-prompts/bulk-delete with
 * any brand id, so the v3 Prompts tab listed 7 clients' prompts at once.
 * These handlers take the brand from the URL, check the caller may edit it,
 * and never read or write another brand's list.
 *
 * Adding prompts starts no scan and spends no credits: the next scan picks
 * them up.
 */

import type { Pool } from 'pg';
import { pool, safeConnect, ensureColumns } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandLiteWithAccess } from '@/lib/helpers';
import { badRequest, logError, serverError } from '@/lib/api-error';
import { getEffectivePlan, getPlanLimits } from '@/lib/constants';
import { countTrackedPromptsForOwnerExcluding } from '@/lib/prompt-quota';
import { prunePromptMeta } from '@/lib/prompt-meta';
import { cleanPrompts, promptKey } from '@/lib/prompts-answers';

const MAX_PER_CALL = 100;

function list(v: unknown): string[] {
  return Array.isArray(v) ? (v as unknown[]).filter((q): q is string => typeof q === 'string') : [];
}

async function load(request: Request, id: string) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return { resp: authResult } as const;
  const access = await getBrandLiteWithAccess(id, authResult.id);
  if (!access) return { resp: Response.json({ error: 'Brand not found' }, { status: 404 }) } as const;
  return { user: authResult, access } as const;
}

/** Plan for the brand's owner (admins and owners manage any client freely). */
async function limitsFor(callerId: string, ownerId: string) {
  await ensureColumns();
  const [caller, owner] = await Promise.all([
    pool.query('SELECT plan, role FROM users WHERE id = $1', [callerId]),
    pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [ownerId]),
  ]);
  const privileged = caller.rows[0]?.plan === 'owner' || caller.rows[0]?.role === 'admin';
  const plan = privileged ? 'owner' : getEffectivePlan(owner.rows[0]?.plan, owner.rows[0]?.trial_ends_at);
  return { plan, limits: getPlanLimits(plan) };
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const a = await load(request, id);
    if ('resp' in a) return a.resp;
    const brand = a.access.brand as { id: string; userId: string; queries?: unknown };
    const prompts = list(brand.queries);
    const { limits } = await limitsFor(a.user.id, brand.userId);
    const others = await countTrackedPromptsForOwnerExcluding(brand.userId, id);
    return Response.json({
      brandId: id,
      prompts,
      used: others + prompts.length,
      limit: limits.trackedPromptsPerAccount >= 9999 ? null : limits.trackedPromptsPerAccount,
      canEdit: a.access.role !== 'viewer',
    });
  } catch (e) {
    logError('brands.tracked_prompts_get_failed', e, { brand_id: id });
    return serverError();
  }
}

async function readPrompts(request: Request): Promise<string[] | Response> {
  let body: { prompts?: unknown };
  try { body = await request.json(); } catch { return badRequest('Invalid JSON body'); }
  if (!Array.isArray(body.prompts) || body.prompts.length === 0) return badRequest('prompts must be a non-empty array');
  if (body.prompts.length > MAX_PER_CALL) return badRequest(`At most ${MAX_PER_CALL} prompts at a time`);
  return list(body.prompts);
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const a = await load(request, id);
    if ('resp' in a) return a.resp;
    if (a.access.role === 'viewer') return Response.json({ error: 'Viewers cannot add prompts.' }, { status: 403 });
    const input = await readPrompts(request);
    if (input instanceof Response) return input;

    const brand = a.access.brand as { id: string; userId: string };
    const { plan, limits } = await limitsFor(a.user.id, brand.userId);

    // A brand past the plan's brand limit is read-only (same rule as PUT /api/brands/:id).
    const order = await pool.query('SELECT id FROM brands WHERE user_id = $1 ORDER BY created_at, id', [brand.userId]);
    const idx = order.rows.map((r: { id: string }) => r.id).indexOf(id);
    if (idx >= limits.brands) {
      return Response.json({ error: `This client is locked on the ${plan} plan. Upgrade to add prompts.`, planLimit: true }, { status: 403 });
    }

    const client = await safeConnect();
    try {
      await client.query('BEGIN');
      const row = await client.query('SELECT data FROM brands WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, brand.userId]);
      if (!row.rows.length) { await client.query('ROLLBACK'); return Response.json({ error: 'Brand not found' }, { status: 404 }); }
      const data = (row.rows[0].data || {}) as Record<string, unknown>;
      const existing = list(data.queries);
      const { add, skipped } = cleanPrompts(input, existing);
      if (!add.length) {
        await client.query('ROLLBACK');
        return Response.json({ added: [], skipped, prompts: existing });
      }
      if (limits.trackedPromptsPerAccount < 9999) {
        const others = await countTrackedPromptsForOwnerExcluding(brand.userId, id, { pool: client as unknown as Pool });
        if (others + existing.length + add.length > limits.trackedPromptsPerAccount) {
          await client.query('ROLLBACK');
          const room = Math.max(0, limits.trackedPromptsPerAccount - others - existing.length);
          return Response.json({
            error: `Your ${plan} plan allows ${limits.trackedPromptsPerAccount} tracked prompts across all clients. There is room for ${room} more.`,
            planLimit: true,
          }, { status: 403 });
        }
      }
      const next = [...existing, ...add];
      await client.query('UPDATE brands SET data = jsonb_set(data, \'{queries}\', $1::jsonb), updated_at = NOW() WHERE id = $2 AND user_id = $3',
        [JSON.stringify(next), id, brand.userId]);
      await client.query('COMMIT');
      return Response.json({ added: add, skipped, prompts: next });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  } catch (e) {
    logError('brands.tracked_prompts_add_failed', e, { brand_id: id });
    return serverError();
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const a = await load(request, id);
    if ('resp' in a) return a.resp;
    if (a.access.role === 'viewer') return Response.json({ error: 'Viewers cannot remove prompts.' }, { status: 403 });
    const input = await readPrompts(request);
    if (input instanceof Response) return input;
    const drop = new Set(input.map(promptKey));
    const brand = a.access.brand as { id: string; userId: string };

    const client = await safeConnect();
    let next: string[] = [];
    let removed: string[] = [];
    try {
      await client.query('BEGIN');
      const row = await client.query('SELECT data FROM brands WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, brand.userId]);
      if (!row.rows.length) { await client.query('ROLLBACK'); return Response.json({ error: 'Brand not found' }, { status: 404 }); }
      const data = (row.rows[0].data || {}) as Record<string, unknown>;
      const existing = list(data.queries);
      removed = existing.filter(q => drop.has(promptKey(q)));
      next = existing.filter(q => !drop.has(promptKey(q)));
      if (removed.length) {
        await client.query('UPDATE brands SET data = jsonb_set(data, \'{queries}\', $1::jsonb), updated_at = NOW() WHERE id = $2 AND user_id = $3',
          [JSON.stringify(next), id, brand.userId]);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    if (removed.length) await prunePromptMeta(id, next);
    return Response.json({ removed, prompts: next });
  } catch (e) {
    logError('brands.tracked_prompts_remove_failed', e, { brand_id: id });
    return serverError();
  }
}
