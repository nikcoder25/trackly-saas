// Monthly recurring revenue for the admin Revenue page.
import { PRICING_PLANS } from './constants';
import { billingCycleForProduct } from './dodo-products';

const dollars = (label: string | undefined): number => {
  const v = Number((label || '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(v) ? v : 0;
};

export interface PlanRevenueRow { plan: string; count: number; price_per_user: number; estimated_mrr: number }

/**
 * Monthly recurring revenue per plan, from the same price list the pricing
 * page shows. Annual subscribers count at the annual per-month price.
 * Enterprise is invoiced at a custom price, so it shows users but $0.
 */
export function summarizePlanRevenue(
  rows: Array<{ plan: string; product_id: string | null; count: number }>,
): PlanRevenueRow[] {
  const byPlan = new Map<string, { count: number; mrr: number }>();
  for (const r of rows) {
    const pricing = PRICING_PLANS.find(p => p.name.toLowerCase() === r.plan);
    const annual = billingCycleForProduct(r.product_id) === 'annual';
    const price = pricing ? dollars(annual ? pricing.annualPrice : pricing.price) : 0;
    const cur = byPlan.get(r.plan) || { count: 0, mrr: 0 };
    cur.count += r.count;
    cur.mrr += r.count * price;
    byPlan.set(r.plan, cur);
  }
  return [...byPlan.entries()]
    .map(([plan, v]) => ({
      plan,
      count: v.count,
      price_per_user: v.count ? Math.round((v.mrr / v.count) * 100) / 100 : 0,
      estimated_mrr: v.mrr,
    }))
    .sort((a, b) => b.estimated_mrr - a.estimated_mrr);
}
