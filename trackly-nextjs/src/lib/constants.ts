/**
 * Centralized constants - mirrors the Express app's config/constants.js
 */
import {
  PLAN_CREDITS, AUTO_RUN_HOURS, GOOGLE_AI_ENGINES, CHATBOT_ENGINES, TRACKED_ENGINE_COUNT,
  dailyFullScanPrompts, enginesOnPlan,
} from './plan-limits';

export const AUTH = {
  accessTokenMaxAge: 15 * 60 * 1000, // 15 minutes
  refreshTokenMaxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  passwordResetExpiry: 3600000, // 1 hour
  emailVerificationExpiry: 24 * 60 * 60 * 1000, // 24 hours
  bcryptRounds: 12,
};

export const BILLING_PORTAL_URL = 'https://customer.dodopayments.com/';

export const TOTP_CONFIG = {
  period: 30,
  digits: 6,
};

// PLAN_LIMITS is the older shape the API and brand validation paths read.
// Prompts, chatbot engine limit, brands and schedule come from PLAN_CREDITS
// in plan-limits.ts (the one source of truth), so the two can never drift.
// Only the fields that table does not hold are typed here.
type PlanExtras = Pick<PlanLimits, 'runsPerMonth' | 'competitors' | 'prioritySupport' | 'sentiment' | 'geoAudits'>;
const PLAN_EXTRAS: Record<string, PlanExtras> = {
  free:       { runsPerMonth: 4,     competitors: 0,    prioritySupport: false, sentiment: false, geoAudits: 3 },
  trial:      { runsPerMonth: 40,    competitors: 5,    prioritySupport: false, sentiment: true,  geoAudits: 20 },
  starter:    { runsPerMonth: 15,    competitors: 3,    prioritySupport: false, sentiment: false, geoAudits: 20 },
  pro:        { runsPerMonth: 30,    competitors: 8,    prioritySupport: false, sentiment: true,  geoAudits: 75 },
  agency:     { runsPerMonth: 150,   competitors: 20,   prioritySupport: true,  sentiment: true,  geoAudits: 300 },
  enterprise: { runsPerMonth: 500,    competitors: 100,  prioritySupport: true,  sentiment: true,  geoAudits: 5000 },
  owner:      { runsPerMonth: 99999, competitors: 9999, prioritySupport: true,  sentiment: true,  geoAudits: 99999 },
};
// Free plans do NOT auto-run: the cron scheduler's plan filter (see
// src/app/api/cron/route.ts - `u.plan IN ('starter','pro',...)`) excludes
// 'free', so PLAN_CREDITS.free.scheduledRuns is false. Manual runs still work.
export const PLAN_LIMITS: Record<string, PlanLimits> = Object.fromEntries(
  Object.entries(PLAN_EXTRAS).map(([plan, extra]) => {
    const c = PLAN_CREDITS[plan];
    return [plan, {
      brands: c.brandsCap,
      trackedPromptsPerAccount: c.trackedPromptsPerAccount,
      queries: c.trackedPromptsPerAccount,
      platforms: c.maxPlatforms,
      scheduledRuns: c.scheduledRuns,
      minScheduleHours: AUTO_RUN_HOURS[c.autoRunFrequency],
      ...extra,
    }];
  }),
);

export interface PlanLimits {
  brands: number;
  runsPerMonth: number;
  /**
   * Account-wide cap on tracked prompts (sum of `brand.queries.length`
   * across every brand the account owns). Authoritative as of v3
   * (2026-04-27).
   */
  trackedPromptsPerAccount: number;
  /**
   * @deprecated Read `trackedPromptsPerAccount` instead. Kept for one
   * deprecation cycle so any caller still using `limits.queries` keeps
   * compiling; holds the same number as `trackedPromptsPerAccount`.
   * Remove once the audit confirms no active reads remain.
   */
  queries: number;
  competitors: number;
  platforms: number;
  prioritySupport: boolean;
  sentiment: boolean;
  scheduledRuns: boolean;
  minScheduleHours: number;
  geoAudits: number;
}

