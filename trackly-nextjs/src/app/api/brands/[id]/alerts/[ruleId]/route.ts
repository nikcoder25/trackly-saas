import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandWithAccess } from '@/lib/helpers';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';
import { logError, serverError } from '@/lib/api-error';
import { AI_ALERT_CHANNELS, AI_ALERT_CONDITIONS } from '@/lib/ai-alerts';

/**
 * One alert rule of ONE client. The rule must belong to the client in the
 * URL: a rule id from another client is "not found", whoever owns it.
 * Settings > Alerts uses this so the page can only touch the selected client.
 */
async function load(request: Request, params: Promise<{ id: string; ruleId: string }>) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return { error: authResult };
  const { id: brandId, ruleId } = await params;
  const access = await getBrandWithAccess(brandId, authResult.id);
  if (!access) return { error: Response.json({ error: 'Brand not found' }, { status: 404 }) };
  if (access.role === 'viewer') return { error: Response.json({ error: 'Viewers cannot change alerts' }, { status: 403 }) };
  const row = await pool.query('SELECT id, action_params FROM alert_rules WHERE id = $1 AND brand_id = $2', [ruleId, brandId]);
  if (!row.rows.length) return { error: Response.json({ error: 'Alert not found' }, { status: 404 }) };
  return { brandId, ruleId, actionParams: (row.rows[0].action_params || {}) as Record<string, unknown> };
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string; ruleId: string }> }) {
  const ctx = await load(request, params);
  if ('error' in ctx) return ctx.error;
  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();

  const fields: string[] = [];
  const values: unknown[] = [];
  let i = 1;
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 200) return Response.json({ error: 'Name must be 1-200 characters' }, { status: 400 });
    fields.push(`name = $${i++}`); values.push(body.name.trim());
  }
  if (body.condition !== undefined) {
    if (!(AI_ALERT_CONDITIONS as readonly string[]).includes(String(body.condition))) return Response.json({ error: 'Unknown condition' }, { status: 400 });
    fields.push(`condition_type = $${i++}`); values.push(body.condition);
  }
  if (body.threshold !== undefined) {
    const t = Number(body.threshold);
    if (!Number.isFinite(t) || t < 0 || t > 100) return Response.json({ error: 'Threshold must be 0 to 100' }, { status: 400 });
    fields.push(`condition_params = $${i++}`); values.push(JSON.stringify({ threshold: Math.round(t) }));
  }
  if (body.channels !== undefined) {
    if (!Array.isArray(body.channels)) return Response.json({ error: 'channels must be a list' }, { status: 400 });
    const channels = AI_ALERT_CHANNELS.filter(c => (body.channels as unknown[]).includes(c));
    fields.push(`action_params = $${i++}`); values.push(JSON.stringify({ ...ctx.actionParams, channels }));
  }
  if (body.cooldown !== undefined) {
    const c = Number(body.cooldown);
    if (!Number.isInteger(c) || c < 1 || c > 720) return Response.json({ error: 'Cooldown must be 1 to 720 hours' }, { status: 400 });
    fields.push(`cooldown_hours = $${i++}`); values.push(c);
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') return Response.json({ error: 'enabled must be true or false' }, { status: 400 });
    fields.push(`enabled = $${i++}`); values.push(body.enabled);
    fields.push(body.enabled ? 'turned_on_at = COALESCE(turned_on_at, NOW())' : 'turned_on_at = NULL');
  }
  if (!fields.length) return Response.json({ error: 'No fields to update' }, { status: 400 });

  try {
    values.push(ctx.ruleId, ctx.brandId);
    await pool.query(`UPDATE alert_rules SET ${fields.join(', ')} WHERE id = $${i} AND brand_id = $${i + 1}`, values);
    return Response.json({ ok: true });
  } catch (e) {
    logError('alerts.brand_update_failed', e, { alert_id: ctx.ruleId });
    return serverError({ message: 'Failed to update alert' });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string; ruleId: string }> }) {
  const ctx = await load(request, params);
  if ('error' in ctx) return ctx.error;
  try {
    await pool.query('DELETE FROM alert_rules WHERE id = $1 AND brand_id = $2', [ctx.ruleId, ctx.brandId]);
    return Response.json({ ok: true });
  } catch (e) {
    logError('alerts.brand_delete_failed', e, { alert_id: ctx.ruleId });
    return serverError({ message: 'Failed to delete alert' });
  }
}
