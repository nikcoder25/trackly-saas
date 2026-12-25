import { pool } from '@/lib/db';
import { requireAdmin } from '@/lib/admin-auth';
import { logError, serverError } from '@/lib/api-error';
import { summarizePlanRevenue } from '@/lib/plan-revenue';

// A paying subscriber: on a paid plan with a live subscription bound.
const PAYING_SQL = `plan IN ('starter', 'pro', 'agency', 'enterprise')
  AND COALESCE(settings->>'subscription_id', '') != ''
  AND COALESCE(settings->>'subscription_status', 'active') NOT IN ('cancelled', 'canceled', 'expired', 'not_found')`;

export async function GET(request: Request) {
  const admin = await requireAdmin(request);
  if (admin instanceof Response) return admin;

  try {
    const [
      planRevenue,
      subscriptionStats,
      recentWebhooks,
      monthlyGrowth,
      churnedUsers,
    ] = await Promise.all([
      // Paying subscribers by plan and product. Only users who hold a live
      // subscription count: trial, owner and admin-granted plans pay nothing.
      pool.query(`
        SELECT plan, settings->>'dodo_product_id' AS product_id, COUNT(*)::int AS count
        FROM users
        WHERE ${PAYING_SQL}
        GROUP BY plan, settings->>'dodo_product_id'
      `),
      // Users with subscriptions vs free
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE ${PAYING_SQL})::int AS paid_users,
          COUNT(*) FILTER (WHERE plan = 'free')::int AS free_users,
          COUNT(*) FILTER (WHERE ${PAYING_SQL})::int AS active_subscriptions
        FROM users
      `),
      // Recent webhook events (table only has event_id, event_type, processed_at)
      pool.query(`
        SELECT event_id, event_type, processed_at AS created_at
        FROM webhook_events
        ORDER BY processed_at DESC LIMIT 25
      `),
      // Monthly user growth (last 6 months)
      pool.query(`
        SELECT
          DATE_TRUNC('month', created_at) AS month,
          COUNT(*)::int AS new_users,
          COUNT(*) FILTER (WHERE ${PAYING_SQL})::int AS new_paid
        FROM users
        WHERE created_at >= NOW() - INTERVAL '6 months'
        GROUP BY DATE_TRUNC('month', created_at)
        ORDER BY month ASC
      `),
      // Cancellations and downgrades in the last 30 days, from the billing
      // ledger every path writes to (webhook, cancel route, reconcile job).
      pool.query(`
        SELECT u.email, u.plan,
          jsonb_build_object('from', be.from_plan, 'to', be.to_plan, 'source', be.source) AS details,
          be.created_at
        FROM billing_events be
        JOIN users u ON u.id::text = be.user_id
        WHERE be.event_type IN ('plan_cancelled', 'plan_downgraded')
          AND be.created_at >= NOW() - INTERVAL '30 days'
        ORDER BY be.created_at DESC LIMIT 20
      `),
    ]);

    const rows = summarizePlanRevenue(planRevenue.rows);
    const totalMrr = rows.reduce((sum, r) => sum + r.estimated_mrr, 0);

    return Response.json({
      totalMrr,
      planRevenue: rows,
      subscriptionStats: subscriptionStats.rows[0],
      recentPayments: recentWebhooks.rows,
      monthlyGrowth: monthlyGrowth.rows,
      churnedUsers: churnedUsers.rows,
    });
  } catch (e) {
    logError('admin_backend.revenue.failed', e);
    return serverError({ message: 'Failed to load revenue data' });
  }
}
