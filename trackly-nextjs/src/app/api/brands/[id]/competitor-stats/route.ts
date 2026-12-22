import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandLiteWithAccess } from '@/lib/helpers';
import { computeShareOfVoice } from '@/lib/run-sov';

/**
 * GET /api/brands/:id/competitor-stats
 * Returns competitor mention data aggregated from prompt_runs table
 * across all runs (last 30 days by default).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;

  const { id } = await params;
  const access = await getBrandLiteWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });

  const brand = access.brand;
  const competitors: string[] = Array.isArray(brand.competitors) ? (brand.competitors as string[]) : [];

  if (!competitors.length) {
    return Response.json({ competitors: [], platforms: {}, totalQueries: 0, brandMentions: 0 });
  }

  try {
    // Get all successful prompt_runs for this brand in last 30 days. Only the
    // columns the aggregation reads: prompt text and an ORDER BY the loop
    // never relies on made this the slowest query on the Competitors page.
    const result = await pool.query(
      `SELECT platform, mentioned, competitor_mentions, created_at
       FROM prompt_runs
       WHERE brand_id = $1 AND success = true AND created_at >= NOW() - INTERVAL '30 days'`,
      [id]
    );

    const rows = result.rows;
    // Shared score rule (run-sov): only answers that came back are counted.
    // Failed ones are reported separately so the page can say so.
    const failedRes = await pool.query(
      `SELECT COUNT(*)::int AS n FROM prompt_runs
       WHERE brand_id = $1 AND success = false AND created_at >= NOW() - INTERVAL '30 days'`,
      [id]
    ).catch(() => ({ rows: [{ n: 0 }] }));
    const failedQueries = Number(failedRes.rows[0]?.n) || 0;
    const totalQueries = rows.length;
    const brandMentions = rows.filter((r: { mentioned: boolean }) => r.mentioned).length;

    // Aggregate competitor mentions across all runs
    const competitorCounts: Record<string, number> = {};
    const platformCompCounts: Record<string, Record<string, number>> = {};
    const platformTotals: Record<string, number> = {};

    // Per-day buckets for real SOV trend sparklines (brand + each competitor)
    const dayBuckets = new Map<string, { total: number; brand: number; comp: Record<string, number> }>();

    for (const comp of competitors) {
      competitorCounts[comp] = 0;
    }

    // Build case-insensitive lookup: lowercase name -> original name
    const compLookup = new Map<string, string>();
    for (const comp of competitors) {
      compLookup.set(comp.toLowerCase(), comp);
    }

    for (const row of rows) {
      const plat = row.platform;
      platformTotals[plat] = (platformTotals[plat] || 0) + 1;

      // Day bucket for trend (UTC date of the run)
      const day = new Date(row.created_at).toISOString().slice(0, 10);
      let bucket = dayBuckets.get(day);
      if (!bucket) {
        bucket = { total: 0, brand: 0, comp: {} };
        for (const comp of competitors) bucket.comp[comp] = 0;
        dayBuckets.set(day, bucket);
      }
      bucket.total++;
      if (row.mentioned) bucket.brand++;

      if (!platformCompCounts[plat]) {
        platformCompCounts[plat] = {};
        for (const comp of competitors) {
          platformCompCounts[plat][comp] = 0;
        }
      }

      let mentions: string[];
      try {
        mentions = typeof row.competitor_mentions === 'string'
          ? JSON.parse(row.competitor_mentions)
          : Array.isArray(row.competitor_mentions) ? row.competitor_mentions : [];
      } catch {
        mentions = [];
      }

      for (const rawComp of mentions) {
        // Case-insensitive match: resolve stored name -> canonical competitor name
        const canonical = compLookup.get(rawComp.toLowerCase()) ?? (competitorCounts[rawComp] !== undefined ? rawComp : null);
        if (canonical) {
          competitorCounts[canonical]++;
          if (platformCompCounts[plat]?.[canonical] !== undefined) {
            platformCompCounts[plat][canonical]++;
          }
          if (bucket.comp[canonical] !== undefined) {
            bucket.comp[canonical]++;
          }
        }
      }
    }

    // Build chronological day list (oldest → newest), capped to the last 14 days
    // with data, then derive a real SOV-per-day trend for the brand and each
    // competitor: that day's share of all mentions, the same definition the
    // page uses for the headline Share of Voice (see computeShareOfVoice).
    const trendDays = [...dayBuckets.keys()].sort().slice(-14);
    const BRAND_KEY = '\u0000brand';
    const dayShares = trendDays.map(d => {
      const b = dayBuckets.get(d)!;
      return computeShareOfVoice({ [BRAND_KEY]: b.brand, ...b.comp });
    });
    const brandTrend = dayShares.map(s => s[BRAND_KEY] || 0);
    const compTrends: Record<string, number[]> = {};
    for (const comp of competitors) {
      compTrends[comp] = dayShares.map(s => s[comp] || 0);
    }

    // Build response
    const competitorStats = competitors.map(comp => ({
      name: comp,
      mentions: competitorCounts[comp] || 0,
      percentage: totalQueries > 0 ? Math.round(((competitorCounts[comp] || 0) / totalQueries) * 100) : 0,
      trend: compTrends[comp] || [],
    }));

    const platforms: Record<string, { total: number; competitors: Record<string, number> }> = {};
    for (const [plat, counts] of Object.entries(platformCompCounts)) {
      platforms[plat] = {
        total: platformTotals[plat] || 0,
        competitors: counts,
      };
    }

    return Response.json({
      competitors: competitorStats,
      platforms,
      totalQueries,
      failedQueries,
      brandMentions,
      brandPercentage: totalQueries > 0 ? Math.round((brandMentions / totalQueries) * 100) : 0,
      brandTrend,
      hasData: totalQueries > 0,
    });
  } catch (err) {
    console.error('[competitor-stats]', (err as Error).message);
    return Response.json({ error: 'Failed to fetch competitor stats' }, { status: 500 });
  }
}
