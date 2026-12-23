/**
 * Shared bits for the /api/rank-tracking routes: who is asking, on which
 * plan, and JSON body parsing. The account is the signed-in user (the same
 * owner scoping brands use).
 */
import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getUserEffectivePlan } from '@/lib/helpers';
import { ensureRankSchema } from './schema';
import { normalizeDomain } from './domain';
import { loadBrandScope, loadSiteScope, type BrandScope, type SiteFilter } from './brand-scope';
export type { SiteFilter };

export interface RankCaller { userId: string; accountId: string; email: string; plan: string }

export async function rankCaller(request: Request): Promise<RankCaller | Response> {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  await ensureRankSchema();
  const plan = await getUserEffectivePlan(auth.id);
  return { userId: auth.id, accountId: auth.id, email: auth.email, plan };
}

export async function jsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await request.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const noStore = { headers: { 'Cache-Control': 'no-store' } };
export const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const strList = (v: unknown, max = 1000) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max) : []);

/**
 * The selected brand's domain from `?domain=`. Absent means every website on
 * the account; present but empty means the brand has no website yet.
 */
export function scopeDomain(request: Request): string | undefined {
  const q = new URL(request.url).searchParams;
  return q.has('domain') ? normalizeDomain(q.get('domain')) : undefined;
}

/**
 * The client picked in the sidebar, from `?brand=<id>`: undefined when the
 * request names none (the whole account, as the classic pages and the MCP
 * tools ask), a 404 when the brand is not on this account.
 *
 * `?site=<website id>` instead picks one of the owner's own websites (a
 * tracked website with no client): the scope is that website alone.
 */
export async function brandScope(request: Request, c: RankCaller): Promise<BrandScope | undefined | Response> {
  const q = new URL(request.url).searchParams;
  const id = q.get('brand');
  if (id == null) {
    const site = q.get('site');
    if (site == null) return undefined;
    const own = site ? await loadSiteScope(c.accountId, site) : null;
    return own || Response.json({ error: 'Website not found' }, { status: 404 });
  }
  const s = id ? await loadBrandScope(c.accountId, id) : null;
  return s || Response.json({ error: 'Client not found' }, { status: 404 });
}

/** The site filter the read queries take: a brand's linked websites, else a `?domain=`, else everything. */
export function siteFilter(request: Request, scope: BrandScope | undefined): SiteFilter {
  return scope ? { websiteIds: scope.websiteIds } : scopeDomain(request);
}
