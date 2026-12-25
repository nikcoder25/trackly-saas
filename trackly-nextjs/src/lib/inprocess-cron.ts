/**
 * In-app timer for the scheduled jobs.
 *
 * GitHub Actions runs schedules late: a job set for every 15 minutes can
 * run three times a day. This timer runs inside the web server and calls
 * the same /api/cron routes on time. GitHub Actions stays as a backup; the
 * lock inside each route means a late GitHub call does nothing twice.
 *
 * Off by default. Turn on with CRON_INPROCESS_SCHEDULER=true.
 *
 * Nothing runs twice across servers: before a job is called, this server
 * claims `tick:<job>` in the shared cron lock (Redis, or Postgres when
 * Redis is down) and holds the claim, without releasing it, until just
 * before the job's next slot.
 *
 * Email outbox, rank tracking and site audits already have their own
 * in-app timers in instrumentation.ts and are not listed here. The nightly
 * citation crawl stays on GitHub Actions: it loops until its queue is
 * empty and a few hours' delay does no harm.
 */
import { acquireRedisLock, acquirePostgresLock } from './cron-lock';
import { logger } from './logger';

export interface CronJob {
  name: string;
  path: string;
  /** Run every N minutes (N >= 2), aligned to the clock. */
  every?: number;
  /** Minute offset for an `every` job, e.g. 17 for "hourly at :17". */
  offset?: number;
  /** Run once at this UTC time, "HH:MM". */
  at?: string;
  /** With `at`: only on this UTC weekday (0 = Sunday, 1 = Monday). */
  weekday?: number;
  /** With `at`: only on this UTC day of the month. */
  monthDay?: number;
}

/** Same times as .github/workflows/cron*.yml. */
export const CRON_JOBS: CronJob[] = [
  { name: 'scans', path: '/api/cron', every: 60 },
  { name: 'scans-daily-floor', path: '/api/cron?mode=daily_floor', at: '02:30' },
  { name: 'reconcile-payments', path: '/api/cron/reconcile-payments', every: 15 },
  { name: 'nap-audits-worker', path: '/api/cron/nap-audits-worker', every: 15 },
  { name: 'fix-engine-worker', path: '/api/cron/fix-engine-worker', every: 15 },
  { name: 'fix-engine-scheduler', path: '/api/cron/fix-engine-scheduler', every: 15 },
  { name: 'reap-stale-runs', path: '/api/cron/reap-stale-runs', every: 5 },
  { name: 'geo-audits-worker', path: '/api/cron/geo-audits-worker', every: 2 },
  { name: 'trial-nurture', path: '/api/cron/trial-nurture', every: 60, offset: 17 },
  { name: 'volatility', path: '/api/cron/volatility', at: '03:30' },
  { name: 'reports-weekly', path: '/api/cron/reports?frequency=weekly', at: '08:00', weekday: 1 },
  { name: 'nap-monitor-weekly', path: '/api/cron/nap-audits-monitor?frequency=weekly', at: '08:00', weekday: 1 },
  { name: 'reports-monthly', path: '/api/cron/reports?frequency=monthly', at: '08:00', monthDay: 1 },
  { name: 'nap-monitor-monthly', path: '/api/cron/nap-audits-monitor?frequency=monthly', at: '08:00', monthDay: 1 },
];

const MINUTE = 60_000;
/** A timed job missed at its minute (deploy, restart) still runs this long after. */
export const CATCH_UP_MINUTES = 6 * 60;
/** Claim held for a timed job: longer than the catch-up window, shorter than a day. */
const TIMED_HOLD_MINUTES = 12 * 60;

export function inProcessCronEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.CRON_INPROCESS_SCHEDULER === 'true' && !!env.CRON_SECRET && !!cronBaseUrl(env) && env.NODE_ENV !== 'test';
}

export function cronBaseUrl(env: Record<string, string | undefined> = process.env): string {
  return (env.CRON_INTERNAL_URL || env.APP_URL || '').trim().replace(/\/+$/, '');
}

/**
 * The slot a job is in at `now`, or null when it is not due. A job runs at
 * most once per slot. `holdMinutes` is how long the cross-server claim is kept.
 */