/**
 * Recommendations and "Fixes to make" are on every plan except Free, as the
 * upgrade messages say ("Starter plans and above"). They used to gate on the
 * sentiment flag, which Starter does not have, so Starter was told to upgrade
 * to the plan it was already on.
 */
export function hasFixesAccess(plan: string | null | undefined): boolean {
  return !!plan && plan !== 'free' && plan in PLAN_LIMITS;
}

export function getPlanLimits(plan: string): PlanLimits {
  return PLAN_LIMITS[plan] || PLAN_LIMITS.free;
}

// Free trial - 7 days from signup. Limits: PLAN_CREDITS.trial (all five
// chatbots plus both Google AI engines).
export const TRIAL_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
// Email signups start with a short provisional trial so a bot can't spin up
// an account and start burning AI spend before the email is proven.
export const TRIAL_INITIAL_UNVERIFIED_MS = 24 * 60 * 60 * 1000;

// Anti-abuse caps for trial accounts. Overridable via env for ops.
// 60 lets a trial user complete one full "Run all engines" scan in a day even
// for a larger brand (up to 12 tracked prompts × 5 platforms = 60 calls); at
// 30 an 11-prompt × 5-platform scan (55 calls) was permanently blocked. Kept
// in step with PLAN_CREDITS.trial.manualDailyCap (also 60). Daily worst-case
// provider spend at this cap is ~$0.03 on economy models; the monthly credit
// cap (500), the 30-day run cap (40) and the global daily cap still bound it.
// Every user can run at least this many full manual scans of a brand per day,
// no matter how many prompts x engines the scan has.
export const MIN_FULL_SCANS_PER_DAY = 5;

export const TRIAL_DAILY_PROMPT_CAP_PER_USER = parseInt(
  process.env.TRIAL_DAILY_PROMPT_CAP_PER_USER || '60', 10
);
export const TRIAL_DAILY_GLOBAL_PROMPT_CAP = parseInt(
  process.env.TRIAL_DAILY_GLOBAL_PROMPT_CAP || '5000', 10
);
export const SIGNUP_IP_BLOCK_HOURLY_LIMIT = parseInt(
  process.env.SIGNUP_IP_BLOCK_HOURLY_LIMIT || '5', 10
);

/**
 * Returns 'free' if the user's trial has expired, otherwise the plan as-is.
 * The stored plan in the DB isn't mutated here - it's re-evaluated on every
 * read so the countdown stays accurate until an upgrade or explicit clear.
 */
export function getEffectivePlan(plan: string | undefined | null, trialEndsAt: string | Date | null | undefined): string {
  const p = plan || 'free';
  if (p !== 'trial') return p;
  if (!trialEndsAt) return 'free';
  const end = typeof trialEndsAt === 'string' ? new Date(trialEndsAt) : trialEndsAt;
  if (isNaN(end.getTime())) return 'free';
  return end.getTime() > Date.now() ? 'trial' : 'free';
}

export const API_ENDPOINTS = {
  google: {
    userinfo: 'https://www.googleapis.com/oauth2/v3/userinfo',
    tokeninfo: 'https://oauth2.googleapis.com/tokeninfo',
  },
};

/* ── Marketing pricing plans (single source of truth for UI) ── */
export interface PricingPlan {
  name: string;
  price: string;
  annualPrice: string;
  sub: string;
  /** Hero metric shown prominently on each card; the AI credits/month figure
   *  (the dashboard's Plan Comparison treats this as the primary quota). */
  headline: string;
  features: string[];
  /** Google rank tracking credits a month (1 credit = 1 keyword check to the
   *  top 30, top 100 = 2 credits). Mirrors RANK_CREDITS_BY_PLAN in
   *  src/lib/rank-tracking/credits.ts. 0 = no rank tracking. */
  rankCredits: number;
  /** Google rank tracking bullets, shown above the AI visibility features. */
  rankFeatures: string[];
  cta: string;
  featured?: boolean;
}

