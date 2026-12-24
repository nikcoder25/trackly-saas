/**
 * GET /api/site-audits/:id?brandId=   (or ?siteId=)
 * One past audit with its checks and pages. Served only under the website
 * it belongs to: any other client or website gets 404. Read only.
 */
import { logError } from '@/lib/api-error';
import { auditCaller, noStore } from '@/lib/site-audit/http';
import { auditPages, getAudit } from '@/lib/site-audit/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const c = await auditCaller(request, { brandId: q.get('brandId') ?? undefined, siteId: q.get('siteId') ?? undefined });
  if (c instanceof Response) return c;
  const { id } = await params;
  try {
    const audit = await getAudit(c.target, id);
    if (!audit) return Response.json({ error: 'Audit not found' }, { status: 404 });
    return Response.json({ brandId: c.target.brandId, siteId: c.target.siteId, audit: { ...audit, pages: await auditPages(audit.id) } }, noStore);
  } catch (e) {
    logError('site_audits.get_failed', e);
    return Response.json({ error: 'Failed to load the audit' }, { status: 500 });
  }
}
