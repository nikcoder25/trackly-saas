/**
 * GET /api/cron/reports: the per-client auto-generate schedules must run
 * even when no account has the older account-level email schedule.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.hoisted(() => { process.env.CRON_SECRET = 'test_cron_secret_value'; });

const { poolQuery, runDue, release } = vi.hoisted(() => ({ poolQuery: vi.fn(), runDue: vi.fn(), release: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query: (sql: string, p: unknown[] = []) => poolQuery(sql, p) } }));
vi.mock('@/lib/cron-lock', () => ({ acquireCronLock: async () => ({ release }) }));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/email', () => ({ sendReportEmail: vi.fn().mockResolvedValue({ sent: true }) }));
vi.mock('@/lib/report-schedule', () => ({ runDueReportSchedules: (f: string) => runDue(f) }));

import { GET } from '@/app/api/cron/reports/route';

const call = (frequency: string) => GET(new Request(`http://t/api/cron/reports?frequency=${frequency}`, {
  headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
}));

beforeEach(() => {
  poolQuery.mockReset(); poolQuery.mockResolvedValue({ rows: [] });
  runDue.mockReset(); runDue.mockResolvedValue({ generated: 2, skipped: 0, failed: 0 });
  release.mockReset();
});

describe('scheduled reports cron', () => {
  for (const frequency of ['weekly', 'monthly']) {
    it(`runs the ${frequency} auto-generate schedules when no account has an email schedule`, async () => {
      const res = await call(frequency);
      expect(res.status).toBe(200);
      expect(runDue).toHaveBeenCalledWith(frequency);
      expect(await res.json()).toMatchObject({ usersTargeted: 0, autoReports: { generated: 2 } });
      expect(release).toHaveBeenCalled();
    });
  }
});
