/**
 * Custom Report builder - per-brand "draft" of selected items (mentions and
 * queries) that the user assembles via "Add to report" and then downloads as a
 * Custom Report PDF (see lib/pdf-custom-report.ts).
 *
 * Follows the repo's per-module `ensureXSchema()` + `CREATE TABLE IF NOT EXISTS`
 * convention (mirrors ensureGeoAuditsSchema / ensureCreditsSchema).
 */
import { randomUUID } from 'crypto';
import { pool } from './db';
import { schemaOnce } from './schema-once';
import { cleanStoredQuote } from './quote';

export type ReportItemKind = 'mention' | 'query';
export interface ReportItem { id: string; kind: ReportItemKind; payload: Record<string, unknown>; position: number }
export interface ReportDraft { title: string; note: string; items: ReportItem[] }

// Several loaders of one Reports request call this at the same moment. On a
// database where the tables do not exist yet, the plain CREATE TABLE IF NOT
// EXISTS raced and the loser failed with 23505. schemaOnce runs it once per
// process and retries the lost race.
export const ensureReportSchema: () => Promise<void> = schemaOnce(async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS report_drafts (
      brand_id   TEXT PRIMARY KEY,
      title      TEXT,
      note       TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT report_drafts_brand_fk
        FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE CASCADE
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS report_items (
      id         UUID PRIMARY KEY,
      brand_id   TEXT NOT NULL,
      user_id    TEXT NOT NULL,
      kind       TEXT NOT NULL CHECK (kind IN ('mention','query')),
      payload    JSONB NOT NULL DEFAULT '{}',
      position   INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT report_items_brand_fk
        FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE CASCADE
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_report_items_brand ON report_items (brand_id, position, created_at)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS report_history (
      id         UUID PRIMARY KEY,
      brand_id   TEXT NOT NULL,
      user_id    TEXT NOT NULL,
      kind       TEXT NOT NULL CHECK (kind IN ('standard','custom')),
      title      TEXT,
      filename   TEXT,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      meta       JSONB NOT NULL DEFAULT '{}',
      pdf        BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT report_history_brand_fk
        FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE CASCADE
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_report_history_brand ON report_history (brand_id, created_at DESC)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS report_schedules (
      brand_id    TEXT PRIMARY KEY,
      frequency   TEXT NOT NULL DEFAULT 'off' CHECK (frequency IN ('off','weekly','monthly')),
      last_run_at TIMESTAMPTZ,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT report_schedules_brand_fk
        FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE CASCADE
    )
  `);
  // "Send to" and the sections of the v3 Reports page. Added columns only:
  // existing rows keep their values (no recipients: nothing is emailed).
  await pool.query(`ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS recipients TEXT[] NOT NULL DEFAULT '{}'`);
  await pool.query(`ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS sections TEXT[]`);
  // Progress report: the start date the user set for this client. One new
  // nullable column with no default: no existing row is rewritten, and NULL
  // means "count from the first stored scan".
  await pool.query(`ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS progress_start DATE`);
});

export type ReportFrequency = 'off' | 'weekly' | 'monthly';

export interface ReportSchedule {
  frequency: ReportFrequency;
  lastRunAt: string | null;
  /** Who gets the emailed download link. Empty: saved to history only. */
  recipients: string[];
  /** Sections the scheduled PDF holds; null = the default PDF. */
  sections: string[] | null;
}

export async function getSchedule(brandId: string): Promise<ReportSchedule> {
  const res = await pool.query('SELECT frequency, last_run_at, recipients, sections FROM report_schedules WHERE brand_id = $1', [brandId]);
  const row = res.rows[0];
  return {
    frequency: (row?.frequency as ReportFrequency) || 'off',
    lastRunAt: row?.last_run_at ? new Date(row.last_run_at).toISOString() : null,
    recipients: Array.isArray(row?.recipients) ? row.recipients : [],
    sections: Array.isArray(row?.sections) ? row.sections : null,
  };
}

/**
 * Save one brand's schedule. `recipients` and `sections` are only changed
 * when given (the MCP tool and the classic page send the frequency alone).
 */
export async function setSchedule(brandId: string, frequency: ReportFrequency, extra: { recipients?: string[]; sections?: string[] } = {}): Promise<void> {
  await pool.query(
    `INSERT INTO report_schedules (brand_id, frequency, recipients, sections, updated_at)
     VALUES ($1, $2, COALESCE($3::text[], '{}'), $4::text[], NOW())
     ON CONFLICT (brand_id) DO UPDATE SET frequency = EXCLUDED.frequency,
       recipients = COALESCE($3::text[], report_schedules.recipients),
       sections = CASE WHEN $5::boolean THEN $4::text[] ELSE report_schedules.sections END,
       updated_at = NOW()`,
    [brandId, frequency, extra.recipients ?? null, extra.sections ?? null, extra.sections !== undefined]
  );
}

/** The progress start date saved for this client ('YYYY-MM-DD'), or null: count from the first scan. */
export async function getProgressStart(brandId: string): Promise<string | null> {
  const res = await pool.query(`SELECT to_char(progress_start, 'YYYY-MM-DD') AS d FROM report_schedules WHERE brand_id = $1`, [brandId]);
  return (res.rows[0]?.d as string | null) || null;
}

/**
 * Save or clear (null) one client's progress start date. A client with no
 * schedule row gets one with the schedule off; an existing row keeps its
 * frequency, recipients and sections.
 */
export async function setProgressStart(brandId: string, date: string | null): Promise<void> {
  await pool.query(
    `INSERT INTO report_schedules (brand_id, frequency, progress_start, updated_at)
     VALUES ($1, 'off', $2::date, NOW())
     ON CONFLICT (brand_id) DO UPDATE SET progress_start = EXCLUDED.progress_start, updated_at = NOW()`,
    [brandId, date],
  );
}

export async function markScheduleRun(brandId: string): Promise<void> {
  await pool.query('UPDATE report_schedules SET last_run_at = NOW() WHERE brand_id = $1', [brandId]);
}

const HISTORY_KEEP = 20;
export interface HistoryEntry { id: string; kind: 'standard' | 'custom'; title: string; filename: string; sizeBytes: number; meta: Record<string, unknown>; createdAt: string }

/** Record a generated report's bytes in history (best-effort), keeping the
 *  most recent HISTORY_KEEP per brand. Never throws - a logging failure must
 *  not break the download. */
export async function recordReport(brandId: string, userId: string, kind: 'standard' | 'custom', title: string, filename: string, pdf: Buffer, meta: Record<string, unknown>): Promise<string | null> {
  try {
    const id = randomUUID();
    await pool.query(
      'INSERT INTO report_history (id, brand_id, user_id, kind, title, filename, size_bytes, meta, pdf) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [id, brandId, userId, kind, title, filename, pdf.length, JSON.stringify(meta || {}), pdf]
    );
    await pool.query(
      `DELETE FROM report_history WHERE brand_id = $1 AND id NOT IN (
         SELECT id FROM report_history WHERE brand_id = $1 ORDER BY created_at DESC LIMIT $2
       )`,
      [brandId, HISTORY_KEEP]
    );
    return id;
  } catch (e) {
    console.error('[report-history] record failed:', (e as Error).message);
    return null;
  }
}

export async function listHistory(brandId: string): Promise<HistoryEntry[]> {
  const res = await pool.query(
    'SELECT id, kind, title, filename, size_bytes, meta, created_at FROM report_history WHERE brand_id = $1 ORDER BY created_at DESC',
    [brandId]
  );
  return res.rows.map((r: Record<string, unknown>) => ({
    id: r.id as string, kind: r.kind as 'standard' | 'custom', title: (r.title as string) || '',
    filename: (r.filename as string) || 'report.pdf', sizeBytes: Number(r.size_bytes) || 0,
    meta: (r.meta as Record<string, unknown>) || {}, createdAt: new Date(r.created_at as string).toISOString(),
  }));
}

export async function getHistoryPdf(brandId: string, id: string): Promise<{ filename: string; pdf: Buffer } | null> {
  const res = await pool.query('SELECT filename, pdf FROM report_history WHERE brand_id = $1 AND id = $2', [brandId, id]);
  if (!res.rows.length) return null;
  return { filename: res.rows[0].filename || 'report.pdf', pdf: res.rows[0].pdf as Buffer };
}

export async function deleteHistory(brandId: string, id: string): Promise<void> {
  await pool.query('DELETE FROM report_history WHERE brand_id = $1 AND id = $2', [brandId, id]);
}

export async function getReport(brandId: string): Promise<ReportDraft> {
  const draftRes = await pool.query('SELECT title, note FROM report_drafts WHERE brand_id = $1', [brandId]);
  const itemsRes = await pool.query(
    'SELECT id, kind, payload, position FROM report_items WHERE brand_id = $1 ORDER BY position ASC, created_at ASC',
    [brandId]
  );
  return {
    title: draftRes.rows[0]?.title || '',
    note: draftRes.rows[0]?.note || '',
    items: itemsRes.rows.map((r: Record<string, unknown>) => ({
      id: r.id as string, kind: r.kind as ReportItemKind,
      payload: (r.payload as Record<string, unknown>) || {}, position: Number(r.position) || 0,
    })),
  };
}

/** Add an item. De-duplicates mentions by (platform, query) and queries by (q). */
export async function addReportItem(brandId: string, userId: string, kind: ReportItemKind, payload: Record<string, unknown>): Promise<ReportItem | null> {
  // soft de-dupe so the same mention/query isn't added twice
  if (kind === 'mention' && payload.query && payload.platform) {
    const dup = await pool.query(
      `SELECT id FROM report_items WHERE brand_id = $1 AND kind = 'mention'
         AND payload->>'query' = $2 AND payload->>'platform' = $3 LIMIT 1`,
      [brandId, String(payload.query), String(payload.platform)]
    );
    if (dup.rows.length) return null;
  } else if (kind === 'query' && payload.q) {
    const dup = await pool.query(
      `SELECT id FROM report_items WHERE brand_id = $1 AND kind = 'query' AND payload->>'q' = $2 LIMIT 1`,
      [brandId, String(payload.q)]
    );
    if (dup.rows.length) return null;
  }
  const posRes = await pool.query('SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM report_items WHERE brand_id = $1', [brandId]);
  const position = Number(posRes.rows[0]?.pos) || 0;
  const id = randomUUID();
  await pool.query(
    'INSERT INTO report_items (id, brand_id, user_id, kind, payload, position) VALUES ($1, $2, $3, $4, $5, $6)',
    [id, brandId, userId, kind, JSON.stringify(payload), position]
  );
  return { id, kind, payload, position };
}

export async function removeReportItem(brandId: string, itemId: string): Promise<void> {
  await pool.query('DELETE FROM report_items WHERE brand_id = $1 AND id = $2', [brandId, itemId]);
}

export async function clearReport(brandId: string): Promise<void> {
  await pool.query('DELETE FROM report_items WHERE brand_id = $1', [brandId]);
}

export async function updateDraftMeta(brandId: string, title: string | undefined, note: string | undefined): Promise<void> {
  await pool.query(
    `INSERT INTO report_drafts (brand_id, title, note, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (brand_id) DO UPDATE SET
       title = COALESCE(EXCLUDED.title, report_drafts.title),
       note  = COALESCE(EXCLUDED.note,  report_drafts.note),
       updated_at = NOW()`,
    [brandId, title ?? null, note ?? null]
  );
}

/** Map a stored draft into the shape generateCustomReport() expects. */
export function draftToSelection(draft: ReportDraft) {
  // Items added from Proof carry a quote, not the full answer: show the quote,
  // repaired at read time (quotes saved before the sentence fix were cut at
  // "(5." and could repeat the client name). Stored rows are not rewritten.
  const mentions = draft.items.filter(i => i.kind === 'mention').map(i => {
    const p = i.payload;
    return p.answer ? p : { ...p, answer: cleanStoredQuote(p.quote) };
  });
  const queries = draft.items.filter(i => i.kind === 'query').map(i => i.payload);
  return { title: draft.title || undefined, note: draft.note || undefined, mentions, queries };
}
