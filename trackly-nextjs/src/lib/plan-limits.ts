/**
 * Plan limits: the one place the numbers live.
 *
 * Every plan number the product enforces or shows comes from PLAN_CREDITS
 * below: monthly AI credits, tracked prompts, chatbot engine limit, brands,
 * auto-run cadence, price label. Nothing else may type these numbers again:
 *   - PLAN_LIMITS in constants.ts takes prompts, engines, brands and schedule
 *     from here and only adds what this table does not hold.
 *   - PRICING_PLANS in constants.ts (home and /pricing cards) builds its
 *     credit, prompt and engine lines from here.
 *   - plan-config.ts re-exports this table for server code.
 *
 * Client-safe: no imports, so public pages and dashboard components can read
 * it. tests/plan-limits-source.test.ts fails if a copy of a limit drifts.
 */

/** The five AI chatbots a plan's engine limit counts. */
export const CHATBOT_ENGINES = ['ChatGPT', 'Claude', 'Gemini', 'Perplexity', 'Grok'] as const;
/**
 * Read from Google itself. On every plan and outside the chatbot limit
 * (capPlatformsForPlan in constants.ts). Each still uses one AI credit per
 * prompt checked, like any other engine.
 */
export const GOOGLE_AI_ENGINES = ['Google AI Overview', 'Google AI Mode'] as const;
/** Every engine the product tracks, in the order public copy names them. */
export const TRACKED_ENGINES = [...CHATBOT_ENGINES, ...GOOGLE_AI_ENGINES] as const;
/** 7. Public copy states this number; tests hold it to the list above. */
export const TRACKED_ENGINE_COUNT = TRACKED_ENGINES.length;

export type ModelTier = 'economy' | 'premium';

/**
 * How often the auto-runner picks up brands on this plan. Maps to a
 * minimum scheduling interval - Free is weekly (every 7 days),
 * Starter every 2 days, Pro/Agency daily. The cron worker reads this
 * to decide whether a brand is eligible for an automated run.
 */
export type AutoRunFrequency = 'weekly' | 'every_2_days' | 'daily';

export interface PlanCreditConfig {
  /** Total credits replenished at the start of each UTC month. */
  monthlyCredits: number;
  /** Hard daily ceiling on manual ("Run Query") credit spend. */
  manualDailyCap: number;
  /** Per-prompt cooldown after a manual run, in seconds. */
  cooldownSeconds: number;
  /**
   * Chatbot engine limit: how many of the five AI chatbots a brand can have
   * on. Both Google AI engines are on top of this, on every plan.
   */
  maxPlatforms: number;
  /**
   * Account-wide cap on tracked prompts (sum across every brand the
   * account owns). Authoritative as of the v3 pricing spec
   * (2026-04-27).
   */
  trackedPromptsPerAccount: number;
  /**
   * @deprecated Read `trackedPromptsPerAccount` instead. The v3 spec
   * moved tracked prompts from per-brand to account-wide. This field
   * is kept for one deprecation cycle so any straggling caller still
   * compiles; it holds the same number as `trackedPromptsPerAccount`
   * and will be removed once the audit confirms no active reads.
   */
  maxPromptsPerBrand: number;
  /** Which model tier the AI platform call layer is allowed to use. */
  modelTier: ModelTier;
  /** Whether automated/scheduled runs are eligible on this plan. */
  scheduledRuns: boolean;
  /** Cadence of automated runs. Ignored when scheduledRuns is false. */
  autoRunFrequency: AutoRunFrequency;
  /** Maximum number of brands a user on this plan can own. */
  brandsCap: number;
  /** Display name (used by billing UI / emails). */
  label: string;
  /** Public price string (matches `PRICING_PLANS` in constants.ts). */
  price: string;
  /** Whether to show the "Featured" badge on the billing page. */
  featured?: boolean;
}

/**
 * Plan → limits. Tracked-prompt caps are ACCOUNT-WIDE (summed across all
 * brands the account owns), not per-brand. The numbers are read at request
 * time from this table by plan name; nothing is copied onto a user row, so a
 * change here applies to every account on that plan on the next deploy.
 *
 * Trial keeps a tighter monthly cap so abusers can't spin up an account and
 * burn the Agency budget on day one.
 */
