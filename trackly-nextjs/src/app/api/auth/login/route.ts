import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import { pool, safeConnect, auditLog, ensureColumns } from '@/lib/db';
import { safeUser } from '@/lib/helpers';
import { signAccessToken, createTokenCookieHeaders, jsonWithCookies, issueSession, sessionContextFromRequest } from '@/lib/auth';
import { getEffectivePlan } from '@/lib/constants';
import { verifyTOTP, findBackupCodeIndex } from '@/lib/totp';
import { decryptValue } from '@/lib/helpers';
import { rateLimit, rateLimitResponse, getClientIp } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';
import { clientLoginByEmail, clientLoginLocked, clientSessionUser, recordClientLogin, recordClientLoginFailure } from '@/lib/client-access/store';
import { clientAccessToken, ownerPlan } from '@/lib/client-access/session';

const DUMMY_HASH = '$2a$12$000000000000000000000uGiltNn9J1kOXqSqMpNQHCbSZkHm5mZS';

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  const { email, password, totpCode } = body;

  if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
    return Response.json({ error: 'Email/username and password required' }, { status: 400 });
  }

  // IP-based rate limit to prevent brute-force across multiple accounts
  const ipRl = await rateLimit('login_ip:' + ip, 15 * 60 * 1000, 20);
  if (!ipRl.allowed) return rateLimitResponse(ipRl.retryAfter);

  // Per-account rate limit
  const accountKey = 'login_account:' + email.toString().toLowerCase().trim();
  const rl = await rateLimit(accountKey, 15 * 60 * 1000, 10);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);

  // 2FA rate limit
  if (totpCode) {
    const twoFaRl = await rateLimit('2fa:' + ip, 15 * 60 * 1000, 5);
    if (!twoFaRl.allowed) return rateLimitResponse(twoFaRl.retryAfter);
  }

  try {
    await ensureColumns();
    const isEmail = email.includes('@');
    const loginCols = 'id, email, username, name, plan, trial_ends_at, role, password_hash, api_keys, settings, email_verified, created_at, google_id, avatar_url';
    const result = isEmail
      ? await pool.query(`SELECT ${loginCols} FROM users WHERE LOWER(email) = LOWER($1)`, [email])
      : await pool.query(`SELECT ${loginCols} FROM users WHERE LOWER(username) = LOWER($1)`, [email]);

    const user = result.rows[0];

    // No account with this email: it may be a client login (an agency's
    // customer invited to one client). Same form, same errors, same limits.
    if (!user && isEmail) {
      const client = await clientLoginByEmail(email.trim());
      if (client) {
        const wait = clientLoginLocked(client);
        if (wait) return Response.json({ error: 'Invalid email or password', locked: true, retryAfter: wait }, { status: 429 });
        if (!(await bcrypt.compare(password, client.password_hash || DUMMY_HASH))) {
          await recordClientLoginFailure(client.id);
          auditLog(client.owner_id, 'client_access_login_failed', 'client_access', client.id, { ip }, ip);
          return Response.json({ error: 'Invalid email or password' }, { status: 400 });
        }
        const plan = await ownerPlan(client.owner_id);
        const { refreshToken, sessionId } = await issueSession(pool, client.owner_id, sessionContextFromRequest(request), client.id);
        const accessToken = clientAccessToken(client, plan, sessionId);
        await recordClientLogin(client.id);
        auditLog(client.owner_id, 'client_access_login', 'client_access', client.id, {}, ip);
        return jsonWithCookies({ token: accessToken, user: await clientSessionUser(client, plan) }, createTokenCookieHeaders(accessToken, refreshToken));
      }
    }

    // Check account lockout (5 failed attempts = 15 min lock)
    if (user) {
      const lockoutThreshold = 5;
      const lockoutMs = 15 * 60 * 1000;
      const failedAttempts = (user.settings as Record<string, unknown>)?.failed_login_attempts as number || 0;
      const lastFailedAt = (user.settings as Record<string, unknown>)?.last_failed_login as string;
      if (failedAttempts >= lockoutThreshold && lastFailedAt) {
        const lockedUntil = new Date(lastFailedAt).getTime() + lockoutMs;
        if (Date.now() < lockedUntil) {
          const retryAfter = Math.ceil((lockedUntil - Date.now()) / 1000);
          auditLog(user.id, 'login_locked', 'user', user.id, { failedAttempts, ip }, ip);
          return Response.json({
            error: 'Invalid email or password',
            locked: true,
            retryAfter,
          }, { status: 429 });
        }
      }
    }

    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) {
      // Track failed login attempt. Increment atomically from the row's
      // own current value (not the earlier non-locked SELECT snapshot) so
      // concurrent wrong-password requests can't all read the same count
      // and let an attacker exceed the lockout threshold before any write
      // lands. Each UPDATE locks the row, so the increments serialize.
      if (user) {
        const updated = await pool.query(
          `UPDATE users
             SET settings = settings || jsonb_build_object(
               -- Restart the count once the last failure is older than the
               -- 15-minute lockout window, so one typo after an expired
               -- lockout doesn't immediately re-lock the account.
               'failed_login_attempts', CASE
                 WHEN (settings->>'last_failed_login') IS NULL
                   OR (settings->>'last_failed_login')::timestamptz < NOW() - INTERVAL '15 minutes'
                 THEN 1
                 ELSE COALESCE((settings->>'failed_login_attempts')::int, 0) + 1
               END,
               'last_failed_login', $2::text
             )
           WHERE id = $1
           RETURNING (settings->>'failed_login_attempts')::int AS attempts`,
          [user.id, new Date().toISOString()]
        );
        const attempt = updated.rows[0]?.attempts ?? null;
        auditLog(user.id, 'login_failed', 'user', user.id, { attempt, ip }, ip);
      }
      return Response.json({ error: 'Invalid email or password' }, { status: 400 });
    }

    // Check 2FA
    const storedTotpSecret = user.settings?.totp_secret;
    if (storedTotpSecret) {
      if (!totpCode) {
        return Response.json({ requires2FA: true, message: 'Enter your 2FA code' }, { status: 202 });
      }
      const totpSecret = decryptValue(storedTotpSecret);
      if (!totpSecret) {
        // Encryption key changed or ciphertext corrupt. Treat as 2FA failure.
        return Response.json({ error: 'Invalid 2FA code' }, { status: 400 });
      }
      const backupCodes: string[] = user.settings?.totp_backup_codes || [];
      const isValidTotp = verifyTOTP(totpSecret, totpCode);
      // Support both hashed and legacy plaintext backup codes
      let backupIndex = findBackupCodeIndex(totpCode, backupCodes);
      if (backupIndex === -1) backupIndex = backupCodes.indexOf(totpCode);

      if (!isValidTotp && backupIndex === -1) {
        return Response.json({ error: 'Invalid 2FA code' }, { status: 400 });
      }

      // Consume backup code atomically
      if (backupIndex !== -1) {
        const client = await safeConnect();
        try {
          await client.query('BEGIN');
          const freshUser = await client.query('SELECT settings FROM users WHERE id = $1 FOR UPDATE', [user.id]);
          if (!freshUser.rows.length) {
            await client.query('ROLLBACK');
            return Response.json({ error: 'User not found' }, { status: 400 });
          }
          const freshCodes: string[] = freshUser.rows[0]?.settings?.totp_backup_codes || [];
          let freshIndex = findBackupCodeIndex(totpCode, freshCodes);
          if (freshIndex === -1) freshIndex = freshCodes.indexOf(totpCode);
          if (freshIndex === -1) {
            await client.query('ROLLBACK');
            return Response.json({ error: 'Backup code already used' }, { status: 400 });
          }
          const updatedCodes = [...freshCodes];
          updatedCodes.splice(freshIndex, 1);
          await client.query(
            `UPDATE users SET settings = settings || $1::jsonb WHERE id = $2`,
            [JSON.stringify({ totp_backup_codes: updatedCodes }), user.id]
          );
          await client.query('COMMIT');
        } catch (txErr) {
          await client.query('ROLLBACK').catch(() => {});
          throw txErr;
        } finally {
          client.release();
        }
      }
    }

    const effectivePlan = getEffectivePlan(user.plan, user.trial_ends_at);
    const { refreshToken, sessionId } = await issueSession(pool, user.id, sessionContextFromRequest(request));
    const accessToken = signAccessToken({ id: user.id, email: user.email, role: user.role || undefined, plan: effectivePlan, sid: sessionId });

    // Reset failed login attempts on successful login
    await pool.query(
      `UPDATE users SET settings = settings || '{"failed_login_attempts":0,"last_failed_login":null}'::jsonb WHERE id = $1`,
      [user.id]
    );

    auditLog(user.id, 'login', 'user', user.id, {}, ip);

    const cookieHeaders = createTokenCookieHeaders(accessToken, refreshToken);
    return jsonWithCookies({ token: accessToken, user: safeUser(user) }, cookieHeaders);
  } catch (e) {
    logger.error('auth.login_failed', { error: (e as Error).message });
    return Response.json({ error: 'Login failed' }, { status: 500 });
  }
}
