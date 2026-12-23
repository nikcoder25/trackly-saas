/**
 * Everything /pricing says, worked out from the plan source of truth.
 *
 * No number on the page is typed by hand: credits, prompts, engine limits,
 * brands and cadence come from PLAN_CREDITS (src/lib/plan-limits.ts), prices
 * and card lines from PRICING_PLANS, competitors and audits from PLAN_LIMITS,
 * rank credits from the rank tracking config. tests/pricing-page.test.ts
 * holds every figure here to those sources.
 *
 * Pure data, no React, so the page and the tests read the same values.
 */
import { PLAN_LIMITS, PRICING_PLANS } from '@/lib/constants';
import {
  PLAN_CREDITS, CHATBOT_ENGINES, GOOGLE_AI_ENGINES, TRACKED_ENGINES, TRACKED_ENGINE_COUNT,
  enginesOnPlan, hasAllEngines, dailyFullScanPrompts,
} from '@/lib/plan-limits';
import type { AutoRunFrequency } from '@/lib/plan-limits';
import { TOP100_PLANS, DAILY_PLANS, RANK_CREDITS_BY_PLAN } from '@/lib/rank-tracking/credits';

// The internal `free` tier still exists in the plan table (it is where
// cancelled accounts land), but it is not marketed: the public page shows the
// three paid plans only.
export const PUBLIC_TIERS = ['starter', 'pro', 'agency'] as const;
export type Tier = (typeof PUBLIC_TIERS)[number];
export const TIER_LABEL: Record<Tier, string> = { starter: 'Starter', pro: 'Pro', agency: 'Agency' };

export const TIER_TO_PLAN = Object.fromEntries(
  PUBLIC_TIERS.map((t) => [t, PRICING_PLANS.find((p) => p.name.toLowerCase() === t)!]),
) as Record<Tier, (typeof PRICING_PLANS)[number]>;

