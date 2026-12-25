/**
 * Site audits in the database: the job row, its pages, and the queue rules.
 *
 * Two new tables, nothing existing is changed:
 *   site_audits       one row per audit of one website (a client's, or one
 *                     of the owner's own websites)
 *   site_audit_pages  one row per page read in that audit
 *
 * One website has at most one audit waiting or running (a unique index), so
 * a double click or two triggers at once cannot start two crawls of a site.
 */
import { randomUUID } from 'node:crypto';
import { pool } from '@/lib/db';
import { schemaOnce } from '@/lib/schema-once';
import type { PageCheckReport } from '@/lib/page-check';
import type { CrawlState } from './crawler';
import type { PageFacts } from './html';
import type { AuditContext, CheckResult } from './checks';
import { isPageKind, looksLegal, type PageKind } from './classify';
import type { AuditSummary } from './score';
import { SITE_AUDIT_HARD_LIMIT_MINUTES, SITE_AUDIT_MAX_ATTEMPTS, SITE_AUDIT_STALE_SECONDS } from './constants';

export type SiteAuditStatus = 'queued' | 'running' | 'done' | 'partial' | 'failed';
/** Who started it: a person (manual) or one of the automatic triggers. */
export type StartedBy = 'manual' | 'auto_new' | 'auto_changed' | 'auto_first' | 'auto_monthly' | 'auto_retry';

export const ensureSiteAuditSchema: () => Promise<void> = schemaOnce(async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_audits (
      id           UUID PRIMARY KEY,
      user_id      TEXT NOT NULL,
      brand_id     TEXT,
      site_id      TEXT,
      domain       TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued','running','done','partial','failed')),
      started_by   TEXT NOT NULL DEFAULT 'manual',
      phase        TEXT NOT NULL DEFAULT 'waiting',
      reason       TEXT,
      score        INTEGER,
      summary      JSONB,
      state        JSONB,
      pages_done   INTEGER NOT NULL DEFAULT 0,
      pages_total  INTEGER NOT NULL DEFAULT 0,
      attempts     INTEGER NOT NULL DEFAULT 0,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at   TIMESTAMPTZ,
      heartbeat_at TIMESTAMPTZ,
      finished_at  TIMESTAMPTZ,
      CONSTRAINT site_audits_brand_fk
        FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE CASCADE
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_site_audits_target ON site_audits (user_id, brand_id, site_id, created_at DESC)`);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_site_audits_one_active
      ON site_audits (user_id, COALESCE(brand_id, ''), COALESCE(site_id, ''))
      WHERE status IN ('queued','running')
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_audit_pages (
      id        BIGSERIAL PRIMARY KEY,
      audit_id  UUID NOT NULL REFERENCES site_audits(id) ON DELETE CASCADE,
      url       TEXT NOT NULL,
      status    INTEGER NOT NULL DEFAULT 0,
      score     INTEGER,
      title     TEXT,
      errors    INTEGER NOT NULL DEFAULT 0,
      warnings  INTEGER NOT NULL DEFAULT 0,
      facts     JSONB NOT NULL,
      report    JSONB,
      UNIQUE (audit_id, url)
    )
  `);
  // Added later. A new empty column: no stored row is rewritten.
  await pool.query(`ALTER TABLE site_audits ADD COLUMN IF NOT EXISTS cause TEXT`);
  await pool.query(`ALTER TABLE site_audit_pages ADD COLUMN IF NOT EXISTS kind TEXT`);
});

/** The website an audit is for: a client's site, or one of the owner's own websites. */
export interface AuditTarget {
  userId: string;
  brandId: string | null;
  siteId: string | null;
  domain: string;
  name: string;
}

