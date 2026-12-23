import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLAN_CREDITS, enginesOnPlan } from '../src/lib/plan-limits';
import { ECONOMY_MODEL_BY_PLATFORM, PREMIUM_MODEL_BY_PLATFORM } from '../src/lib/plan-config';
import { PRICING_PLANS, PRICING_COMPARISON } from '../src/lib/constants';
import {
  PUBLIC_TIERS, COMPARISON_ROWS, CREDIT_MATH, ENGINE_NAMES, SCENARIOS, RANK_STRIP, buildFaq, creditVerdict,
} from '../src/app/(public)/pricing/pricing-data';

/** /pricing copy is built from the plan source of truth. No scans, no billing calls. */

const read = (rel: string) => readFileSync(join(__dirname, '..', 'src', rel), 'utf8');
const PAGE = read('app/(public)/pricing/page.tsx');
const DATA = read('app/(public)/pricing/pricing-data.ts');
const FAQ = buildFaq({ economy: ECONOMY_MODEL_BY_PLATFORM, premium: PREMIUM_MODEL_BY_PLATFORM });
const n = (v: number) => v.toLocaleString('en-US');
const row = (feature: string) => COMPARISON_ROWS.find((r) => r.feature === feature)!;

describe('/pricing data', () => {
  it('plan table rows equal the source of truth', () => {
    for (const t of PUBLIC_TIERS) {
      expect(row('AI credits a month').values[t]).toBe(n(PLAN_CREDITS[t].monthlyCredits));
      expect(row('Tracked prompts (whole account)').values[t]).toBe(n(PLAN_CREDITS[t].trackedPromptsPerAccount));
    }
  });

  it('credit maths counts both Google AI engines', () => {
    for (const t of PUBLIC_TIERS) {
      const m = CREDIT_MATH[t];
      expect(m.engines).toBe(enginesOnPlan(t));
      expect(m.fullScanCost).toBe(PLAN_CREDITS[t].trackedPromptsPerAccount * enginesOnPlan(t));
      expect(m.fullScansPerMonth).toBe(Math.floor(PLAN_CREDITS[t].monthlyCredits / m.fullScanCost));
      expect(creditVerdict(m).length).toBeGreaterThan(20);
    }
  });

  it('names all 7 engines', () => {
    for (const e of ['ChatGPT', 'Claude', 'Gemini', 'Perplexity', 'Grok', 'Google AI Overview', 'Google AI Mode']) {
      expect(ENGINE_NAMES).toContain(e);
    }
  });

  it('competitor table carries the approved values', () => {
    const rows = Object.fromEntries(PRICING_COMPARISON.rows.map((r) => [r[0], r.slice(1)]));
    expect(rows['Starting price']).toEqual([`${PRICING_PLANS.find((p) => p.name === 'Starter')!.price}/mo`, '$129/mo', '$139/mo']);
    expect(rows['Sentiment analysis'][1]).toBe('With add-on');
    expect(rows['Fixes, not just reports']).toBeDefined();
  });

  it('has no em dash, no stale engine count and no title case buttons', () => {
    const copy = JSON.stringify({ COMPARISON_ROWS, FAQ, SCENARIOS, RANK_STRIP, PRICING_COMPARISON, PRICING_PLANS, v: PUBLIC_TIERS.map((t) => creditVerdict(CREDIT_MATH[t])) });
    expect(copy).not.toMatch(/\u2014|\u2013/);
    // "30 prompts x 5 engines" is the literal Pro sum (3 chatbots + 2 Google AI).
    expect(copy.replace(/x \d+ engines/g, '')).not.toMatch(/\b(5|five) (AI )?(engines|platforms|models|LLMs)\b/i);
    // Sentence case: only the first word and plan names are capitalised.
    for (const p of PRICING_PLANS) expect(p.cta.replace(/ (Pro|Agency)$/, '')).toMatch(/^[A-Z][a-z]+( [a-z]+)*$/);
  });
});

describe('/pricing page source', () => {
  it('uses the shared shell and house classes, with one button per plan card', () => {
    expect(PAGE).toContain('<SiteShell className="lh lp">');
    expect(PAGE).toContain('className="lh-plans"');
    const card = PAGE.slice(PAGE.indexOf('data-testid="plan-card"'), PAGE.indexOf('data-testid="pricing-engines-note"'));
    expect(card.match(/<Link\b/g)).toHaveLength(1);
  });

  it('types no plan number by hand', () => {
    for (const t of PUBLIC_TIERS) {
      const credits = n(PLAN_CREDITS[t].monthlyCredits);
      expect(PAGE, `${t} credits typed in page.tsx`).not.toContain(credits);
      expect(DATA, `${t} credits typed in pricing-data.ts`).not.toContain(credits);
    }
    expect(PAGE).not.toMatch(/\$\d/);
  });

  it('has no em dash and no inline style', () => {
    expect(PAGE.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/\u2014|\u2013/);
    expect(PAGE).not.toContain('style={{');
  });

  it('FAQ structured data is built from the visible FAQ', () => {
    expect(PAGE).toContain("'@type': 'FAQPage'");
    expect(PAGE).toContain('mainEntity: FAQ.map');
    expect(FAQ.length).toBeGreaterThan(5);
  });
});