export const PLAN_CREDITS: Record<string, PlanCreditConfig> = {
  free: {
    monthlyCredits: 150,
    manualDailyCap: 5,
    cooldownSeconds: 300, // 5 min
    maxPlatforms: 2,
    trackedPromptsPerAccount: 5,
    maxPromptsPerBrand: 5,
    modelTier: 'economy',
    // Matches PLAN_LIMITS.free.scheduledRuns: the cron skips Free accounts.
    scheduledRuns: false,
    autoRunFrequency: 'weekly',
    brandsCap: 1,
    label: 'Free',
    price: '$0',
  },
  trial: {
    // Trial gets a more generous monthly budget + daily manual cap to drive
    // activation during the 7-day window. Spend stays bounded by the
    // per-user/global trial anti-abuse caps (TRIAL_DAILY_PROMPT_CAP_PER_USER /
    // TRIAL_DAILY_GLOBAL_PROMPT_CAP in constants.ts) and the per-tenant USD
    // cost caps. Trial only - all other tiers are unchanged.
    monthlyCredits: 500,
    // 60 = up to 12 prompts × 5 platforms in a day, so a full "Run all engines"
    // scan completes (at 30, an 11-prompt × 5-platform = 55-credit scan was
    // permanently blocked). Kept in step with TRIAL_DAILY_PROMPT_CAP_PER_USER.
    manualDailyCap: 60,
    cooldownSeconds: 30,
    maxPlatforms: 5,
    trackedPromptsPerAccount: 30,
    maxPromptsPerBrand: 30,
    modelTier: 'economy',
    scheduledRuns: true,
    autoRunFrequency: 'daily',
    brandsCap: 9999,
    label: 'Trial',
    price: '$0',
  },
  starter: {
    monthlyCredits: 750,
    manualDailyCap: 20,
    cooldownSeconds: 120, // 2 min
    maxPlatforms: 2,
    trackedPromptsPerAccount: 15,
    maxPromptsPerBrand: 15,
    modelTier: 'economy',
    scheduledRuns: true,
    autoRunFrequency: 'every_2_days',
    brandsCap: 3,
    label: 'Starter',
    price: '$19',
  },
  pro: {
    monthlyCredits: 5000,
    manualDailyCap: 50,
    cooldownSeconds: 60,
    maxPlatforms: 3,
    trackedPromptsPerAccount: 30,
    maxPromptsPerBrand: 30,
    modelTier: 'economy',
    scheduledRuns: true,
    autoRunFrequency: 'daily',
    brandsCap: 9999,
    label: 'Pro',
    price: '$49',
    featured: true,
  },
  agency: {
    monthlyCredits: 16000,
    manualDailyCap: 9999, // Unlimited
    cooldownSeconds: 30,
    maxPlatforms: 5,
    trackedPromptsPerAccount: 400,
    maxPromptsPerBrand: 400,
    modelTier: 'premium',
    scheduledRuns: true,
    autoRunFrequency: 'daily',
    brandsCap: 9999,
    label: 'Agency',
    price: '$129',
  },
  enterprise: {
    monthlyCredits: 50000,
    manualDailyCap: 9999,
    cooldownSeconds: 0,
    maxPlatforms: 5,
    trackedPromptsPerAccount: 9999,
    maxPromptsPerBrand: 9999,
    modelTier: 'premium',
    scheduledRuns: true,
    autoRunFrequency: 'daily',
    brandsCap: 9999,
    label: 'Enterprise',
    price: 'Custom',
  },
  owner: {
    monthlyCredits: 999999,
    manualDailyCap: 99999,
    cooldownSeconds: 0,
    maxPlatforms: 5,
    trackedPromptsPerAccount: 99999,
    maxPromptsPerBrand: 99999,
    modelTier: 'premium',
    scheduledRuns: true,
    autoRunFrequency: 'daily',
    brandsCap: 9999,
    label: 'Owner',
    price: '-',
  },
};

/** How many hours between auto-runs for each frequency tier. */
export const AUTO_RUN_HOURS: Record<AutoRunFrequency, number> = {
  weekly: 168,
  every_2_days: 48,
  daily: 24,
};

/**
 * Engines a plan can have on at once: its chatbot limit plus both Google AI
 * engines. A full scan of one prompt on all of them uses this many credits.
 */
export function enginesOnPlan(plan: string): number {
  const cfg = PLAN_CREDITS[plan] || PLAN_CREDITS.free;
  return Math.min(cfg.maxPlatforms, CHATBOT_ENGINES.length) + GOOGLE_AI_ENGINES.length;
}

/** True when the plan's chatbot limit covers all five chatbots. */
export function hasAllEngines(plan: string): boolean {
  return (PLAN_CREDITS[plan] || PLAN_CREDITS.free).maxPlatforms >= CHATBOT_ENGINES.length;
}

/** Short plan line: "All 7 AI engines" or "3 AI chatbots + both Google AI engines". */
export function planEnginesLabel(plan: string): string {
  if (hasAllEngines(plan)) return `All ${TRACKED_ENGINE_COUNT} AI engines`;
  const n = (PLAN_CREDITS[plan] || PLAN_CREDITS.free).maxPlatforms;
  return `${n} AI chatbot${n === 1 ? '' : 's'} + both Google AI engines`;
}

/**
 * Prompts a plan's monthly credits can scan on every engine it allows, every
 * day of a 30 day month.
 */
export function dailyFullScanPrompts(plan: string): number {
  const cfg = PLAN_CREDITS[plan] || PLAN_CREDITS.free;
  return Math.floor(cfg.monthlyCredits / 30 / enginesOnPlan(plan));
}