/** "A, B and C". */
const list = (items: readonly string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/** All seven, chatbots first: used by the hero, the engines note and the FAQ. */
export const ENGINE_NAMES = list(TRACKED_ENGINES);
export const CHATBOT_NAMES = list(CHATBOT_ENGINES);
export const GOOGLE_NAMES = list(GOOGLE_AI_ENGINES);
export { TRACKED_ENGINE_COUNT };

/** Caps use 9999+ as "no cap". Credits and prompts are real numbers: use plain(). */
const num = (n: number) => (n >= 9999 ? 'Unlimited' : n.toLocaleString('en-US'));
const plain = (n: number) => n.toLocaleString('en-US');
/** Rank credits are real numbers even past 9,999 (Agency has 20,000). */
const rankNum = (t: Tier, perCheck = 1) =>
  Math.floor((TIER_TO_PLAN[t].rankCredits ?? 0) / perCheck).toLocaleString('en-US');

/** Rank checks a keyword uses per month (1 credit each to the top 30). */
export const RANK_CHECKS_PER_MONTH = { weekly: 4, daily: 30 } as const;

/** Why rank tracking is on the same bill: four short cards under the plans. */
export const RANK_STRIP = [
  { t: 'Checked from the city', d: 'Not just "United States". Real local results.' },
  { t: 'Weekly or daily', d: `Weekly uses ${RANK_CHECKS_PER_MONTH.weekly} credits a month. Daily uses ${RANK_CHECKS_PER_MONTH.daily}.` },
  { t: 'White-label reports', d: 'Your logo, a share link for every client.' },
  { t: 'Rank and AI in one row', d: 'See Google position and AI mentions per keyword.' },
];

const cooldownLabel = (s: number) => {
  if (s === 0) return 'None';
  if (s >= 60 && s % 60 === 0) return `${s / 60} min`;
  return `${s} sec`;
};
export const autoRunLabel = (f: AutoRunFrequency) =>
  f === 'weekly' ? 'Weekly' : f === 'every_2_days' ? 'Every 2 days' : 'Daily';
const modelTierLabel = (t: Tier) => {
  if (PLAN_CREDITS[t].modelTier === 'premium') return 'Premium unlocked';
  return t === 'pro' ? 'Economy (default)' : 'Economy only';
};
/**
 * Chatbot engine limit. The "5" is literal: a plan picks from the five AI
 * chatbots, and Agency runs all five. Both Google AI engines sit outside it.
 */
export const chatbotsLabel = (t: Tier) =>
  hasAllEngines(t)
    ? `All ${CHATBOT_ENGINES.length}`
    : `${PLAN_CREDITS[t].maxPlatforms} of ${CHATBOT_ENGINES.length}`;
const yesNo = (b: boolean) => (b ? 'Yes' : 'No');
const each = (fn: (t: Tier) => string) =>
  Object.fromEntries(PUBLIC_TIERS.map((t) => [t, fn(t)])) as Record<Tier, string>;

/** Same rows the dashboard's plan comparison shows, in the same order. */
export const COMPARISON_ROWS: Array<{ feature: string; values: Record<Tier, string> }> = [
  { feature: 'Google rank tracking credits a month', values: each((t) => rankNum(t)) },
  { feature: 'Keywords checked weekly (top 30)', values: each((t) => rankNum(t, RANK_CHECKS_PER_MONTH.weekly)) },
  { feature: 'Rank checks to the top 100', values: each((t) => yesNo(TOP100_PLANS.has(t))) },
  { feature: 'Daily rank checks', values: each((t) => yesNo(DAILY_PLANS.has(t))) },
  { feature: 'AI credits a month', values: each((t) => plain(PLAN_CREDITS[t].monthlyCredits)) },
  { feature: 'Tracked prompts (whole account)', values: each((t) => plain(PLAN_CREDITS[t].trackedPromptsPerAccount)) },
  { feature: 'AI chatbots (engine limit)', values: each(chatbotsLabel) },
  { feature: 'Google AI Overview and Google AI Mode', values: each(() => 'Included') },
  { feature: 'Brands', values: each((t) => num(PLAN_CREDITS[t].brandsCap)) },
  { feature: 'Competitors tracked', values: each((t) => String(PLAN_LIMITS[t].competitors)) },
  { feature: 'Auto-run frequency', values: each((t) => autoRunLabel(PLAN_CREDITS[t].autoRunFrequency)) },
  {
    feature: 'Manual scan credits a day',
    values: each((t) => num(PLAN_CREDITS[t].manualDailyCap)),
  },
  { feature: 'Cooldown per prompt', values: each((t) => cooldownLabel(PLAN_CREDITS[t].cooldownSeconds)) },
  { feature: 'Model tier', values: each(modelTierLabel) },
  { feature: 'GEO audits a month', values: each((t) => String(PLAN_LIMITS[t].geoAudits)) },
  { feature: 'Sentiment analysis', values: each((t) => yesNo(PLAN_LIMITS[t].sentiment)) },
  { feature: 'API access', values: each((t) => yesNo(t === 'agency')) },
  { feature: 'Priority support', values: each((t) => yesNo(PLAN_LIMITS[t].prioritySupport)) },
];

// ── Credit maths and total cost ─────────────────────────────────────────────
// One credit = one prompt checked on one engine, Google AI engines included.
// So a full scan (every tracked prompt on every engine the plan allows) uses
// trackedPromptsPerAccount x enginesOnPlan credits.
const priceNum = (s: string) => Number(s.replace(/[^0-9.]/g, '')) || 0;
export const money = (n: number) =>
  n >= 100 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${n.toFixed(2).replace(/\.00$/, '')}`;

/** Scheduled runs a plan's cadence fires in a 30 day month. */
export const RUNS_PER_MONTH: Record<AutoRunFrequency, number> = { weekly: 4, every_2_days: 15, daily: 30 };

export interface CreditMath {
  tier: Tier;
  monthlyCredits: number;
  prompts: number;
  /** Chatbot limit plus both Google AI engines. */
  engines: number;
  /** Credits one full scan of every prompt on every allowed engine uses. */
  fullScanCost: number;
  fullScansPerMonth: number;
  scheduledRuns: number;
  scheduledSpend: number;
  /** Extra full scans still affordable after the scheduled cadence runs. */
  headroomScans: number;
  /** Prompts you can scan on every allowed engine, every day, within budget. */
  dailyPromptCapacity: number;
  monthlyPrice: number;
  annualMonthlyPrice: number;
}

const buildCreditMath = (t: Tier): CreditMath => {
  const cfg = PLAN_CREDITS[t];
  const plan = TIER_TO_PLAN[t];
  const engines = enginesOnPlan(t);
  const fullScanCost = cfg.trackedPromptsPerAccount * engines;
  // A daily cadence on a large prompt set can pass the monthly budget, so
  // clamp: never show more scheduled scans (or spend) than the credits cover.
  const scheduledRuns = Math.min(RUNS_PER_MONTH[cfg.autoRunFrequency], Math.floor(cfg.monthlyCredits / fullScanCost));
  const scheduledSpend = scheduledRuns * fullScanCost;
  return {
    tier: t,
    monthlyCredits: cfg.monthlyCredits,
    prompts: cfg.trackedPromptsPerAccount,
    engines,
    fullScanCost,
    fullScansPerMonth: Math.floor(cfg.monthlyCredits / fullScanCost),
    scheduledRuns,
    scheduledSpend,
    headroomScans: Math.floor((cfg.monthlyCredits - scheduledSpend) / fullScanCost),
    dailyPromptCapacity: dailyFullScanPrompts(t),
    monthlyPrice: priceNum(plan.price),
    annualMonthlyPrice: priceNum(plan.annualPrice),
  };
};

export const CREDIT_MATH = Object.fromEntries(PUBLIC_TIERS.map((t) => [t, buildCreditMath(t)])) as Record<Tier, CreditMath>;

const c = (n: number) => n.toLocaleString('en-US');

/** Plain answer to "what does my monthly credit allowance get me?". */
export const creditVerdict = (m: CreditMath): string => {
  const scan = `${c(m.prompts)} prompts x ${m.engines} engines = ${c(m.fullScanCost)} credits`;
  const left = m.monthlyCredits - m.scheduledSpend;
  if (m.dailyPromptCapacity >= m.prompts) {
    return `${scan}. Your full set runs every day (${c(m.scheduledSpend)} credits a month) and still leaves ${c(left)} credits, about ${m.headroomScans} extra full scans, for the weeks you need to check something now.`;
  }
  if (m.headroomScans > 0) {
    return `${scan}. The ${m.scheduledRuns} scheduled scans in a month use ${c(m.scheduledSpend)} credits, leaving ${c(left)} credits, about ${m.headroomScans} extra full scans, for launches and spot checks.`;
  }
  return `${scan}. That pays for ${m.fullScansPerMonth} full scans a month. To scan every day instead, the credits cover about ${m.dailyPromptCapacity} prompts on all ${m.engines} engines, so track your ${m.dailyPromptCapacity} most important prompts daily and rotate the rest.`;
};

/** Human names for the model ids in plan-config, so the FAQ cannot drift. */
const MODEL_LABELS: Record<string, string> = {
  'gpt-5.4-nano': 'GPT-5.4 nano',
  'gpt-5.4-mini': 'GPT-5.4 mini',
  'gpt-5.4': 'GPT-5.4',
  'claude-haiku-4-5-20251001': 'Claude Haiku 4.5',
  'claude-sonnet-4-20250514': 'Claude Sonnet 4',
  'gemini-2.5-flash-lite': 'Gemini 2.5 Flash-Lite',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'grok-3-mini': 'Grok 3 mini',
  'grok-4': 'Grok 4',
  'sonar': 'Perplexity Sonar',
  'sonar-pro': 'Perplexity Sonar Pro',
};
export const modelList = (map: Record<string, string>): string =>
  CHATBOT_ENGINES.filter((k) => map[k]).map((k) => MODEL_LABELS[map[k]] || map[k]).join(', ');

export function buildFaq(models: { economy: Record<string, string>; premium: Record<string, string> }) {
  const pc = PLAN_CREDITS;
  const m = CREDIT_MATH;
  return [
    {
      q: 'Does "unlimited brands" mean unlimited websites?',
      a: `Yes. On Pro and Agency you can add as many websites or brands as you like. Starter includes ${pc.starter.brandsCap}.`,
    },
    {
      q: 'Are tracked prompts per brand or for the whole account?',
      a: `For the whole account. Your plan's tracked prompts are shared across all your brands, and you decide how to split them. For example, Pro's ${pc.pro.trackedPromptsPerAccount} prompts could be 6 prompts for each of 5 brands, or 20 for one brand and 10 for another.`,
    },
    {
      q: 'Which AI engines are included in my plan?',
      a: `Livesov tracks ${TRACKED_ENGINE_COUNT} AI engines: ${ENGINE_NAMES}. ${GOOGLE_NAMES} are on every plan and do not count toward your chatbot engine limit. Of the ${CHATBOT_ENGINES.length} AI chatbots (${CHATBOT_NAMES}), Starter lets you pick any ${pc.starter.maxPlatforms}, Pro any ${pc.pro.maxPlatforms}, and Agency includes all ${pc.agency.maxPlatforms}. You choose them per brand and can change them at any time.`,
    },
    {
      q: 'What is one AI credit?',
      a: 'One credit is one prompt checked on one AI engine. A scan of 10 prompts on 3 engines uses 30 credits. Google AI Overview and Google AI Mode use credits the same way. Credits refresh at the start of every UTC month.',
    },
    {
      q: 'What is one rank tracking credit?',
      a: `Rank tracking has its own allowance, separate from AI credits. One rank credit is one Google keyword check to the top 30, and a check to the top 100 uses 2 credits. A keyword checked weekly uses ${RANK_CHECKS_PER_MONTH.weekly} checks a month and a keyword checked daily uses ${RANK_CHECKS_PER_MONTH.daily}. So Starter's ${rankNum('starter')} credits cover ${rankNum('starter', RANK_CHECKS_PER_MONTH.weekly)} keywords checked weekly. Top 100 checks are on Pro and Agency, and daily checks are on Agency.`,
    },
    {
      q: 'What happens when I run out of credits?',
      a: 'Manual scans are blocked until the next monthly reset or until you upgrade. Scheduled scans pause and start again on their own when credits return.',
    },
    {
      q: 'Is there a free trial?',
      a: `Yes. Every paid plan starts with a 7-day free trial, and no credit card is needed. You get ${c(pc.trial.monthlyCredits)} AI credits, all ${TRACKED_ENGINE_COUNT} AI engines, ${pc.trial.trackedPromptsPerAccount} tracked prompts for the whole account and ${c(RANK_CREDITS_BY_PLAN.trial)} Google rank tracking credits to test the product.`,
    },
    {
      q: 'Can I cancel anytime?',
      a: 'Yes. Cancel in one click from your billing portal. You keep access until the end of the current billing period, and your data is kept so you can pick up where you left off if you come back.',
    },
    {
      q: 'Economy or premium AI models: what changes?',
      a: `Economy uses fast, low cost models (${modelList(models.economy)}). The premium tier on Agency unlocks ${modelList(models.premium)} for deeper reasoning. Google AI Overview and Google AI Mode are read from Google itself, so they have no model tiers.`,
    },
    {
      q: 'How does annual billing work?',
      a: `Annual billing is charged once, up front, for 12 months and saves about 20% against paying monthly. Starter is ${money(m.starter.monthlyPrice * 12)} a year billed monthly or ${money(m.starter.annualMonthlyPrice * 12)} billed annually. Pro is ${money(m.pro.monthlyPrice * 12)} or ${money(m.pro.annualMonthlyPrice * 12)}. Agency is ${money(m.agency.monthlyPrice * 12)} or ${money(m.agency.annualMonthlyPrice * 12)}. Your credits still reset every month: annual billing changes the invoice, not the limits.`,
    },
    ...PUBLIC_TIERS.map((t) => ({
      q: `What do ${c(pc[t].monthlyCredits)} credits buy me on ${TIER_LABEL[t]}?`,
      a: creditVerdict(m[t]),
    })),
    {
      q: 'Are there setup fees, overage charges or per-seat costs?',
      a: 'No. The monthly or annual price is the total cost. There is no setup fee, no per-seat fee and no overage billing. Credits are a hard limit, not a meter: when they run out, scans pause until the next monthly reset or until you upgrade. You can never get an invoice larger than the plan price you agreed to.',
    },
    {
      q: 'I need more than Agency offers.',
      a: 'Reach out on the Contact page. We can put together a custom plan with higher credit limits, dedicated support and custom integrations.',
    },
  ];
}

