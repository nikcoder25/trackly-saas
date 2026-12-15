/**
 * Rank tracking scheduler tick.
 *
 * GET /api/cron/rank-tracking
 * Auth: `Authorization: Bearer $CRON_SECRET`.
 *
 * Hit by .github/workflows/cron-rank-tracking.yml (a backup: GitHub runs
 * it only a few times a day) and, every 10 minutes, by the in-process
 * scheduler in instrumentation.ts. Each
 * tick collects finished SERP tasks, starts due checks (a bounded number,
 * so checks spread across the day), runs the "mentioned by AI" alert rule
 * and sends scheduled reports on their day. See lib/rank-tracking/scheduler.ts.
 */
import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { runRankCronJob } from '@/lib/rank-tracking/cron-job';

export const runtime = 'nodejs';
export const maxDuration = 300;
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return NextResponse.json({ error: 'CRON_SECRET not configured' }, { status: 500 });
  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  const ok = !!token && token.length === cronSecret.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(cronSecret));
  if (!ok) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    return NextResponse.json(await runRankCronJob());
  } catch (e) {
    logger.error('cron.rank_tracking.failed', { error: (e as Error).message });
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}
