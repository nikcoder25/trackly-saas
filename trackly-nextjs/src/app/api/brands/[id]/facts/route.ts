import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandWithAccess } from '@/lib/helpers';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;
  const { id } = await params;
  const access = await getBrandWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });

  const result = await pool.query('SELECT id, brand_id, fact_key, fact_value, category, updated_at FROM brand_facts WHERE brand_id = $1 ORDER BY category, fact_key LIMIT 200', [id]);
  return Response.json({ facts: result.rows });
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;
  const { id } = await params;
  const access = await getBrandWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
  if (access.role === 'viewer') return Response.json({ error: 'Viewers cannot edit facts' }, { status: 403 });

  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  const { facts } = body;
  if (!Array.isArray(facts)) return Response.json({ error: 'Facts must be an array' }, { status: 400 });

  try {
    for (const fact of facts) {
      if (!fact.fact_key || !fact.fact_value) continue;
      await pool.query(
        `INSERT INTO brand_facts (brand_id, fact_key, fact_value, category, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (brand_id, fact_key) DO UPDATE SET fact_value = $3, category = $4, updated_at = NOW()`,
        [id, fact.fact_key, fact.fact_value, fact.category || 'general']
      );
    }
    const result = await pool.query('SELECT id, brand_id, fact_key, fact_value, category, updated_at FROM brand_facts WHERE brand_id = $1 ORDER BY category, fact_key LIMIT 200', [id]);
    return Response.json({ facts: result.rows });
  } catch (e) {
    return Response.json({ error: 'Failed to update facts' }, { status: 500 });
  }
}

/**
 * Delete facts by key: `DELETE ?key=a&key=b`. Only this brand's rows; no
 * other fact is touched (the accuracy POST replaces the whole list).
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;
  const { id } = await params;
  const access = await getBrandWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
  if (access.role === 'viewer') return Response.json({ error: 'Viewers cannot edit facts' }, { status: 403 });

  const keys = new URL(request.url).searchParams.getAll('key').map(k => k.trim()).filter(k => k && k.length <= 500).slice(0, 20);
  if (keys.length === 0) return Response.json({ error: 'Missing key' }, { status: 400 });
  try {
    const r = await pool.query('DELETE FROM brand_facts WHERE brand_id = $1 AND fact_key = ANY($2::text[])', [id, keys]);
    return Response.json({ deleted: r.rowCount || 0 });
  } catch {
    return Response.json({ error: 'Failed to delete facts' }, { status: 500 });
  }
}