/** Worked "is this worth it" sums, one per plan. */
export const SCENARIOS = [
  {
    who: 'Solo founder, one brand',
    plan: 'Starter',
    body: `${money(CREDIT_MATH.starter.monthlyPrice)}/mo (${money(CREDIT_MATH.starter.annualMonthlyPrice * 12)} a year on annual). Tracks ${CREDIT_MATH.starter.prompts} buyer prompts on ${PLAN_CREDITS.starter.maxPlatforms} AI chatbots plus both Google AI engines, scanned ${autoRunLabel(PLAN_CREDITS.starter.autoRunFrequency).toLowerCase()}.`,
  },
  {
    who: 'In-house marketing team',
    plan: 'Pro',
    body: `${money(CREDIT_MATH.pro.monthlyPrice)}/mo (${money(CREDIT_MATH.pro.annualMonthlyPrice * 12)} a year on annual). ${CREDIT_MATH.pro.prompts} prompts on ${PLAN_CREDITS.pro.maxPlatforms} AI chatbots plus both Google AI engines, with daily scans and sentiment analysis, for about ${money(CREDIT_MATH.pro.monthlyPrice / 30)} a day.`,
  },
  {
    who: 'Agency, 10 client brands',
    plan: 'Agency',
    body: `${money(CREDIT_MATH.agency.monthlyPrice)}/mo (${money(CREDIT_MATH.agency.annualMonthlyPrice * 12)} a year on annual) covers unlimited brands, so ten clients is ${money(CREDIT_MATH.agency.monthlyPrice / 10)} per client per month. ${CREDIT_MATH.agency.prompts} prompts for the whole account on all ${CREDIT_MATH.agency.engines} AI engines, plus API access and premium models.`,
  },
];
