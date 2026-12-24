/**
 * Automatic site audits: no button press.
 *
 *   1. A client is created with a website            -> audit queued at once
 *   2. A client's website address is added or changed -> audit queued at once
 *   3. An own website is added                        -> audit queued at once
 *   4. A site that has never had an audit             -> one first audit (cron)
 *   5. SITE_AUDIT_RECHECK_DAYS after the last audit   -> one re-check (cron)
 *   6. An audit failed for a cause that can pass      -> tried again by itself after
 *      (no answer, time-out, a passing error)            10 minutes, 1 hour and 6 hours,
 *                                                       each as a new audit (cron)
 *
 * The cron tick works on ONE audit at a time, so a long list of sites is
 * spread out and the server is never loaded. Nothing here spends credits or
 * sends email, and nothing here can make saving a client fail: every entry
 * point catches its own errors.
 */
import { after } from 'next/server';
import { pool } from '@/lib/db';
import { logger } from '@/lib/logger';
import { SITE_AUDIT_RECHECK_DAYS, SITE_AUDIT_RETRY_WAITS_MIN } from './constants';
import { rawAudit } from './store';
import { acquireCronLock } from '@/lib/cron-lock';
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
  const go = () => runSiteAuditToEnd(id).catch(e => { logger.warn('site_audit.kick_failed', { id, err: (e as Error).message }); });
  // Inside a request: start once the answer has been sent. Outside one (a
  // background job): start now, without waiting for the next worker tick.
  try { after(go); } catch { void go(); }
}

/**
 * Where a website stands in the line for its automatic audit. Real state
 * only: `auto` says whether an audit will start by itself for this site, and
 * `ahead` counts the audits that run before it (the one running now, the
 * ones waiting, and sites that never had an audit and come first).
 */
export interface AuditLine { auto: 'on' | 'off' | 'no_plan'; ahead: number | null; queued: boolean; /** After a failed audit: when the next automatic try is due, and how many are left. */ retry?: RetryPlan }

