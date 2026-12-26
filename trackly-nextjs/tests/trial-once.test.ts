/**
 * One free trial per email, also after the account is deleted. Only a keyed
 * hash of the normalised email is stored, never the email. The person can
 * still sign up (on Free) and buy a plan.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

vi.hoisted(() => { process.env.TRIAL_EMAIL_HASH_KEY = 'test-trial-hash-key-0123456789abcdef'; });
const h = vi.hoisted(() => ({ used: new Set<string>(), sql: [] as Array<{ sql: string; params: unknown[] }>, fail: false }));
vi.mock('@/lib/db', () => ({
  pool: {
    query: async (sql: string, params: unknown[] = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      h.sql.push({ sql: s, params });
      if (h.fail && /trial_email_hashes/.test(s) && !/^CREATE/.test(s)) throw new Error('db down');
      if (/^INSERT INTO trial_email_hashes/.test(s)) { h.used.add(String(params[0])); return { rows: [] }; }
      if (/^SELECT 1 FROM trial_email_hashes/.test(s)) return { rows: h.used.has(String(params[0])) ? [{}] : [] };
      return { rows: [] };
    },
  },
}));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { trialEmailHash, recordTrialUsed, trialAlreadyUsed, signupPlanFor, _resetTrialSchemaForTests } from '@/lib/trial-once';

beforeEach(() => { h.used.clear(); h.sql = []; h.fail = false; _resetTrialSchemaForTests(); });

describe('the stored value', () => {
  it('is a keyed hash, not the email', () => {
    const hash = trialEmailHash('nik@example.com');
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).not.toContain('nik');
    expect(trialEmailHash('nik@example.com')).toBe(hash);
    expect(trialEmailHash('other@example.com')).not.toBe(hash);
  });
  it('changes with the key, so it cannot be rebuilt without it', async () => {
    const a = trialEmailHash('nik@example.com');
    const { createHash } = await import('crypto');
    expect(a).not.toBe(createHash('sha256').update('nik@example.com').digest('hex'));
  });
  it('only the hash reaches the database', async () => {
    await recordTrialUsed('nik@example.com');
    const insert = h.sql.find((q) => q.sql.startsWith('INSERT INTO trial_email_hashes'))!;
    expect(insert.params).toEqual([trialEmailHash('nik@example.com')]);
    expect(JSON.stringify(h.sql)).not.toContain('nik@example.com');
  });
});

describe('signing up', () => {
  const DAY = 86_400_000;
  it('a new email gets the trial', async () => {
    const p = await signupPlanFor('new@example.com', 7 * DAY);
    expect(p.plan).toBe('trial');
    expect(p.trialEndsAt!.getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
  });
  it('an email that already had a trial signs up on Free, with no trial', async () => {
    await recordTrialUsed('back@example.com');
    expect(await trialAlreadyUsed('back@example.com')).toBe(true);
    const p = await signupPlanFor('back@example.com', 7 * DAY);
    expect(p).toEqual({ plan: 'free', trialEndsAt: null });
  });
  it('a lookup failure does not block the signup', async () => {
    h.fail = true;
    const p = await signupPlanFor('x@example.com', DAY);
    expect(p.plan).toBe('trial');
    await expect(recordTrialUsed('x@example.com')).resolves.toBeUndefined();
  });
  it('an empty email is never matched', async () => {
    expect(await trialAlreadyUsed('')).toBe(false);
  });
});

describe('wiring', () => {
  const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');
  it.each(['src/app/api/auth/register/route.ts', 'src/app/api/auth/google/route.ts'])('%s asks before granting a trial and records it', (f) => {
    const src = read(f);
    expect(src).toMatch(/signupPlanFor\(/);
    expect(src).toMatch(/recordTrialUsed\(/);
    expect(src).not.toMatch(/'trial', \$6|, 'trial', verifyTokenHash/);
  });
  it('deleting an account records the hash before the user row goes', () => {
    const src = read('src/lib/delete-user.ts');
    expect(src.indexOf('recordTrialUsed(')).toBeGreaterThan(-1);
    expect(src.indexOf('recordTrialUsed(')).toBeLessThan(src.indexOf("'DELETE FROM users WHERE id = $1 RETURNING id'"));
  });
});
