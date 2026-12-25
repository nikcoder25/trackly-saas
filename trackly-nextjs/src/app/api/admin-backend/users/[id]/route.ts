import { pool, auditLog } from '@/lib/db';
import { beforeAdminPlanChange } from '@/lib/admin-plan-change';
import { requireAdmin } from '@/lib/admin-auth';
import { revokeAllSessions, validatePasswordComplexity } from '@/lib/auth';
import { redactPasswordForAudit } from '@/lib/audit-redact';
import bcrypt from 'bcryptjs';
import { logError, serverError } from '@/lib/api-error';
import { getClientIp } from '@/lib/rate-limit';
import { deleteUserAccount } from '@/lib/delete-user';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin(request);
  if (admin instanceof Response) return admin;

  const { id } = await params;

  try {
    const result = await pool.query(`
      SELECT u.id, u.email, u.username, u.name, u.plan, u.role, u.email_verified, u.created_at,
        u.settings->>'subscription_id' AS subscription_id,
        u.settings->>'totp_secret' IS NOT NULL AS totp_enabled,
        u.google_id IS NOT NULL AS has_google,
        (SELECT COUNT(*)::int FROM brands WHERE user_id = u.id) AS brand_count,
        (SELECT json_agg(json_build_object('id', b.id, 'name', b.data->>'name', 'created_at', b.created_at))
         FROM brands b WHERE b.user_id = u.id) AS brands,
        (SELECT COUNT(*)::int FROM prompt_runs WHERE brand_id IN (SELECT id FROM brands WHERE user_id = u.id)) AS total_queries,
        (SELECT COALESCE(SUM(cost), 0)::numeric FROM api_logs WHERE user_id = u.id) AS total_cost
      FROM users u WHERE u.id = $1
    `, [id]);

    if (!result.rows.length) {
      return Response.json({ error: 'User not found' }, { status: 404 });
    }

    // Recent activity
    const activity = await pool.query(`
      SELECT action, target_type, details, ip, created_at
      FROM audit_logs WHERE user_id = $1
      ORDER BY created_at DESC LIMIT 20
    `, [id]);

    return Response.json({
      user: result.rows[0],
      recentActivity: activity.rows,
    });
  } catch (e) {
    logError('admin_backend.users.detail_failed', e);
    return serverError({ message: 'Failed to load user' });
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin(request);
  if (admin instanceof Response) return admin;

  const { id } = await params;
  const ip = getClientIp(request);

  try {
    const body = await readJsonObject(request);
    if (!body) return invalidJsonBody();
    const updates: string[] = [];
    const values: unknown[] = [];
    let idx = 1;

    if (body.plan) {
      const validPlans = ['free', 'starter', 'pro', 'agency', 'enterprise', 'owner'];
      if (!validPlans.includes(body.plan)) {
        return Response.json({ error: 'Invalid plan' }, { status: 400 });
      }
      updates.push(`plan = $${idx++}`);
      values.push(body.plan);
    }

    if (body.name !== undefined) {
      updates.push(`name = $${idx++}`);
      values.push(body.name || null);
    }

    let emailChanged = false;
    if (body.email !== undefined) {
      const normalized = typeof body.email === 'string' ? body.email.toLowerCase().trim() : '';
      if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
        return Response.json({ error: 'Invalid email' }, { status: 400 });
      }
      const collision = await pool.query(
        'SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND id <> $2 LIMIT 1',
        [normalized, id]
      );
      if (collision.rows.length) {
        return Response.json({ error: 'Email already in use' }, { status: 409 });
      }
      updates.push(`email = $${idx++}`);
      values.push(normalized);
      emailChanged = true;
    }

    if (typeof body.email_verified === 'boolean') {
      updates.push(`email_verified = $${idx++}`);
      values.push(body.email_verified);
    }

    let passwordChanged = false;
    if (body.password !== undefined && body.password !== null && body.password !== '') {
      // Same rules as signup. A non-string used to reach bcrypt and 500.
      if (typeof body.password !== 'string') {
        return Response.json({ error: 'Invalid password' }, { status: 400 });
      }
      const pwError = validatePasswordComplexity(body.password);
      if (pwError) return Response.json({ error: pwError }, { status: 400 });
      const hash = await bcrypt.hash(body.password, 12);
      updates.push(`password_hash = $${idx++}`);
      values.push(hash);
      passwordChanged = true;
    }

    if (!updates.length) {
      return Response.json({ error: 'No valid fields to update' }, { status: 400 });
    }

    // A plan change on a paying subscriber needs provider work first.
    let afterPlanChange: (() => Promise<void>) | null = null;
    if (body.plan) {
      const change = await beforeAdminPlanChange({
        userId: id, newPlan: body.plan, confirmCancel: body.confirmCancelSubscription === true, adminId: admin.id,
      });
      if (!change.proceed) return change.response;
      afterPlanChange = change.after;
    }

    values.push(id);
    const result = await pool.query(
      `UPDATE users SET ${updates.join(', ')} WHERE id = $${idx}
       RETURNING id, email, name, plan, role, email_verified`,
      values
    );

    if (!result.rows.length) {
      return Response.json({ error: 'User not found' }, { status: 404 });
    }
    if (afterPlanChange) await afterPlanChange();

    // Credential-changing edits by an admin must invalidate the target user's
    // live refresh tokens. Otherwise a stolen admin session can rotate a
    // victim's email/password and the old refresh cookie on the attacker's
    // box stays valid.
    if (emailChanged || passwordChanged) {
      await revokeAllSessions(pool, id);
    }

    // Never write the new plaintext password into the audit log.
    auditLog(admin.id, 'admin_update_user', 'user', id, redactPasswordForAudit(body), ip);

    return Response.json({ user: result.rows[0] });
  } catch (e) {
    logError('admin_backend.users.update_failed', e);
    return serverError({ message: 'Failed to update user' });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin(request);
  if (admin instanceof Response) return admin;

  const { id } = await params;
  const ip = getClientIp(request);

  if (id === admin.id) {
    return Response.json({ error: 'Cannot delete your own account' }, { status: 400 });
  }

  try {
    const userResult = await pool.query('SELECT email, role FROM users WHERE id = $1', [id]);
    if (!userResult.rows.length) {
      return Response.json({ error: 'User not found' }, { status: 404 });
    }
    if (userResult.rows[0].role === 'admin') {
      return Response.json({ error: 'Cannot delete admin users' }, { status: 403 });
    }

    // Cancels the Dodo subscription first, then deletes every user- and
    // brand-owned row in one transaction. audit_logs are kept: wiping the
    // deleted user's audit trail would destroy the record of what happened.
    const deleted = await deleteUserAccount(id);
    if (!deleted.ok) return Response.json({ error: deleted.error }, { status: deleted.status });

    auditLog(admin.id, 'admin_delete_user', 'user', id, {
      email: userResult.rows[0].email,
      cancelledSubscriptionId: deleted.cancelledSubscriptionId,
    }, ip);

    return Response.json({ success: true });
  } catch (e) {
    logError('admin_backend.users.delete_failed', e);
    return serverError({ message: 'Failed to delete user' });
  }
}
