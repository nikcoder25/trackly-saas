/**
 * Features that depend on the plan, as the public pricing page lists them.
 *
 *   rank share links      Pro, Agency, Enterprise
 *   REST API access       Agency, Enterprise
 *   white-label reports   Agency, Enterprise
 *   rank alerts           Agency, Enterprise
 *
 * A live free trial gets what Pro gets. Owner accounts keep everything.
 *
 * Nothing is deleted when a plan lacks a feature: saved share links, API
 * keys, branding and alert rules stay stored, stop working with the
 * message below, and work again after an upgrade.
 */
import { pool } from './db';
import { getEffectivePlan } from './constants';

export type PlanFeature = 'rankShareLinks' | 'apiAccess' | 'whiteLabel' | 'rankAlerts';

const PRO_UP = ['trial', 'pro', 'agency', 'enterprise', 'owner'];
const AGENCY_UP = ['agency', 'enterprise', 'owner'];

const FEATURE_PLANS: Record<PlanFeature, string[]> = {
  rankShareLinks: PRO_UP,
  apiAccess: AGENCY_UP,
  whiteLabel: AGENCY_UP,
  rankAlerts: AGENCY_UP,
};

const MESSAGES: Record<PlanFeature, string> = {
  rankShareLinks: 'Rank share links are part of the Pro, Agency and Enterprise plans. Your saved links are kept and work again when you upgrade.',
  apiAccess: 'API access is part of the Agency and Enterprise plans. Your API keys are kept and work again when you upgrade.',
  whiteLabel: 'White-label reports (your logo, name, colour and domain) are part of the Agency and Enterprise plans. Your saved branding is kept and is used again when you upgrade.',
  rankAlerts: 'Rank alerts are part of the Agency and Enterprise plans. Your saved rules are kept and start sending again when you upgrade.',
};

/** `plan` is the effective plan (an ended trial is "free"). */
export function planHasFeature(plan: string | null | undefined, feature: PlanFeature): boolean {
  return !!plan && FEATURE_PLANS[feature].includes(plan);
}

export function featureLockMessage(feature: PlanFeature): string {
  return MESSAGES[feature];
}

/** The lock message when the plan lacks the feature, else undefined. For GET payloads. */
export function planLock(plan: string | null | undefined, feature: PlanFeature): string | undefined {
  return planHasFeature(plan, feature) ? undefined : MESSAGES[feature];
}

/** 403 for a plan without the feature. `planLimit` is the flag the UI already reads. */
export function featureRefusal(feature: PlanFeature): Response {
  return Response.json({ error: MESSAGES[feature], planLimit: true, feature }, { status: 403 });
}

export async function accountPlan(accountId: string): Promise<string> {
  const r = await pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [accountId]);
  const row = r.rows[0] as { plan?: string; trial_ends_at?: string | Date | null } | undefined;
  return row ? getEffectivePlan(row.plan, row.trial_ends_at) : 'free';
}

export async function accountHasFeature(accountId: string, feature: PlanFeature): Promise<boolean> {
  return planHasFeature(await accountPlan(accountId), feature);
}
