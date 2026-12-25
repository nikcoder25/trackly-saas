import { pool, auditLog } from '@/lib/db';
import { beforeAdminPlanChange } from '@/lib/admin-plan-change';
import { deleteUserAccount } from '@/lib/delete-user';
import { requireVerifiedAuth } from '@/lib/auth';
import { rateLimit, rateLimitResponse, getClientIp } from '@/lib/rate-limit';
import { logError, serverError } from '@/lib/api-error';
import { toAdminUserRow } from '@/lib/admin-user-row';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';

async function requireAdmin(request: Request): Promise<{ id: string; email: string } | Response> {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;
  const result = await pool.query('SELECT role FROM users WHERE id = $1', [user.id]);
  if (result.rows[0]?.role !== 'admin') {
    return Response.json({ error: 'Not found' }, { status: 404 });
  }
  return user;
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ip = getClientIp(request);
  const rl = await rateLimit('admin_edit:' + ip, 15 * 60 * 1000, 30);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);

  const adminResult = await requireAdmin(request);
  if (adminResult instanceof Response) return adminResult;
  const admin = adminResult;
  const { id } = await params;

  if (!id || typeof id !== 'string' || id.length > 50) {
    return Response.json({ error: 'Invalid user ID' }, { status: 400 });
  }

  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();

  // Enforce single admin: prevent assigning admin role to anyone
  // (admin is set via DB/env, not via API)
  if (body.role === 'admin') {
    return Response.json({ error: 'Cannot assign admin role. Only one admin is allowed, configured at database level.' }, { status: 403 });
  }

  const allowedFields = ['plan', 'role', 'email_verified'];
  const allowedPlans = ['free', 'starter', 'pro', 'agency', 'enterprise'];
  const allowedRoles = [null, '', 'user']; // admin cannot be set via API

  const updates: string[] = [];
  const values: unknown[] = [];
  let idx = 1;

  for (const field of allowedFields) {
    if (body[field] === undefined) continue;
    if (field === 'plan' && !allowedPlans.includes(body[field])) {
      return Response.json({ error: `Invalid plan: ${body[field]}` }, { status: 400 });
    }
    if (field === 'role' && !allowedRoles.includes(body[field])) {
      return Response.json({ error: 'Cannot assign this role via API' }, { status: 400 });
    }
    if (field === 'email_verified' && typeof body[field] !== 'boolean') {
      return Response.json({ error: 'email_verified must be boolean' }, { status: 400 });
    }
    updates.push(`${field} = $${idx++}`);
    values.push(body[field]);
  }

  if (updates.length === 0) return Response.json({ error: 'No valid fields' }, { status: 400 });

  try {
    // A plan change on a paying subscriber needs provider work first.
    let afterPlanChange: (() => Promise<void>) | null = null;
    if (body.plan !== undefined) {
      const change = await beforeAdminPlanChange({
        userId: id, newPlan: body.plan, confirmCancel: body.confirmCancelSubscription === true, adminId: admin.id,
      });
      if (!change.proceed) return change.response;
      afterPlanChange = change.after;
    }
    values.push(id);
    await pool.query(`UPDATE users SET ${updates.join(', ')} WHERE id = $${idx}`, values);
    if (afterPlanChange) await afterPlanChange();
    const result = await pool.query('SELECT id, email, username, name, plan, trial_ends_at, role, email_verified, created_at FROM users WHERE id = $1', [id]);
    if (!result.rows.length) return Response.json({ error: 'User not found' }, { status: 404 });

    // Audit log admin action
    const changes: Record<string, unknown> = {};
    for (const field of allowedFields) { if (body[field] !== undefined) changes[field] = body[field]; }
    auditLog(admin.id, 'admin_update_user', 'user', id, { changes, targetEmail: result.rows[0].email }, ip);

    return Response.json({ user: toAdminUserRow(result.rows[0]) });
  } catch (e) {
    logError('admin.users.update_failed', e, { target_user_id: id });
    return serverError({ message: 'Failed to update user' });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ip = getClientIp(request);
  const rl = await rateLimit('admin_delete:' + ip, 15 * 60 * 1000, 10);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);

  const adminResult = await requireAdmin(request);
  if (adminResult instanceof Response) return adminResult;
  const admin = adminResult;
  const { id } = await params;

  if (!id || typeof id !== 'string' || id.length > 50) {
    return Response.json({ error: 'Invalid user ID' }, { status: 400 });
  }
  if (id === admin.id) return Response.json({ error: 'Cannot delete yourself' }, { status: 400 });

  // Prevent deleting other admins
  const targetUser = await pool.query('SELECT role FROM users WHERE id = $1', [id]);
  if (targetUser.rows[0]?.role === 'admin') {
    return Response.json({ error: 'Cannot delete admin user' }, { status: 403 });
  }

  try {
    // Get user info before deletion for audit log
    const userInfo = await pool.query('SELECT email, name, plan FROM users WHERE id = $1', [id]);
    if (!userInfo.rows.length) return Response.json({ error: 'User not found' }, { status: 404 });

    // Cancels the Dodo subscription first, then deletes every user- and
    // brand-owned row in one transaction (audit_logs are kept).
    const deleted = await deleteUserAccount(id);
    if (!deleted.ok) return Response.json({ error: deleted.error }, { status: deleted.status });

    auditLog(admin.id, 'admin_delete_user', 'user', id, {
      deletedEmail: userInfo.rows[0]?.email,
      deletedName: userInfo.rows[0]?.name,
      deletedPlan: userInfo.rows[0]?.plan,
      cancelledSubscriptionId: deleted.cancelledSubscriptionId,
    }, ip);

    return Response.json({ success: true });
  } catch (e) {
    logError('admin.users.delete_failed', e, { target_user_id: id });
    return serverError({ message: 'Failed to delete user' });
  }
}
