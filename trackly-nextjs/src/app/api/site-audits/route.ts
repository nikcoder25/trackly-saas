/**
 * GET  /api/site-audits?brandId=   (or ?siteId= for one of your own websites)
 *      The site audit of one website: the one running now, the latest
 *      results, and the past audits. Read only.
 * POST /api/site-audits  { brandId } or { siteId }
 *      Start a site audit by hand. Crawls the site's own public pages: no AI
 *      engine is called and no credits are spent. One audit per website at a
 *      time: asking again while one runs returns the running one.
 */
import { after } from 'next/server';
import { pool } from '@/lib/db';
import { logError } from '@/lib/api-error';
import { rateLimit, rateLimitResponse } from '@/lib/rate-limit';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';
import { auditCaller, noStore } from '@/lib/site-audit/http';
import { SITE_AUDIT_HARD_LIMIT_MINUTES, SITE_AUDIT_PAGE_CAP, SITE_AUDIT_RECHECK_DAYS, SITE_AUDIT_RULES } from '@/lib/site-audit/constants';
import { pageSpeedEnabled } from '@/lib/site-audit/cwv';
import { auditLine } from '@/lib/site-audit/auto';
import { CHECKS, GROUPS } from '@/lib/site-audit/checks';
import { closeWithWhatItHas, runSiteAuditToEnd } from '@/lib/site-audit/run';
import { activeAudit, auditHistory, auditPages, enqueueSiteAudit, getAudit, listingsScore } from '@/lib/site-audit/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Check ids of this client that are already open in Fixes to make. */
async function openFixes(brandId: string | null): Promise<string[]> {
  if (!brandId) return [];
  const r = await pool.query<{ prompt: string }>(`SELECT prompt FROM recommendations WHERE brand_id = $1 AND type = 'site_audit' AND status IN ('open','in_progress')`, [brandId]);
  return r.rows.map(x => x.prompt);
}

export async function GET(request: Request): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const c = await auditCaller(request, { brandId: q.get('brandId') ?? undefined, siteId: q.get('siteId') ?? undefined });
  if (c instanceof Response) return c;
  const t = c.target;
  try {
    let active = await activeAudit(t);
    // Never stuck on "running": an audit far past its time limit is closed here too, not only by the cron sweeper.
    if (active && active.startedAt && Date.now() - new Date(active.startedAt).getTime() > (SITE_AUDIT_HARD_LIMIT_MINUTES + 5) * 60_000) {
      await closeWithWhatItHas(active.id, 'The audit stopped and could not be finished.');
      active = await activeAudit(t);
    }
    const history = await auditHistory(t);
    const shown = history.find(a => a.status !== 'failed') ?? null;
    // The Audit health card on the other audit tabs: the state only, no results.
    if (q.get('lite') === '1') {
      return Response.json({
        brandId: t.brandId, siteId: t.siteId, active, latest: shown,
        lastFailed: history[0]?.status === 'failed' ? history[0] : null,
      }, noStore);
    }
    const full = shown ? await getAudit(t, shown.id) : null;
    const earlier = shown ? history.filter(a => a.status !== 'failed' && a.score != null && a.id !== shown.id)[0] : null;
    return Response.json({
      brandId: t.brandId, siteId: t.siteId,
      target: { name: t.name, domain: t.domain, kind: c.kind, hasWebsite: t.domain.includes('.') },
      canRun: c.canRun,
      pageCap: SITE_AUDIT_PAGE_CAP,
      recheckDays: SITE_AUDIT_RECHECK_DAYS,
      // The rules a new audit would use. An older audit keeps the results it was given.
      rules: SITE_AUDIT_RULES,
      speedMeasured: pageSpeedEnabled(),
      active,
      latest: full ? { ...full, pages: await auditPages(full.id) } : null,
      previousScore: earlier?.score ?? null,
      // The newest audit failed: say so, above the older results.
      lastFailed: history[0]?.status === 'failed' ? history[0] : null,
      history,
      listings: await listingsScore(t),
      inFixes: c.canRun ? await openFixes(t.brandId) : [],
      // Where this site stands in the line for its automatic audit (real state only).
      line: await auditLine(t).catch(() => null),
      // What an audit checks, for the page before there are results.
      catalog: GROUPS.map(g => ({ id: g.id, title: g.title, question: g.question, checks: CHECKS.filter(k => k.group === g.id).map(k => ({ id: k.id, label: k.label, why: k.why })) })),
    }, noStore);
  } catch (e) {
    logError('site_audits.list_failed', e);
    return Response.json({ error: 'Failed to load the site audit' }, { status: 500 });
  }
}

export async function POST(request: Request): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  const c = await auditCaller(request, { brandId: body.brandId, siteId: body.siteId });
  if (c instanceof Response) return c;
  if (!c.canRun) return Response.json({ error: 'You cannot run an audit for this client.' }, { status: 403 });
  const t = c.target;
  if (!t.domain.includes('.')) return Response.json({ error: 'Add this client\'s website in Settings first.' }, { status: 400 });

  // A safety brake against a stuck button or a script, not a plan limit.
  const { allowed, retryAfter } = await rateLimit(`site-audit:${t.userId}`, 60 * 60 * 1000, 20);
  if (!allowed) return rateLimitResponse(retryAfter);

  try {
    const { audit, created } = await enqueueSiteAudit(t, 'manual');
    // The crawl runs after the response; the cron tick is the safety net if this process stops.
    try { after(() => runSiteAuditToEnd(audit.id)); } catch { /* no request scope: the cron tick starts it */ }
    return Response.json({ brandId: t.brandId, siteId: t.siteId, audit, created }, { status: created ? 201 : 200 });
  } catch (e) {
    logError('site_audits.start_failed', e);
    return Response.json({ error: 'The audit could not be started' }, { status: 500 });
  }
}
