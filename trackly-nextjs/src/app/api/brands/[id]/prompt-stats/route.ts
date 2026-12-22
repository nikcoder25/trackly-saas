/**
 * GET /api/brands/:id/prompt-stats?period=day|week|month
 *
 * Per tracked prompt, for the v3 Prompts tab: win rate over the window,
 * named and answered counts, the change against the previous window of the
 * same length, and which engines named the brand in the last scan.
 *
 * Only this brand's own tracked prompts are listed (brand.data.queries);
 * every count reads prompt_runs rows of this brand alone.
 *
 * Counts use the shared run key (lib/prompt-run-counts): one engine
 * answering one prompt in one scan counts once. Failed answers are never in
 * "answered" (the score rule in lib/run-sov).
 */

import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandLiteWithAccess } from '@/lib/helpers';
import { logError, serverError } from '@/lib/api-error';
import { RUN_KEY_SQL } from '@/lib/prompt-run-counts';
import { promptMentionRate, promptStatusFromRate, WINNING_RATE } from '@/lib/prompt-status';
import { PERIOD_DAYS, parsePeriod, periodDelta, promptKey } from '@/lib/prompts-answers';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;
  const { id } = await params;

  try {
    const access = await getBrandLiteWithAccess(id, user.id);
    if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
    const brand = access.brand as { id: string; name?: string; queries?: unknown };
    const queries = Array.isArray(brand.queries)
      ? [...new Map((brand.queries as unknown[])
          .filter((q): q is string => typeof q === 'string' && q.trim() !== '')
          .map(q => [promptKey(q), q.trim()])).values()]
      : [];

    const period = parsePeriod(new URL(request.url).searchParams.get('period'));
    const days = PERIOD_DAYS[period];

    // Current window and the one before it, plus the latest scan. One pass
    // over the brand's rows in the last 2 windows (indexed on brand_id).
    const [windows, latest] = await Promise.all([
      pool.query(
        `SELECT lower(regexp_replace(btrim(prompt), '\\s+', ' ', 'g')) AS k,
                COUNT(DISTINCT CASE WHEN cur AND success THEN ${RUN_KEY_SQL} END)::int AS answered,
                COUNT(DISTINCT CASE WHEN cur AND success AND mentioned THEN ${RUN_KEY_SQL} END)::int AS named,
                COUNT(DISTINCT CASE WHEN NOT cur AND success THEN ${RUN_KEY_SQL} END)::int AS prev_answered,
                COUNT(DISTINCT CASE WHEN NOT cur AND success AND mentioned THEN ${RUN_KEY_SQL} END)::int AS prev_named
           FROM (SELECT *, created_at >= NOW() - make_interval(days => $2::int) AS cur
                   FROM prompt_runs
                  WHERE brand_id = $1 AND created_at >= NOW() - make_interval(days => $2::int * 2)) pr
          GROUP BY 1`,
        [id, days],
      ),
      pool.query(
        `WITH last AS (
           SELECT batch_id FROM prompt_runs
            WHERE brand_id = $1 AND batch_id IS NOT NULL
            ORDER BY created_at DESC LIMIT 1)
         SELECT lower(regexp_replace(btrim(prompt), '\\s+', ' ', 'g')) AS k, platform,
                bool_or(success) AS answered, bool_or(success AND mentioned) AS named, MAX(created_at) AS at
           FROM prompt_runs
          WHERE brand_id = $1 AND batch_id = (SELECT batch_id FROM last)
          GROUP BY 1, 2`,
        [id],
      ),
    ]);

    type W = { answered: number; named: number; prev_answered: number; prev_named: number };
    const byKey = new Map<string, W>();
    for (const r of windows.rows as Array<W & { k: string }>) byKey.set(r.k, r);

    const lastNamed = new Map<string, string[]>();
    const lastEngines = new Set<string>();
    let lastAt: string | null = null;
    for (const r of latest.rows as Array<{ k: string; platform: string; answered: boolean; named: boolean; at: Date }>) {
      if (r.answered) lastEngines.add(r.platform);
      if (r.named) lastNamed.set(r.k, [...(lastNamed.get(r.k) || []), r.platform]);
      const at = r.at ? new Date(r.at).toISOString() : null;
      if (at && (!lastAt || at > lastAt)) lastAt = at;
    }

    const prompts = queries.map(q => {
      const k = promptKey(q);
      const w = byKey.get(k) || { answered: 0, named: 0, prev_answered: 0, prev_named: 0 };
      const rate = w.answered > 0 ? promptMentionRate(w.named, w.answered) : null;
      return {
        prompt: q,
        answered: w.answered,
        named: w.named,
        rate,
        status: promptStatusFromRate(rate ?? 0, w.answered),
        delta: periodDelta({ named: w.named, answered: w.answered }, { named: w.prev_named, answered: w.prev_answered }),
        lastNamedBy: (lastNamed.get(k) || []).sort(),
      };
    });

    const withData = prompts.filter(p => p.rate != null);
    const best = withData.reduce<typeof prompts[number] | null>((a, p) => (!a || (p.rate ?? 0) > (a.rate ?? 0) ? p : a), null);
    const closest = withData
      .filter(p => (p.rate ?? 0) < WINNING_RATE)
      .sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0))
      .slice(0, 3)
      .map(p => ({ prompt: p.prompt, rate: p.rate as number, toGo: WINNING_RATE - (p.rate as number) }));

    return Response.json({
      brandId: id,
      period,
      days,
      winRate: WINNING_RATE,
      totals: {
        tracked: prompts.length,
        winning: prompts.filter(p => p.status === 'winning').length,
        atRisk: prompts.filter(p => p.status === 'losing').length,
        answered: prompts.reduce((a, p) => a + p.answered, 0),
        best: best ? { prompt: best.prompt, rate: best.rate } : null,
      },
      lastScan: { at: lastAt, enginesAnswered: [...lastEngines].sort() },
      closest,
      prompts,
    });
  } catch (e) {
    logError('brands.prompt_stats_failed', e, { brand_id: id });
    return serverError({ message: 'Failed to load prompt stats' });
  }
}
