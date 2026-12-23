/**
 * Settings > Client details for ONE client (the one picked top-left).
 *
 *   GET -> the client's saved details, the engines it is really scanned on
 *          and the limits that apply, from the light brand row (no history).
 *
 * Saving goes through PUT /api/brands/:id, which is scoped the same way.
 * Engines come from lib/brand-engines, the same function the MCP get_brand
 * tool uses, so the page, the API and the MCP agree.
 */
import { pool, ensureColumns } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandLiteWithAccess } from '@/lib/helpers';
import { logError, serverError } from '@/lib/api-error';
import { getEffectivePlan, getPlanLimits } from '@/lib/constants';
import { engineState } from '@/lib/brand-engines';
import { needsName } from '@/lib/rivals';

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const { id } = await params;
  try {
    const access = await getBrandLiteWithAccess(id, authResult.id);
    if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
    const b = access.brand as Record<string, unknown> & { id: string; userId: string };

    await ensureColumns();
    const [caller, owner] = await Promise.all([
      pool.query('SELECT plan, role FROM users WHERE id = $1', [authResult.id]),
      pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [b.userId]),
    ]);
    const privileged = caller.rows[0]?.plan === 'owner' || caller.rows[0]?.role === 'admin';
    const ownerPlan = getEffectivePlan(owner.rows[0]?.plan, owner.rows[0]?.trial_ends_at);
    const limitPlan = privileged ? 'owner' : ownerPlan;
    const limits = getPlanLimits(limitPlan);

    const competitors = strs(b.competitors);
    const names = (b.competitorNames && typeof b.competitorNames === 'object' ? b.competitorNames : {}) as Record<string, string>;
    const goal = typeof b.goal === 'number' && Number.isFinite(b.goal) ? b.goal : null;

    return Response.json({
      brandId: b.id,
      name: typeof b.name === 'string' ? b.name : '',
      website: typeof b.website === 'string' ? b.website : '',
      industry: typeof b.industry === 'string' ? b.industry : '',
      city: typeof b.city === 'string' ? b.city : '',
      country: typeof b.country === 'string' ? b.country : '',
      nearbyAreas: strs(b.nearbyAreas),
      aliases: strs(b.aliases),
      competitors,
      competitorNames: names,
      rivals: competitors.map(value => ({ value, needsName: needsName(value, names) })),
      goal,
      platforms: strs(b.platforms),
      engines: engineState(b.platforms, ownerPlan, limitPlan),
      limits: {
        competitors: limits.competitors >= 9999 ? null : limits.competitors,
      },
      webhookUrl: typeof b.webhookUrl === 'string' ? b.webhookUrl : '',
      canEdit: access.role !== 'viewer',
      // DELETE /api/brands/:id only lets the brand's owner delete it.
      canDelete: b.userId === authResult.id,
    });
  } catch (e) {
    logError('brands.settings_get_failed', e, { brand_id: id });
    return serverError();
  }
}
