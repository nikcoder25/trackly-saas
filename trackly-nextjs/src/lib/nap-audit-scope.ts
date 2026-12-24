/**
 * Client scope for /api/nap-audits/[id]/* routes.
 *
 * ?brandId= scopes a call to one client (the v3 Audits area always sends
 * it): the audit must be that client's, or linked to it by domain. An
 * audit linked to no client can be read but not changed from a client.
 * Without ?brandId the old account-wide check applies (classic UI, MCP).
 */
import { getNapAudit, napAuditVisibleTo } from '@/lib/nap-audits';
import { accountBrands } from '@/lib/page-audits';
import { requestClientBrand } from '@/lib/client-access/request';

export async function napAuditOutOfScope(
  request: Request,
  userId: string,
  id: string,
  forWrite: boolean,
): Promise<Response | null> {
  const brandId = (new URL(request.url).searchParams.get('brandId') || '').trim();
  if (!brandId) return null;
  const brands = await accountBrands(userId);
  const audit = brands.some((b) => b.id === brandId) ? await getNapAudit(userId, id) : null;
  // A client login reads its own client's audits only, never one linked to no client.
  const strict = forWrite || !!(await requestClientBrand());
  if (!audit || !napAuditVisibleTo(audit, brandId, brands, strict)) {
    return Response.json({ error: 'Audit not found' }, { status: 404 });
  }
  return null;
}
