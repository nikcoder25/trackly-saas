import { NextRequest } from 'next/server';
import { signupPlanFor, recordTrialUsed } from '@/lib/trial-once';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { usernameBase } from '@/lib/username';
import { pool, auditLog, ensureColumns } from '@/lib/db';
import { uid, safeUser, normaliseEmail } from '@/lib/helpers';
import { signAccessToken, createTokenCookieHeaders, jsonWithCookies, validatePasswordComplexity, issueSession, sessionContextFromRequest } from '@/lib/auth';
import { getPlanLimits, AUTH, TRIAL_INITIAL_UNVERIFIED_MS } from '@/lib/constants';
import { sendVerificationEmail } from '@/lib/email';
import { rateLimit, rateLimitResponse, getClientIp } from '@/lib/rate-limit';
import { runSignupAbuseChecks, logSuspiciousSignupPattern } from '@/lib/anti-abuse';
import { recordSignupAttribution } from '@/lib/attribution-server';
import { logger } from '@/lib/logger';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';

// ─── Anti-spam helpers ──────────────────────────────────────────

function isGibberishName(name: string): boolean {
  if (!name || name.length < 4) return false;
  const cleaned = name.replace(/[^a-zA-Z]/g, '').toLowerCase();
  if (cleaned.length < 4) return false;
  const vowels = (cleaned.match(/[aeiou]/g) || []).length;
  if (vowels / cleaned.length < 0.15) return true;
  if (/[^aeiou]{5,}/i.test(cleaned)) return true;
  const original = name.replace(/[^a-zA-Z]/g, '');
  if (original.length > 6) {
    const caseChanges = original.split('').filter((c, i) => i > 0 && ((c === c.toUpperCase() && c !== c.toLowerCase()) !== (original[i-1] === original[i-1].toUpperCase() && original[i-1] !== original[i-1].toLowerCase()))).length;
    if (caseChanges / original.length > 0.4) return true;
  }
  return false;
}

const DISPOSABLE_DOMAINS = new Set([
  'tempmail.com', 'throwaway.email', 'guerrillamail.com', 'mailinator.com',
  'trashmail.com', 'yopmail.com', 'sharklasers.com', 'guerrillamailblock.com',
  'grr.la', 'dispostable.com', 'mailnesia.com', 'maildrop.cc', 'discard.email',
  'temp-mail.org', 'fakeinbox.com', 'tempail.com', 'mohmal.com', 'burpcollaborator.net',
]);

function isDisposableEmail(email: string): boolean {
  const domain = email.split('@')[1]?.toLowerCase();
  return domain ? DISPOSABLE_DOMAINS.has(domain) : false;
}

function isDotTrickedGmail(email: string): boolean {
  const [local, domain] = email.toLowerCase().split('@');
  if (!domain?.endsWith('gmail.com')) return false;
  return (local.match(/\./g) || []).length >= 3;
}

