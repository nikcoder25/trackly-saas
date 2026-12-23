/**
 * GET /api/settings/usage: Settings > Plan and usage, for the whole account.
 *
 *   { plan, period: { endsAt, daysLeft },
 *     ai:   { used, cap },            cap null = no monthly cap
 *     rank: { used, allowance },
 *     byClient: [{ brandId, name, ai, rank }],
 *     notTied: { ai, rank } }         usage that no client can be named for
 *
 * Per-client numbers come from stored rows, nothing estimated:
 *   AI scan credits:   tenant_cost_events (one row = one credit) joined to
 *                      active_runs on run_id, which names the client.
 *   Rank check credits: rt_checks joined to its keyword's website, whose
 *                      brand_id links it to a client (when linked).
 * The totals are the same counts the credit meters use (getCreditStatus,
 * rank creditStatus), so the table adds up to the meters.
 */
import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { logError, serverError } from '@/lib/api-error';
import { getEffectivePlan } from '@/lib/constants';
import { getCreditStatus, currentMonthStart, nextMonthStart } from '@/lib/credits';
import { creditStatus } from '@/lib/rank-tracking/queries';
import { ensureRankSchema } from '@/lib/rank-tracking/schema';

const UNLIMITED = 99999;

export async function GET(request: Request) {
  const auth = await requireVerifiedAuth(request, pool);
  if (auth instanceof Response) return auth;
  try {
    const u = await pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [auth.id]);
    if (!u.rows.length) return Response.json({ error: 'User not found' }, { status: 401 });
    const plan = getEffectivePlan(u.rows[0].plan, u.rows[0].trial_ends_at);
    const now = new Date();
    const monthStart = currentMonthStart(now);
    const monthEnd = nextMonthStart(now);
    await ensureRankSchema();

    const [ai, rank, brands, aiBy, rankBy] = await Promise.all([
      getCreditStatus(auth.id, plan, now),
      creditStatus(auth.id, plan),
      pool.query("SELECT id, data->>'name' AS name FROM brands WHERE user_id = $1 ORDER BY created_at, id", [auth.id]),
      pool.query(
        `SELECT ar.brand_id, COUNT(*)::int AS n
           FROM tenant_cost_events e
           LEFT JOIN active_runs ar ON ar.id = e.run_id AND ar.user_id = e.tenant_id
          WHERE e.tenant_id = $1 AND e.created_at >= $2
          GROUP BY ar.brand_id`,
        [auth.id, monthStart.toISOString()],
      ).catch(() => ({ rows: [] as Array<{ brand_id: string | null; n: number }> })),
      pool.query(
        `SELECT w.brand_id, COALESCE(SUM(c.credits), 0)::int AS n
           FROM rt_checks c JOIN rt_keywords k ON k.id = c.keyword_id JOIN rt_websites w ON w.id = k.website_id
          WHERE w.account_id = $1 AND c.checked_at >= date_trunc('month', NOW()) AND c.provider <> 'import'
          GROUP BY w.brand_id`,
        [auth.id],
      ).catch(() => ({ rows: [] as Array<{ brand_id: string | null; n: number }> })),
    ]);

    const names = new Map<string, string>((brands.rows as Array<{ id: string; name: string | null }>).map(b => [b.id, b.name || 'Unnamed client']));
    const aiMap = new Map<string, number>();
    const rankMap = new Map<string, number>();
    let aiLoose = 0;
    let rankLoose = 0;
    for (const r of aiBy.rows as Array<{ brand_id: string | null; n: number }>) {
      if (r.brand_id && names.has(r.brand_id)) aiMap.set(r.brand_id, Number(r.n) || 0);
      else aiLoose += Number(r.n) || 0;
    }
    for (const r of rankBy.rows as Array<{ brand_id: string | null; n: number }>) {
      if (r.brand_id && names.has(r.brand_id)) rankMap.set(r.brand_id, Number(r.n) || 0);
      else rankLoose += Number(r.n) || 0;
    }
    const byClient = [...names.entries()].map(([brandId, name]) => ({
      brandId, name, ai: aiMap.get(brandId) || 0, rank: rankMap.get(brandId) || 0,
    }));

    const dayMs = 24 * 60 * 60 * 1000;
    return Response.json({
      plan,
      period: { endsAt: monthEnd.toISOString(), daysLeft: Math.max(0, Math.ceil((monthEnd.getTime() - now.getTime()) / dayMs)) },
      ai: { used: ai.monthlyUsed, cap: ai.monthlyCap >= UNLIMITED ? null : ai.monthlyCap },
      rank: { used: rank.usedThisMonth, allowance: rank.allowance },
      byClient,
      notTied: { ai: aiLoose, rank: rankLoose },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    logError('settings.usage_failed', e, {});
    return serverError();
  }
}
