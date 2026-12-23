/**
 * The one "Current plan" card, built from the existing plan config
 * (PRICING_PLANS + PLAN_CREDITS). Before this, the Account page and the
 * Billing page each drew their own plan cards with different wording, and
 * every plan an owner could not switch to read "Included". Settings now
 * shows one card from this function.
 *
 * Dependency-free apart from the plan config, so client code can import it.
 */
import { PRICING_PLANS } from './constants';
import { PLAN_CREDITS } from './plan-config';

export interface PlanCard {
  key: string;
  name: string;
  /** "$49 / month", "$39 / month, billed yearly", "Custom", or null when there is no price to show (owner, trial). */
  price: string | null;
  /** One short line under the price. */
  note: string;
  /** Monthly AI scan credits on this plan, or null when unlimited. */
  aiCredits: number | null;
  /** Monthly rank check credits from PRICING_PLANS, or null when the plan has no row. */
  rankCredits: number | null;
  features: string[];
  /** The user can buy or change a plan (false for owner accounts). */
  canChange: boolean;
}

const UNLIMITED = 99999;

export function planCard(plan: string | null | undefined, billing: 'monthly' | 'annual' | null = null): PlanCard {
  const key = plan || 'free';
  const cfg = PLAN_CREDITS[key] || PLAN_CREDITS.free;
  const pricing = PRICING_PLANS.find(p => p.name.toLowerCase() === key) || null;
  const aiCredits = cfg.monthlyCredits >= UNLIMITED ? null : cfg.monthlyCredits;
  const base = {
    key,
    name: cfg.label,
    aiCredits,
    rankCredits: pricing ? pricing.rankCredits : null,
    features: pricing ? pricing.features : [],
  };
  if (key === 'owner') {
    return { ...base, price: null, note: 'Owner account. No subscription or billing.', canChange: false };
  }
  if (key === 'trial') {
    return { ...base, price: null, note: 'Free trial. It moves to the Free plan when it ends.', canChange: true };
  }
  if (!pricing) return { ...base, price: null, note: '', canChange: true };
  if (pricing.price === 'Custom') return { ...base, price: 'Custom', note: 'Invoiced', canChange: true };
  if (key === 'free') return { ...base, price: `${pricing.price} / month`, note: 'Free plan', canChange: true };
  if (billing === 'annual') {
    return { ...base, price: `${pricing.annualPrice} / month`, note: 'Billed yearly', canChange: true };
  }
  return { ...base, price: `${pricing.price} / month`, note: 'Billed monthly', canChange: true };
}
