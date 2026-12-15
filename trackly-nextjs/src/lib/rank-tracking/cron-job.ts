/**
 * One rank tracking scheduler run: collect finished checks, start due ones,
 * run the "mentioned by AI" alert rule and send scheduled reports.
 *
 * Shared by the /api/cron/rank-tracking route (GitHub Actions) and the
 * in-process scheduler in instrumentation.ts. GitHub throttles every-10-minute
 * schedules to a few runs a day, so the in-process tick is what keeps
 * checks and rechecks moving. The cron lock makes sure only one runs.
 */
import { acquireCronLock } from '@/lib/cron-lock';
import { logger } from '@/lib/logger';
import { runRankTick } from './scheduler';
import { evaluateAiMentionRules } from './alerts';
import { sendDueReports } from './reports';

export type RankCronResult =
  | { skipped: true; reason: 'locked' }
  | ({ ok: true; durationMs: number } & Record<string, unknown>);

export async function runRankCronJob(): Promise<RankCronResult> {
  const lock = await acquireCronLock('rank_tracking', 9);
  if (!lock) return { skipped: true, reason: 'locked' };
  const startedAt = Date.now();
  try {
    const tick = await runRankTick();
    const aiAlerts = await evaluateAiMentionRules(2);
    const reports = await sendDueReports();
    const durationMs = Date.now() - startedAt;
    logger.info('cron.rank_tracking.done', { ...tick, aiAlerts, reports, durationMs });
    return { ok: true, ...tick, aiAlerts, reports, durationMs };
  } finally {
    await lock.release();
  }
}