export async function auditLine(t: AuditTarget): Promise<AuditLine> {
  await ensureSiteAuditSchema();
  const mine = (await pool.query<{ id: string; status: string; started_by: string; started_at: Date | null; created_at: Date }>(
    `SELECT id, status, started_by, started_at, created_at FROM site_audits
      WHERE ${t.brandId ? 'brand_id' : 'site_id'} = $1 AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1`, [t.brandId ?? t.siteId])).rows[0];
  const running = Number((await pool.query(`SELECT COUNT(*)::int AS n FROM site_audits WHERE status = 'running' AND ($1::uuid IS NULL OR id <> $1)`, [mine?.id ?? null])).rows[0].n);
  if (mine) {
    if (mine.status === 'running' || mine.started_at) return { auto: 'on', ahead: 0, queued: false };
    // Same order as nextQueued: started by a person or a new website first, then the oldest.
    const first = ['manual', 'auto_new', 'auto_changed'].includes(mine.started_by);
    const q = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM site_audits
        WHERE status = 'queued' AND id <> $1 AND (
              (started_by IN ('manual','auto_new','auto_changed')) AND NOT $2::boolean
           OR (started_by IN ('manual','auto_new','auto_changed')) = $2::boolean AND (started_at IS NOT NULL OR created_at < $3))`,
      [mine.id, first, mine.created_at]);
    return { auto: 'on', ahead: running + Number(q.rows[0].n), queued: true };
  }
  if (!autoAuditsOn()) return { auto: 'off', ahead: null, queued: false };
  const live = await pool.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${LIVE_ACCOUNT}`, [t.userId]);
  if (!live.rows.length) return { auto: 'no_plan', ahead: null, queued: false };
  if (!t.domain.includes('.')) return { auto: 'on', ahead: null, queued: false };
  const had = await pool.query(`SELECT 1 FROM site_audits WHERE ${t.brandId ? 'brand_id' : 'site_id'} = $1 LIMIT 1`, [t.brandId ?? t.siteId]);
  if (had.rows.length) return { auto: 'on', ahead: null, queued: false, retry: retryPlan(await failuresInARow(t)) };
  // Never audited: everything waiting, plus the never-audited sites that come first (clients by age, then own websites by name).
  const queued = Number((await pool.query(`SELECT COUNT(*)::int AS n FROM site_audits WHERE status = 'queued'`)).rows[0].n);
  const NEVER = `NOT EXISTS (SELECT 1 FROM site_audits a WHERE a.brand_id = b.id)`;
  let before = 0;
  if (t.brandId) {
    before = Number((await pool.query(
      `SELECT COUNT(*)::int AS n FROM brands b JOIN users u ON u.id = b.user_id
        WHERE COALESCE(b.data->>'website', '') LIKE '%.%' AND ${LIVE_ACCOUNT} AND ${NEVER}
          AND b.created_at < (SELECT created_at FROM brands WHERE id = $1)`, [t.brandId])).rows[0].n);
  } else {
    before = Number((await pool.query(
      `SELECT COUNT(*)::int AS n FROM brands b JOIN users u ON u.id = b.user_id
        WHERE COALESCE(b.data->>'website', '') LIKE '%.%' AND ${LIVE_ACCOUNT} AND ${NEVER}`)).rows[0].n);
    before += Number((await pool.query(
      `SELECT COUNT(*)::int AS n FROM rt_websites w JOIN users u ON u.id = w.account_id
        WHERE w.brand_id IS NULL AND w.domain LIKE '%.%' AND ${LIVE_ACCOUNT}
          AND NOT EXISTS (SELECT 1 FROM site_audits a WHERE a.site_id = w.id) AND w.domain < $1`, [t.domain]).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n);
  }
  return { auto: 'on', ahead: running + queued + before, queued: false };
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

/**
 * Causes that a later try can cure: the site did not answer, answered too
 * late, or sent a passing error. A wrong address, a site that moved, a
 * robots.txt that says no and a plain refusal (403) are not tried again by
 * themselves: asking again would not change the answer, and a site that
 * refuses a bot must not be asked over and over.
 */
const RETRYABLE = /^(network|timeout|dns|tls|http:(429|5\d\d)|challenge|stopped|unknown)/;
/** A failure from before the cause was kept (null) counts as one a retry can cure. */
export const retryableCause = (cause: string | null | undefined) => cause == null || RETRYABLE.test(cause);

export interface RetryPlan { tries: number; left: number; nextAt: string | null }

/**
 * Where a site stands after a failed audit. `failures` are its failed audits
 * in a row, the newest first (cause and end time). Returns the time of the
 * next automatic try, or nextAt null when there is none (tries used up, or a
 * cause a retry cannot cure). Pure.
 */
export function retryPlan(failures: { cause: string | null; finishedAt: string | Date | null }[]): RetryPlan {
  const max = SITE_AUDIT_RETRY_WAITS_MIN.length;
  const tries = failures.length;
  const none: RetryPlan = { tries, left: 0, nextAt: null };
  if (!tries || tries > max) return none;
  const last = failures[0];
  if (!retryableCause(last.cause) || !last.finishedAt) return none;
  const at = new Date(last.finishedAt).getTime() + SITE_AUDIT_RETRY_WAITS_MIN[tries - 1] * 60_000;
  return { tries, left: max - tries + 1, nextAt: new Date(at).toISOString() };
}

/** The failed audits a site has in a row, newest first (none when its latest audit did not fail). */
export async function failuresInARow(t: Pick<AuditTarget, 'brandId' | 'siteId'>): Promise<{ cause: string | null; finishedAt: string | null }[]> {
  await ensureSiteAuditSchema();
  const r = await pool.query<{ status: string; cause: string | null; finished_at: Date | null }>(
    `SELECT status, cause, finished_at FROM site_audits WHERE ${t.brandId ? 'brand_id' : 'site_id'} = $1 ORDER BY created_at DESC LIMIT 8`, [t.brandId ?? t.siteId]);
  const out: { cause: string | null; finishedAt: string | null }[] = [];
  for (const x of r.rows) {
    if (x.status !== 'failed') break;
    out.push({ cause: x.cause, finishedAt: x.finished_at ? new Date(x.finished_at).toISOString() : null });
  }
  return out;
}

/**
 * The next site whose failed audit is due another try, or null. Each try is
 * a new audit, so the failed ones stay in Past audits as they were.
 */
export async function nextRetryTarget(onlyAccount?: string): Promise<AuditTarget | null> {
  await ensureSiteAuditSchema();
  // The latest audit of each site, when it failed in the last two days.
  const r = await pool.query<{ user_id: string; brand_id: string | null; site_id: string | null; domain: string }>(
    `SELECT DISTINCT ON (COALESCE(brand_id, ''), COALESCE(site_id, '')) user_id, brand_id, site_id, domain, status, finished_at
       FROM site_audits WHERE created_at > NOW() - INTERVAL '2 days' AND ($1::text IS NULL OR user_id = $1)
      ORDER BY COALESCE(brand_id, ''), COALESCE(site_id, ''), created_at DESC`, [onlyAccount ?? null]);
  const failed = (r.rows as (typeof r.rows[number] & { status: string; finished_at: Date | null })[])
    .filter(x => x.status === 'failed').sort((a, b) => +new Date(a.finished_at || 0) - +new Date(b.finished_at || 0));
  for (const x of failed) {
    const plan = retryPlan(await failuresInARow({ brandId: x.brand_id, siteId: x.site_id }));
    if (!plan.nextAt || new Date(plan.nextAt).getTime() > Date.now()) continue;
    const live = await pool.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${LIVE_ACCOUNT}`, [x.user_id]);
    if (!live.rows.length) continue;
    const t = x.brand_id ? await brandTarget(x.user_id, x.brand_id) : x.site_id ? await siteTarget(x.user_id, x.site_id) : null;
    // Same website as the one that failed: a changed address already got its own new audit.
    if (t && t.domain.includes('.') && sameWebsite(t.domain, x.domain)) return t;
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
    // A failed audit that is due another try comes before first audits and monthly re-checks.
    const again = autoAuditsOn() ? await nextRetryTarget(account) : null;
    const due = again ? { target: again, startedBy: 'auto_retry' as StartedBy } : autoAuditsOn() ? await nextDueTarget(account) : null;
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


/**
 * One worker tick behind the cron lock, for both triggers: the in-app
 * scheduler (src/instrumentation.ts) and the /api/cron/site-audits route.
 * The lock keeps it to one pod at a time. Returns null when another tick holds it.
 */
export async function runSiteAuditCronJob(opts: ProcessOptions = { budgetMs: 150_000 }): Promise<TickResult | null> {
  const lock = await acquireCronLock('site_audits', 4);
  if (!lock) return null;
  try { return await siteAuditTick(opts); }
  finally { await lock.release().catch(() => {}); }
}