async function generateUsername(nameOrEmail: string): Promise<string> {
  // Shared with the account page: email -> local part, accents transliterated.
  const base = usernameBase(nameOrEmail);

  const exists = await pool.query('SELECT id FROM users WHERE LOWER(username) = $1', [base]);
  if (!exists.rows.length) return base;

  for (let i = 0; i < 5; i++) {
    const suffix = Math.floor(Math.random() * 900) + 100;
    const candidate = (base.substring(0, 25) + suffix).substring(0, 30);
    const dup = await pool.query('SELECT id FROM users WHERE LOWER(username) = $1', [candidate]);
    if (!dup.rows.length) return candidate;
  }
  return (base.substring(0, 20) + crypto.randomBytes(3).toString('hex')).substring(0, 30);
}

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  // Trial-with-AI signups get a tight per-IP cap to limit drive-by abuse.
  const rl = await rateLimit('auth_register:' + ip, 60 * 60 * 1000, 5);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);

  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  const { email, password, name, username } = body;

  if (!email || !password) return Response.json({ error: 'Email and password required' }, { status: 400 });
  if (typeof email !== 'string' || typeof password !== 'string') return Response.json({ error: 'Invalid input' }, { status: 400 });
  if (email.length > 254) return Response.json({ error: 'Email too long' }, { status: 400 });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return Response.json({ error: 'Invalid email format' }, { status: 400 });
  const pwError = validatePasswordComplexity(password);
  if (pwError) return Response.json({ error: pwError }, { status: 400 });
  if (name && (typeof name !== 'string' || name.length > 100)) return Response.json({ error: 'Name must be 100 characters or less' }, { status: 400 });

  // ── Anti-spam checks ──────────────────────────────────────
  if (body.website) return Response.json({ error: 'Registration failed' }, { status: 400 });
  if (body._formLoadedAt && Date.now() - Number(body._formLoadedAt) < 2000) {
    return Response.json({ error: 'Registration failed' }, { status: 400 });
  }
  if (isDisposableEmail(email)) return Response.json({ error: 'Please use a permanent email address' }, { status: 400 });
  if (isDotTrickedGmail(email)) return Response.json({ error: 'Please use a valid email address' }, { status: 400 });
  if (name && isGibberishName(name)) {
    await new Promise(r => setTimeout(r, 3000));
  }

  let trimmedUsername = username ? username.trim().toLowerCase() : null;
  if (trimmedUsername) {
    if (trimmedUsername.length < 3) return Response.json({ error: 'Username must be at least 3 characters' }, { status: 400 });
    if (trimmedUsername.length > 30) return Response.json({ error: 'Username must be 30 characters or less' }, { status: 400 });
    if (!/^[a-z0-9_.-]+$/.test(trimmedUsername)) return Response.json({ error: 'Username can only contain letters, numbers, dots, dashes, and underscores' }, { status: 400 });
  }

  try {
    await ensureColumns();

    // Anti-abuse gauntlet: duplicate identity (normalised email), IP frequency,
    // optional datacenter check. Denials log an audit event.
    const abuse = await runSignupAbuseChecks({ email, ip, name });
    if (!abuse.allowed) {
      return Response.json({ error: abuse.reason }, { status: 400 });
    }

    if (trimmedUsername) {
      const existingUser = await pool.query('SELECT id FROM users WHERE LOWER(username) = LOWER($1)', [trimmedUsername]);
      if (existingUser.rows.length) return Response.json({ error: 'Username already taken' }, { status: 400 });
    }

    if (!trimmedUsername) {
      trimmedUsername = await generateUsername(name || email);
    }

    const hash = await bcrypt.hash(password, AUTH.bcryptRounds);
    const id = uid();
    const userName = name || email.split('@')[0];
    const verifyToken = crypto.randomBytes(32).toString('hex');
    const verifyTokenHash = crypto.createHash('sha256').update(verifyToken).digest('hex');
    const verifyTokenExpires = new Date(Date.now() + AUTH.emailVerificationExpiry);
    // Email signups start with a short provisional trial (24h). Verification
    // extends the trial to the full 7 days in the verify-email route.
    const emailLower = email.toLowerCase();
    const emailNorm = normaliseEmail(emailLower);
    // One trial per email, also after a deleted account: a returning email
    // starts on Free and can still buy a plan.
    const start = await signupPlanFor(emailNorm, TRIAL_INITIAL_UNVERIFIED_MS);
    const trialEndsAt = start.trialEndsAt;

    const insertResult = await pool.query(
      `INSERT INTO users (id, email, username, name, password_hash, plan, verify_token, verify_token_expires, verify_token_hashed, trial_ends_at, email_normalized, signup_ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, $9, $10, $11)
       ON CONFLICT (email) DO NOTHING
       RETURNING id`,
      [id, emailLower, trimmedUsername, userName, hash, start.plan, verifyTokenHash, verifyTokenExpires, trialEndsAt, emailNorm, ip]
    );
    if (!insertResult.rows.length) return Response.json({ error: 'Unable to create account. Please try again or use a different email.' }, { status: 400 });
    if (start.plan === 'trial') await recordTrialUsed(emailNorm);

    const emailResult = await sendVerificationEmail(email.toLowerCase(), verifyToken);
    if (!emailResult.sent) {
      logger.error('auth.register.send_verification_failed', {
        user_id: id,
        reason: emailResult.reason,
      });
    }

    const { refreshToken, sessionId } = await issueSession(pool, id, sessionContextFromRequest(request));
    const accessToken = signAccessToken({ id, email: email.toLowerCase(), role: 'user', plan: start.plan, sid: sessionId });

    // Awaited rather than fire-and-forget: the row is small, and losing the
    // attribution for a signup that succeeded is the one outcome this feature
    // exists to prevent. `recordSignupAttribution` swallows its own errors,
    // so this cannot fail the registration.
    await recordSignupAttribution(id, 'email', body.attribution);

    auditLog(id, 'register', 'user', id, { email: email.toLowerCase() }, ip);
    // Fire-and-forget alert for signup bursts from the same /24 block
    logSuspiciousSignupPattern(ip, email.toLowerCase()).catch(() => {});

    const cookieHeaders = createTokenCookieHeaders(accessToken, refreshToken);
    return jsonWithCookies({
      token: accessToken,
      user: {
        id, email: email.toLowerCase(), username: trimmedUsername, name: userName,
        plan: start.plan, trialEndsAt: trialEndsAt ? trialEndsAt.toISOString() : null,
        emailVerified: false, createdAt: new Date().toISOString(),
        hasKeys: [], limits: getPlanLimits(start.plan),
      },
    }, cookieHeaders);
  } catch (e) {
    logger.error('auth.register.failed', { error: (e as Error).message });
    return Response.json({ error: 'Registration failed' }, { status: 500 });
  }
}
