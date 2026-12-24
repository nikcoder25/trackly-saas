import { NextRequest } from 'next/server';
import { rateLimit, rateLimitResponse, getClientIp } from '@/lib/rate-limit';
import { verifyRequestAuthLive } from '@/lib/auth';
import { getPlanLimits, getEffectivePlan } from '@/lib/constants';
import { pool } from '@/lib/db';
import { safeFetch, SSRFError, ssrfErrorToCopy } from '@/lib/safe-fetch';
import { logError, serverError } from '@/lib/api-error';
import { normalizeAuditUrl } from '@/lib/geo-audit-utils';
import { insertPageAudit, pageCheckMonthlyKey } from '@/lib/page-audits';

import { scorePage } from '@/lib/page-check';

function isValidUrl(str: string): boolean {
  try {
    const u = new URL(str);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  try {
    // Determine auth status and apply rate limiting
    const ip = getClientIp(req);
    const user = await verifyRequestAuthLive(req);

    let rateLimitKey: string;
    let maxRequests: number;
    if (user) {
      rateLimitKey = `geo-audit:user:${user.id}`;
      maxRequests = 10;
    } else {
      rateLimitKey = `geo-audit:ip:${ip}`;
      maxRequests = 2;
    }

    const { allowed, retryAfter } = await rateLimit(rateLimitKey, 60 * 60 * 1000, maxRequests);
    if (!allowed) return rateLimitResponse(retryAfter);

    // Parse and validate input. A malformed body must fall through to the
    // 400 below, not throw into the catch-all and report a 500 - this is an
    // anonymous endpoint, so junk payloads from bots are routine traffic and
    // would otherwise pollute error monitoring with fake server errors.
    const body = await req.json().catch(() => ({}));
    const { url, website, brandId: rawBrandId } = body as { url?: unknown; website?: unknown; brandId?: unknown };

    // Honeypot: silently reject if filled
    if (website) return Response.json({ url: '', overallScore: 0, categories: [], recommendations: [], meta: { title: '', wordCount: 0, fetchTimeMs: 0 } });

    if (!url || typeof url !== 'string' || !url.trim()) {
      return Response.json({ error: 'URL is required.' }, { status: 400 });
    }

    // Bare domains ("livesov.com") are accepted: https:// is assumed.
    const trimmedUrl = normalizeAuditUrl(url);
    if (!isValidUrl(trimmedUrl)) {
      return Response.json({ error: 'Invalid URL. Must be a valid http or https URL.' }, { status: 400 });
    }

    // A dashboard check names the client it is for. The client must be one
    // of the caller's own, checked before anything is spent; the result is
    // then saved under that client (page_audits). The public tool sends no
    // brandId and nothing is saved, as before.
    let brandId: string | null = null;
    if (rawBrandId != null && rawBrandId !== '') {
      if (!user || typeof rawBrandId !== 'string') {
        return Response.json({ error: 'Client not found.' }, { status: 404 });
      }
      const own = await pool.query('SELECT id FROM brands WHERE id = $1 AND user_id = $2 LIMIT 1', [rawBrandId, user.id]);
      if (own.rows.length === 0) return Response.json({ error: 'Client not found.' }, { status: 404 });
      brandId = rawBrandId;
    }

    // Check monthly GEO audit limit based on plan. Consumed only AFTER input
    // validation so a malformed/empty URL (400) doesn't burn a monthly slot -
    // the hourly anti-spam limiter above already gates raw request volume.
    let userPlan = 'free';
    if (user) {
      const planResult = await pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [user.id]);
      userPlan = getEffectivePlan(planResult.rows[0]?.plan || 'free', planResult.rows[0]?.trial_ends_at);
    }
    const limits = getPlanLimits(userPlan);
    const monthlyKey = user ? pageCheckMonthlyKey(user.id) : `geo-audit-monthly:ip:${ip}`;
    const monthlyCheck = await rateLimit(monthlyKey, 30 * 24 * 60 * 60 * 1000, limits.geoAudits);
    if (!monthlyCheck.allowed) {
      return Response.json({
        error: `Monthly GEO audit limit reached (${limits.geoAudits} audits/month on ${userPlan} plan). Upgrade for more audits.`,
        planLimit: true
      }, { status: 429 });
    }

    // Fetch the page. safeFetch re-validates every redirect hop against the
    // private/loopback/link-local/metadata blocklist, so a 3xx bounce to an
    // internal address can't slip past.
    const fetchStart = Date.now();
    let html: string;
    try {
      const response = await safeFetch(trimmedUrl, {
        timeoutMs: 10_000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; LivesovBot/1.0; +https://livesov.com)',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept-Encoding': 'gzip, deflate, br',
          'Cache-Control': 'no-cache',
        },
      });

      if (!response.ok) {
        return Response.json(
          { error: `Failed to fetch URL: HTTP ${response.status}` },
          { status: 422 }
        );
      }

      html = await response.text();
    } catch (err: unknown) {
      if (err instanceof SSRFError) {
        return Response.json({ error: ssrfErrorToCopy(err.code) }, { status: 400 });
      }
      const message = err instanceof Error && err.name === 'AbortError'
        ? 'URL fetch timed out (10s limit)'
        : 'Failed to fetch URL. Ensure the URL is accessible.';
      return Response.json({ error: message }, { status: 422 });
    }
    const fetchTimeMs = Date.now() - fetchStart;

    // Score the page (shared with the site audit: lib/page-check).
    const payload = scorePage(html, trimmedUrl, fetchTimeMs);
    const overallScore = payload.overallScore;
    const meta = payload.meta;
    let id: string | undefined;
    if (user && brandId) {
      try {
        id = (await insertPageAudit({ userId: user.id, brandId, url: trimmedUrl, score: overallScore, title: meta.title || null, result: payload })).id;
      } catch (e) {
        // The check itself worked: return it even if saving failed.
        logError('geo_audit.save_failed', e);
      }
    }
    return Response.json(id ? { ...payload, id, brandId } : payload);
  } catch (error) {
    logError('geo_audit.failed', error);
    return serverError({ message: 'Something went wrong. Please try again later.' });
  }
}
