/**
 * GET /api/brands/:id/answers?run=<runId>
 *
 * One scan's answers for one brand, for the v3 Answers and Proof tabs.
 *
 * The pages used to download the whole brand (every stored scan with every
 * raw answer, several MB on a busy client) and then pick one scan out of it
 * in the browser. Here Postgres picks the scan out of the JSON and returns
 * only that scan's rows, the scan list (id and time only) and the previous
 * scan's counts, so the payload is the size of what the page shows.
 *
 * Access: the brand's owner or a team member, same as GET /api/brands/:id.
 * Every number is scoped to this one brand.
 */

import { pool } from '@/lib/db';
import { teamBrandSql } from '@/lib/team-scope';
import { requireVerifiedAuth } from '@/lib/auth';
import { clientBrandOf } from '@/lib/client-access/guard';
import { logError, serverError } from '@/lib/api-error';
import { scoreAnswers, type SovResult } from '@/lib/run-sov';

const RUN_ID_RE = /^[A-Za-z0-9_:.-]{1,120}$/;

/* The brand row (owned or shared through a team) with only what the tabs
   need: name, aliases, the scan list, the chosen scan and the one before. */
const SQL = `
WITH b AS (
  SELECT b.id, b.user_id, b.data->>'name' AS name, b.data->'aliases' AS aliases,
         CASE WHEN jsonb_typeof(b.data->'runs') = 'array' THEN b.data->'runs' ELSE '[]'::jsonb END AS runs,
         CASE WHEN b.user_id = $2 THEN 'owner' ELSE tm.role END AS role
    FROM brands b
    LEFT JOIN team_members tm ON tm.owner_id = b.user_id AND tm.member_id = $2 AND ${teamBrandSql('tm', 'b.id')}
   WHERE b.id = $1 AND (b.user_id = $2 OR tm.member_id IS NOT NULL)
   LIMIT 1
), idx AS (
  SELECT r, i FROM b, jsonb_array_elements(b.runs) WITH ORDINALITY AS t(r, i)
   WHERE jsonb_typeof(r) = 'object' AND jsonb_typeof(r->'allResults') = 'array'
), pick AS (
  SELECT r, i FROM idx WHERE $3::text IS NULL OR r->>'id' = $3 ORDER BY i DESC LIMIT 1
)
SELECT b.id, b.name, b.aliases, b.role,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', r->'id', 'time', COALESCE(r->'time', r->'date', r->'created_at')) ORDER BY i DESC), '[]'::jsonb)
          FROM idx) AS scans,
       (SELECT (r - 'mentions' - 'competitors' - 'citations' - 'sovHistory') FROM pick) AS run,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object('mentioned', x->'mentioned', 'error', x->'error',
           'errorMessage', x->'errorMessage', 'status', x->'status')), '[]'::jsonb)
          FROM idx p, jsonb_array_elements(p.r->'allResults') x
         WHERE p.i = (SELECT MAX(i) FROM idx WHERE i < (SELECT i FROM pick))) AS prev
  FROM b`;

interface StoredResult {
  query?: string; platform?: string; model?: string;
  mentioned?: boolean; recommended?: boolean; sentiment?: string;
  position?: number | null; listPosition?: number | null;
  response?: string; raw?: string; context?: string; snippet?: string;
  error?: unknown; errorMessage?: unknown; status?: unknown;
}

function text(r: StoredResult): string {
  const t = r.response || r.raw || r.context || r.snippet || '';
  return typeof t === 'string' ? t : '';
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;
  const { id } = await params;

  const runParam = new URL(request.url).searchParams.get('run');
  const runId = runParam && RUN_ID_RE.test(runParam) ? runParam : null;

  try {
    const res = await pool.query(SQL, [id, user.id, runId]);
    const row = res.rows[0] as {
      id: string; name: string | null; aliases: unknown; role: string;
      scans: Array<{ id: unknown; time: unknown }>; run: Record<string, unknown> | null; prev: SovResult[] | null;
    } | undefined;
    if (!row) return Response.json({ error: 'Brand not found' }, { status: 404 });

    const run = row.run;
    const results = (Array.isArray(run?.allResults) ? run!.allResults : []) as StoredResult[];
    const time = run ? String(run.time || run.date || run.created_at || '') : '';
    const answers = results.map((r, i) => ({
      i,
      query: String(r.query || ''),
      platform: String(r.platform || 'Unknown'),
      mentioned: !!r.mentioned,
      recommended: !!r.recommended,
      sentiment: typeof r.sentiment === 'string' ? r.sentiment : null,
      position: Number(r.listPosition ?? r.position) > 0 ? Number(r.listPosition ?? r.position) : null,
      error: r.error ? true : undefined,
      errorMessage: typeof r.errorMessage === 'string' && r.errorMessage.trim() ? r.errorMessage.slice(0, 500) : undefined,
      status: typeof r.status === 'string' ? r.status : undefined,
      text: text(r),
    }));

    const prevRows = Array.isArray(row.prev) && row.prev.length ? row.prev : null;
    return Response.json({
      brand: {
        id: row.id,
        name: row.name || '',
        aliases: Array.isArray(row.aliases) ? (row.aliases as unknown[]).filter((a): a is string => typeof a === 'string') : [],
        canEdit: row.role !== 'viewer' && !clientBrandOf(user),
      },
      scans: (row.scans || [])
        .filter(s => s && s.id != null)
        .map(s => ({ id: String(s.id), time: s.time ? String(s.time) : '' })),
      run: run ? { id: run.id != null ? String(run.id) : '', time, prompts: [...new Set(answers.map(a => a.query))].length } : null,
      answers,
      score: scoreAnswers(answers as SovResult[]),
      prevScore: prevRows ? scoreAnswers(prevRows) : null,
    });
  } catch (e) {
    logError('brands.answers_failed', e, { brand_id: id });
    return serverError({ message: 'Failed to load answers' });
  }
}
