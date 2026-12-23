/**
 * AI visibility alert rules: checked after every finished scan.
 *
 * Before this, rules were saved (alert_rules) but nothing read them, so an
 * alert never sent. Now the scan finish (run route and run worker) calls
 * evaluateAiAlertsAfterScan(), which checks each rule of that client that
 * the user turned on and sends through the existing paths: email via
 * enqueueEmail (outbox, idempotent per rule and scan), Slack via the
 * client's saved webhook, in-app via the notifications table.
 *
 * A rule sends only when it is enabled AND has turned_on_at set. That
 * column is new and starts empty, so rules saved before this change (the
 * table default was enabled = TRUE, but nothing ever sent) stay quiet until
 * someone turns them on again. New rules start off.
 */
import { points } from './plural';
import { pool } from './db';
import { enqueueEmail } from './email';
import { sendBrandWebhook } from './fix-engine/notify';
import { logger } from './logger';
import { escapeHtml } from './sanitize';

export const AI_ALERT_CONDITIONS = ['visibility_drop', 'sov_below', 'brand_disappeared', 'negative_sentiment', 'new_competitor'] as const;
export type AiAlertCondition = typeof AI_ALERT_CONDITIONS[number];
export const AI_ALERT_CHANNELS = ['email', 'slack', 'in_app'] as const;
export type AiAlertChannel = typeof AI_ALERT_CHANNELS[number];

export interface AiAlertRule {
  id: string;
  brand_id: string;
  user_id: string;
  name: string | null;
  condition_type: string;
  condition_params: Record<string, unknown> | null;
  action_type: string | null;
  action_params: Record<string, unknown> | null;
  cooldown_hours: number | null;
  enabled: boolean;
  turned_on_at: string | Date | null;
  last_triggered_at: string | Date | null;
}

/** The parts of a stored scan (brands.data.runs entry) the rules read. */
export interface ScanSnapshot {
  id?: string;
  sov?: number;
  totalM?: number;
  allResults?: Array<{ mentioned?: boolean; sentiment?: string; error?: unknown; status?: string }>;
  competitors?: Record<string, number>;
}

export interface AlertHit { fired: true; message: string }
export type AlertResult = AlertHit | { fired: false };

/** A rule is live only when the user turned it on through the new flow. */
export function isRuleSending(rule: Pick<AiAlertRule, 'enabled' | 'turned_on_at'>): boolean {
  return !!rule.enabled && !!rule.turned_on_at;
}

/** Where a rule sends. Old rows only have action_type. */
export function ruleChannels(rule: Pick<AiAlertRule, 'action_type' | 'action_params'>): AiAlertChannel[] {
  const raw = (rule.action_params as { channels?: unknown } | null)?.channels;
  if (Array.isArray(raw)) {
    return AI_ALERT_CHANNELS.filter(c => raw.includes(c));
  }
  if (rule.action_type === 'webhook') return ['slack'];
  if (rule.action_type === 'in_app') return ['in_app'];
  return ['email'];
}

export function ruleThreshold(rule: Pick<AiAlertRule, 'condition_params'>): number {
  const t = Number((rule.condition_params as { threshold?: unknown } | null)?.threshold);
  return Number.isFinite(t) ? t : 0;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);

function negativeShare(s: ScanSnapshot): number | null {
  const named = (s.allResults || []).filter(r => r && r.mentioned && !r.error);
  if (!named.length) return null;
  const neg = named.filter(r => String(r.sentiment || '').toLowerCase() === 'negative').length;
  return Math.round((neg / named.length) * 100);
}

/** Pure check of one rule against the scan that just finished and the one before. */
export function evaluateRule(
  rule: Pick<AiAlertRule, 'condition_type' | 'condition_params'>,
  current: ScanSnapshot,
  previous: ScanSnapshot | null,
  brandName = 'This client',
): AlertResult {
  const t = ruleThreshold(rule);
  const sov = Math.round(num(current.sov));
  switch (rule.condition_type) {
    case 'visibility_drop': {
      if (!previous || t <= 0) return { fired: false };
      const before = Math.round(num(previous.sov));
      const drop = before - sov;
      return drop >= t
        ? { fired: true, message: `${brandName}: AI visibility dropped ${points(drop)}, from ${before}% to ${sov}%.` }
        : { fired: false };
    }
    case 'sov_below':
      return t > 0 && sov < t
        ? { fired: true, message: `${brandName}: AI visibility is ${sov}%, below your ${t}% alert.` }
        : { fired: false };
    case 'brand_disappeared': {
      if (!previous) return { fired: false };
      const before = num(previous.totalM);
      const now = num(current.totalM);
      return before > 0 && now === 0
        ? { fired: true, message: `${brandName} was not named in any AI answer in the latest scan.` }
        : { fired: false };
    }
    case 'negative_sentiment': {
      const share = negativeShare(current);
      if (share == null || t <= 0) return { fired: false };
      return share >= t
        ? { fired: true, message: `${brandName}: ${share}% of the AI answers that name it sound negative.` }
        : { fired: false };
    }
    case 'new_competitor': {
      if (!previous) return { fired: false };
      const before = new Set(Object.entries(previous.competitors || {}).filter(([, n]) => num(n) > 0).map(([k]) => k.toLowerCase()));
      const fresh = Object.entries(current.competitors || {})
        .filter(([k, n]) => num(n) > 0 && !before.has(k.toLowerCase()))
        .map(([k]) => k);
      return fresh.length
        ? { fired: true, message: `${brandName}: new rival named by AI: ${fresh.slice(0, 5).join(', ')}.` }
        : { fired: false };
    }
    default:
      return { fired: false };
  }
}

