import { pool, ensureColumns } from '@/lib/db';
import { teamBrandSql } from '@/lib/team-scope';
import { autoAuditBrand } from '@/lib/site-audit/auto';
import { verifyRequestAuth, requireVerifiedAuth } from '@/lib/auth';
import { clientBrandOf } from '@/lib/client-access/guard';
import { uid } from '@/lib/helpers';
import { getPlanLimits, getEffectivePlan } from '@/lib/constants';
import { countTrackedPromptsForOwner } from '@/lib/prompt-quota';
import { rateLimit, rateLimitResponse } from '@/lib/rate-limit';
import { logError, serverError } from '@/lib/api-error';
import { readJsonObject, invalidJsonBody } from '@/lib/read-json';
import { normalizeRunScores } from '@/lib/run-sov';

// Trim heavy fields from brand data for list responses
function trimBrandData(data: Record<string, unknown>) {
  const d = { ...data };

  // Keep only last 10 runs, aggressively strip heavy data
  if (Array.isArray(d.runs)) {
    const runs = (d.runs as Record<string, unknown>[]).slice(-10);
    for (let ri = 0; ri < runs.length; ri++) {
      const run = runs[ri];
      const isLatest = ri === runs.length - 1;
      // Remove mentions array from all runs (heavy)
      delete run.mentions;
      if (run.allResults) {
        if (!isLatest) {
          // Non-latest: remove allResults entirely, keep summary stats
          delete run.allResults;
        } else {
          // Latest run: keep allResults with snippet, strip only raw/full response text
          runs[ri] = { ...run, allResults: (run.allResults as Record<string, unknown>[]).map(r => {
            const { raw, response, context, ...rest } = r;
            return rest;
          })};
        }
      }
      // Scores are rebuilt on read with the shared rule (run-sov): named / answers that came back.
      normalizeRunScores(runs[ri]);
    }
    d.runs = runs;
  }

  // Keep only last 20 SOV history entries
  if (Array.isArray(d.sovHistory)) {
    d.sovHistory = (d.sovHistory as unknown[]).slice(-20);
  }

  // Strip raw from top-level mentions
  if (Array.isArray(d.mentions)) {
    for (const m of d.mentions as Record<string, unknown>[]) {
      if (m.raw) delete m.raw;
    }
  }
  return d;
}

// The list only needs the last 10 runs, and only the newest with its results
// (see trimBrandData). Doing that cut in Postgres keeps up to 30 runs of raw
// AI answers per brand off the wire and out of JSON.parse; this endpoint is
// hit on every dashboard load and polled every minute. trimBrandData still
// runs afterwards to strip the per-result raw text.
//
// `data || '{}'` behind OFFSET 0 detoasts each blob once. The earlier form
// referenced the TOASTed column in five places (jsonb_typeof, jsonb_set,
// jsonb_array_elements, jsonb_array_length), so Postgres decompressed every
// multi-MB blob several times and expanded all 30 runs: 3-6 s per call on
// the 1 vCPU database. Indexing the last 10 runs directly gives the same
// output in about 0.6 s.
function listBrandsSql(inner: string, cols: string): string {
  // Only the named columns go out: never s.d, the untrimmed blob.
  return `SELECT ${cols}, CASE WHEN s.n IS NULL THEN s.d ELSE (s.d - 'runs') || jsonb_build_object('runs', COALESCE((
      SELECT jsonb_agg(CASE WHEN jsonb_typeof(s.d->'runs'->i) <> 'object' THEN s.d->'runs'->i
        WHEN i = s.n - 1 THEN (s.d->'runs'->i) - 'mentions'
        ELSE (s.d->'runs'->i) - 'mentions' - 'allResults' END ORDER BY i)
      FROM generate_series(GREATEST(s.n - 10, 0), s.n - 1) i
    ), '[]'::jsonb)) END AS data
  FROM (SELECT a.*, CASE WHEN jsonb_typeof(a.d->'runs') = 'array' THEN jsonb_array_length(a.d->'runs') END AS n
        FROM (${inner} OFFSET 0) a OFFSET 0) s`;
}

