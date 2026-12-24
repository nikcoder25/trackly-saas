/**
 * Automatic site audits: no button press.
 *
 *   1. A client is created with a website            -> audit queued at once
 *   2. A client's website address is added or changed -> audit queued at once
 *   3. An own website is added                        -> audit queued at once
 *   4. A site that has never had an audit             -> one first audit (cron)
 *   5. SITE_AUDIT_RECHECK_DAYS after the last audit   -> one re-check (cron)
 *
 * The cron tick works on ONE audit at a time, so a long list of sites is
 * spread out and the server is never loaded. Nothing here spends credits or
 * sends email, and nothing here can make saving a client fail: every entry
 * point catches its own errors.
 */
import { after } from 'next/server';
import { pool } from '@/lib/db';
import { logger } from '@/lib/logger';
import { SITE_AUDIT_RECHECK_DAYS } from './constants';
import { rawAudit } from './store';
import { closeWithWhatItHas, crawlGuardOn, processSiteAudit, runSiteAuditToEnd, type ProcessOptions, type ProcessResult } from './run';
import {
  anyRunningFresh, brandTarget, enqueueSiteAudit, ensureSiteAuditSchema, findOverdueQueued, findStalled, nextQueued, siteTarget,
  type AuditTarget, type StartedBy,
} from './store';

/** Queue an audit of a client's website. Returns the audit id, or null (no website, or any error). */
export async function queueBrandAudit(ownerId: string, brandId: string, startedBy: StartedBy): Promise<string | null> {
  try {
    const t = await brandTarget(ownerId, brandId);
    if (!t || !t.domain || !t.domain.includes('.')) return null;
    return (await enqueueSiteAudit(t, startedBy)).audit.id;
  } catch (e) {
    logger.warn('site_audit.auto_queue_failed', { brandId, startedBy, err: (e as Error).message });
    return null;
  }
}

/** Queue an audit of one of the owner's own websites. Returns the audit id, or null. */
export async function queueOwnSiteAudit(accountId: string, siteId: string, startedBy: StartedBy): Promise<string | null> {
  try {
    const t = await siteTarget(accountId, siteId);
    if (!t || !t.domain.includes('.')) return null;
    return (await enqueueSiteAudit(t, startedBy)).audit.id;
  } catch (e) {
    logger.warn('site_audit.auto_queue_failed', { siteId, startedBy, err: (e as Error).message });
    return null;
  }
}

/**
 * Start a queued audit once the current request has been answered. Outside a
 * request (or when this fails for any reason) nothing happens here and the
 * cron tick starts the audit within a few minutes.
 */
/**
 * The off switch for automatic audits: SITE_AUDIT_AUTO=off stops the audits
 * that start by themselves (new website, changed website, first audit,
 * monthly re-check). "Run site audit" keeps working.
 */
export const autoAuditsOn = () => String(process.env.SITE_AUDIT_AUTO || '').trim().toLowerCase() !== 'off';

export function kickSiteAudit(id: string | null): void {
  if (!id || crawlGuardOn()) return;
  try { after(() => runSiteAuditToEnd(id)); } catch { /* no request scope: the cron tick starts it */ }
}

/**
 * A client was created or its website changed: queue an audit and start it.
 * Never throws and never waits for the audit, so it cannot slow down or
 * break saving a client.
 */
export async function autoAuditBrand(ownerId: string, brandId: string, startedBy: 'auto_new' | 'auto_changed'): Promise<void> {
  if (!autoAuditsOn()) return;
  try { kickSiteAudit(await queueBrandAudit(ownerId, brandId, startedBy)); } catch { /* saving the client comes first */ }
}

/**
 * An own website was added: queue an audit and start it. Never throws.
 * `onlyFirst`: skip when this website already has an audit (it was only
 * switched back to "my own website").
 */
export async function autoAuditOwnSite(accountId: string, siteId: string, onlyFirst = false): Promise<void> {
  if (!autoAuditsOn()) return;
  try {
    if (onlyFirst) {
      await ensureSiteAuditSchema();
      const had = await pool.query(`SELECT 1 FROM site_audits WHERE user_id = $1 AND site_id = $2 LIMIT 1`, [accountId, siteId]);
      if (had.rows.length) return;
    }
    kickSiteAudit(await queueOwnSiteAudit(accountId, siteId, 'auto_new'));
  } catch { /* adding the website comes first */ }
}

