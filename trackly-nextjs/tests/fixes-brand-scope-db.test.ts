/**
 * Per-client scoping through the real "Fixes to make" API routes, against a
 * real Postgres: client A never sees or changes client B's fixes, facts or
 * wrong claims, and another account's client is not found. Nothing here
 * generates fixes, checks facts or spends credits. Skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const USER = 'fx_scope_' + Date.now();
const OTHER = USER + '_x';
let caller = USER;

vi.mock('@/lib/auth', async (orig) => {
  const real = await orig<typeof import('@/lib/auth')>();
  return { ...real, requireVerifiedAuth: async () => ({ id: caller, email: `${caller}@test.dev` }) };
});

const DB = !!process.env.DATABASE_URL;
const BASE = 'http://localhost';
const req = (path: string, method = 'GET', body?: unknown) =>
  new Request(BASE + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe.skipIf(!DB)('fixes to make per client (API routes)', () => {
  let pool: import('pg').Pool;
  const A = `${USER}_a`, B = `${USER}_b`, X = `${USER}_xb`;
  let issueB = 0;

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL || '';
    if (!/sslmode=/.test(dbUrl) && /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl)) {
      process.env.DATABASE_URL = dbUrl + (dbUrl.includes('?') ? '&' : '?') + 'sslmode=disable';
    }
    pool = (await import('@/lib/db')).pool;
    await pool.query(`INSERT INTO users (id, email, plan) VALUES ($1, $2, 'agency'), ($3, $4, 'agency')`, [USER, `${USER}@test.dev`, OTHER, `${OTHER}@test.dev`]);
    const history = [{ at: '2026-12-20T10:00:00Z', rate: 70 }, { at: '2026-12-21T10:00:00Z', rate: 90 }];
    const brand = (id: string, user: string, name: string, extra: Record<string, unknown> = {}) =>
      pool.query(`INSERT INTO brands (id, user_id, data) VALUES ($1, $2, $3)`, [id, user, JSON.stringify({ name, website: `${name.toLowerCase().replace(/\W/g, '')}.test`, ...extra })]);
    await brand(A, USER, 'Alpha Air', { accuracy_last_check: { accuracyRate: 90, checkedAt: '2026-12-21T10:00:00Z', checkedRuns: 4, platformStats: { ChatGPT: { total: 2, accurate: 2 } } }, accuracy_history: history });
    await brand(B, USER, 'Beta Plumbing');
    await brand(X, OTHER, 'Other account');
    const rec = (id: string, brandId: string, title: string) => pool.query(
      `INSERT INTO recommendations (id, brand_id, type, severity, title, description, status) VALUES ($1, $2, 'low_visibility', 'high', $3, 'd', 'open')`,
      [id, brandId, title]);
    await rec(`${USER}_ra`, A, 'Alpha fix');
    await rec(`${USER}_rb`, B, 'Beta fix');
    await rec(`${USER}_rx`, X, 'Other fix');
    await pool.query(`INSERT INTO brand_facts (brand_id, fact_key, fact_value, category) VALUES ($1,'phone','111','contact'), ($2,'phone','222','contact'), ($2,'address','Beta St','contact')`, [A, B]);
    await pool.query(`INSERT INTO accuracy_issues (brand_id, platform, fact_key, expected, found, severity, fixed) VALUES ($1,'Gemini','phone','111','999','high',false)`, [A]);
    issueB = (await pool.query(`INSERT INTO accuracy_issues (brand_id, platform, fact_key, expected, found, severity, fixed) VALUES ($1,'Grok','phone','222','888','high',false) RETURNING id`, [B])).rows[0].id;
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM accuracy_issues WHERE brand_id = ANY($1::text[])`, [[A, B, X]]);
    await pool.query(`DELETE FROM brand_facts WHERE brand_id = ANY($1::text[])`, [[A, B, X]]);
    await pool.query(`DELETE FROM recommendations WHERE brand_id = ANY($1::text[])`, [[A, B, X]]);
    await pool.query(`DELETE FROM brands WHERE user_id = ANY($1::text[])`, [[USER, OTHER]]);
    await pool.query(`DELETE FROM users WHERE id = ANY($1::text[])`, [[USER, OTHER]]);
  });

  it('fixes: A lists only its own, and cannot change B', async () => {
    const recs = await import('@/app/api/brands/[id]/recommendations/route');
    const r = await (await recs.GET(req(`/api/brands/${A}/recommendations`), ctx(A))).json();
    const list = (r.recommendations || r) as { id: string; brand_id: string }[];
    expect(list.map(x => x.id)).toEqual([`${USER}_ra`]);
    const put = await recs.PUT(req(`/api/brands/${A}/recommendations`, 'PUT', { id: `${USER}_rb`, status: 'done' }), ctx(A));
    expect(put.status).toBe(404);
    expect((await pool.query(`SELECT status FROM recommendations WHERE id = $1`, [`${USER}_rb`])).rows[0].status).toBe('open');
    const ok = await recs.PUT(req(`/api/brands/${A}/recommendations`, 'PUT', { id: `${USER}_ra`, status: 'in_progress' }), ctx(A));
    expect(ok.status).toBe(200);
  });

  it('facts and wrong claims: A sees only its own, with its own check and history', async () => {
    const acc = await import('@/app/api/brands/[id]/accuracy/route');
    const r = await (await acc.GET(req(`/api/brands/${A}/accuracy`), ctx(A))).json();
    expect(r.facts.map((f: { value: string }) => f.value)).toEqual(['111']);
    expect(r.issues.map((i: { found: string }) => i.found)).toEqual(['999']);
    expect(r.lastCheckAt).toBe('2026-12-21T10:00:00Z');
    expect(r.history.map((h: { rate: number }) => h.rate)).toEqual([70, 90]);
    const rb = await (await acc.GET(req(`/api/brands/${B}/accuracy`), ctx(B))).json();
    expect(rb.history).toEqual([]);
    expect(rb.lastCheckAt).toBeNull();
    expect(JSON.stringify(rb)).not.toMatch(/111|999/);
  });

  it('facts: edits and deletes on A never touch B', async () => {
    const facts = await import('@/app/api/brands/[id]/facts/route');
    await facts.PUT(req(`/api/brands/${A}/facts`, 'PUT', { facts: [{ fact_key: 'phone', fact_value: '333', category: 'contact' }] }), ctx(A));
    const del = await (await facts.DELETE(req(`/api/brands/${A}/facts?key=address&key=phone`, 'DELETE'), ctx(A))).json();
    expect(del.deleted).toBe(1);
    const b = (await pool.query(`SELECT fact_key, fact_value FROM brand_facts WHERE brand_id = $1 ORDER BY fact_key`, [B])).rows;
    expect(b).toEqual([{ fact_key: 'address', fact_value: 'Beta St' }, { fact_key: 'phone', fact_value: '222' }]);
    expect((await facts.DELETE(req(`/api/brands/${A}/facts`, 'DELETE'), ctx(A))).status).toBe(400);
  });

  it('wrong claims: A cannot mark B claim fixed', async () => {
    const issue = await import('@/app/api/brands/[id]/accuracy/issues/[issueId]/route');
    const res = await issue.POST(req(`/api/brands/${A}/accuracy/issues/${issueB}`, 'POST'), { params: Promise.resolve({ id: A, issueId: String(issueB) }) });
    expect(res.status).toBe(404);
    expect((await pool.query(`SELECT fixed FROM accuracy_issues WHERE id = $1`, [issueB])).rows[0].fixed).toBe(false);
  });

  it('another account client is not found on every route', async () => {
    const recs = await import('@/app/api/brands/[id]/recommendations/route');
    const acc = await import('@/app/api/brands/[id]/accuracy/route');
    const facts = await import('@/app/api/brands/[id]/facts/route');
    expect((await recs.GET(req(`/api/brands/${X}/recommendations`), ctx(X))).status).toBe(404);
    expect((await recs.PUT(req(`/api/brands/${X}/recommendations`, 'PUT', { id: `${USER}_rx`, status: 'done' }), ctx(X))).status).toBe(404);
    expect((await acc.GET(req(`/api/brands/${X}/accuracy`), ctx(X))).status).toBe(404);
    expect((await facts.DELETE(req(`/api/brands/${X}/facts?key=phone`, 'DELETE'), ctx(X))).status).toBe(404);
    caller = OTHER;
    const own = await (await recs.GET(req(`/api/brands/${X}/recommendations`), ctx(X))).json();
    caller = USER;
    expect(((own.recommendations || own) as { id: string }[]).map(x => x.id)).toEqual([`${USER}_rx`]);
  });
});