// GET /api/brands - List all brands
export async function GET(request: Request) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;

  try {
    // Own brands, team-shared brands and the plan are independent; fetching
    // them in parallel instead of one after another cuts the wait every
    // dashboard page has before it can render anything.
    const [result, teamResult, planResult] = await Promise.all([
      pool.query(`${listBrandsSql(`SELECT id, user_id, data || '{}'::jsonb AS d, created_at, updated_at FROM brands WHERE user_id = $1`, 's.id, s.user_id, s.created_at, s.updated_at')} ORDER BY s.created_at, s.id`, [user.id]),
      // Team-shared brands
      pool.query(
        `${listBrandsSql(`SELECT b.id, b.user_id, b.data || '{}'::jsonb AS d, b.created_at, b.updated_at,
                tm.role AS team_role, u.name AS owner_name, u.email AS owner_email
         FROM brands b
         JOIN team_members tm ON b.user_id = tm.owner_id
         JOIN users u ON u.id = tm.owner_id
         WHERE tm.member_id = $1 AND ${teamBrandSql('tm', 'b.id')}`, 's.id, s.user_id, s.created_at, s.updated_at, s.team_role, s.owner_name, s.owner_email')} ORDER BY s.created_at`,
        [user.id]
      ),
      // Query plan from database (not JWT) so upgrades are reflected immediately
      ensureColumns().then(() => pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [user.id])),
    ]);
    const brands = result.rows.map((row: Record<string, unknown>) => {
      const data = trimBrandData({ ...((row.data as Record<string, unknown>) || {}) });
      // Older team-member saves persisted the viewer-only access flags.
      delete data.shared; delete data.teamRole; delete data.ownerName;
      return { id: row.id, userId: row.user_id, ...data, createdAt: row.created_at, updatedAt: row.updated_at };
    });

    const sharedBrands = teamResult.rows.map((row: Record<string, unknown>) => {
      const data = trimBrandData({ ...((row.data as Record<string, unknown>) || {}) });
      return {
        id: row.id, userId: row.user_id, ...data,
        createdAt: row.created_at, updatedAt: row.updated_at,
        shared: true, teamRole: row.team_role,
        ownerName: row.owner_name,
      };
    });

    const plan = getEffectivePlan(planResult.rows[0]?.plan, planResult.rows[0]?.trial_ends_at);
    const limits = getPlanLimits(plan);
    const brandLimit = limits.brands;
    const overLimit = brands.length > brandLimit;

    // Mark excess brands (oldest brands stay active, newest are locked)
    const brandsWithStatus = brands.map((b: Record<string, unknown>, i: number) => ({
      ...b,
      lockedByPlan: overLimit && i >= brandLimit,
    }));

    // A client login gets its one client, read-only, and nothing about the rest of the account.
    const clientBrand = clientBrandOf(user);
    if (clientBrand) {
      const own = brandsWithStatus.filter((b: Record<string, unknown>) => b.id === clientBrand).map((b: Record<string, unknown>) => ({ ...b, lockedByPlan: false, teamRole: 'viewer' }));
      return Response.json({ brands: own, sharedBrands: [], plan, brandLimit: own.length, overLimit: false });
    }

    return Response.json({ brands: brandsWithStatus, sharedBrands, plan, brandLimit, overLimit });
  } catch (e) {
    logError('brands.list_failed', e);
    return serverError({ message: 'Failed to load brands' });
  }
}

