/**
 * GET /api/page-audits/:id?brandId=  - one page check with its full result.
 *
 * Shown only when it belongs to the selected client: saved for it, or
 * saved with no client and linked to it by domain. A check linked to no
 * client can be read from any of the account's clients (it is listed under
 * "Not linked to a client"); one that belongs to another client is a 404.
 */
import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { clientBrandOf } from '@/lib/client-access/guard';
import { logger } from '@/lib/logger';
import { visibleToClient } from '@/lib/audits-model';
import { accountBrands, getPageAudit } from '@/lib/page-audits';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  const brandId = (new URL(request.url).searchParams.get('brandId') || '').trim();
  if (!brandId) return Response.json({ error: 'brandId is required' }, { status: 400 });
  try {
    const brands = await accountBrands(auth.id);
    if (!brands.some((b) => b.id === brandId)) return Response.json({ error: 'Not found' }, { status: 404 });
    const audit = await getPageAudit(auth.id, id);
    if (!audit || !visibleToClient(audit, brandId, brands, !!clientBrandOf(auth))) return Response.json({ error: 'Not found' }, { status: 404 });
    return Response.json({ brandId, audit }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    logger.error('page_audits.get_failed', { err: (e as Error).message, id });
    return Response.json({ error: 'Failed to load page check' }, { status: 500 });
  }
}
