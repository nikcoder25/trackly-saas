/**
 * Admin only.
 * GET  /api/rank-tracking/admin/spend - SERP and volume data spend per day (last 30 days) and per provider.
 * POST /api/rank-tracking/admin/spend {action:'refresh_locations'} - reload the city list.
 * POST /api/rank-tracking/admin/spend {action:'retry_failing'} - make every failing keyword due now
 *      (after a provider was topped up or fixed, instead of waiting out the back-off).
 */
import { pool } from '@/lib/db';
import { requireAdmin } from '@/lib/admin-auth';
import { ensureRankSchema } from '@/lib/rank-tracking/schema';
import { refreshLocations } from '@/lib/rank-tracking/locations';
import { providerChain } from '@/lib/rank-tracking/providers';
import { failureReasons } from '@/lib/rank-tracking/errors';

export async function GET(request: Request): Promise<Response> {
  const a = await requireAdmin(request);
  if (a instanceof Response) return a;
  await ensureRankSchema();
  const days = await pool.query(
    `SELECT to_char(date_trunc('day', at), 'YYYY-MM-DD') AS day, provider, kind, SUM(units)::int AS units, SUM(cost_usd)::float AS cost
       FROM rt_spend WHERE at >= NOW() - INTERVAL '30 days' GROUP BY 1, 2, 3 ORDER BY 1 DESC, 2, 3`);
  const totals = await pool.query(
    `SELECT COALESCE(SUM(cost_usd) FILTER (WHERE at >= date_trunc('day', NOW())), 0)::float AS today,
            COALESCE(SUM(cost_usd) FILTER (WHERE at >= date_trunc('month', NOW())), 0)::float AS month,
            COALESCE(SUM(cost_usd) FILTER (WHERE at >= NOW() - INTERVAL '30 days'), 0)::float AS last30
       FROM rt_spend`);
  const queue = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE next_check_at <= NOW() AND pending_provider IS NULL)::int AS due,
            COUNT(*) FILTER (WHERE pending_task_id IS NOT NULL)::int AS pending,
            COUNT(*) FILTER (WHERE fail_count > 0)::int AS failing,
            COUNT(*)::int AS keywords
       FROM rt_keywords`);
  const accounts = await pool.query(
    `SELECT s.account_id AS "accountId", u.email, SUM(s.cost_usd)::float AS cost
       FROM rt_spend s LEFT JOIN users u ON u.id = s.account_id
      WHERE s.at >= date_trunc('month', NOW()) GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20`);
  const locations = await pool.query(`SELECT COUNT(*)::int AS n FROM rt_locations`);
  // Why checks fail, raw. Customers only ever see a generic line (errors.ts).
  const failing = await pool.query<{ reason: string | null; keywords: number }>(
    `SELECT last_error AS reason, COUNT(*)::int AS keywords
       FROM rt_keywords WHERE fail_count > 0 AND last_error IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 10`);
  return Response.json({
    days: days.rows, totals: totals.rows[0], queue: queue.rows[0], topAccounts: accounts.rows, failures: failureReasons(failing.rows),
    providers: providerChain().map((p) => ({ name: p.name, costPerPage: p.costPerPage })), locations: locations.rows[0]?.n || 0,
  }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request): Promise<Response> {
  const a = await requireAdmin(request);
  if (a instanceof Response) return a;
  await ensureRankSchema();
  const body = (await request.json().catch(() => ({}))) as { action?: string };
  if (body.action === 'retry_failing') {
    // Due now, back-off cleared. Keywords already waiting on a provider are left alone.
    const u = await pool.query(
      `UPDATE rt_keywords SET next_check_at = NOW(), fail_count = 0, last_error = NULL
        WHERE fail_count > 0 AND pending_provider IS NULL AND pending_task_id IS NULL`);
    return Response.json({ ok: true, retried: u.rowCount || 0 });
  }
  const n = await refreshLocations();
  return Response.json({ ok: true, locations: n });
}
