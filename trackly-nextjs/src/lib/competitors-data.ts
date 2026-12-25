/**
 * Database reads for the v3 Competitors area (Rivals, Trend, Engine health).
 *
 * Every query here is scoped by the brand id the route already checked with
 * getBrandLiteWithAccess, so a page only ever sees the selected client.
 *
 * Speed: the old pages downloaded the whole brand blob (every stored scan
 * with its full answer text, several MB) to the browser, then waited on two
 * more requests, and on a brand whose rivals all read 0 they also fired a
 * reprocess that rewrote every stored answer row before showing anything.
 * These reads project only the fields each tab needs inside Postgres.
 */
import { pool } from './db';
import { getPlanLimits, getEffectivePlan } from './constants';
import type { ArchivedScan } from './sov-trend';

export type LiteResult = { platform?: string; error?: unknown; errorMessage?: unknown; mentioned?: boolean; noAnswer?: boolean };
export type LiteRun = Record<string, unknown> & { id?: string; time?: string; allResults?: LiteResult[] };

/**
 * Every stored scan without its answer text: per answer only the engine,
 * the error and whether the brand was named. Enough for scoreRun and
 * summarizeEngines, a small fraction of the blob.
 */
export async function loadLiteRuns(brandId: string): Promise<LiteRun[]> {
  const res = await pool.query(
    `SELECT (r.run - 'allResults' - 'citations' - 'competitors' - 'mentions') AS run,
            CASE WHEN jsonb_typeof(r.run->'allResults') = 'array' THEN (
              SELECT COALESCE(jsonb_agg(jsonb_build_object(
                       'platform', x->'platform', 'error', x->'error',
                       'errorMessage', x->'errorMessage', 'mentioned', x->'mentioned',
                       -- Google showed no AI answer: flagged by the scan, or (scans stored
                       -- before the flag) a Google AI answer that came back with no text.
                       'noAnswer', (COALESCE(x->>'noAnswer', '') = 'true'
                         OR (lower(COALESCE(x->>'platform', '')) LIKE 'google ai%'
                             AND COALESCE(x->>'error', 'false') IN ('false', 'null', '')
                             AND x ? 'snippet' AND btrim(COALESCE(x->>'snippet', '')) = ''
                             AND btrim(COALESCE(x->>'context', '')) = ''))) ORDER BY i), '[]'::jsonb)
                FROM jsonb_array_elements(r.run->'allResults') WITH ORDINALITY AS e(x, i)
            ) END AS results
       FROM brands b,
            jsonb_array_elements(CASE WHEN jsonb_typeof(b.data->'runs') = 'array' THEN b.data->'runs' ELSE '[]'::jsonb END)
              WITH ORDINALITY AS r(run, n)
      WHERE b.id = $1
      ORDER BY r.n`,
    [brandId],
  );
  return res.rows.map((row: { run: LiteRun; results: LiteResult[] | null }) => {
    const run = { ...(row.run || {}) } as LiteRun;
    if (Array.isArray(row.results)) run.allResults = row.results;
    return run;
  });
}

export interface LatestAnswer { platform?: string; query?: string; mentioned?: boolean; error?: unknown; errorMessage?: unknown; text: string | null }

/**
 * The latest stored scan's answers with their text. The blob keeps the full
 * text for the most recent scans; any row without it is filled from its
 * prompt_runs row (same scan id, engine and prompt).
 */
export async function loadLatestScanAnswers(brandId: string): Promise<{ id: string | null; time: string | null; answers: LatestAnswer[] }> {
  const res = await pool.query(
    `SELECT b.data->'runs'->-1 AS run FROM brands b WHERE b.id = $1 AND jsonb_typeof(b.data->'runs') = 'array'`,
    [brandId],
  );
  const run = res.rows[0]?.run as (Record<string, unknown> & { allResults?: Array<Record<string, unknown>> }) | undefined;
  if (!run || !Array.isArray(run.allResults)) return { id: null, time: null, answers: [] };
  const id = run.id != null ? String(run.id) : null;
  const answers: LatestAnswer[] = run.allResults.map(r => ({
    platform: typeof r.platform === 'string' ? r.platform : undefined,
    query: typeof r.query === 'string' ? r.query : undefined,
    mentioned: !!r.mentioned,
    error: r.error,
    errorMessage: r.errorMessage,
    text: typeof r.raw === 'string' && r.raw ? r.raw : typeof r.response === 'string' && r.response ? r.response : null,
  }));
  if (id && answers.some(a => !a.text && !a.error)) {
    const pr = await pool.query(
      `SELECT platform, prompt, response_raw FROM prompt_runs
        WHERE brand_id = $1 AND batch_id = $2 AND success = true AND response_raw IS NOT NULL`,
      [brandId, id],
    );
    const byKey = new Map<string, string>();
    for (const row of pr.rows) byKey.set(`${row.platform}|${row.prompt}`, row.response_raw);
    for (const a of answers) if (!a.text) a.text = byKey.get(`${a.platform}|${a.query}`) ?? null;
  }
  return { id, time: run.time ? String(run.time) : run.date ? String(run.date) : null, answers };
}