// Plan cards for the home page and /pricing. Every credit, prompt, engine,
// brand, competitor and audit number is built from PLAN_CREDITS
// (plan-limits.ts) and PLAN_LIMITS above, so a card cannot drift from what
// the backend enforces. Only prices billed annually, the rank tracking lines
// and the plain feature names are typed here. No Enterprise tier on the
// public site.
const n = (v: number) => v.toLocaleString('en-US');
const creditsLine = (plan: string) => `${n(PLAN_CREDITS[plan].monthlyCredits)} AI credits/month`;
const brandsLine = (plan: string) => {
  const b = PLAN_CREDITS[plan].brandsCap;
  return b >= 9999 ? 'Unlimited brands' : `${b} brand${b === 1 ? '' : 's'}`;
};
const promptsLine = (plan: string) => {
  const c = PLAN_CREDITS[plan];
  return `${n(c.trackedPromptsPerAccount)} tracked prompts${c.brandsCap > 1 ? ' (shared across all brands)' : ''}`;
};
// Both Google AI engines are on every plan, outside the chatbot limit.
const enginesLine = (plan: string) => {
  const c = PLAN_CREDITS[plan];
  return c.maxPlatforms >= CHATBOT_ENGINES.length
    ? `All ${TRACKED_ENGINE_COUNT} AI engines, incl. Google AI Overview & AI Mode`
    : `${c.maxPlatforms} AI chatbots (pick from ${CHATBOT_ENGINES.length}) + Google AI Overview & AI Mode`;
};
const competitorsLine = (plan: string) => `Competitor tracking (${PLAN_LIMITS[plan].competitors})`;
const auditsLine = (plan: string) => `${n(PLAN_LIMITS[plan].geoAudits)} GEO audits/month`;

// How many prompts Agency's monthly credits scan on all 7 engines every day.
// Each engine, Google AI included, uses one credit per prompt, so this is
// floor(credits / 30 / 7), well under the tracked-prompt cap. The /pricing
// credit table uses the same helper; tests/marketing-claim-accuracy.test.ts
// checks the card against it.
export const AGENCY_DAILY_FULL_SCAN_PROMPTS = dailyFullScanPrompts('agency');

export const PRICING_PLANS: PricingPlan[] = [
  {
    name: 'Free', price: PLAN_CREDITS.free.price, annualPrice: '$0',
    sub: 'Try it out', cta: 'Start free',
    headline: creditsLine('free'),
    rankCredits: 0,
    rankFeatures: [],
    features: [
      brandsLine('free'),
      promptsLine('free'),
      enginesLine('free'),
      'Manual runs only',
      auditsLine('free'),
    ],
  },
  {
    name: 'Starter', price: PLAN_CREDITS.starter.price, annualPrice: '$15',
    sub: 'Perfect for getting started', cta: 'Get started',
    headline: creditsLine('starter'),
    rankCredits: 1000,
    rankFeatures: [
      '1,000 credits (250 keywords weekly)',
      'City-level tracking',
    ],
    features: [
      brandsLine('starter'),
      promptsLine('starter'),
      enginesLine('starter'),
      competitorsLine('starter'),
      'Auto-runs every 2 days',
      auditsLine('starter'),
    ],
  },
  {
    name: 'Pro', price: PLAN_CREDITS.pro.price, annualPrice: '$39',
    sub: 'For growing businesses', cta: 'Start Pro', featured: true,
    headline: creditsLine('pro'),
    rankCredits: 4000,
    rankFeatures: [
      '4,000 credits (1,000 keywords weekly)',
      'City-level tracking, top 100',
      'Client share links',
    ],
    features: [
      brandsLine('pro'),
      promptsLine('pro'),
      enginesLine('pro'),
      competitorsLine('pro'),
      'Daily auto-runs',
      'Sentiment analysis',
      auditsLine('pro'),
    ],
  },
  {
    name: 'Agency', price: PLAN_CREDITS.agency.price, annualPrice: '$103',
    sub: 'For agencies & teams', cta: 'Start Agency',
    headline: creditsLine('agency'),
    rankCredits: 20000,
    rankFeatures: [
      '20,000 credits (5,000 keywords weekly)',
      'Daily checks available',
      'White-label PDF reports',
      'Rank drop alerts',
    ],
    features: [
      brandsLine('agency'),
      promptsLine('agency'),
      enginesLine('agency'),
      competitorsLine('agency'),
      'Premium AI models',
      `Daily auto-runs (about ${AGENCY_DAILY_FULL_SCAN_PROMPTS} prompts on all ${enginesOnPlan('agency')} engines)`,
      'Sentiment analysis',
      'Priority support',
      'API access',
      auditsLine('agency'),
    ],
  },
];

