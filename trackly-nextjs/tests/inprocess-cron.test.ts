import { describe, it, expect, vi, beforeEach } from 'vitest';

const { redisLock, pgLock } = vi.hoisted(() => ({ redisLock: vi.fn(), pgLock: vi.fn() }));
vi.mock('@/lib/cron-lock', () => ({
  acquireRedisLock: (...a: unknown[]) => redisLock(...a),
  acquirePostgresLock: (...a: unknown[]) => pgLock(...a),
}));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  CRON_JOBS, slotFor, createCronTicker, claimSlot, inProcessCronEnabled, cronBaseUrl, type CronJob,
} from '@/lib/inprocess-cron';

const at = (iso: string) => new Date(iso);
const job = (name: string) => CRON_JOBS.find((j) => j.name === name)!;

describe('the flag', () => {
  const env = { CRON_SECRET: 's', APP_URL: 'https://livesov.com/', NODE_ENV: 'production' };
  it('is off by default', () => {
    expect(inProcessCronEnabled(env)).toBe(false);
    expect(inProcessCronEnabled({ ...env, CRON_INPROCESS_SCHEDULER: 'false' })).toBe(false);
  });
  it('is on only with the flag, a cron secret and a base url', () => {
    expect(inProcessCronEnabled({ ...env, CRON_INPROCESS_SCHEDULER: 'true' })).toBe(true);
    expect(inProcessCronEnabled({ ...env, CRON_INPROCESS_SCHEDULER: 'true', CRON_SECRET: '' })).toBe(false);
    expect(inProcessCronEnabled({ CRON_INPROCESS_SCHEDULER: 'true', CRON_SECRET: 's' })).toBe(false);
    expect(inProcessCronEnabled({ ...env, CRON_INPROCESS_SCHEDULER: 'true', NODE_ENV: 'test' })).toBe(false);
  });
  it('calls APP_URL unless CRON_INTERNAL_URL is set', () => {
    expect(cronBaseUrl(env)).toBe('https://livesov.com');
    expect(cronBaseUrl({ ...env, CRON_INTERNAL_URL: 'http://127.0.0.1:3000' })).toBe('http://127.0.0.1:3000');
  });
});

describe('the job list matches the workflow files', () => {
  it('covers every scheduled route except the ones with their own timer', () => {
    const paths = CRON_JOBS.map((j) => j.path);
    for (const p of [
      '/api/cron', '/api/cron?mode=daily_floor', '/api/cron/reconcile-payments', '/api/cron/nap-audits-worker',
      '/api/cron/fix-engine-worker', '/api/cron/fix-engine-scheduler', '/api/cron/reap-stale-runs',
      '/api/cron/geo-audits-worker', '/api/cron/trial-nurture', '/api/cron/volatility',
      '/api/cron/reports?frequency=weekly', '/api/cron/reports?frequency=monthly',
      '/api/cron/nap-audits-monitor?frequency=weekly', '/api/cron/nap-audits-monitor?frequency=monthly',
    ]) expect(paths).toContain(p);
    // Own timers in instrumentation.ts: never doubled here.
    for (const p of paths) expect(p).not.toMatch(/process-email-outbox|rank-tracking|site-audits/);
    expect(new Set(CRON_JOBS.map((j) => j.name)).size).toBe(CRON_JOBS.length);
  });
});

describe('slots', () => {
  it('an interval job has one slot per interval, aligned to the clock', () => {
    const j = job('reconcile-payments');
    const a = slotFor(j, at('2026-12-25T10:00:00Z'))!;
    expect(slotFor(j, at('2026-12-25T10:14:59Z'))!.slot).toBe(a.slot);
    expect(slotFor(j, at('2026-12-25T10:15:00Z'))!.slot).not.toBe(a.slot);
    expect(a.holdMinutes).toBe(14);
  });
  it('trial emails keep their :17 minute', () => {
    const j = job('trial-nurture');
    expect(slotFor(j, at('2026-12-25T10:16:59Z'))!.slot).not.toBe(slotFor(j, at('2026-12-25T10:17:00Z'))!.slot);
    expect(slotFor(j, at('2026-12-25T10:17:00Z'))!.slot).toBe(slotFor(j, at('2026-12-25T11:16:59Z'))!.slot);
  });
  it('a daily job is due from its time, for the catch-up window only', () => {
    const j = job('scans-daily-floor');
    expect(slotFor(j, at('2026-12-25T02:29:59Z'))).toBeNull();
    expect(slotFor(j, at('2026-12-25T02:30:00Z'))).toEqual({ slot: '2026-12-25', holdMinutes: 720 });
    expect(slotFor(j, at('2026-12-25T08:29:00Z'))!.slot).toBe('2026-12-25');
    expect(slotFor(j, at('2026-12-25T08:30:00Z'))).toBeNull();
  });
  it('weekly reports run on Monday only, monthly on the 1st only', () => {
    expect(slotFor(job('reports-weekly'), at('2026-12-28T08:00:00Z'))).not.toBeNull(); // Monday
    expect(slotFor(job('reports-weekly'), at('2026-12-25T08:00:00Z'))).toBeNull();     // Friday
    expect(slotFor(job('reports-monthly'), at('2027-01-01T08:05:00Z'))).not.toBeNull();
    expect(slotFor(job('reports-monthly'), at('2026-12-25T08:05:00Z'))).toBeNull();
  });
});

