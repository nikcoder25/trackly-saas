/**
 * Client access: an agency invites its customer, by email, to ONE client.
 * The customer sets a password from a single-use link and then signs in at
 * the normal login. They can read that client and nothing else
 * (lib/client-access/guard.ts is the rule).
 *
 * Storage is one new table and one new nullable column. No existing row is
 * changed. The older rank-only links (rt_client_users, /client/<token>)
 * are a separate thing and keep working.
 */
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { pool } from '@/lib/db';
import { schemaOnce } from '@/lib/schema-once';
import { hashToken } from '@/lib/auth';
import { uid } from '@/lib/helpers';
import { enqueueEmail } from '@/lib/email';
import { escapeHtml } from '@/lib/sanitize';
import { getBranding, logoSrc } from '@/lib/rank-tracking/reports';

/** How long an invite link works. */
export const INVITE_TTL_DAYS = 7;
/** Seats per client. Not limited: a price or a cap is the owner's call. */
export const CLIENT_SEAT_LIMIT: number | null = null;

export const ensureClientAccessSchema: () => Promise<void> = schemaOnce(async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS client_access_users (
      id                TEXT PRIMARY KEY,
      owner_id          TEXT NOT NULL,
      brand_id          TEXT NOT NULL,
      email             TEXT NOT NULL,
      name              TEXT NOT NULL DEFAULT '',
      password_hash     TEXT,
      status            TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','removed')),
      invite_token_hash TEXT,
      invite_expires_at TIMESTAMPTZ,
      invited_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      accepted_at       TIMESTAMPTZ,
      last_login_at     TIMESTAMPTZ,
      failed_attempts   INT NOT NULL DEFAULT 0,
      last_failed_at    TIMESTAMPTZ,
      removed_at        TIMESTAMPTZ,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS client_access_users_brand_idx ON client_access_users(owner_id, brand_id);
    CREATE UNIQUE INDEX IF NOT EXISTS client_access_users_email_live ON client_access_users(LOWER(email)) WHERE status <> 'removed';
    CREATE UNIQUE INDEX IF NOT EXISTS client_access_users_token ON client_access_users(invite_token_hash) WHERE invite_token_hash IS NOT NULL;
    ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS client_access_id TEXT;
    CREATE INDEX IF NOT EXISTS user_sessions_client_access_idx ON user_sessions(client_access_id) WHERE client_access_id IS NOT NULL;
  `);
});

export interface ClientAccessRow {
  id: string; owner_id: string; brand_id: string; email: string; name: string; password_hash: string | null;
  status: 'invited' | 'active' | 'removed'; invite_expires_at: Date | null; invited_at: Date; accepted_at: Date | null;
  last_login_at: Date | null; failed_attempts: number; last_failed_at: Date | null;
}
export interface ClientAccessPerson {
  id: string; email: string; name: string; status: 'invited' | 'active'; invitedAt: string; lastSignInAt: string | null;
  /** An invite that can no longer be used: press Resend. */
  inviteExpired: boolean;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

function baseUrl(request?: Request): string {
  const env = process.env.APP_URL;
  if (env) return env.replace(/\/+$/, '');
  if (request) return new URL(request.url).origin;
  return 'https://livesov.com';
}

function newInvite(): { token: string; hash: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

async function ownedBrand(ownerId: string, brandId: string): Promise<{ name: string } | null> {
  const r = await pool.query(`SELECT data->>'name' AS name FROM brands WHERE id = $1 AND user_id = $2`, [brandId, ownerId]);
  return r.rows[0] ? { name: String(r.rows[0].name || 'your business') } : null;
}

/** People with access to one client, newest first. Removed people are not listed. */
export async function listClientAccess(ownerId: string, brandId: string): Promise<ClientAccessPerson[]> {
  await ensureClientAccessSchema();
  const r = await pool.query<ClientAccessRow>(
    `SELECT * FROM client_access_users WHERE owner_id = $1 AND brand_id = $2 AND status <> 'removed' ORDER BY created_at DESC`, [ownerId, brandId]);
  return r.rows.map(x => ({
    id: x.id, email: x.email, name: x.name, status: x.status as 'invited' | 'active', invitedAt: iso(x.invited_at) as string, lastSignInAt: iso(x.last_login_at),
    inviteExpired: x.status === 'invited' && (!x.invite_expires_at || new Date(x.invite_expires_at).getTime() < Date.now()),
  }));
}

async function sendInvite(ownerId: string, to: string, brandName: string, token: string, again: boolean, request?: Request): Promise<void> {
  const brand = await getBranding(ownerId);
  const from = brand.agencyName || 'Your agency';
  const url = `${baseUrl(request)}/client-access/accept?token=${encodeURIComponent(token)}`;
  // The only place this feature sends mail. It runs when the owner presses
  // Invite or Resend, never on build, deploy or a schedule. enqueueEmail
  // throws under LIVESOV_EMAIL_GUARD=fail, so a test can never send one.
  await enqueueEmail({
    to,
    subject: `${from} invited you to see ${brandName} on Livesov`,
    html: `<p>${escapeHtml(from)} gave you access to the results for ${escapeHtml(brandName)}.</p>`
      + `<p><a href="${url}">${again ? 'Set your password' : 'Accept the invite and set your password'}</a></p>`
      + `<p style="color:#475569;font-size:13px">This link works once and for ${INVITE_TTL_DAYS} days. After that you sign in with this email address at ${escapeHtml(baseUrl(request))}/login.</p>`,
    text: `${from} gave you access to the results for ${brandName}. Set your password: ${url} (works once, for ${INVITE_TTL_DAYS} days).`,
    templateKey: 'client_access_invite',
  });
}

export type InviteResult = { ok: true; person: ClientAccessPerson } | { ok: false; status: number; error: string };

/** Invite one person to one client. Sends the invite email. */
export async function inviteClient(ownerId: string, brandId: string, input: { email: unknown; name?: unknown }, request?: Request): Promise<InviteResult> {
  await ensureClientAccessSchema();
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase().slice(0, 200) : '';
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 120) : '';
  if (!EMAIL_RE.test(email)) return { ok: false, status: 400, error: 'That email address does not look right.' };
  const brand = await ownedBrand(ownerId, brandId);
  if (!brand) return { ok: false, status: 404, error: 'Client not found' };
  const account = await pool.query(`SELECT 1 FROM users WHERE LOWER(email) = $1`, [email]);
  if (account.rows.length) return { ok: false, status: 409, error: 'This email already has its own Livesov account. Use another email address for client access.' };
  const live = await pool.query<ClientAccessRow>(`SELECT * FROM client_access_users WHERE LOWER(email) = $1 AND status <> 'removed'`, [email]);
  if (live.rows.length) {
    const mine = live.rows[0].owner_id === ownerId && live.rows[0].brand_id === brandId;
    return { ok: false, status: 409, error: mine ? 'This person already has access. Use Resend to send the link again.' : 'This email already has client access to another client. One email can see one client.' };
  }
  const { token, hash } = newInvite();
  const id = uid();
  try {
    await pool.query(
      `INSERT INTO client_access_users (id, owner_id, brand_id, email, name, invite_token_hash, invite_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW() + make_interval(days => $7))`,
      [id, ownerId, brandId, email, name, hash, INVITE_TTL_DAYS]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') return { ok: false, status: 409, error: 'This person already has access.' };
    throw e;
  }
  try {
    await sendInvite(ownerId, email, brand.name, token, false, request);
  } catch (e) {
    // No invite went out: do not leave a person listed as invited.
    await pool.query(`DELETE FROM client_access_users WHERE id = $1`, [id]);
    throw e;
  }
  const person = (await listClientAccess(ownerId, brandId)).find(p => p.id === id)!;
  return { ok: true, person };
}

/** A fresh single-use link for a person already listed. The old link stops working. */
export async function resendInvite(ownerId: string, brandId: string, id: string, request?: Request): Promise<InviteResult> {
  await ensureClientAccessSchema();
  const brand = await ownedBrand(ownerId, brandId);
  const row = (await pool.query<ClientAccessRow>(
    `SELECT * FROM client_access_users WHERE id = $1 AND owner_id = $2 AND brand_id = $3 AND status <> 'removed'`, [id, ownerId, brandId])).rows[0];
  if (!brand || !row) return { ok: false, status: 404, error: 'Person not found' };
  const { token, hash } = newInvite();
  const before = await pool.query(`SELECT invite_token_hash, invite_expires_at FROM client_access_users WHERE id = $1`, [id]);
  await pool.query(`UPDATE client_access_users SET invite_token_hash = $2, invite_expires_at = NOW() + make_interval(days => $3), invited_at = NOW() WHERE id = $1`, [id, hash, INVITE_TTL_DAYS]);
  try {
    await sendInvite(ownerId, row.email, brand.name, token, row.status === 'active', request);
  } catch (e) {
    await pool.query(`UPDATE client_access_users SET invite_token_hash = $2, invite_expires_at = $3 WHERE id = $1`, [id, before.rows[0]?.invite_token_hash ?? null, before.rows[0]?.invite_expires_at ?? null]);
    throw e;
  }
  const person = (await listClientAccess(ownerId, brandId)).find(p => p.id === id)!;
  return { ok: true, person };
}

/** Remove a person. Their sessions end at once and their link and password stop working. */
export async function removeClientAccess(ownerId: string, brandId: string, id: string): Promise<boolean> {
  await ensureClientAccessSchema();
  const r = await pool.query(
    `UPDATE client_access_users SET status = 'removed', removed_at = NOW(), invite_token_hash = NULL, invite_expires_at = NULL, password_hash = NULL
      WHERE id = $1 AND owner_id = $2 AND brand_id = $3 AND status <> 'removed'`, [id, ownerId, brandId]);
  if (!(r.rowCount || 0)) return false;
  await pool.query(`DELETE FROM user_sessions WHERE client_access_id = $1`, [id]);
  return true;
}

/** The invite a link belongs to, when it can still be used. */
export async function inviteByToken(token: unknown): Promise<{ email: string; clientName: string; agencyName: string; hasPassword: boolean } | null> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
  await ensureClientAccessSchema();
  const r = await pool.query(
    `SELECT c.email, c.owner_id, c.password_hash, b.data->>'name' AS brand FROM client_access_users c JOIN brands b ON b.id = c.brand_id AND b.user_id = c.owner_id
      WHERE c.invite_token_hash = $1 AND c.status <> 'removed' AND c.invite_expires_at > NOW()`, [hashToken(token)]);
  const row = r.rows[0];
  if (!row) return null;
  const brand = await getBranding(row.owner_id);
  return { email: row.email, clientName: String(row.brand || ''), agencyName: brand.agencyName || '', hasPassword: !!row.password_hash };
}

/** Set the password from an invite link. The link is used up. */
export async function acceptInvite(token: unknown, password: string): Promise<{ email: string } | null> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
  await ensureClientAccessSchema();
  const hash = await bcrypt.hash(password, 12);
  // One statement: the link is matched and burned together, so it works once.
  const r = await pool.query(
    `UPDATE client_access_users c SET password_hash = $2, status = 'active', accepted_at = COALESCE(accepted_at, NOW()),
            invite_token_hash = NULL, invite_expires_at = NULL, failed_attempts = 0, last_failed_at = NULL
      WHERE c.invite_token_hash = $1 AND c.status <> 'removed' AND c.invite_expires_at > NOW()
        AND EXISTS (SELECT 1 FROM brands b WHERE b.id = c.brand_id AND b.user_id = c.owner_id)
      RETURNING c.id, c.email`, [hashToken(token), hash]);
  if (!r.rows[0]) return null;
  // A new password ends the sessions opened with the old one.
  await pool.query(`DELETE FROM user_sessions WHERE client_access_id = $1`, [r.rows[0].id]);
  return { email: r.rows[0].email };
}

/** The active client login for an email, for the normal login form. */
export async function clientLoginByEmail(email: string): Promise<ClientAccessRow | null> {
  await ensureClientAccessSchema();
  const r = await pool.query<ClientAccessRow>(
    `SELECT c.* FROM client_access_users c JOIN brands b ON b.id = c.brand_id AND b.user_id = c.owner_id
      WHERE LOWER(c.email) = LOWER($1) AND c.status = 'active' AND c.password_hash IS NOT NULL`, [email]);
  return r.rows[0] || null;
}

export async function clientLoginById(id: string): Promise<ClientAccessRow | null> {
  await ensureClientAccessSchema();
  const r = await pool.query<ClientAccessRow>(
    `SELECT c.* FROM client_access_users c JOIN brands b ON b.id = c.brand_id AND b.user_id = c.owner_id WHERE c.id = $1 AND c.status = 'active'`, [id]);
  return r.rows[0] || null;
}

const LOCK_AFTER = 5;
const LOCK_MS = 15 * 60 * 1000;
export function clientLoginLocked(row: Pick<ClientAccessRow, 'failed_attempts' | 'last_failed_at'>): number {
  if (row.failed_attempts < LOCK_AFTER || !row.last_failed_at) return 0;
  const until = new Date(row.last_failed_at).getTime() + LOCK_MS;
  return until > Date.now() ? Math.ceil((until - Date.now()) / 1000) : 0;
}
export async function recordClientLoginFailure(id: string): Promise<void> {
  await pool.query(
    `UPDATE client_access_users SET failed_attempts = CASE WHEN last_failed_at IS NULL OR last_failed_at < NOW() - INTERVAL '15 minutes' THEN 1 ELSE failed_attempts + 1 END, last_failed_at = NOW() WHERE id = $1`, [id]);
}
export async function recordClientLogin(id: string): Promise<void> {
  await pool.query(`UPDATE client_access_users SET last_login_at = NOW(), failed_attempts = 0, last_failed_at = NULL WHERE id = $1`, [id]);
}

/** What the client login's own session says about itself (GET /api/auth/me). */
export async function clientSessionUser(row: ClientAccessRow, ownerPlan: string) {
  const brand = await getBranding(row.owner_id);
  const b = await pool.query(`SELECT data->>'name' AS name FROM brands WHERE id = $1`, [row.brand_id]);
  return {
    id: `client:${row.id}`, email: row.email, username: null, name: row.name || row.email, plan: ownerPlan, rawPlan: ownerPlan, trialEndsAt: null,
    role: 'client', createdAt: iso(row.invited_at), emailVerified: true, avatarUrl: null, hasGoogle: false, hasKeys: [], settings: {},
    clientAccess: {
      brandId: row.brand_id, clientName: String(b.rows[0]?.name || ''),
      agency: { name: brand.agencyName || '', logoSrc: logoSrc(row.owner_id, brand.logoUrl), color: brand.primaryColor },
    },
  };
}
