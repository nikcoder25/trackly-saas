/**
 * Saved page checks (the dashboard's single-page GEO audit).
 *
 * Before this table a page check was only kept in the browser's
 * localStorage under one key for every account and client, so a check of
 * any site showed under whichever client was selected. Each check run from
 * the dashboard is now stored here with the account and the client it was
 * run for. Rows from before (no client) are never rewritten: the read path
 * links them to a client by domain at read time (lib/audits-model).
 *
 * brand_id is ON DELETE SET NULL, not CASCADE: deleting a client must not
 * delete a page check; it falls back to "Not linked to a client".
 */
import { randomUUID } from 'node:crypto';
import { pool } from '@/lib/db';
import { schemaOnce } from '@/lib/schema-once';
import { auditOwner, hostKey, type LinkableBrand } from '@/lib/audits-model';

/** Key of the monthly page-check counter (POST /api/geo-audit spends it, GET /api/page-audits reads it). */
export const pageCheckMonthlyKey = (userId: string) => `geo-audit-monthly:${userId}`;

export const ensurePageAuditsSchema: () => Promise<void> = schemaOnce(async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS page_audits (
      id          UUID PRIMARY KEY,
      user_id     TEXT NOT NULL,
      brand_id    TEXT,
      url         TEXT NOT NULL,
      host        TEXT NOT NULL DEFAULT '',
      score       INTEGER NOT NULL,
      title       TEXT,
      result      JSONB NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT page_audits_brand_fk
        FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE SET NULL
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_page_audits_user_brand_created
      ON page_audits (user_id, brand_id, created_at DESC)
  `);
});

export interface PageAuditItem {
  id: string;
  brandId: string | null;
  url: string;
  score: number;
  title: string | null;
  createdAt: string;
  /** True when the row has no client and was matched by its domain at read time. */
  linkedByDomain?: boolean;
}

export interface PageAuditRecord extends PageAuditItem {
  result: Record<string, unknown>;
}

interface Row {
  id: string;
  brand_id: string | null;
  url: string;
  score: number;
  title: string | null;
  created_at: Date | string;
  result?: Record<string, unknown>;
}

const iso = (v: Date | string) => (typeof v === 'string' ? v : v.toISOString());

function toItem(r: Row): PageAuditItem {
  return { id: r.id, brandId: r.brand_id, url: r.url, score: Number(r.score), title: r.title, createdAt: iso(r.created_at) };
}

/** The account's clients with their website, for the read-time link rule. */
export async function accountBrands(userId: string): Promise<LinkableBrand[]> {
  const res = await pool.query(`SELECT id, data->>'website' AS website FROM brands WHERE user_id = $1`, [userId]);
  return (res.rows as Array<{ id: string; website: string | null }>).map((b) => ({ id: b.id, website: b.website }));
}

export async function insertPageAudit(input: {
  userId: string;
  brandId: string;
  url: string;
  score: number;
  title: string | null;
  result: unknown;
}): Promise<PageAuditItem> {
  await ensurePageAuditsSchema();
  const res = await pool.query(
    `INSERT INTO page_audits (id, user_id, brand_id, url, host, score, title, result)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
     RETURNING id, brand_id, url, score, title, created_at`,
    [randomUUID(), input.userId, input.brandId, input.url, hostKey(input.url), Math.round(input.score), input.title, JSON.stringify(input.result)],
  );
  return toItem(res.rows[0] as Row);
}

/**
 * Page checks for one client: its own rows plus rows with no client whose
 * domain matches it (and no other client). Rows with no client that match
 * no client, or several, come back in `unlinked`. Nothing is written.
 */
export async function listPageAuditsForBrand(
  userId: string,
  brandId: string,
  brands: LinkableBrand[],
): Promise<{ audits: PageAuditItem[]; unlinked: PageAuditItem[] }> {
  await ensurePageAuditsSchema();
  const res = await pool.query(
    `SELECT id, brand_id, url, score, title, created_at
       FROM page_audits
      WHERE user_id = $1 AND (brand_id = $2 OR brand_id IS NULL)
      ORDER BY created_at DESC
      LIMIT 200`,
    [userId, brandId],
  );
  const audits: PageAuditItem[] = [];
  const unlinked: PageAuditItem[] = [];
  for (const r of res.rows as Row[]) {
    const item = toItem(r);
    const owner = auditOwner(item, brands);
    if (owner === brandId) audits.push(r.brand_id ? item : { ...item, linkedByDomain: true });
    else if (owner === 'unlinked') unlinked.push(item);
  }
  return { audits, unlinked };
}

/** One page check of the account, with its full result. */
export async function getPageAudit(userId: string, id: string): Promise<PageAuditRecord | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  await ensurePageAuditsSchema();
  const res = await pool.query(
    `SELECT id, brand_id, url, score, title, created_at, result
       FROM page_audits WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [id, userId],
  );
  const r = res.rows[0] as Row | undefined;
  if (!r) return null;
  return { ...toItem(r), result: r.result ?? {} };
}

/** Pages the app has seen on a client's own site (Fix engine crawl), newest first. */
export async function knownPagesForBrand(brandId: string): Promise<string[]> {
  try {
    const res = await pool.query(
      `SELECT url FROM fix_seen_pages WHERE brand_id = $1 ORDER BY first_seen DESC LIMIT 500`,
      [brandId],
    );
    return (res.rows as Array<{ url: string }>).map((r) => r.url);
  } catch {
    // The table is created lazily by the Fix engine; none yet means none known.
    return [];
  }
}
