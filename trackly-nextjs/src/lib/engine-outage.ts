/**
 * Raise an alert when an AI engine fails every answer of a scan.
 *
 * Perplexity and Grok failed on every scan for every brand from Dec 6 to
 * Dec 22 2026 and nothing said so: the rows were stored as failed with no
 * reason and the score quietly dropped them. A whole-engine failure is
 * almost always the provider account (credits gone, spending cap, dead key),
 * which only a person can fix, so it gets an in-app notification and an
 * error log line with the provider's own words.
 */
import { pool } from './db';
import { logger } from './logger';
import { pickFailureMessage } from './engine-failure';

type Row = { platform?: string; error?: boolean; errorMessage?: string };

export interface EngineOutage {
  platform: string;
  failed: number;
  reason: string;
}

/** Engines where every answer in the scan failed, with the commonest error. */
export function findEngineOutages(results: Row[]): EngineOutage[] {
  const by = new Map<string, Row[]>();
  for (const r of results || []) {
    if (!r?.platform) continue;
    const list = by.get(r.platform) || [];
    list.push(r);
    by.set(r.platform, list);
  }
  const out: EngineOutage[] = [];
  for (const [platform, rows] of by) {
    if (rows.length === 0 || !rows.every(r => r.error)) continue;
    // The provider's own error, not the "Skipped - X had 5 consecutive
    // failures" stamp the later answers carry.
    const reason = (pickFailureMessage(rows.map(r => r.errorMessage)) || 'unknown error').slice(0, 300);
    out.push({ platform, failed: rows.length, reason });
  }
  return out;
}

/**
 * Log and notify for each engine that failed every answer. One
 * notification per (user, engine) per 24 hours so daily scans across
 * several brands don't flood the bell. Never throws.
 */
export async function reportEngineOutages(args: {
  userId: string | null | undefined;
  brandId: string;
  brandName?: string;
  runId: string;
  results: Row[];
}): Promise<EngineOutage[]> {
  const outages = findEngineOutages(args.results);
  for (const o of outages) {
    logger.error('run.engine_outage', {
      brandId: args.brandId, runId: args.runId,
      platform: o.platform, failed: o.failed, reason: o.reason,
    });
    if (!args.userId) continue;
    try {
      const recent = await pool.query(
        `SELECT 1 FROM notifications
          WHERE user_id = $1 AND type = 'engine_outage'
            AND data->>'platform' = $2
            AND created_at > NOW() - INTERVAL '24 hours'
          LIMIT 1`,
        [args.userId, o.platform],
      );
      if (recent.rows.length > 0) continue;
      await pool.query(
        `INSERT INTO notifications (user_id, type, title, message, data)
         VALUES ($1, 'engine_outage', $2, $3, $4)`,
        [
          args.userId,
          `${o.platform} returned no answers`,
          `${o.platform} failed on all ${o.failed} questions${args.brandName ? ` for ${args.brandName}` : ''}. These count as "not named" and lower the score until it is fixed. Reason: ${o.reason}`,
          JSON.stringify({ platform: o.platform, brandId: args.brandId, runId: args.runId, failed: o.failed, reason: o.reason }),
        ],
      );
    } catch (e) {
      logger.warn('run.engine_outage_notify_failed', { platform: o.platform, error: (e as Error).message });
    }
  }
  return outages;
}
