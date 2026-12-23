import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Settings > Alerts evaluator (lib/ai-alerts) and Settings > Plan card source
 * (lib/plan-card).
 *
 * Evaluator: a rule the user turned ON is checked after each scan and sent
 * through the email path; a rule that is off never sends, and nothing is
 * sent for a client with no rules on. enqueueEmail and the Slack webhook are
 * mocked, so no email or webhook can leave.
 */

type Q = { sql: string; params: unknown[] };
const queries: Q[] = [];
let RULES: Array<Record<string, unknown>> = [];
const RUNS = [
  { id: 'run1', sov: 60, totalM: 12, competitors: { Bryant: 3 } },
  { id: 'run2', sov: 40, totalM: 8, competitors: { Bryant: 3, 'Polar Air': 2 } },
];

vi.mock('../src/lib/db', () => ({
  pool: {
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (/FROM alert_rules/.test(sql) && /enabled = TRUE AND turned_on_at IS NOT NULL/.test(sql) && /^\s*SELECT/.test(sql)) {
        // Mirror the SQL filter so a test of "off" can't pass by accident.
        return { rows: RULES.filter(r => r.brand_id === params[0] && r.enabled && r.turned_on_at) };
      }
      if (/FROM brands WHERE id = \$1/.test(sql)) return { rows: [{ name: 'Cool Breeze HVAC', user_id: 'u1', prev: RUNS[0], last: RUNS[1] }] };
      if (/UPDATE alert_rules SET last_triggered_at/.test(sql)) return { rows: [{ id: params[0] }] };
      if (/SELECT email FROM users/.test(sql)) return { rows: [{ email: 'owner@test.dev' }] };
      return { rows: [] };
    },
  },
}));
const enqueueEmail = vi.fn(async () => ({ sent: true }));
vi.mock('../src/lib/email', () => ({ enqueueEmail: (...a: unknown[]) => enqueueEmail(...(a as [])) }));
const sendBrandWebhook = vi.fn(async () => ({ ok: true }));
vi.mock('../src/lib/fix-engine/notify', () => ({ sendBrandWebhook: (...a: unknown[]) => sendBrandWebhook(...(a as [])) }));

import { evaluateAiAlertsAfterScan, evaluateRule, isRuleSending, ruleChannels } from '../src/lib/ai-alerts';
import { planCard } from '../src/lib/plan-card';
import { PRICING_PLANS } from '../src/lib/constants';
import { PLAN_CREDITS } from '../src/lib/plan-config';

const rule = (over: Record<string, unknown>) => ({
  id: 'r1', brand_id: 'b1', user_id: 'u1', name: 'Drop', condition_type: 'visibility_drop', condition_params: { threshold: 10 },
  action_type: 'email', action_params: { channels: ['email'] }, cooldown_hours: 24, enabled: true,
  turned_on_at: '2026-12-01T00:00:00Z', last_triggered_at: null, ...over,
});

beforeEach(() => { queries.length = 0; enqueueEmail.mockClear(); sendBrandWebhook.mockClear(); RULES = []; });