export function slotFor(job: CronJob, now: Date): { slot: string; holdMinutes: number } | null {
  if (job.every) {
    const every = Math.max(2, Math.floor(job.every));
    const minutes = Math.floor(now.getTime() / MINUTE) - (job.offset || 0);
    return { slot: String(Math.floor(minutes / every)), holdMinutes: every - 1 };
  }
  if (!job.at) return null;
  const [h, m] = job.at.split(':').map(Number);
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m);
  const t = now.getTime();
  if (t < start || t >= start + CATCH_UP_MINUTES * MINUTE) return null;
  if (job.weekday !== undefined && now.getUTCDay() !== job.weekday) return null;
  if (job.monthDay !== undefined && now.getUTCDate() !== job.monthDay) return null;
  return { slot: now.toISOString().slice(0, 10), holdMinutes: TIMED_HOLD_MINUTES };
}

/** Claim a job's slot for every server. Held until it expires, never released. */
export async function claimSlot(name: string, holdMinutes: number): Promise<boolean> {
  const key = `tick:${name}`;
  if (process.env.CRON_LOCK_ENABLED !== 'false') {
    const redis = await acquireRedisLock(key, holdMinutes * MINUTE);
    if (redis.status === 'acquired') return true;
    if (redis.status === 'contended') return false;
  }
  return !!(await acquirePostgresLock(key, holdMinutes));
}

export interface TickDeps {
  now: () => Date;
  claim: (name: string, holdMinutes: number) => Promise<boolean>;
  call: (job: CronJob) => Promise<void>;
}

export interface CronTicker {
  /** One pass over the job list. Returns the names of the jobs started. */
  tick: () => Promise<string[]>;
}

export function createCronTicker(deps: TickDeps, jobs: CronJob[] = CRON_JOBS): CronTicker {
  const lastSlot = new Map<string, string>();
  const running = new Set<string>();
  return {
    async tick() {
      const started: string[] = [];
      const now = deps.now();
      for (const job of jobs) {
        const due = slotFor(job, now);
        if (!due || lastSlot.get(job.name) === due.slot) continue;
        // Still running from the last slot: leave the slot open and look again next minute.
        if (running.has(job.name)) continue;
        let claimed = false;
        try {
          claimed = await deps.claim(job.name, due.holdMinutes);
        } catch (err) {
          // Lock store down: do not run unguarded, try again next minute.
          logger.warn('cron.inprocess.claim_failed', { job: job.name, error: (err as Error).message });
          continue;
        }
        lastSlot.set(job.name, due.slot);
        if (!claimed) continue; // another server has this slot
        started.push(job.name);
        running.add(job.name);
        void deps.call(job)
          .catch((err) => logger.warn('cron.inprocess.call_failed', { job: job.name, error: (err as Error).message }))
          .finally(() => running.delete(job.name));
      }
      return started;
    },
  };
}

const CALL_TIMEOUT_MS = 330_000; // routes cap at 300 s

async function callRoute(job: CronJob): Promise<void> {
  const started = Date.now();
  const res = await fetch(`${cronBaseUrl()}${job.path}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  const body = (await res.text()).slice(0, 500);
  const fields = { job: job.name, status: res.status, ms: Date.now() - started, body };
  if (res.ok) logger.info('cron.inprocess.ran', fields);
  else logger.warn('cron.inprocess.bad_status', fields);
}

let started = false;

/** Start the timer once per server process. Does nothing unless the flag is on. */
export function startInProcessCron(): boolean {
  if (started || !inProcessCronEnabled()) return false;
  started = true;
  const ticker = createCronTicker({ now: () => new Date(), claim: claimSlot, call: callRoute });
  const tick = () => { void ticker.tick().catch((err) => logger.warn('cron.inprocess.tick_failed', { error: (err as Error).message })); };
  logger.info('cron.inprocess.started', { jobs: CRON_JOBS.length });
  // First pass after the server is up, then every minute.
  setTimeout(() => { tick(); setInterval(tick, MINUTE).unref?.(); }, 60_000).unref?.();
  return true;
}
