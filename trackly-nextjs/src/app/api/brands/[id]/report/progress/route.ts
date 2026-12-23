import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandWithAccess } from '@/lib/helpers';
import { normalizeBrandRunScores } from '@/lib/run-sov';
import { ensureReportSchema, setProgressStart } from '@/lib/report-builder';
import { validateStartDate } from '@/lib/progress-report';
import { progressFor } from '@/lib/client-report-data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function authBrand(request: Request, id: string) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return { resp: authResult } as const;
  const access = await getBrandWithAccess(id, authResult.id);
  if (!access) return { resp: Response.json({ error: 'Brand not found' }, { status: 404 }) } as const;
  return { user: authResult, access } as const;
}

function brandOf(access: { brand: unknown }) {
  return normalizeBrandRunScores(access.brand as Record<string, unknown>) as Record<string, unknown> & { id: string };
}

/** The progress report of ONE client: baseline, then one period per 30 days. Read only. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await authBrand(request, id);
  if ('resp' in a) return a.resp;
  return Response.json({ brandId: id, progress: await progressFor(brandOf(a.access)) });
}

/**
 * Set this client's start date: { start: 'YYYY-MM-DD' }, or { start: null }
 * to count from the first stored scan again. Only this one setting is
 * saved; no scan and no score is changed.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await authBrand(request, id);
  if ('resp' in a) return a.resp;
  if (a.access.role === 'viewer') return Response.json({ error: 'Viewers cannot change report settings' }, { status: 403 });

  const body = (await request.json().catch(() => null)) as { start?: unknown } | null;
  if (!body || typeof body !== 'object' || !('start' in body)) return Response.json({ error: 'Send a start date, or null to use the first scan.' }, { status: 400 });

  let date: string | null = null;
  if (body.start !== null && body.start !== '') {
    const v = validateStartDate(body.start);
    if (!v.ok) return Response.json({ error: v.error }, { status: 400 });
    date = v.date;
  }
  await ensureReportSchema();
  await setProgressStart(id, date);
  return Response.json({ ok: true, brandId: id, progress: await progressFor(brandOf(a.access)) });
}