describe('AI visibility alert evaluator', () => {
  it('an ON rule that matches is sent by email once per scan, with an idempotency key', async () => {
    RULES = [rule({})];
    const out = await evaluateAiAlertsAfterScan({ brandId: 'b1', runId: 'run2' });
    expect(out.fired).toEqual(['r1']);
    expect(enqueueEmail).toHaveBeenCalledTimes(1);
    const arg = (enqueueEmail.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(arg.templateKey).toBe('ai_alert');
    expect(arg.idempotencyKey).toBe('ai_alert:r1:run2');
    expect(String(arg.subject)).toContain('dropped 20 points');
    expect(sendBrandWebhook).not.toHaveBeenCalled();
  });

  it('an OFF rule is never checked or sent, even when it would match', async () => {
    RULES = [rule({ enabled: false }), rule({ id: 'r2', turned_on_at: null })];
    const out = await evaluateAiAlertsAfterScan({ brandId: 'b1', runId: 'run2' });
    expect(out).toEqual({ checked: 0, fired: [] });
    expect(enqueueEmail).not.toHaveBeenCalled();
    expect(queries.some(q => /UPDATE alert_rules/.test(q.sql))).toBe(false);
  });

  it('old rules saved before this change (enabled, never turned on) stay silent', () => {
    expect(isRuleSending({ enabled: true, turned_on_at: null })).toBe(false);
  });

  it('a rule in its cooldown does not send', async () => {
    RULES = [rule({ last_triggered_at: new Date().toISOString() })];
    const out = await evaluateAiAlertsAfterScan({ brandId: 'b1', runId: 'run2' });
    expect(out.fired).toEqual([]);
    expect(enqueueEmail).not.toHaveBeenCalled();
  });

  it('Slack goes to the client webhook; only the selected client is read', async () => {
    RULES = [rule({ action_params: { channels: ['slack'] } })];
    await evaluateAiAlertsAfterScan({ brandId: 'b1', runId: 'run2' });
    expect(sendBrandWebhook).toHaveBeenCalledWith('b1', expect.stringContaining('Cool Breeze HVAC'));
    expect(enqueueEmail).not.toHaveBeenCalled();
    for (const q of queries.filter(x => /brand/.test(x.sql))) expect(q.params[0]).toBe('b1');
  });

  it('a scan that is not the latest one does not send', async () => {
    RULES = [rule({})];
    const out = await evaluateAiAlertsAfterScan({ brandId: 'b1', runId: 'someOtherRun' });
    expect(out.fired).toEqual([]);
    expect(enqueueEmail).not.toHaveBeenCalled();
  });

  it('checks each condition on its own numbers', () => {
    const prev = RUNS[0];
    const cur = RUNS[1];
    expect(evaluateRule({ condition_type: 'visibility_drop', condition_params: { threshold: 25 } }, cur, prev).fired).toBe(false);
    expect(evaluateRule({ condition_type: 'sov_below', condition_params: { threshold: 50 } }, cur, prev).fired).toBe(true);
    expect(evaluateRule({ condition_type: 'sov_below', condition_params: { threshold: 30 } }, cur, prev).fired).toBe(false);
    expect(evaluateRule({ condition_type: 'brand_disappeared', condition_params: {} }, { ...cur, totalM: 0 }, prev).fired).toBe(true);
    expect(evaluateRule({ condition_type: 'new_competitor', condition_params: {} }, cur, prev)).toEqual({
      fired: true, message: 'This client: new rival named by AI: Polar Air.',
    });
    expect(evaluateRule({ condition_type: 'negative_sentiment', condition_params: { threshold: 50 } }, {
      allResults: [{ mentioned: true, sentiment: 'negative' }, { mentioned: true, sentiment: 'positive' }, { mentioned: false, sentiment: 'negative' }],
    }, null).fired).toBe(true);
  });

  it('reads channels from old rows too', () => {
    expect(ruleChannels({ action_type: 'webhook', action_params: null })).toEqual(['slack']);
    expect(ruleChannels({ action_type: 'email', action_params: {} })).toEqual(['email']);
    expect(ruleChannels({ action_type: 'email', action_params: { channels: ['email', 'slack', 'x'] } })).toEqual(['email', 'slack']);
  });
});

describe('Current plan card comes from the plan config only', () => {
  for (const p of PRICING_PLANS) {
    const key = p.name.toLowerCase();
    it(`${key}: name, price and features from the config`, () => {
      const c = planCard(key);
      expect(c.name).toBe(PLAN_CREDITS[key]?.label ?? PLAN_CREDITS.free.label);
      expect(c.features).toEqual(p.features);
      expect(c.rankCredits).toBe(p.rankCredits);
      if (p.price === 'Custom') expect(c.price).toBe('Custom');
      else expect(c.price).toBe(`${p.price} / month`);
    });
  }

  it('annual billing shows the yearly price', () => {
    const pro = PRICING_PLANS.find(p => p.name.toLowerCase() === 'pro')!;
    expect(planCard('pro', 'annual')).toMatchObject({ price: `${pro.annualPrice} / month`, note: 'Billed yearly' });
  });

  it('owner: no price, no dash, no plan change', () => {
    const c = planCard('owner');
    expect(c.price).toBeNull();
    expect(c.canChange).toBe(false);
    expect(c.aiCredits).toBeNull();
    expect(JSON.stringify(c)).not.toMatch(/"-"/);
  });

  it('trial: no price, says what happens next', () => {
    expect(planCard('trial')).toMatchObject({ price: null, canChange: true });
  });
});