/** True while the rule is inside its cooldown after the last send. */
export function inCooldown(rule: Pick<AiAlertRule, 'cooldown_hours' | 'last_triggered_at'>, now = Date.now()): boolean {
  if (!rule.last_triggered_at) return false;
  const last = new Date(rule.last_triggered_at).getTime();
  if (!Number.isFinite(last)) return false;
  const hours = Math.max(1, Number(rule.cooldown_hours) || 24);
  return now - last < hours * 3600_000;
}

/** The finished scan and the one before it, from brands.data.runs. */
export function pickScans(runs: ScanSnapshot[] | undefined, runId: string): { current: ScanSnapshot | null; previous: ScanSnapshot | null } {
  const list = Array.isArray(runs) ? runs.filter(Boolean) : [];
  const i = list.findIndex(r => r.id === runId);
  if (i < 0) return { current: null, previous: null };
  return { current: list[i], previous: i > 0 ? list[i - 1] : null };
}

export interface EvaluateResult { checked: number; fired: string[] }

/**
 * Check every rule of one client that is turned on, after a scan finished.
 * Never throws: an alert problem must not fail the scan.
 */
export async function evaluateAiAlertsAfterScan(args: { brandId: string; runId: string }): Promise<EvaluateResult> {
  const out: EvaluateResult = { checked: 0, fired: [] };
  try {
    const rules = (await pool.query(
      `SELECT id, brand_id, user_id, name, condition_type, condition_params, action_type, action_params,
              cooldown_hours, enabled, turned_on_at, last_triggered_at
         FROM alert_rules
        WHERE brand_id = $1 AND enabled = TRUE AND turned_on_at IS NOT NULL`,
      [args.brandId],
    )).rows as AiAlertRule[];
    if (!rules.length) return out;

    // Only the last two scans, not the whole history blob.
    const b = await pool.query(
      `SELECT name, user_id, data->'runs'->-2 AS prev, data->'runs'->-1 AS last FROM brands WHERE id = $1`,
      [args.brandId],
    );
    const brand = b.rows[0] as { name?: string; user_id?: string; prev?: ScanSnapshot | null; last?: ScanSnapshot | null } | undefined;
    if (!brand) return out;
    const { current, previous } = pickScans([brand.prev, brand.last].filter(Boolean) as ScanSnapshot[], args.runId);
    if (!current) return out;
    const brandName = brand.name || 'This client';

    for (const rule of rules) {
      if (!isRuleSending(rule)) continue;
      out.checked++;
      if (inCooldown(rule)) continue;
      const res = evaluateRule(rule, current, previous, brandName);
      if (!res.fired) continue;
      // Claim the send first so two scan finishers can't both send.
      const claim = await pool.query(
        `UPDATE alert_rules SET last_triggered_at = NOW()
          WHERE id = $1 AND enabled = TRUE AND turned_on_at IS NOT NULL
            AND (last_triggered_at IS NULL OR last_triggered_at < NOW() - make_interval(hours => GREATEST(1, COALESCE(cooldown_hours, 24))))
          RETURNING id`,
        [rule.id],
      );
      if (!claim.rows.length) continue;
      out.fired.push(rule.id);
      await deliverAiAlert(rule, res.message, args.runId, brand.user_id || rule.user_id);
    }
  } catch (e) {
    logger.warn('ai_alerts.evaluate_failed', { brandId: args.brandId, runId: args.runId, error: (e as Error).message });
  }
  return out;
}

async function deliverAiAlert(rule: AiAlertRule, message: string, runId: string, ownerId: string): Promise<void> {
  const channels = ruleChannels(rule);
  if (channels.includes('email')) {
    try {
      const u = await pool.query('SELECT email FROM users WHERE id = $1', [ownerId]);
      const to = u.rows[0]?.email as string | undefined;
      if (to) {
        const appUrl = process.env.APP_URL || 'http://localhost:3000';
        const link = `${appUrl}/dashboard?brand=${encodeURIComponent(rule.brand_id)}`;
        await enqueueEmail({
          to,
          subject: `AI visibility alert: ${message}`.slice(0, 180),
          html: `<p>${escapeHtml(message)}</p><p><a href="${escapeHtml(link)}">Open Livesov</a></p><p style="color:#475569;font-size:13px">You get this because the alert "${escapeHtml(rule.name || 'AI visibility')}" is on. Turn it off in Settings, Alerts.</p>`,
          text: `${message}\n\nOpen Livesov: ${link}`,
          templateKey: 'ai_alert',
          payload: { ruleId: rule.id, brandId: rule.brand_id, runId },
          idempotencyKey: `ai_alert:${rule.id}:${runId}`,
        });
      }
    } catch (e) {
      logger.warn('ai_alerts.email_failed', { ruleId: rule.id, error: (e as Error).message });
    }
  }
  if (channels.includes('slack')) {
    const r = await sendBrandWebhook(rule.brand_id, message);
    if (!r.ok) logger.warn('ai_alerts.slack_failed', { ruleId: rule.id, reason: r.reason });
  }
  if (channels.includes('in_app')) {
    try {
      await pool.query(
        `INSERT INTO notifications (user_id, type, title, message, data) VALUES ($1, 'ai_alert', $2, $3, $4)`,
        [ownerId, rule.name || 'AI visibility alert', message, JSON.stringify({ ruleId: rule.id, brandId: rule.brand_id, runId })],
      );
    } catch (e) {
      logger.warn('ai_alerts.in_app_failed', { ruleId: rule.id, error: (e as Error).message });
    }
  }
}
