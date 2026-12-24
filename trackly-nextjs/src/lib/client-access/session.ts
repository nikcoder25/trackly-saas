/**
 * Access tokens for client logins.
 *
 * A client login's session row belongs to the owning account (so read routes
 * return that account's data) and carries `client_access_id`. Every place
 * that turns a session into an access token goes through `tokenForSession`,
 * so a client session can never come back as the owner's full session.
 */
import { pool } from '@/lib/db';
import { signAccessToken } from '@/lib/auth';
import { getEffectivePlan } from '@/lib/constants';
import { clientLoginById, type ClientAccessRow } from './store';

export async function ownerPlan(ownerId: string): Promise<string> {
  const r = await pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [ownerId]);
  return r.rows[0] ? getEffectivePlan(r.rows[0].plan, r.rows[0].trial_ends_at) : 'free';
}

export function clientAccessToken(row: ClientAccessRow, plan: string, sessionId: string): string {
  // role 'client' is never an admin or a normal user role.
  return signAccessToken({ id: row.owner_id, email: row.email, role: 'client', plan, sid: sessionId, ca: row.id, cb: row.brand_id });
}

/**
 * The access token for a rotated session. Null means the session may not
 * continue (a client login whose access was removed): the row is deleted.
 */
export async function tokenForSession(
  rotated: { userId: string; sessionId: string; clientAccessId?: string | null },
  user: { id: string; email: string; role?: string | null; plan: string; trial_ends_at?: unknown },
): Promise<string | null> {
  if (rotated.clientAccessId) {
    const row = await clientLoginById(rotated.clientAccessId);
    if (!row || row.owner_id !== rotated.userId) {
      await pool.query('DELETE FROM user_sessions WHERE id = $1', [rotated.sessionId]);
      return null;
    }
    return clientAccessToken(row, getEffectivePlan(user.plan, user.trial_ends_at as string | null), rotated.sessionId);
  }
  return signAccessToken({
    id: user.id, email: user.email, role: user.role || undefined,
    plan: getEffectivePlan(user.plan, user.trial_ends_at as string | null), sid: rotated.sessionId,
  });
}
