/**
 * GET /api/site-audits/:id/pages/:pageId?brandId=   (or ?siteId=)
 * The report of one page of an audit: the Page check report (same scoring
 * as the Page check tab) plus what the site audit found on this page.
 * Read only.
 */
import { logError } from '@/lib/api-error';
import { auditCaller, noStore } from '@/lib/site-audit/http';
import { auditPage, getAudit } from '@/lib/site-audit/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string; pageId: string }> }): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const c = await auditCaller(request, { brandId: q.get('brandId') ?? undefined, siteId: q.get('siteId') ?? undefined });
  if (c instanceof Response) return c;
  const { id, pageId } = await params;
  try {
    const audit = await getAudit(c.target, id);
    const page = audit ? await auditPage(audit.id, pageId) : null;
    if (!audit || !page) return Response.json({ error: 'Page not found' }, { status: 404 });
    const issues = (audit.summary?.checks ?? [])
      .filter(ch => ch.status === 'error' || ch.status === 'warning')
      .flatMap(ch => ch.pages.filter(p => p.url === page.url).map(p => ({ checkId: ch.id, label: ch.label, status: ch.status, note: p.note || ch.summary, fix: ch.fix })));
    return Response.json({
      brandId: c.target.brandId, siteId: c.target.siteId,
      auditId: audit.id, checkedAt: audit.finishedAt || audit.createdAt,
      page: { ...page, issues },
    }, noStore);
  } catch (e) {
    logError('site_audits.page_failed', e);
    return Response.json({ error: 'Failed to load the page report' }, { status: 500 });
  }
}
