/**
 * One free trial per email, also after the account is deleted.
 *
 * What is stored: an HMAC-SHA256 of the normalised email, keyed with a
 * server secret. Never the email itself. Without the key the value cannot
 * be turned back into an address or checked against a list of addresses.
 *
 * A match never blocks a signup. The person gets an account on the Free
 * plan and can buy any plan; they just do not get a second trial.
 *
 * Key: TRIAL_EMAIL_HASH_KEY, else ENCRYPTION_KEY, else JWT_SECRET. If the
 * key changes, earlier hashes stop matching.
 */
import crypto from 'crypto';
import { pool } from './db';
import { logger } from './logger';

function hashKey(): string {
  return process.env.TRIAL_EMAIL_HASH_KEY || process.env.ENCRYPTION_KEY || process.env.JWT_SECRET || '';
}

export function trialEmailHash(normalisedEmail: string): string {
  return crypto.createHmac('sha256', `livesov:trial-once:${hashKey()}`).update(normalisedEmail).digest('hex');
}

let schemaReady: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = pool.query(
      `CREATE TABLE IF NOT EXISTS trial_email_hashes (
         email_hash TEXT PRIMARY KEY,
         created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
       )`,
    ).then(() => undefined, (e) => { schemaReady = null; throw e; });
  }
  return schemaReady;
}
export function _resetTrialSchemaForTests(): void { schemaReady = null; }

/** Remember that this email has had a trial. Never throws. */
export async function recordTrialUsed(normalisedEmail: string): Promise<void> {
  if (!normalisedEmail || !hashKey()) return;
  try {
    await ensureSchema();
    await pool.query(`INSERT INTO trial_email_hashes (email_hash) VALUES ($1) ON CONFLICT (email_hash) DO NOTHING`, [trialEmailHash(normalisedEmail)]);
  } catch (e) {
    logger.warn('trial_once.record_failed', { error: (e as Error).message });
  }
}

/** Has this email had a trial before? A lookup failure answers no, so signup is never blocked. */
export async function trialAlreadyUsed(normalisedEmail: string): Promise<boolean> {
  if (!normalisedEmail || !hashKey()) return false;
  try {
    await ensureSchema();
    const r = await pool.query(`SELECT 1 FROM trial_email_hashes WHERE email_hash = $1`, [trialEmailHash(normalisedEmail)]);
    return r.rows.length > 0;
  } catch (e) {
    logger.warn('trial_once.lookup_failed', { error: (e as Error).message });
    return false;
  }
}

/** The plan a new account starts on: the trial once, Free after that. */
export async function signupPlanFor(normalisedEmail: string, trialMs: number): Promise<{ plan: 'trial' | 'free'; trialEndsAt: Date | null }> {
  if (await trialAlreadyUsed(normalisedEmail)) return { plan: 'free', trialEndsAt: null };
  return { plan: 'trial', trialEndsAt: new Date(Date.now() + trialMs) };
}
