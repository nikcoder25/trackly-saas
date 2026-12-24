/**
 * Who is asking, and for which website. Shared by the site audit routes.
 *
 * A site audit is always one website's: `?brandId=` for a client (the one
 * picked in the switcher) or `?siteId=` for one of the owner's own websites.
 * An audit id is only served together with the website it belongs to, so
 * one client's audit can never be read under another client.
 */
import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandLiteWithAccess } from '@/lib/helpers';
import { clientBrandOf } from '@/lib/client-access/guard';
import { brandTarget, siteTarget, type AuditTarget } from './store';

export interface Caller { target: AuditTarget; canRun: boolean; kind: 'client' | 'own' }

export async function auditCaller(request: Request, ids: { brandId?: unknown; siteId?: unknown }): Promise<Caller | Response> {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  const brandId = typeof ids.brandId === 'string' ? ids.brandId.trim() : '';
  const siteId = typeof ids.siteId === 'string' ? ids.siteId.trim() : '';
  if ((brandId && siteId) || (!brandId && !siteId)) return Response.json({ error: 'Pick one client or one of your own websites.' }, { status: 400 });

  if (brandId) {
    const access = await getBrandLiteWithAccess(brandId, auth.id);
    if (!access) return Response.json({ error: 'Client not found' }, { status: 404 });
    const owner = (access.brand as { userId: string }).userId;
    const target = await brandTarget(owner, brandId);
    if (!target) return Response.json({ error: 'Client not found' }, { status: 404 });
    return { target, canRun: access.role !== 'viewer' && !clientBrandOf(auth), kind: 'client' };
  }
  // An own website belongs to the account itself: never a client login's.
  if (clientBrandOf(auth)) return Response.json({ error: 'Not available with client access' }, { status: 403 });
  const target = await siteTarget(auth.id, siteId);
  if (!target) return Response.json({ error: 'Website not found' }, { status: 404 });
  return { target, canRun: true, kind: 'own' };
}

export const noStore = { headers: { 'Cache-Control': 'no-store' } };