/** Same website? Compared as a host: protocol, www. and path ignored. */
export function sameWebsite(a: unknown, b: unknown): boolean {
  const host = (v: unknown) => String(typeof v === 'string' ? v : '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  return host(a) === host(b);
}

/**
 * Sites whose owner's plan is live (paid, or a trial that has not ended).
 * Automatic first audits and monthly re-checks only run for these, so the
 * crawler does not keep visiting the sites of accounts that left.
 */
const LIVE_ACCOUNT = `(u.plan IS NOT NULL AND u.plan <> 'free' AND (u.plan <> 'trial' OR u.trial_ends_at > NOW()))`;

/**
 * The next site that is due an automatic audit, or null: sites never audited
 * first, then the one whose last audit is oldest. `onlyAccount` narrows it to
 * one account (tests).
 */
export async function nextDueTarget(onlyAccount?: string): Promise<{ target: AuditTarget; startedBy: StartedBy } | null> {
  const acct = onlyAccount ?? null;
  await ensureSiteAuditSchema();
  const hasSites = (await pool.query<{ t: string | null }>(`SELECT to_regclass('public.rt_websites')::text AS t`)).rows[0]?.t;

  // Clients: no audit yet, or the last one ended more than the interval ago.
  const b = await pool.query<{ id: string; user_id: string; last: Date | null }>(
    `SELECT b.id, b.user_id, (SELECT MAX(COALESCE(a.finished_at, a.created_at)) FROM site_audits a WHERE a.brand_id = b.id) AS last
       FROM brands b JOIN users u ON u.id = b.user_id
      WHERE COALESCE(b.data->>'website', '') LIKE '%.%' AND ${LIVE_ACCOUNT} AND ($2::text IS NULL OR b.user_id = $2)
        AND NOT EXISTS (SELECT 1 FROM site_audits a WHERE a.brand_id = b.id AND a.status IN ('queued','running'))
        AND NOT EXISTS (SELECT 1 FROM site_audits a WHERE a.brand_id = b.id AND COALESCE(a.finished_at, a.created_at) > NOW() - make_interval(days => $1))
      ORDER BY last ASC NULLS FIRST, b.created_at ASC LIMIT 1`, [SITE_AUDIT_RECHECK_DAYS, acct]);
  if (b.rows[0]) {
    const t = await brandTarget(b.rows[0].user_id, b.rows[0].id);
    if (t && t.domain.includes('.')) return { target: t, startedBy: b.rows[0].last ? 'auto_monthly' : 'auto_first' };
  }
  if (!hasSites) return null;
  const s = await pool.query<{ id: string; account_id: string; last: Date | null }>(
    `SELECT w.id, w.account_id, (SELECT MAX(COALESCE(a.finished_at, a.created_at)) FROM site_audits a WHERE a.site_id = w.id) AS last
       FROM rt_websites w JOIN users u ON u.id = w.account_id
      WHERE w.brand_id IS NULL AND w.domain LIKE '%.%' AND ${LIVE_ACCOUNT} AND ($2::text IS NULL OR w.account_id = $2)
        AND NOT EXISTS (SELECT 1 FROM site_audits a WHERE a.site_id = w.id AND a.status IN ('queued','running'))
        AND NOT EXISTS (SELECT 1 FROM site_audits a WHERE a.site_id = w.id AND COALESCE(a.finished_at, a.created_at) > NOW() - make_interval(days => $1))
      ORDER BY last ASC NULLS FIRST, w.domain ASC LIMIT 1`, [SITE_AUDIT_RECHECK_DAYS, acct]);
  if (s.rows[0]) {
    const t = await siteTarget(s.rows[0].account_id, s.rows[0].id);
    if (t) return { target: t, startedBy: s.rows[0].last ? 'auto_monthly' : 'auto_first' };
  }
  return null;
}

/** Stuck-job sweeper: an audit never stays on "running". Returns how many were closed. */
export async function sweepSiteAudits(): Promise<{ closed: number; resumable: string[] }> {
  const { resume, close } = await findStalled();
  const overdue = await findOverdueQueued();
  let closed = 0;
  for (const id of [...close, ...overdue]) {
    await closeWithWhatItHas(id, 'The audit stopped and could not be finished.');
    closed++;
  }
  return { closed, resumable: resume };
}

export interface TickResult { closed: number; worked: string | null; result: ProcessResult | null; queued: string | null; busy: boolean }

/**
 * One cron tick: sweep, then work on one audit for one slice. When nothing
 * is waiting, the next due site (first audit or monthly re-check) is queued
 * and started. One at a time: if a worker is already busy, this tick only sweeps.
 * `account` keeps the tick to one account's audits (the tests share a database).
 */
export async function siteAuditTick(opts: ProcessOptions = {}, account?: string): Promise<TickResult> {
  const out: TickResult = { closed: 0, worked: null, result: null, queued: null, busy: false };
  const swept = await sweepSiteAudits();
  out.closed = swept.closed;
  if (await anyRunningFresh(account)) { out.busy = true; return out; }

  let resumable = swept.resumable;
  if (account) {
    const mine = await Promise.all(resumable.map(async r => ((await rawAudit(r))?.userId === account ? r : null)));
    resumable = mine.filter((r): r is string => !!r);
  }
  let id = resumable[0] ?? await nextQueued(account);
  if (!id) {
    const due = autoAuditsOn() ? await nextDueTarget(account) : null;
    if (due) {
      try { id = (await enqueueSiteAudit(due.target, due.startedBy)).audit.id; out.queued = id; }
      catch (e) { logger.warn('site_audit.due_queue_failed', { err: (e as Error).message }); }
    }
  }
  if (!id) return out;
  out.worked = id;
  out.result = await processSiteAudit(id, opts);
  return out;
}