// POST /api/brands - Create brand
export async function POST(request: Request) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;

  const { allowed, retryAfter } = await rateLimit(`brand_create:${user.id}`, 60 * 60 * 1000, 20);
  if (!allowed) return rateLimitResponse(retryAfter);

  const body = await readJsonObject(request);
  if (!body) return invalidJsonBody();
  const { name, industry, website, city, country, goal, competitors, queries, nearbyAreas } = body;

  if (!name) return Response.json({ error: 'Brand name required' }, { status: 400 });
  if (typeof name !== 'string' || name.length > 100) return Response.json({ error: 'Brand name must be 100 characters or less' }, { status: 400 });
  if (industry && (typeof industry !== 'string' || industry.length > 100)) return Response.json({ error: 'Industry must be 100 characters or less' }, { status: 400 });
  if (website && (typeof website !== 'string' || website.length > 500)) return Response.json({ error: 'Website URL too long' }, { status: 400 });
  if (country && (typeof country !== 'string' || country.length > 100)) return Response.json({ error: 'Country must be 100 characters or less' }, { status: 400 });

  try {
    await ensureColumns();
    const planResult = await pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [user.id]);
    const plan = getEffectivePlan(planResult.rows[0]?.plan, planResult.rows[0]?.trial_ends_at);
    const limits = getPlanLimits(plan);

    const safeComps = Array.isArray(competitors) ? competitors.filter((c: unknown) => typeof c === 'string').map((c: string) => c.trim()).filter(Boolean).slice(0, limits.competitors) : [];
    const safeNearby = Array.isArray(nearbyAreas) ? nearbyAreas.filter((a: unknown) => typeof a === 'string').map((a: string) => a.trim()).filter(Boolean).slice(0, 100) : [];

    const defaultQueries = city
      ? [`What is the best ${industry || 'service'} company in ${city}?`, `Who are the top ${industry || 'service'} providers in ${city}?`, `Best ${industry || 'service'} recommendations in ${city}`]
      : [`What is the best ${industry || 'service'} company?`, `Who are the top ${industry || 'service'} providers?`, `Best ${industry || 'service'} recommendations`];

    const safeQueries = Array.isArray(queries) && queries.length > 0
      ? queries.filter((q: unknown) => typeof q === 'string').map((q: string) => q.trim()).filter(Boolean).slice(0, 300)
      : defaultQueries;

    // Account-wide tracked-prompt cap (v3 spec). The new brand's
    // initial queries are added to the existing total across all the
    // owner's brands; reject if the sum would exceed the plan cap.
    // Belt-and-braces server-side check - the setup form clamps too,
    // but never trust client input.
    if (limits.trackedPromptsPerAccount < 9999) {
      const existingPromptCount = await countTrackedPromptsForOwner(user.id);
      if (existingPromptCount + safeQueries.length > limits.trackedPromptsPerAccount) {
        const remaining = Math.max(0, limits.trackedPromptsPerAccount - existingPromptCount);
        return Response.json({
          error: `Your ${plan} plan allows up to ${limits.trackedPromptsPerAccount} tracked prompts across all brands. You have ${existingPromptCount} configured and ${remaining} slot${remaining === 1 ? '' : 's'} left. Upgrade to add more.`,
          planLimit: true,
          trackedPromptsUsed: existingPromptCount,
          trackedPromptsLimit: limits.trackedPromptsPerAccount,
        }, { status: 403 });
      }
    }

    // Auto-generate aliases from brand name & website
    const autoAliases = new Set<string>();
    const trimmedName = (name as string).trim();
    const lowerName = trimmedName.toLowerCase();
    const nameWords = trimmedName.split(/\s+/);
    const lowerWords = lowerName.split(/\s+/);
    autoAliases.add(lowerName);
    if (nameWords.length > 1) {
      autoAliases.add(nameWords.join(''));
      autoAliases.add(lowerWords.join(''));
      autoAliases.add(lowerWords.join('-'));
    }
    // Possessive
    const mainWord = nameWords.length >= 2 ? nameWords.slice(0, -1).join(' ') : trimmedName;
    if (!mainWord.endsWith("'s") && !mainWord.endsWith("s'")) {
      autoAliases.add(mainWord + "'s");
    }
    // Website domain variations
    if (website) {
      const domain = (website as string).replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
      if (domain) {
        autoAliases.add(domain);
        autoAliases.add(domain.split('.')[0]);
        autoAliases.add('www.' + domain);
      }
    }
    const safeAliases = [...autoAliases].filter(a => a.length >= 2);

    const id = uid();
    const data = {
      name, industry: industry || '', website: website || '', city: city || '', country: country || '',
      goal: goal || 70,
      competitors: safeComps,
      nearbyAreas: safeNearby,
      aliases: safeAliases,
      queries: safeQueries,
      runs: [], mentions: [], queryStats: {}, sovHistory: [],
      citations: {}, notes: {}, schedule: 24,
    };

    // Atomic insert with plan limit check to prevent race conditions
    const insertResult = await pool.query(
      `INSERT INTO brands (id, user_id, data)
       SELECT $1, $2, $3::jsonb
       WHERE (SELECT COUNT(*) FROM brands WHERE user_id = $2) < $4
       RETURNING id`,
      [id, user.id, JSON.stringify(data), limits.brands]
    );
    if (insertResult.rows.length === 0) {
      return Response.json({ error: `Your ${plan} plan allows up to ${limits.brands} brand(s). Upgrade to add more.`, planLimit: true }, { status: 403 });
    }
    const brand = { id, userId: user.id, ...data, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    // A new client with a website gets its first site audit by itself. This
    // never throws and never delays the answer: a failed audit cannot block
    // creating a client.
    if (data.website) await autoAuditBrand(user.id, id, 'auto_new');
    return Response.json({ brand });
  } catch (e) {
    logError('brands.create_failed', e);
    return serverError({ message: 'Failed to create brand' });
  }
}
