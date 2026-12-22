import { pool, safeConnect } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandWithAccess, decryptApiKeys } from '@/lib/helpers';
import { runFactCheck, autoDiscoverFacts, NO_BRAND_MENTIONS_MESSAGE } from '@/lib/fact-checker';
import { checkUserIpRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';
import { appendAccuracy, accuracyTrend } from '@/lib/fix-list/fact-engines';

interface FactRow {
  id: string;
  brand_id: string;
  fact_key: string;
  fact_value: string;
  category: string;
  updated_at: string;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;
  const { id } = await params;
  const access = await getBrandWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });

  try {
    const factsResult = await pool.query('SELECT * FROM brand_facts WHERE brand_id = $1 ORDER BY category, fact_key', [id]);
    const facts = (factsResult.rows as FactRow[]).map(f => ({ key: f.fact_key, value: f.fact_value, category: f.category || 'general' }));

    // Get count of recent runs for display
    let runCount = 0;
    let lastChecked: string | null = null;
    try {
      const countResult = await pool.query(
        `SELECT COUNT(*)::int as count, MAX(created_at) as latest
         FROM prompt_runs WHERE brand_id = $1 AND success = TRUE AND response_raw IS NOT NULL`,
        [id]
      );
      runCount = countResult.rows[0]?.count || 0;
      lastChecked = countResult.rows[0]?.latest || null;
    } catch {
      // table may not exist
    }

    // Build basic trend from runs
    let trend: { date: string; rate: number }[] = [];
    try {
      const trendResult = await pool.query(
        `SELECT DATE(created_at) as date, COUNT(*)::int as total,
                SUM(CASE WHEN mentioned THEN 1 ELSE 0 END)::int as mentioned_count
         FROM prompt_runs WHERE brand_id = $1 AND success = TRUE
         GROUP BY DATE(created_at) ORDER BY date DESC LIMIT 14`,
        [id]
      );
      trend = trendResult.rows.reverse().map((r: { date: string; total: number; mentioned_count: number }) => ({
        date: r.date,
        rate: r.total > 0 ? Math.round((r.mentioned_count / r.total) * 100) : 100,
      }));
    } catch {
      // fine if table missing
    }

    // Load persisted accuracy issues with expected values resolved via JOIN
    let issues: Record<string, unknown>[] = [];
    try {
      const issuesResult = await pool.query(
        `SELECT ai.id, ai.platform, ai.model, ai.fact_key, ai.expected, ai.found,
                ai.severity, ai.category, ai.explanation, ai.run_id, ai.source_url,
                ai.query, ai.date, ai.fixed, ai.fixed_at,
                bf.fact_value AS canonical_expected
         FROM accuracy_issues ai
         LEFT JOIN brand_facts bf
           ON bf.brand_id = ai.brand_id
           AND LOWER(REPLACE(REPLACE(bf.fact_key, ' ', '_'), '-', '_'))
             = LOWER(REPLACE(REPLACE(ai.fact_key, ' ', '_'), '-', '_'))
         WHERE ai.brand_id = $1
         ORDER BY ai.fixed ASC, ai.created_at DESC`,
        [id]
      );
      issues = issuesResult.rows.map((row: Record<string, unknown>) => ({
        ...row,
        expected: row.canonical_expected || row.expected || '',
        canonical_expected: undefined,
      }));
    } catch {
      // table may not exist yet
    }

    // Load last accuracy check results from brand data
    let accuracyRate: number | null = null;
    let platformStats: Record<string, { total: number; accurate: number }> = {};
    let categoryStats: Record<string, { total: number; accurate: number }> = {};
    let checkedRuns = 0;
    // When the facts were last checked (not when the last scan ran, which is
    // what `lastChecked` has always held) and one "facts right" point per
    // check, the same number as accuracyRate.
    let lastCheckAt: string | null = null;
    let history: { at: string; rate: number }[] = [];
    try {
      const brandData = (access.brand as Record<string, unknown>) || {};
      const lastCheck = brandData.accuracy_last_check as Record<string, unknown> | undefined;
      if (lastCheck) {
        accuracyRate = (lastCheck.accuracyRate as number) ?? null;
        platformStats = (lastCheck.platformStats as typeof platformStats) || {};
        categoryStats = (lastCheck.categoryStats as typeof categoryStats) || {};
        checkedRuns = (lastCheck.checkedRuns as number) || 0;
        lastCheckAt = typeof lastCheck.checkedAt === 'string' ? lastCheck.checkedAt : null;
      }
      history = accuracyTrend(brandData.accuracy_history);
    } catch {
      // fine
    }

    // No facts means nothing is checked: a rate saved by an earlier check
    // (before the facts were removed) must not read as "facts right".
    if (facts.length === 0) accuracyRate = null;

    // If no accuracy check has been run yet, compute a basic rate from issues
    if (accuracyRate === null && facts.length > 0) {
      if (issues.length === 0) {
        // No issues found - assume facts are accurate
        accuracyRate = 100;
      } else {
        // Count unique fact_keys with unfixed issues (not total issues, to avoid double-counting)
        const factsWithIssues = new Set(
          issues.filter((i: Record<string, unknown>) => !i.fixed).map((i: Record<string, unknown>) => i.fact_key)
        );
        const accurateFacts = facts.length - factsWithIssues.size;
        accuracyRate = Math.round((Math.max(0, accurateFacts) / facts.length) * 100);
      }
    }

    return Response.json({
      facts,
      issues,
      accuracyRate,
      platformStats,
      categoryStats,
      trend,
      lastChecked,
      runCount,
      checkedRuns,
      lastCheckAt,
      history: facts.length === 0 ? [] : history,
      aiPowered: true,
    });
  } catch (e) {
    console.error('[Accuracy]', (e as Error).message);
    return Response.json({ error: 'Failed to load accuracy data' }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;
  const { id } = await params;
  const access = await getBrandWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
  if (access.role === 'viewer') return Response.json({ error: 'Viewers cannot edit facts' }, { status: 403 });

  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  const { facts } = body;
  if (!Array.isArray(facts)) return Response.json({ error: 'Facts must be an array' }, { status: 400 });

  const client = await safeConnect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM brand_facts WHERE brand_id = $1', [id]);
    for (const fact of facts) {
      const key = fact.key || fact.fact_key;
      const value = fact.value || fact.fact_value;
      if (!key || !value) continue;
      // Validate types and lengths
      if (typeof key !== 'string' || typeof value !== 'string') continue;
      if (key.length > 500 || value.length > 5000) continue;
      const category = typeof fact.category === 'string' ? fact.category.slice(0, 100) : 'general';
      await client.query(
        `INSERT INTO brand_facts (brand_id, fact_key, fact_value, category, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (brand_id, fact_key) DO UPDATE SET fact_value = $3, category = $4, updated_at = NOW()`,
        [id, key, value, category]
      );
    }
    await client.query('COMMIT');
    return Response.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[Accuracy POST]', (e as Error).message);
    return Response.json({ error: 'Failed to save facts' }, { status: 500 });
  } finally {
    client.release();
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;

  // Both PUT actions re-prompt AI providers: 'check' is up to 15 calls
  // (3 runs x 5 platforms) and 'auto-discover' sends ~8k characters of
  // site content. The sibling reverify route was already limited; this
  // one was not, so one user clicking "Check Accuracy" repeatedly was an
  // unbounded, unattributed spend loop.
  const rl = await checkUserIpRateLimit('accuracy_check', user.id, getClientIp(request), {
    user: { max: 10, windowMs: 60 * 60 * 1000 },
    ip: { max: 30, windowMs: 60 * 60 * 1000 },
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);

  const { id } = await params;
  const access = await getBrandWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
  if (access.role === 'viewer') return Response.json({ error: 'Viewers cannot run accuracy checks' }, { status: 403 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return Response.json({ error: 'Invalid body' }, { status: 400 });

  // ── Auto-Discover Facts ──────────────────────────────────────
  if (body.action === 'auto-discover') {
    try {
      // Use brand info already fetched by getBrandWithAccess (name/website are in the JSONB data column)
      const brand = access.brand as { name: string; website?: string | null; userId?: string };

      // Get recent AI responses about this brand
      let aiResponses: string[] = [];
      try {
        const runsResult = await pool.query(
          `SELECT response_raw FROM prompt_runs
           WHERE brand_id = $1 AND success = TRUE AND response_raw IS NOT NULL AND response_raw != ''
           ORDER BY created_at DESC LIMIT 10`,
          [id]
        );
        aiResponses = runsResult.rows.map((r: { response_raw: string }) => r.response_raw);
      } catch {
        // table may not exist
      }

      // Fetch the brand owner's API keys so the checker can use them as fallback
      let userApiKeys: Record<string, string | null> = {};
      try {
        const ownerId = brand.userId || user.id;
        const keysResult = await pool.query('SELECT api_keys FROM users WHERE id = $1', [ownerId]);
        if (keysResult.rows[0]?.api_keys) {
          userApiKeys = decryptApiKeys(keysResult.rows[0].api_keys);
        }
      } catch {
        // non-critical
      }

      const result = await autoDiscoverFacts(brand.name, brand.website || '', aiResponses, userApiKeys);

      return Response.json({
        suggestedFacts: result.facts,
        ...(result.error ? { error: result.error } : {}),
      });
    } catch (e) {
      const msg = (e as Error).message || 'Unknown error';
      console.error('[AutoDiscover]', msg);
      return Response.json({ error: `Failed to auto-discover facts: ${msg.slice(0, 150)}` }, { status: 500 });
    }
  }

  // ── Check Accuracy ───────────────────────────────────────────
  try {
    // Get canonical facts
    const factsResult = await pool.query('SELECT * FROM brand_facts WHERE brand_id = $1 ORDER BY category, fact_key', [id]);
    const facts = (factsResult.rows as FactRow[]).map(f => ({
      key: f.fact_key,
      value: f.fact_value,
      category: f.category || 'general',
    }));

    if (facts.length === 0) {
      return Response.json({
        issues: [],
        accuracyRate: null,
        platformStats: {},
        categoryStats: {},
        checkedRuns: 0,
        message: 'No canonical facts defined. Add facts first to check accuracy.',
      });
    }

    // Get recent prompt runs with response text
    let runs: { id: string; platform: string; model: string; response_raw: string; created_at: string; prompt: string; citations: string[] }[] = [];
    try {
      const runsResult = await pool.query(
        `SELECT id, platform, model, response_raw, created_at, prompt, citations
         FROM prompt_runs
         WHERE brand_id = $1 AND success = TRUE AND mentioned = TRUE AND response_raw IS NOT NULL AND response_raw != ''
         ORDER BY created_at DESC LIMIT 30`,
        [id]
      );
      runs = runsResult.rows.map((r: Record<string, unknown>) => ({
        ...r,
        citations: Array.isArray(r.citations) ? r.citations as string[] : [],
      })) as typeof runs;
    } catch {
      // table may not have all columns
    }

    if (runs.length === 0) {
      // Clear stale unfixed issues from checks that judged answers about
      // other companies; there are no claims about this brand to keep.
      await pool.query('DELETE FROM accuracy_issues WHERE brand_id = $1 AND fixed = FALSE', [id]).catch(() => {});
      await pool.query(
        `UPDATE brands SET data = jsonb_set(COALESCE(data, '{}'::jsonb), '{accuracy_last_check}', $2::jsonb), updated_at = NOW() WHERE id = $1`,
        [id, JSON.stringify({ accuracyRate: null, platformStats: {}, categoryStats: {}, checkedRuns: 0, checkedAt: new Date().toISOString() })],
      ).catch(() => {});
      return Response.json({
        issues: [],
        accuracyRate: null,
        platformStats: {},
        categoryStats: {},
        checkedRuns: 0,
        message: NO_BRAND_MENTIONS_MESSAGE,
      });
    }

    // Run AI-powered fact-checking
    const brandName = String((access.brand as { name?: string })?.name || '');
    const result = await runFactCheck(facts, runs, brandName);

    // Persist accuracy rate and stats into brand data for GET to read, and
    // add this check to the "facts right" history the trend plots.
    try {
      const checkedAt = new Date().toISOString();
      const rate = result.message ? null : result.accuracyRate;
      const prior = (access.brand as Record<string, unknown>)?.accuracy_history;
      const history = rate == null || result.checkedRuns === 0 ? accuracyTrend(prior) : appendAccuracy(prior, { at: checkedAt, rate });
      await pool.query(
        `UPDATE brands SET data = jsonb_set(jsonb_set(
           COALESCE(data, '{}'::jsonb),
           '{accuracy_last_check}',
           $2::jsonb
         ), '{accuracy_history}', $3::jsonb), updated_at = NOW() WHERE id = $1`,
        [id, JSON.stringify({
          accuracyRate: rate,
          platformStats: result.platformStats,
          categoryStats: result.categoryStats,
          checkedRuns: result.checkedRuns,
          checkedAt,
        }), JSON.stringify(history)]
      );
    } catch (e) {
      console.error('[Accuracy] Failed to persist check results:', (e as Error).message);
    }

    // Persist issues to DB: remove old unfixed issues, keep fixed ones, insert new
    try {
      const client = await safeConnect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM accuracy_issues WHERE brand_id = $1 AND fixed = FALSE', [id]);
        for (const issue of result.issues) {
          await client.query(
            `INSERT INTO accuracy_issues (brand_id, platform, model, fact_key, expected, found,
              severity, category, explanation, run_id, source_url, query, date)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
            [id, issue.platform, issue.model, issue.fact_key, issue.expected, issue.found,
             issue.severity, issue.category, issue.explanation, issue.run_id,
             issue.source_url, issue.query, issue.date]
          );
        }
        await client.query('COMMIT');
      } catch (dbErr) {
        await client.query('ROLLBACK');
        console.error('[Accuracy] Failed to persist issues:', (dbErr as Error).message);
      } finally {
        client.release();
      }
    } catch {
      // table may not exist yet - continue without persisting
    }

    // Reload all issues (including fixed ones) with expected values via JOIN
    let allIssues: Record<string, unknown>[] = [];
    try {
      const issuesResult = await pool.query(
        `SELECT ai.id, ai.platform, ai.model, ai.fact_key, ai.expected, ai.found,
                ai.severity, ai.category, ai.explanation, ai.run_id, ai.source_url,
                ai.query, ai.date, ai.fixed, ai.fixed_at,
                bf.fact_value AS canonical_expected
         FROM accuracy_issues ai
         LEFT JOIN brand_facts bf
           ON bf.brand_id = ai.brand_id
           AND LOWER(REPLACE(REPLACE(bf.fact_key, ' ', '_'), '-', '_'))
             = LOWER(REPLACE(REPLACE(ai.fact_key, ' ', '_'), '-', '_'))
         WHERE ai.brand_id = $1
         ORDER BY ai.fixed ASC, ai.created_at DESC`,
        [id]
      );
      allIssues = issuesResult.rows.map((row: Record<string, unknown>) => ({
        ...row,
        expected: row.canonical_expected || row.expected || '',
        canonical_expected: undefined,
      }));
    } catch {
      // fallback to in-memory issues
      allIssues = result.issues.map(i => ({ ...i, fixed: false, fixed_at: null }));
    }

    return Response.json({
      issues: allIssues,
      accuracyRate: result.message ? null : result.accuracyRate,
      platformStats: result.platformStats,
      categoryStats: result.categoryStats,
      checkedRuns: result.checkedRuns,
      aiPowered: true,
      ...(result.error ? { message: result.error } : result.message ? { message: result.message } : {}),
    });
  } catch (e) {
    console.error('[Accuracy PUT]', (e as Error).message);
    return Response.json({ error: 'Failed to run accuracy check' }, { status: 500 });
  }
}
