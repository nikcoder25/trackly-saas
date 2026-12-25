/**
 * POST /api/site-audits/:id/fixes  { brandId, checkId }
 * "Add to fixes": puts one audit finding into this client's Fixes to make.
 * Only when a person presses the button: an audit never adds fixes by
 * itself. A finding that is already open in Fixes is not added twice.
 */
import { pool } from '@/lib/db';
import { uid } from '@/lib/helpers';
import { logError } from '@/lib/api-error';
import { getPlanLimits, getEffectivePlan, hasFixesAccess } from '@/lib/constants';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';
import { auditCaller } from '@/lib/site-audit/http';
import { CHECKS } from '@/lib/site-audit/checks';
import { getAudit } from '@/lib/site-audit/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  const c = await auditCaller(request, { brandId: body.brandId });
  if (c instanceof Response) return c;
  if (!c.canRun || !c.target.brandId) return Response.json({ error: 'You cannot add fixes for this client.' }, { status: 403 });
  const brandId = c.target.brandId;
  const { id } = await params;
  const checkId = typeof body.checkId === 'string' ? body.checkId : '';
  const def = CHECKS.find(d => d.id === checkId);
  if (!def) return Response.json({ error: 'Unknown check' }, { status: 400 });

  try {
    const planRow = await pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [c.target.userId]);
    const plan = getEffectivePlan(planRow.rows[0]?.plan || 'free', planRow.rows[0]?.trial_ends_at);
    if (!hasFixesAccess(plan)) {
      return Response.json({ error: 'Fixes to make are available on Starter plans and above.', planLimit: true }, { status: 403 });
    }
    const audit = await getAudit(c.target, id);
    const check = audit?.summary?.checks.find(ch => ch.id === checkId);
    if (!audit || !check) return Response.json({ error: 'Audit not found' }, { status: 404 });
    if (check.status !== 'error' && check.status !== 'warning') return Response.json({ error: 'This check has nothing to fix.' }, { status: 400 });

    // Guarded insert: a double click cannot create two rows.
    const r = await pool.query(
      `INSERT INTO recommendations (id, brand_id, prompt, type, severity, title, description, playbook_id, payload, status)
       SELECT $1, $2, $3, 'site_audit', $4, $5, $6, NULL, $7, 'open'
        WHERE NOT EXISTS (SELECT 1 FROM recommendations WHERE brand_id = $2 AND type = 'site_audit' AND prompt = $3 AND status IN ('open','in_progress'))
       RETURNING id`,
      [uid(), brandId, checkId, def.weight === 3 ? 'high' : def.weight === 2 ? 'medium' : 'low', check.summary.slice(0, 300),
        `${def.fix} ${def.why}`,
        JSON.stringify({ from: 'site_audit', auditId: audit.id, checkId, label: def.label, done: def.done, pages: check.pages.length, urls: check.pages.slice(0, 10).map(p => p.url) })]);
    return Response.json({ brandId, checkId, added: r.rows.length > 0 });
  } catch (e) {
    logError('site_audits.add_fix_failed', e);
    return Response.json({ error: 'Failed to add the fix' }, { status: 500 });
  }
}
