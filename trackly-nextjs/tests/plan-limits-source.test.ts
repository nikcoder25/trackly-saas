import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PLAN_CREDITS, CHATBOT_ENGINES, GOOGLE_AI_ENGINES, TRACKED_ENGINES, TRACKED_ENGINE_COUNT,
  enginesOnPlan, planEnginesLabel, dailyFullScanPrompts,
} from '../src/lib/plan-limits';
import { PLAN_CREDITS as CONFIG_CREDITS } from '../src/lib/plan-config';
import { PLAN_LIMITS, PRICING_PLANS } from '../src/lib/constants';
import { PLATFORM_MODELS } from '../src/lib/ai-platforms';
import { GEO_AUDIT_PLATFORMS } from '../src/lib/geo-audit-platforms';

/**
 * One source of truth for plan limits: src/lib/plan-limits.ts.
 * plan-config re-exports it, PLAN_LIMITS and the pricing cards are derived
 * from it. These tests fail when a number is typed by hand anywhere else.
 */

const src = (rel: string) => readFileSync(join(__dirname, '..', 'src', rel), 'utf8');
const n = (v: number) => v.toLocaleString('en-US');
const TIERS = ['free', 'starter', 'pro', 'agency'] as const;

describe('plan limits have one source of truth', () => {
  it('holds the approved numbers', () => {
    const pick = (t: string) => [PLAN_CREDITS[t].monthlyCredits, PLAN_CREDITS[t].trackedPromptsPerAccount, PLAN_CREDITS[t].maxPlatforms];
    expect(pick('starter')).toEqual([750, 15, 2]);
    expect(pick('pro')).toEqual([5000, 30, 3]);
    expect(pick('agency')).toEqual([16000, 400, 5]);
  });

  it('plan-config re-exports the same object, not a copy', () => {
    expect(CONFIG_CREDITS).toBe(PLAN_CREDITS);
  });

  it('PLAN_LIMITS is derived from PLAN_CREDITS', () => {
    for (const t of TIERS) {
      const c = PLAN_CREDITS[t];
      expect(PLAN_LIMITS[t].trackedPromptsPerAccount, t).toBe(c.trackedPromptsPerAccount);
      expect(PLAN_LIMITS[t].queries, t).toBe(c.trackedPromptsPerAccount);
      expect(PLAN_LIMITS[t].platforms, t).toBe(c.maxPlatforms);
      expect(PLAN_LIMITS[t].brands, t).toBe(c.brandsCap);
    }
  });

  it('pricing cards print the source numbers', () => {
    for (const t of TIERS) {
      const c = PLAN_CREDITS[t];
      const card = PRICING_PLANS.find((p) => p.name.toLowerCase() === t)!;
      const text = [card.headline, ...card.features].join(' | ');
      expect(text, t).toContain(`${n(c.monthlyCredits)} AI credits/month`);
      expect(text, t).toContain(`${n(c.trackedPromptsPerAccount)} tracked prompts`);
    }
  });

  it('no other file types the plan table by hand', () => {
    for (const f of ['lib/plan-config.ts', 'lib/constants.ts']) {
      expect(src(f), f).not.toMatch(/monthlyCredits:\s*\d/);
      expect(src(f), f).not.toMatch(/trackedPromptsPerAccount:\s*\d/);
    }
  });
});

describe('engine counts', () => {
  it('tracks 7 engines: 5 chatbots plus both Google AI engines', () => {
    expect(CHATBOT_ENGINES).toHaveLength(5);
    expect(GOOGLE_AI_ENGINES).toHaveLength(2);
    expect(TRACKED_ENGINES).toHaveLength(7);
    expect(TRACKED_ENGINE_COUNT).toBe(7);
  });

  it('adds both Google AI engines on top of every chatbot limit', () => {
    expect(enginesOnPlan('starter')).toBe(4);
    expect(enginesOnPlan('pro')).toBe(5);
    expect(enginesOnPlan('agency')).toBe(7);
    expect(planEnginesLabel('agency')).toBe('All 7 AI engines');
    expect(planEnginesLabel('pro')).toBe('3 AI chatbots + both Google AI engines');
  });

  it('daily full scan size uses every engine the plan runs', () => {
    expect(dailyFullScanPrompts('agency')).toBe(Math.floor(16000 / 30 / 7));
  });

  it('the city check really asks 5 engines, so "5" stays true there', () => {
    expect(GEO_AUDIT_PLATFORMS).toHaveLength(5);
  });

  it('"15+ models" is true: the model list has 15 or more', () => {
    const count = Object.values(PLATFORM_MODELS).reduce((sum, list) => sum + list.length, 0);
    expect(count).toBeGreaterThanOrEqual(15);
  });
});