describe('the ticker', () => {
  const jobs: CronJob[] = [{ name: 'a', path: '/api/cron/a', every: 15 }, { name: 'd', path: '/api/cron/d', at: '02:30' }];
  let now = at('2026-12-25T10:00:30Z');
  const claim = vi.fn<(n: string, m: number) => Promise<boolean>>();
  const call = vi.fn<(j: CronJob) => Promise<void>>();
  const flush = () => new Promise((r) => setTimeout(r, 0));
  beforeEach(() => {
    now = at('2026-12-25T10:00:30Z');
    claim.mockReset(); claim.mockResolvedValue(true);
    call.mockReset(); call.mockResolvedValue(undefined);
  });
  const make = () => createCronTicker({ now: () => now, claim, call }, jobs);

  it('runs a job once per slot, however often it ticks', async () => {
    const t = make();
    expect(await t.tick()).toEqual(['a']);
    await flush();
    now = at('2026-12-25T10:01:30Z'); expect(await t.tick()).toEqual([]);
    now = at('2026-12-25T10:14:30Z'); expect(await t.tick()).toEqual([]);
    now = at('2026-12-25T10:15:30Z'); expect(await t.tick()).toEqual(['a']);
    expect(call).toHaveBeenCalledTimes(2);
    expect(claim).toHaveBeenCalledWith('a', 14);
  });

  it('does not run when another server holds the slot', async () => {
    claim.mockResolvedValue(false);
    const t = make();
    expect(await t.tick()).toEqual([]);
    now = at('2026-12-25T10:05:00Z'); expect(await t.tick()).toEqual([]);
    expect(call).not.toHaveBeenCalled();
    expect(claim).toHaveBeenCalledTimes(1); // asked once for the slot, not every minute
  });

  it('two servers ticking in the same minute run the job once', async () => {
    let taken = false;
    claim.mockImplementation(async () => { if (taken) return false; taken = true; return true; });
    const [s1, s2] = [make(), make()];
    const ran = [...(await s1.tick()), ...(await s2.tick())];
    expect(ran).toEqual(['a']);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('never starts a second copy while the first is still running', async () => {
    let finish!: () => void;
    call.mockImplementation(() => new Promise<void>((r) => { finish = r; }));
    const t = make();
    expect(await t.tick()).toEqual(['a']);
    now = at('2026-12-25T10:15:30Z'); expect(await t.tick()).toEqual([]);
    finish(); await flush();
    now = at('2026-12-25T10:16:30Z'); expect(await t.tick()).toEqual(['a']);
  });

  it('a failing call or a lock outage does not stop later runs', async () => {
    call.mockRejectedValueOnce(new Error('boom'));
    const t = make();
    await t.tick(); await flush();
    claim.mockRejectedValueOnce(new Error('lock store down'));
    now = at('2026-12-25T10:15:30Z'); expect(await t.tick()).toEqual([]);
    now = at('2026-12-25T10:16:30Z'); expect(await t.tick()).toEqual(['a']); // retried the same slot
  });

  it('a daily job missed at its minute still runs once in the catch-up window', async () => {
    const t = make();
    now = at('2026-12-25T04:10:00Z');
    expect(await t.tick()).toContain('d');
    now = at('2026-12-25T05:10:00Z');
    expect(await t.tick()).not.toContain('d');
    expect(claim).toHaveBeenCalledWith('d', 720);
  });
});

describe('claimSlot', () => {
  beforeEach(() => { redisLock.mockReset(); pgLock.mockReset(); });
  it('holds the claim for the given minutes and never releases it', async () => {
    const release = vi.fn();
    redisLock.mockResolvedValue({ status: 'acquired', lock: { instanceId: 'x', release } });
    expect(await claimSlot('scans', 59)).toBe(true);
    expect(redisLock).toHaveBeenCalledWith('tick:scans', 59 * 60_000);
    expect(release).not.toHaveBeenCalled();
    expect(pgLock).not.toHaveBeenCalled();
  });
  it('is refused when another server has it', async () => {
    redisLock.mockResolvedValue({ status: 'contended' });
    expect(await claimSlot('scans', 59)).toBe(false);
    expect(pgLock).not.toHaveBeenCalled();
  });
  it('falls back to Postgres when Redis is down', async () => {
    redisLock.mockResolvedValue({ status: 'unavailable' });
    pgLock.mockResolvedValueOnce({ instanceId: 'x', release: vi.fn() }).mockResolvedValueOnce(null);
    expect(await claimSlot('scans', 59)).toBe(true);
    expect(pgLock).toHaveBeenCalledWith('tick:scans', 59);
    expect(await claimSlot('scans', 59)).toBe(false);
  });
});