/**
 * Scans rebuilt from answer rows, one per scan id, for the last `days` days.
 * Rows from before scan ids existed are grouped by day.
 */
export async function loadArchivedScans(brandId: string, days = 95): Promise<ArchivedScan[]> {
  const res = await pool.query(
    `SELECT COALESCE(batch_id, 'day:' || to_char(created_at, 'YYYY-MM-DD')) AS id,
            MIN(created_at) AS t,
            COUNT(*) FILTER (WHERE success AND mentioned)::int AS found,
            COUNT(*) FILTER (WHERE success)::int AS answered,
            COUNT(*) FILTER (WHERE NOT success)::int AS failed
       FROM prompt_runs
      WHERE brand_id = $1 AND created_at >= NOW() - ($2 || ' days')::interval
      GROUP BY 1`,
    [brandId, String(days)],
  );
  return res.rows.map((r: { id: string; t: string | Date; found: number; answered: number; failed: number }) => ({
    id: String(r.id), t: new Date(r.t).getTime(), found: Number(r.found) || 0, answered: Number(r.answered) || 0, failed: Number(r.failed) || 0,
  }));
}

/** Hosts AI cited for this brand in the last `days` days, with counts. */
export async function loadCitedHosts(brandId: string, days = 30): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const res = await pool.query(
    `SELECT lower(regexp_replace(domain, '^www\\.', '')) AS host, COUNT(*)::int AS n
       FROM citations
      WHERE brand_id = $1 AND domain IS NOT NULL AND created_at >= NOW() - ($2 || ' days')::interval
      GROUP BY 1 ORDER BY n DESC LIMIT 300`,
    [brandId, String(days)],
  ).catch(() => ({ rows: [] as Array<{ host: string; n: number }> }));
  for (const r of res.rows) out[r.host] = (out[r.host] || 0) + Number(r.n);
  if (Object.keys(out).length > 0) return out;
  // Older brands without citation rows: the per-scan citation counts in the blob.
  const blob = await pool.query(
    `SELECT r->'citations' AS c FROM brands b,
            jsonb_array_elements(CASE WHEN jsonb_typeof(b.data->'runs') = 'array' THEN b.data->'runs' ELSE '[]'::jsonb END) r
      WHERE b.id = $1 AND jsonb_typeof(r->'citations') = 'object'
        AND COALESCE(r->>'time', r->>'date') >= to_char(NOW() - ($2 || ' days')::interval, 'YYYY-MM-DD')`,
    [brandId, String(days)],
  );
  for (const row of blob.rows) {
    for (const [h, n] of Object.entries((row.c || {}) as Record<string, unknown>)) {
      const host = h.toLowerCase().replace(/^www\./, '');
      out[host] = (out[host] || 0) + (Number(n) || 0);
    }
  }
  return out;
}

/** How many rivals the brand owner's plan allows (admins and owners: no cap), and the plan. */
export async function rivalLimitFor(ownerId: string, callerId: string): Promise<{ max: number; plan: string }> {
  const res = await pool.query('SELECT id, plan, role, trial_ends_at FROM users WHERE id = ANY($1::text[])', [[ownerId, callerId]]);
  const byId = new Map(res.rows.map((r: { id: string }) => [r.id, r] as const));
  const caller = byId.get(callerId) as { plan?: string; role?: string } | undefined;
  const owner = byId.get(ownerId) as { plan?: string; trial_ends_at?: string } | undefined;
  const callerIsAdmin = caller?.plan === 'owner' || caller?.role === 'admin';
  const ownerPlan = getEffectivePlan(owner?.plan, owner?.trial_ends_at);
  const plan = callerIsAdmin ? 'owner' : ownerPlan;
  return { max: getPlanLimits(plan).competitors, plan: ownerPlan };
}
