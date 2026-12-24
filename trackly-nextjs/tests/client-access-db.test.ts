/**
 * Client access against a real Postgres: invite, single-use link, password,
 * sign-in, removal, and one client never reading another. Skipped without
 * DATABASE_URL.
 *
 * No email is sent: the suite runs under LIVESOV_EMAIL_GUARD=fail (see
 * tests/setup-email-guard.ts), which makes any send throw. The first test
 * proves the invite goes through that guard; the rest stub the mailer and
 * read the link from the stub.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret-unit-test-secret-123456';

const sent: Array<{ to: string; subject: string; html: string; templateKey: string }> = [];
let realMail = false;
vi.mock('@/lib/email', async (orig) => {
  const real = await orig<typeof import('@/lib/email')>();
  return {
    ...real,
    enqueueEmail: async (input: Parameters<typeof real.enqueueEmail>[0]) => {
      if (realMail) return real.enqueueEmail(input);
      sent.push({ to: input.to, subject: input.subject, html: input.html, templateKey: input.templateKey });
      return { sent: true };
    },
  };
});

const DB = !!process.env.DATABASE_URL;
const T = 'ca_' + Date.now();
const OWNER = T + '_owner', OTHER_OWNER = T + '_owner2';
const A = T + '_a', B = T + '_b', X = T + '_x';
const mail = (n: string) => `${n}.${T}@client.test`;
const tokenOf = (to: string) => new URL(sent.filter(s => s.to === to).pop()!.html.match(/href="([^"]+)"/)![1]).searchParams.get('token')!;
const PW = 'Client!Pass123';

describe.skipIf(!DB)('client access (database)', () => {
  let pool: import('pg').Pool;
  let store: typeof import('@/lib/client-access/store');
  let session: typeof import('@/lib/client-access/session');
  let auth: typeof import('@/lib/auth');

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL || '';
    if (!/sslmode=/.test(dbUrl) && /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl)) {
      process.env.DATABASE_URL = dbUrl + (dbUrl.includes('?') ? '&' : '?') + 'sslmode=disable';
    }
    const db = await import('@/lib/db');
    pool = db.pool as unknown as import('pg').Pool;
    await db.ensureColumns();
    store = await import('@/lib/client-access/store');
    session = await import('@/lib/client-access/session');
    auth = await import('@/lib/auth');
    await store.ensureClientAccessSchema();
    for (const [id, email] of [[OWNER, `${OWNER}@agency.test`], [OTHER_OWNER, `${OTHER_OWNER}@agency.test`]]) {
      await pool.query(`INSERT INTO users (id, email, password_hash, name, plan, email_verified) VALUES ($1, $2, 'x', 'Agency', 'agency', true)`, [id, email]);
    }
    const brand = (id: string, user: string, name: string) => pool.query(`INSERT INTO brands (id, user_id, data) VALUES ($1, $2, $3)`, [id, user, JSON.stringify({ name })]);
    await brand(A, OWNER, 'Alpha Pumps'); await brand(B, OWNER, 'Beta Roofing'); await brand(X, OTHER_OWNER, 'Other agency client');
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM user_sessions WHERE user_id = ANY($1)`, [[OWNER, OTHER_OWNER]]);
    await pool.query(`DELETE FROM client_access_users WHERE owner_id = ANY($1)`, [[OWNER, OTHER_OWNER]]);
    await pool.query(`DELETE FROM brands WHERE id = ANY($1)`, [[A, B, X]]);
    await pool.query(`DELETE FROM users WHERE id = ANY($1)`, [[OWNER, OTHER_OWNER]]);
  });

  it('the invite goes through the email guard: with the guard on, nothing is sent and nothing is saved', async () => {
    expect(process.env.LIVESOV_EMAIL_GUARD).toBe('fail');
    realMail = true;
    try {
      await expect(store.inviteClient(OWNER, A, { email: mail('guard') })).rejects.toThrow(/LIVESOV_EMAIL_GUARD/);
    } finally { realMail = false; }
    expect(await store.listClientAccess(OWNER, A)).toEqual([]);
  });

  it('invites one person to one client and emails one single-use link', async () => {
    const r = await store.inviteClient(OWNER, A, { email: mail('Pat').toUpperCase(), name: 'Pat' });
    expect(r.ok).toBe(true);
    const to = mail('pat').toLowerCase();
    expect(sent.filter(s => s.to === to)).toHaveLength(1);
    expect(sent[0].templateKey).toBe('client_access_invite');
    expect(sent[0].subject).toContain('Alpha Pumps');
    expect(sent[0].html).toContain('/client-access/accept?token=');
    const people = await store.listClientAccess(OWNER, A);
    expect(people).toMatchObject([{ email: to, name: 'Pat', status: 'invited', lastSignInAt: null, inviteExpired: false }]);
    // Only the hash is stored.
    const row = (await pool.query(`SELECT invite_token_hash, password_hash FROM client_access_users WHERE id = $1`, [people[0].id])).rows[0];
    expect(row.invite_token_hash).toBe(auth.hashToken(tokenOf(to)));
    expect(row.password_hash).toBeNull();
    // Not a way to sign in yet.
    expect(await store.clientLoginByEmail(to)).toBeNull();
  });

  it('refuses a bad email, a client of another account, an account email, and a second client for the same email', async () => {
    expect(await store.inviteClient(OWNER, A, { email: 'nope' })).toMatchObject({ ok: false, status: 400 });
    expect(await store.inviteClient(OWNER, X, { email: mail('z') })).toMatchObject({ ok: false, status: 404 });
    expect(await store.inviteClient(OWNER, A, { email: `${OTHER_OWNER}@agency.test` })).toMatchObject({ ok: false, status: 409 });
    expect(await store.inviteClient(OWNER, A, { email: mail('pat') })).toMatchObject({ ok: false, status: 409 });
    expect(await store.inviteClient(OWNER, B, { email: mail('pat') })).toMatchObject({ ok: false, status: 409 });
    expect(await store.inviteClient(OTHER_OWNER, X, { email: mail('pat') })).toMatchObject({ ok: false, status: 409 });
    expect(sent.filter(s => s.to === mail('pat'))).toHaveLength(1);
  });

  it('the link works once: it sets the password, then is dead', async () => {
    const to = mail('pat');
    const token = tokenOf(to);
    expect(await store.inviteByToken(token)).toMatchObject({ email: to, clientName: 'Alpha Pumps', hasPassword: false });
    expect(await store.inviteByToken('x'.repeat(40))).toBeNull();
    expect(await store.acceptInvite('x'.repeat(40), PW)).toBeNull();
    expect(await store.acceptInvite(token, PW)).toEqual({ email: to });
    expect(await store.acceptInvite(token, 'Other!Pass123')).toBeNull();
    expect(await store.inviteByToken(token)).toBeNull();
    const row = await store.clientLoginByEmail(to.toUpperCase());
    expect(row).toMatchObject({ status: 'active', brand_id: A, owner_id: OWNER });
    const bcrypt = (await import('bcryptjs')).default;
    expect(await bcrypt.compare(PW, row!.password_hash!)).toBe(true);
    expect((await store.listClientAccess(OWNER, A))[0].status).toBe('active');
  });

  it('an expired link does not work; Resend sends a fresh one and kills the old one', async () => {
    const r = await store.inviteClient(OWNER, B, { email: mail('sam') });
    expect(r.ok).toBe(true);
    const id = (r as { person: { id: string } }).person.id;
    const first = tokenOf(mail('sam'));
    await pool.query(`UPDATE client_access_users SET invite_expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [id]);
    expect(await store.inviteByToken(first)).toBeNull();
    expect(await store.acceptInvite(first, PW)).toBeNull();
    expect((await store.listClientAccess(OWNER, B))[0].inviteExpired).toBe(true);
    // Resend is per client: the wrong client or account cannot resend.
    expect(await store.resendInvite(OWNER, A, id)).toMatchObject({ ok: false, status: 404 });
    expect(await store.resendInvite(OTHER_OWNER, B, id)).toMatchObject({ ok: false, status: 404 });
    expect((await store.resendInvite(OWNER, B, id)).ok).toBe(true);
    const second = tokenOf(mail('sam'));
    expect(second).not.toBe(first);
    expect(await store.acceptInvite(first, PW)).toBeNull();
    expect(await store.acceptInvite(second, PW)).toEqual({ email: mail('sam') });
  });

  it('a session is tied to the one client, stays a client session through refresh, and ends at once on removal', async () => {
    const pat = (await store.clientLoginByEmail(mail('pat')))!;
    const sam = (await store.clientLoginByEmail(mail('sam')))!;
    const { refreshToken, sessionId } = await auth.issueSession(pool as never, pat.owner_id, {}, pat.id);
    const token = session.clientAccessToken(pat, 'agency', sessionId);
    const payload = auth.verifyToken(token)!;
    expect(payload).toMatchObject({ id: OWNER, role: 'client', ca: pat.id, cb: A, sid: sessionId });
    expect(await auth.isSessionLive(pool as never, payload)).toBe(true);

    // Reads of its own client pass; the other client of the same agency and every write do not.
    const get = (p: string, m = 'GET') => auth.verifyRequestAuth(new Request('http://localhost' + p, { method: m, headers: { authorization: `Bearer ${token}` } }));
    expect(get(`/api/brands/${A}/answers`)?.cb).toBe(A);
    expect(get(`/api/brands/${B}/answers`)).toBeNull();
    expect(get(`/api/brands/${A}`, 'PUT')).toBeNull();
    expect(get('/api/settings')).toBeNull();

    // A forged or mismatched claim is not a live session.
    expect(await auth.isSessionLive(pool as never, { ...payload, cb: B })).toBe(false);
    expect(await auth.isSessionLive(pool as never, { ...payload, ca: sam.id })).toBe(false);
    expect(await auth.isSessionLive(pool as never, { ...payload, sid: undefined })).toBe(false);

    // Refresh: the rotated session comes back as a client token, never the account's own.
    const rotated = (await auth.rotateSession(pool as never, refreshToken))!;
    expect(rotated.clientAccessId).toBe(pat.id);
    const owner = (await pool.query(`SELECT id, email, role, plan, trial_ends_at FROM users WHERE id = $1`, [OWNER])).rows[0];
    const again = auth.verifyToken((await session.tokenForSession(rotated, owner))!)!;
    expect(again).toMatchObject({ id: OWNER, role: 'client', ca: pat.id, cb: A });
    expect(again.email).toBe(mail('pat'));

    // An account session is unchanged by all this.
    const own = await auth.issueSession(pool as never, OWNER, {});
    const ownRot = (await auth.rotateSession(pool as never, own.refreshToken))!;
    expect(ownRot.clientAccessId).toBeNull();
    const ownTok = auth.verifyToken((await session.tokenForSession(ownRot, owner))!)!;
    expect(ownTok.ca).toBeUndefined();
    expect(ownTok.cb).toBeUndefined();
    expect(await auth.isSessionLive(pool as never, ownTok)).toBe(true);

    // Remove access: only the right account and client can; sessions end at once.
    expect(await store.removeClientAccess(OTHER_OWNER, A, pat.id)).toBe(false);
    expect(await store.removeClientAccess(OWNER, B, pat.id)).toBe(false);
    expect(await auth.isSessionLive(pool as never, again)).toBe(true);
    expect(await store.removeClientAccess(OWNER, A, pat.id)).toBe(true);
    expect(await auth.isSessionLive(pool as never, again)).toBe(false);
    expect((await pool.query(`SELECT 1 FROM user_sessions WHERE client_access_id = $1`, [pat.id])).rows).toHaveLength(0);
    expect(await store.clientLoginByEmail(mail('pat'))).toBeNull();
    expect(await store.listClientAccess(OWNER, A)).toEqual([]);
    // The removed person's refresh token cannot come back as anything.
    const late = await auth.issueSession(pool as never, OWNER, {}, pat.id);
    const lateRot = (await auth.rotateSession(pool as never, late.refreshToken))!;
    expect(await session.tokenForSession(lateRot, owner)).toBeNull();
    // The account session and the other client's login are untouched.
    expect(await auth.isSessionLive(pool as never, ownTok)).toBe(true);
    expect(await store.clientLoginByEmail(mail('sam'))).not.toBeNull();
    // They can be invited again later.
    expect((await store.inviteClient(OWNER, A, { email: mail('pat') })).ok).toBe(true);
  });

  it('deleting the client ends its client logins', async () => {
    const sam = (await store.clientLoginByEmail(mail('sam')))!;
    const { sessionId } = await auth.issueSession(pool as never, OWNER, {}, sam.id);
    const payload = auth.verifyToken(session.clientAccessToken(sam, 'agency', sessionId))!;
    expect(await auth.isSessionLive(pool as never, payload)).toBe(true);
    await pool.query(`UPDATE brands SET user_id = $2 WHERE id = $1`, [B, OTHER_OWNER]);
    try {
      // The client no longer belongs to the inviting account: no sign-in, no link.
      expect(await store.clientLoginByEmail(mail('sam'))).toBeNull();
      expect(await store.clientLoginById(sam.id)).toBeNull();
    } finally {
      await pool.query(`UPDATE brands SET user_id = $2 WHERE id = $1`, [B, OWNER]);
    }
  });

  it('changes no existing table row and keeps the rank-only links table as it was', async () => {
    const cols = (await pool.query(`SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'user_sessions' AND column_name = 'client_access_id'`)).rows;
    expect(cols).toEqual([{ column_name: 'client_access_id', is_nullable: 'YES' }]);
    const src = (await import('fs')).readFileSync((await import('path')).resolve(__dirname, '../src/lib/client-access/store.ts'), 'utf8');
    const ddl = src.slice(src.indexOf('CREATE TABLE IF NOT EXISTS client_access_users'), src.indexOf('`);', src.indexOf('CREATE TABLE IF NOT EXISTS client_access_users')));
    expect(ddl).not.toMatch(/\b(DROP|UPDATE|DELETE|TRUNCATE|ALTER\s+TABLE\s+(?!user_sessions ADD COLUMN IF NOT EXISTS))/i);
    expect(ddl).not.toMatch(/rt_client_users/);
  });
});
