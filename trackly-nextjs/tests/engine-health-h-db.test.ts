/**
 * Stored scans are read, never rewritten: "Google showed no AI answer" is
 * told apart when the scan is read (loadLiteRuns), from the flag a new scan
 * stores or, for scans stored before the flag, from a Google AI answer that
 * came back with no text. Skipped without DATABASE_URL. No scan runs here.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const DB = !!process.env.DATABASE_URL;
const T = 'ehh_' + Date.now();
const USER = T + '_u', BRAND = T + '_b';

const rows = [
  // Stored before the flag: no text came back from Google.
  { query: 'q1', platform: 'Google AI Overview', mentioned: false, snippet: '', context: '', citations: [] },
  { query: 'q2', platform: 'Google AI Mode', mentioned: false, snippet: '', context: '' },
  // A real Google answer.
  { query: 'q3', platform: 'Google AI Overview', mentioned: true, snippet: 'Acme Paving is rated 5.0.', context: 'Acme Paving is rated 5.0.' },
  // A failed call is a failure, not "not shown".
  { query: 'q4', platform: 'Google AI Overview', mentioned: false, error: true, errorMessage: 'Google AI Overview timed out after 180004ms', status: 'failed' },
  // Another engine with no text is not a Google result.
  { query: 'q5', platform: 'ChatGPT', mentioned: false, snippet: '', context: '' },
  // An old row that never stored a snippet: unknown, so not flagged.
  { query: 'q6', platform: 'Google AI Overview', mentioned: false, response: '' },
  // Stored by a scan after this change.
  { query: 'q7', platform: 'Google AI Overview', mentioned: false, snippet: '', context: '', noAnswer: true },
];

describe.skipIf(!DB)('engine health reads stored scans (database)', () => {
  let pool: import('pg').Pool;
  let data: typeof import('@/lib/competitors-data');

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL || '';
    if (!/sslmode=/.test(dbUrl) && /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl)) {
      process.env.DATABASE_URL = dbUrl + (dbUrl.includes('?') ? '&' : '?') + 'sslmode=disable';
    }
    const db = await import('@/lib/db');
    pool = db.pool as unknown as import('pg').Pool;
    await db.ensureColumns();
    data = await import('@/lib/competitors-data');
    await pool.query(`INSERT INTO users (id, email, password_hash, name, plan, email_verified) VALUES ($1, $2, 'x', 'Agency', 'agency', true)`, [USER, `${USER}@agency.test`]);
    await pool.query(`INSERT INTO brands (id, user_id, data) VALUES ($1, $2, $3)`, [BRAND, USER, JSON.stringify({
      name: 'Acme Paving', runs: [{ id: 'r1', time: '2026-12-24T06:20:11.408Z', sov: 33, allResults: rows }],
    })]);
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM brands WHERE id = $1`, [BRAND]);
    await pool.query(`DELETE FROM users WHERE id = $1`, [USER]);
  });

  it('flags only Google answers with no text, and leaves the stored row as it was', async () => {
    const before = (await pool.query(`SELECT md5(data::text) AS h FROM brands WHERE id = $1`, [BRAND])).rows[0].h;
    const runs = await data.loadLiteRuns(BRAND);
    expect(runs).toHaveLength(1);
    expect((runs[0].allResults || []).map(r => !!r.noAnswer)).toEqual([true, true, false, false, false, false, true]);
    const after = (await pool.query(`SELECT md5(data::text) AS h FROM brands WHERE id = $1`, [BRAND])).rows[0].h;
    expect(after).toBe(before);
  });

  it('the engine page counts them as answered with their own note, and failures stay failures', async () => {
    const { summarizeEngines, notShownNote } = await import('@/lib/engine-status');
    const runs = await data.loadLiteRuns(BRAND);
    const aio = summarizeEngines(runs[0], null, runs).find(e => e.name === 'Google AI Overview')!;
    expect([aio.total, aio.answered, aio.failed, aio.notShown]).toEqual([5, 4, 1, 2]);
    expect(notShownNote(aio)).toBe('No AI Overview shown for 2 of 5 questions');
    expect(aio.sov).toBe(25);
  });
});