export interface SiteAuditRow {
  id: string;
  userId: string;
  brandId: string | null;
  siteId: string | null;
  domain: string;
  status: SiteAuditStatus;
  startedBy: StartedBy;
  phase: string;
  reason: string | null;
  /** The raw cause of a failure (for example "network:ECONNRESET" or "http:403"). null on audits from before it was kept. */
  cause: string | null;
  score: number | null;
  pagesDone: number;
  pagesTotal: number;
  attempts: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface StoredSummary extends AuditSummary {
  checks: CheckResult[];
  /** Check ids, the costliest first. */
  fixFirst: string[];
  /** Version of the rules that produced these results. Missing on audits from before it was kept (version 1). */
  rules?: number;
  pagesRead: number;
  pageCap: number;
  sitemapPages: number;
}

interface DbRow {
  id: string; user_id: string; brand_id: string | null; site_id: string | null; domain: string; status: SiteAuditStatus;
  started_by: StartedBy; phase: string; reason: string | null; cause: string | null; score: number | null; pages_done: number; pages_total: number;
  attempts: number; created_at: Date | string; started_at: Date | string | null; finished_at: Date | string | null;
  summary?: StoredSummary | null; state?: CrawlState | null;
}

const iso = (v: Date | string | null) => (v == null ? null : typeof v === 'string' ? v : v.toISOString());
const COLS = 'id, user_id, brand_id, site_id, domain, status, started_by, phase, reason, cause, score, pages_done, pages_total, attempts, created_at, started_at, finished_at';

function toRow(r: DbRow): SiteAuditRow {
  return {
    id: r.id, userId: r.user_id, brandId: r.brand_id, siteId: r.site_id, domain: r.domain, status: r.status, startedBy: r.started_by,
    phase: r.phase, reason: r.reason, cause: r.cause ?? null, score: r.score == null ? null : Number(r.score), pagesDone: Number(r.pages_done), pagesTotal: Number(r.pages_total),
    attempts: Number(r.attempts), createdAt: iso(r.created_at)!, startedAt: iso(r.started_at), finishedAt: iso(r.finished_at),
  };
}

const targetWhere = (t: Pick<AuditTarget, 'userId' | 'brandId' | 'siteId'>) => ({
  sql: `user_id = $1 AND COALESCE(brand_id, '') = $2 AND COALESCE(site_id, '') = $3`,
  args: [t.userId, t.brandId || '', t.siteId || ''] as string[],
});

/**
 * Put an audit in the queue. When the website already has one waiting or
 * running, that one is returned and nothing new is created.
 */
export async function enqueueSiteAudit(t: AuditTarget, startedBy: StartedBy): Promise<{ audit: SiteAuditRow; created: boolean }> {
  await ensureSiteAuditSchema();
  const ins = await pool.query<DbRow>(
    `INSERT INTO site_audits (id, user_id, brand_id, site_id, domain, started_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT DO NOTHING
     RETURNING ${COLS}`,
    [randomUUID(), t.userId, t.brandId, t.siteId, t.domain, startedBy]);
  if (ins.rows.length) return { audit: toRow(ins.rows[0]), created: true };
  const active = await activeAudit(t);
  if (active) return { audit: active, created: false };
  throw new Error('Could not queue the site audit');
}

export async function activeAudit(t: Pick<AuditTarget, 'userId' | 'brandId' | 'siteId'>): Promise<SiteAuditRow | null> {
  await ensureSiteAuditSchema();
  const w = targetWhere(t);
  const r = await pool.query<DbRow>(`SELECT ${COLS} FROM site_audits WHERE ${w.sql} AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1`, w.args);
  return r.rows[0] ? toRow(r.rows[0]) : null;
}

/** Finished audits of a website, newest first (no page lists). */
export async function auditHistory(t: Pick<AuditTarget, 'userId' | 'brandId' | 'siteId'>, limit = 24): Promise<SiteAuditRow[]> {
  await ensureSiteAuditSchema();
  const w = targetWhere(t);
  const r = await pool.query<DbRow>(`SELECT ${COLS} FROM site_audits WHERE ${w.sql} AND status IN ('done','partial','failed') ORDER BY COALESCE(finished_at, created_at) DESC LIMIT ${Math.max(1, Math.min(100, limit))}`, w.args);
  return r.rows.map(toRow);
}

/** One audit with its results, only when it belongs to this website. */
export async function getAudit(t: Pick<AuditTarget, 'userId' | 'brandId' | 'siteId'>, id: string): Promise<(SiteAuditRow & { summary: StoredSummary | null }) | null> {
  await ensureSiteAuditSchema();
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const w = targetWhere(t);
  const r = await pool.query<DbRow>(`SELECT ${COLS}, summary FROM site_audits WHERE ${w.sql} AND id = $4`, [...w.args, id]);
  return r.rows[0] ? { ...toRow(r.rows[0]), summary: r.rows[0].summary ?? null } : null;
}

export interface PageListItem { id: string; url: string; status: number; score: number | null; title: string | null; errors: number; warnings: number; /** Page class; null on audits from before pages had one. */ kind: PageKind | null }

/** The pages of one audit, worst first: lowest score, then most errors. Pages that did not load come last. */
export async function auditPages(auditId: string): Promise<PageListItem[]> {
  await ensureSiteAuditSchema();
  const r = await pool.query(`SELECT id, url, status, score, title, errors, warnings, kind FROM site_audit_pages WHERE audit_id = $1`, [auditId]);
  const rows: PageListItem[] = r.rows.map(x => ({ id: String(x.id), url: x.url, status: Number(x.status), score: x.score == null ? null : Number(x.score), title: x.title, errors: Number(x.errors), warnings: Number(x.warnings), kind: isPageKind(x.kind) ? x.kind : null }));
  return rows.sort(worstFirst);
}

/**
 * Worst pages first: most errors, then most warnings, then the lowest page
 * score. Legal pages (privacy, terms) go last whatever their numbers, because
 * nobody fixes a ranking problem there first.
 */
export function worstFirst(a: Pick<PageListItem, 'url' | 'errors' | 'warnings' | 'score' | 'kind'>, b: Pick<PageListItem, 'url' | 'errors' | 'warnings' | 'score' | 'kind'>): number {
  const legal = (p: typeof a) => (p.kind ? p.kind === 'legal' : looksLegal(p.url)) ? 1 : 0;
  return legal(a) - legal(b)
    || b.errors - a.errors
    || b.warnings - a.warnings
    || (a.score ?? 101) - (b.score ?? 101)
    || a.url.localeCompare(b.url);
}

export async function auditPage(auditId: string, pageId: string): Promise<{ id: string; url: string; status: number; score: number | null; report: PageCheckReport | null } | null> {
  if (!/^\d{1,18}$/.test(pageId)) return null;
  const r = await pool.query(`SELECT id, url, status, score, report FROM site_audit_pages WHERE audit_id = $1 AND id = $2`, [auditId, pageId]);
  const x = r.rows[0];
  return x ? { id: String(x.id), url: x.url, status: Number(x.status), score: x.score == null ? null : Number(x.score), report: x.report ?? null } : null;
}

/* ─────────────────────────── the worker's side ─────────────────────────── */

export interface ClaimedAudit extends SiteAuditRow { state: CrawlState | null }

/**
 * Take an audit to work on it. Only one worker gets it: a waiting audit, or
 * a running one that has shown no sign of life for SITE_AUDIT_STALE_SECONDS.
 */
export async function claimSiteAudit(id: string): Promise<ClaimedAudit | null> {
  await ensureSiteAuditSchema();
  const r = await pool.query<DbRow>(
    `UPDATE site_audits
        SET status = 'running', started_at = COALESCE(started_at, NOW()), heartbeat_at = NOW(), attempts = attempts + 1,
            phase = CASE WHEN phase = 'waiting' THEN 'opening' ELSE phase END
      WHERE id = $1 AND (status = 'queued' OR (status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < NOW() - make_interval(secs => $2))))
      RETURNING ${COLS}, state`, [id, SITE_AUDIT_STALE_SECONDS]);
  return r.rows[0] ? { ...toRow(r.rows[0]), state: r.rows[0].state ?? null } : null;
}

export async function heartbeat(id: string): Promise<void> {
  await pool.query(`UPDATE site_audits SET heartbeat_at = NOW() WHERE id = $1 AND status = 'running'`, [id]);
}

export async function saveProgress(id: string, p: { state?: CrawlState; phase?: string; pagesDone?: number; pagesTotal?: number }): Promise<void> {
  await pool.query(
    `UPDATE site_audits SET heartbeat_at = NOW(),
            state = COALESCE($2::jsonb, state), phase = COALESCE($3, phase),
            pages_done = COALESCE($4::int, pages_done), pages_total = GREATEST(COALESCE($5::int, pages_total), COALESCE($4::int, pages_done))
      WHERE id = $1 AND status = 'running'`,
    [id, p.state ? JSON.stringify(p.state) : null, p.phase ?? null, p.pagesDone ?? null, p.pagesTotal ?? null]);
}

/** Hand a half-done audit back to the queue so the next slice (or another worker) carries on. */
export async function pauseSiteAudit(id: string, state: CrawlState, pagesDone: number, pagesTotal: number): Promise<void> {
  await pool.query(
    `UPDATE site_audits SET status = 'queued', heartbeat_at = NOW(), state = $2::jsonb, pages_done = $3::int, pages_total = GREATEST($4::int, $3::int)
      WHERE id = $1 AND status = 'running'`, [id, JSON.stringify(state), pagesDone, pagesTotal]);
}

export async function savePage(auditId: string, facts: PageFacts, report: PageCheckReport | null): Promise<void> {
  await pool.query(
    `INSERT INTO site_audit_pages (audit_id, url, status, score, title, facts, report)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
     ON CONFLICT (audit_id, url) DO UPDATE SET status = EXCLUDED.status, score = EXCLUDED.score, title = EXCLUDED.title, facts = EXCLUDED.facts, report = EXCLUDED.report`,
    [auditId, facts.url, facts.status, facts.score, facts.title ? facts.title.slice(0, 300) : null, JSON.stringify(facts), report ? JSON.stringify(report) : null]);
}

export async function loadPageFacts(auditId: string): Promise<PageFacts[]> {
  const r = await pool.query<{ facts: PageFacts }>(`SELECT facts FROM site_audit_pages WHERE audit_id = $1 ORDER BY id`, [auditId]);
  return r.rows.map(x => x.facts);
}

export async function countPages(auditId: string): Promise<number> {
  const r = await pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM site_audit_pages WHERE audit_id = $1`, [auditId]);
  return r.rows[0]?.n ?? 0;
}

/** Close an audit with its results. The crawl state is dropped: it is only needed while running. */
export async function finishSiteAudit(id: string, r: { status: 'done' | 'partial'; reason: string | null; summary: StoredSummary; pageCounts: Map<string, { errors: number; warnings: number }>; kinds?: Map<string, PageKind> }): Promise<void> {
  await ensureSiteAuditSchema();
  const urls = [...r.pageCounts.keys()];
  if (urls.length) {
    await pool.query(
      `UPDATE site_audit_pages p SET errors = v.errors, warnings = v.warnings
         FROM (SELECT UNNEST($2::text[]) AS url, UNNEST($3::int[]) AS errors, UNNEST($4::int[]) AS warnings) v
        WHERE p.audit_id = $1 AND p.url = v.url`,
      [id, urls, urls.map(u => r.pageCounts.get(u)!.errors), urls.map(u => r.pageCounts.get(u)!.warnings)]);
  }
  // The class of each page of this audit (its own rows, written once as it ends).
  const kindUrls = [...(r.kinds?.keys() ?? [])];
  if (kindUrls.length) {
    await pool.query(
      `UPDATE site_audit_pages p SET kind = v.kind
         FROM (SELECT UNNEST($2::text[]) AS url, UNNEST($3::text[]) AS kind) v
        WHERE p.audit_id = $1 AND p.url = v.url`,
      [id, kindUrls, kindUrls.map(u => r.kinds!.get(u)!)]);
  }
  await pool.query(
    `UPDATE site_audits SET status = $2, reason = $3, score = $4, summary = $5::jsonb, state = NULL, phase = 'finished',
            pages_done = $6::int, pages_total = GREATEST(pages_total, $6::int), finished_at = NOW(), heartbeat_at = NOW()
      WHERE id = $1 AND status IN ('queued','running')`,
    [id, r.status, r.reason, r.summary.score, JSON.stringify(r.summary), r.summary.pagesRead]);
}

export async function failSiteAudit(id: string, reason: string, cause: string | null = null): Promise<void> {
  await ensureSiteAuditSchema();
  await pool.query(
    `UPDATE site_audits SET status = 'failed', reason = $2, cause = $3, state = NULL, phase = 'finished', finished_at = NOW(), heartbeat_at = NOW()
      WHERE id = $1 AND status IN ('queued','running')`, [id, reason.slice(0, 500), cause ? cause.slice(0, 120) : null]);
}

/**
 * Audits that stopped moving. Returns the ones to pick up again and the ones
 * that have had their chances and must be closed with what they have.
 */
export async function findStalled(limit = 20): Promise<{ resume: string[]; close: string[] }> {
  await ensureSiteAuditSchema();
  const r = await pool.query<{ id: string; give_up: boolean }>(
    `SELECT id,
            (attempts >= $2 OR COALESCE(started_at, created_at) < NOW() - make_interval(mins => $3)) AS give_up
       FROM site_audits
      WHERE status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < NOW() - make_interval(secs => $1))
      ORDER BY heartbeat_at NULLS FIRST LIMIT ${Math.max(1, Math.min(100, limit))}`,
    [SITE_AUDIT_STALE_SECONDS, SITE_AUDIT_MAX_ATTEMPTS, SITE_AUDIT_HARD_LIMIT_MINUTES]);
  return { resume: r.rows.filter(x => !x.give_up).map(x => x.id), close: r.rows.filter(x => x.give_up).map(x => x.id) };
}

/** Waiting audits that have been through too many tries or too much time: close them too. */
export async function findOverdueQueued(): Promise<string[]> {
  await ensureSiteAuditSchema();
  const r = await pool.query<{ id: string }>(
    `SELECT id FROM site_audits WHERE status = 'queued' AND started_at IS NOT NULL
        AND (attempts >= $1 * 6 OR started_at < NOW() - make_interval(mins => $2))`,
    [SITE_AUDIT_MAX_ATTEMPTS, SITE_AUDIT_HARD_LIMIT_MINUTES]);
  return r.rows.map(x => x.id);
}

/** The next waiting audit: ones a person or a new website started first, then the oldest. */
export async function nextQueued(account?: string): Promise<string | null> {
  await ensureSiteAuditSchema();
  const r = await pool.query<{ id: string }>(
    `SELECT id FROM site_audits WHERE status = 'queued' AND ($1::text IS NULL OR user_id = $1)
      ORDER BY (started_by IN ('manual','auto_new','auto_changed')) DESC, (started_at IS NOT NULL) DESC, created_at ASC LIMIT 1`, [account ?? null]);
  return r.rows[0]?.id ?? null;
}

/** True when a worker is busy on some audit right now. */
export async function anyRunningFresh(account?: string): Promise<boolean> {
  await ensureSiteAuditSchema();
  const r = await pool.query(`SELECT 1 FROM site_audits WHERE status = 'running' AND heartbeat_at >= NOW() - make_interval(secs => $1) AND ($2::text IS NULL OR user_id = $2) LIMIT 1`, [SITE_AUDIT_STALE_SECONDS, account ?? null]);
  return r.rows.length > 0;
}

export async function rawAudit(id: string): Promise<(SiteAuditRow & { state: CrawlState | null }) | null> {
  await ensureSiteAuditSchema();
  const r = await pool.query<DbRow>(`SELECT ${COLS}, state FROM site_audits WHERE id = $1`, [id]);
  return r.rows[0] ? { ...toRow(r.rows[0]), state: r.rows[0].state ?? null } : null;
}

/* ─────────────────────────── targets ─────────────────────────── */

const bareDomain = (website: string) => String(website || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();

/** The audit target of one client, or null when the client has no website saved. */
export async function brandTarget(ownerId: string, brandId: string): Promise<AuditTarget | null> {
  const r = await pool.query<{ name: string | null; website: string | null }>(
    `SELECT data->>'name' AS name, data->>'website' AS website FROM brands WHERE id = $1 AND user_id = $2`, [brandId, ownerId]);
  const b = r.rows[0];
  if (!b) return null;
  const domain = bareDomain(b.website || '');
  return { userId: ownerId, brandId, siteId: null, domain, name: b.name || domain };
}

/** What the checks know about the business behind a target. */
export async function loadContext(t: AuditTarget): Promise<AuditContext> {
  const ctx: AuditContext = { name: t.name, city: '', areas: [], nap: null };
  if (!t.brandId) return ctx;
  const b = await pool.query<{ name: string | null; city: string | null; areas: unknown }>(
    `SELECT data->>'name' AS name, data->>'city' AS city, data->'nearbyAreas' AS areas FROM brands WHERE id = $1`, [t.brandId]);
  const row = b.rows[0];
  if (row) {
    ctx.name = row.name || ctx.name;
    // "Billings, MT" is saved as one string: the checks look for the city name.
    ctx.city = (row.city || '').split(',')[0].trim();
    ctx.areas = (Array.isArray(row.areas) ? row.areas : []).filter((a): a is string => typeof a === 'string').map(a => a.split(',')[0].trim()).filter(Boolean).slice(0, 30);
  }
  const has = await pool.query<{ t: string | null }>(`SELECT to_regclass('public.nap_audits')::text AS t`);
  if (has.rows[0]?.t) {
    const n = await pool.query<{ canonical: { name?: string; phone?: string; street?: string; postcode?: string } | null }>(
      `SELECT canonical FROM nap_audits WHERE brand_id = $1 AND user_id = $2 ORDER BY COALESCE(last_run_at, created_at) DESC LIMIT 1`, [t.brandId, t.userId]);
    const c = n.rows[0]?.canonical;
    if (c && (c.phone || c.street)) ctx.nap = { name: c.name || ctx.name, phone: c.phone || '', street: c.street || '', postcode: c.postcode || '' };
  }
  return ctx;
}

/** The latest Listings score of a client, shown next to the audit's own sub-scores. */
export async function listingsScore(t: AuditTarget): Promise<{ id: string; score: number; checkedAt: string } | null> {
  if (!t.brandId) return null;
  const has = await pool.query<{ t: string | null }>(`SELECT to_regclass('public.nap_audits')::text AS t`);
  if (!has.rows[0]?.t) return null;
  const r = await pool.query<{ id: string; score: number; at: Date | string }>(
    `SELECT id, score, COALESCE(last_run_at, created_at) AS at FROM nap_audits
      WHERE brand_id = $1 AND user_id = $2 AND score IS NOT NULL ORDER BY COALESCE(last_run_at, created_at) DESC LIMIT 1`, [t.brandId, t.userId]);
  const x = r.rows[0];
  return x ? { id: x.id, score: Number(x.score), checkedAt: iso(x.at)! } : null;
}

/** The audit target of one of the owner's own websites (a tracked website with no client). */
export async function siteTarget(accountId: string, siteId: string): Promise<AuditTarget | null> {
  const has = await pool.query<{ t: string | null }>(`SELECT to_regclass('public.rt_websites')::text AS t`);
  if (!has.rows[0]?.t) return null;
  const r = await pool.query<{ domain: string }>(`SELECT domain FROM rt_websites WHERE id = $1 AND account_id = $2 AND brand_id IS NULL`, [siteId, accountId]);
  const w = r.rows[0];
  return w ? { userId: accountId, brandId: null, siteId, domain: bareDomain(w.domain), name: w.domain } : null;
}

/** The target an existing audit row was made for, as it is now. */
export async function targetOf(a: Pick<SiteAuditRow, 'userId' | 'brandId' | 'siteId' | 'domain'>): Promise<AuditTarget> {
  const t = a.brandId ? await brandTarget(a.userId, a.brandId) : a.siteId ? await siteTarget(a.userId, a.siteId) : null;
  // The audit keeps the address it was started for, even if the saved website changed since.
  return { userId: a.userId, brandId: a.brandId, siteId: a.siteId, domain: a.domain, name: t?.name || a.domain };
}

/** What the client report PDF prints about the site: the latest finished audit of this client. */
export interface ReportSiteHealth {
  domain: string; score: number; checkedAt: string; pagesRead: number; partial: boolean;
  /** The score of the audit before, when there is one. */
  previousScore: number | null;
  counts: { errors: number; warnings: number; passed: number };
  /** The costliest findings, first to fix first. */
  fixes: { title: string; why: string; todo: string; pages: number }[];
}

/**
 * The latest finished site audit of a client, for the report PDF. Null when
 * there is none (the section is then left out) or when it cannot be read:
 * a report is never held up by this.
 */
export async function reportSiteHealth(brandId: string): Promise<ReportSiteHealth | null> {
  try {
    const has = await pool.query<{ t: string | null }>(`SELECT to_regclass('public.site_audits')::text AS t`);
    if (!has.rows[0]?.t) return null;
    await ensureSiteAuditSchema();
    const r = await pool.query<DbRow>(
      `SELECT ${COLS}, summary FROM site_audits
        WHERE brand_id = $1 AND status IN ('done','partial') AND score IS NOT NULL
        ORDER BY finished_at DESC NULLS LAST LIMIT 2`, [brandId]);
    const x = r.rows[0];
    const sum = x?.summary;
    if (!x || !sum || x.score == null) return null;
    const byId = new Map(sum.checks.map(c => [c.id, c]));
    const fixes = sum.fixFirst.map(id => byId.get(id)).filter((c): c is CheckResult => !!c).slice(0, 5)
      .map(c => ({ title: c.summary, why: c.why, todo: c.fix, pages: c.pages.length }));
    return {
      domain: x.domain, score: Number(x.score), checkedAt: iso(x.finished_at || x.created_at)!, pagesRead: sum.pagesRead, partial: x.status === 'partial',
      previousScore: r.rows[1]?.score == null ? null : Number(r.rows[1].score),
      counts: { errors: sum.counts.errors, warnings: sum.counts.warnings, passed: sum.counts.passed },
      fixes,
    };
  } catch {
    return null;
  }
}
