import { pool, ensureColumns } from '@/lib/db';
import { verifyRequestAuthLive } from '@/lib/auth';
import { checkUserIpRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';

export async function POST(request: Request) {
  const user = await verifyRequestAuthLive(request);
  if (!user) return Response.json({ error: 'No token' }, { status: 401 });

  // Rate limit team invites before the "user exists?" probe so attackers
  // can't use this endpoint to enumerate registered email addresses.
  const rl = await checkUserIpRateLimit('team_invite', user.id, getClientIp(request), {
    user: { max: 20, windowMs: 60 * 60 * 1000 },
    ip: { max: 50, windowMs: 60 * 60 * 1000 },
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);

  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  const { email, role, brandIds } = body;
  if (!email || typeof email !== 'string') return Response.json({ error: 'Email required' }, { status: 400 });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return Response.json({ error: 'Invalid email format' }, { status: 400 });
  const validRoles = ['viewer', 'editor'];
  const safeRole = validRoles.includes(role) ? role : 'viewer';

  // brandIds limits the member to those brands. Left out: a new member gets
  // every brand, and an existing member keeps the brands they already have.
  let scope: string[] | null = null;
  if (brandIds !== undefined) {
    if (!Array.isArray(brandIds) || !brandIds.length || brandIds.length > 1000 || !brandIds.every(b => typeof b === 'string' && b)) {
      return Response.json({ error: 'Pick at least one client.' }, { status: 400 });
    }
    scope = [...new Set(brandIds as string[])];
  }

  try {
    await ensureColumns();
    if (scope) {
      const owned = await pool.query('SELECT id FROM brands WHERE user_id = $1 AND id = ANY($2)', [user.id, scope]);
      if (owned.rows.length !== scope.length) return Response.json({ error: 'Client not found' }, { status: 404 });
    }
    const memberResult = await pool.query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [email]);
    if (!memberResult.rows.length) return Response.json({ error: 'User not found. They must register first.' }, { status: 404 });
    const memberId = memberResult.rows[0].id;
    if (memberId === user.id) return Response.json({ error: 'Cannot add yourself' }, { status: 400 });

    await pool.query(
      `INSERT INTO team_members (owner_id, member_id, role, brand_ids) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (owner_id, member_id) DO UPDATE SET role = $3, brand_ids = COALESCE($4::jsonb, team_members.brand_ids)`,
      [user.id, memberId, safeRole, scope ? JSON.stringify(scope) : null]
    );
    return Response.json({ success: true, message: `${email} added as ${safeRole}` });
  } catch (e) {
    return Response.json({ error: 'Failed to invite member' }, { status: 500 });
  }
}