/* ── Shared comparison table data (homepage + pricing page) ── */
export const PRICING_COMPARISON = {
  headers: ['Feature', 'Livesov', 'Ahrefs', 'Semrush'],
  rows: [
    // Ahrefs (Brand Radar) and Semrush (AI Toolkit) do track AI answers, as
    // paid add-ons. Keep this hedged: their engine lists change often.
    ['AI brand tracking', '\u2713 7 engines incl. Google AI', 'Paid add-on', 'Paid add-on'],
    ['Starting price', '$19/mo', '$129/mo', '$139/mo'],
    ['AI response proof', '\u2713', 'With add-on', 'With add-on'],
    ['Share of voice', '\u2713 Automatic', 'With add-on', 'With add-on'],
    ['Sentiment analysis', '\u2713 Built-in', 'With add-on', 'Partial'],
    ['Competitor tracking', '\u2713 Up to 20', 'With add-on', 'With add-on'],
    ['AI response monitoring', '\u2713 Automatic', 'Paid add-on', 'Paid add-on'],
    ['GEO URL audits', '\u2713 Up to 300/mo', '\u2717', '\u2717'],
    ['Fixes, not just reports', '\u2713 Fix Engine', '\u2717', '\u2717'],
  ],
};

export const PLATFORM_COLORS: Record<string, string> = {
  ChatGPT: '#19c37d',
  Perplexity: '#20b8cd',
  Claude: '#d97706',
  Gemini: '#4285f4',
  Grok: '#1d9bf0',
  'Google AI Overview': '#ea4335',
  'Google AI Mode': '#34a853',
};

/**
 * Google's own AI answers, read through Litescrape at $0.00015 a call.
 * They don't count toward a plan's AI platform limit: the limit exists
 * because LLM calls are expensive, and these cost almost nothing.
 */
export { GOOGLE_AI_ENGINES };

export function isGoogleAiEngine(platform: string): boolean {
  return (GOOGLE_AI_ENGINES as readonly string[]).includes(platform);
}

/** Keep the first `limit` LLM platforms in saved order, plus every Google AI engine. */
export function capPlatformsForPlan(platforms: string[], limit: number): string[] {
  let llm = 0;
  return platforms.filter((p) => isGoogleAiEngine(p) || ++llm <= limit);
}

// Plan-specific default platforms - mirrors backend PLAN_DEFAULT_PLATFORMS
export const PLAN_DEFAULT_PLATFORMS: Record<string, string[]> = {
  starter: ['ChatGPT', 'Claude'],
  free: ['Gemini', 'Grok'],
};

export function getPlanPlatforms(plan: string): string[] {
  return PLAN_DEFAULT_PLATFORMS[plan] || Object.keys(PLATFORM_COLORS);
}

// Common countries for the brand location dropdown. Users can also type a
// custom value via the datalist.
export const COUNTRIES: string[] = [
  'United States', 'United Kingdom', 'Canada', 'Australia', 'Germany',
  'France', 'Spain', 'Italy', 'Netherlands', 'Sweden', 'Norway', 'Denmark',
  'Ireland', 'Belgium', 'Switzerland', 'Austria', 'Portugal', 'Poland',
  'Finland', 'Greece', 'India', 'Pakistan', 'Bangladesh', 'Sri Lanka',
  'Singapore', 'Malaysia', 'Indonesia', 'Philippines', 'Thailand', 'Vietnam',
  'Japan', 'South Korea', 'China', 'Hong Kong', 'Taiwan', 'New Zealand',
  'United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Kuwait', 'Bahrain',
  'Israel', 'Turkey', 'Egypt', 'South Africa', 'Nigeria', 'Kenya', 'Ghana',
  'Brazil', 'Mexico', 'Argentina', 'Chile', 'Colombia', 'Peru',
  'Russia', 'Ukraine', 'Czech Republic', 'Hungary', 'Romania', 'Bulgaria',
];
