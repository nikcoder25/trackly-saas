/**
 * Cron tick for site audits.
 *
 * GET /api/cron/site-audits
 * Auth: `Authorization: Bearer $CRON_SECRET`.
 *
 * Each tick: close audits that stopped moving (the stuck-job sweeper), then
 * work on ONE audit for a bounded time. When nothing is waiting, the next
 * site that is due is queued and started: a site that never had an audit,
 * or one whose last audit is older than SITE_AUDIT_RECHECK_DAYS. One site
 * at a time, so a long list is spread out and the server is not loaded.
 *
 * Reads the sites' own public pages only. No AI engine, no credits, no email.
 */
import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { acquireCronLock } from '@/lib/cron-lock';
import { logger } from '@/lib/logger';
import { siteAuditTick } from '@/lib/site-audit/auto';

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

  const lock = await acquireCronLock('site_audits', 4);
  if (!lock) return NextResponse.json({ skipped: true, reason: 'locked' });
  const startedAt = Date.now();
  try {
    const r = await siteAuditTick({ budgetMs: 150_000 });
    logger.info('cron.site_audits.done', { ...r, durationMs: Date.now() - startedAt });
    return NextResponse.json({ ok: true, ...r, durationMs: Date.now() - startedAt });
  } catch (e) {
    logger.error('cron.site_audits.failed', { error: (e as Error).message });
    return NextResponse.json({ error: 'Tick failed', message: (e as Error).message }, { status: 500 });
  } finally {
    await lock.release().catch(() => {});
  }
}
