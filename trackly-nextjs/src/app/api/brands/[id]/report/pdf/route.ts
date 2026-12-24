import { reportSiteHealth } from '@/lib/site-audit/store';
import * as Sentry from '@sentry/nextjs';
import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { clientBrandOf } from '@/lib/client-access/guard';
import { getBrandWithAccess } from '@/lib/helpers';
import { getEffectivePlan } from '@/lib/constants';
import { generateReport, reportFilename } from '@/lib/pdf-report';
import { normalizeBrandRunScores, scoreRun } from '@/lib/run-sov';
import { ensureReportSchema, listHistory, recordReport } from '@/lib/report-builder';
import { parseSections, pdfFilename, reportTitle, type SectionKey } from '@/lib/client-report';
import {
  agencyBranding, comparisonFor, fixesDone, logoDataUri, parseRange, progressFor, promptRates, promptKey, savedQuotes, trackedPrompts,
} from '@/lib/client-report-data';
import { parsePaper, type Paper, type ReportOptions } from '@/lib/report/ai-visibility-data';
import { PdfError } from '@/lib/report/html-to-pdf';
import { pdfFailureMessage } from '@/lib/client-report';
import { checkUserIpRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Chrome cold start + render takes a few seconds.
export const maxDuration = 60;

/**
 * What a request asks the PDF to hold.
 *   GET  without `sections`: the default PDF, exactly as before (classic,
 *        Overview, MCP).
 *   GET  ?sections=score,engines,...: the v3 "Download report", with the
 *        toggles of "What goes in the report".
 *   POST { sections, prompts, quotes, days }: the v3 custom report, with the
 *        prompts and saved quotes picked in the side panel.
 *   paper=a4|letter on any of them picks the paper. Not given: Letter for a
 *        client in the US or Canada, A4 for everyone else.
 */
interface PdfAsk { kind: 'standard' | 'custom'; v3: boolean; sections: SectionKey[]; prompts: string[] | null; quoteIds: string[] | null; days: 7 | 30 | 90; paper: Paper | null }

async function readAsk(request: Request): Promise<PdfAsk | Response> {
  const url = new URL(request.url);
  if (request.method === 'POST') {
    const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!b || typeof b !== 'object' || Array.isArray(b)) return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
    const list = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max) : null);
    return { kind: 'custom', v3: true, sections: parseSections(b.sections ?? []), prompts: list(b.prompts, 200), quoteIds: list(b.quotes, 200), days: parseRange(b.days), paper: parsePaper(b.paper ?? url.searchParams.get('paper')) };
  }
  const raw = url.searchParams.get('sections');
  return { kind: 'standard', v3: raw != null, sections: parseSections(raw), prompts: null, quoteIds: null, days: parseRange(url.searchParams.get('days')), paper: parsePaper(url.searchParams.get('paper')) };
}

// Pro+ feature: download the AI Visibility PDF report for a brand.
// Ported from the Express handler at routes/brands.js:2254.
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(request, ctx);
}

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(request, ctx);
}

async function handle(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;

  // PDF generation buffers to memory; 20/hr is generous for legitimate
  // download-and-retry while bounding memory spend under abuse.
  const rl = await checkUserIpRateLimit('report_pdf', user.id, getClientIp(request), {
    user: { max: 20, windowMs: 60 * 60 * 1000 },
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfter);

  try {
    // Plan gate - Pro and above only. Use the effective plan so trial users
    // on a trial-into-Pro arrangement still get the feature during the trial.
    const planRow = await pool.query('SELECT plan, trial_ends_at FROM users WHERE id = $1', [user.id]);
    const rawPlan = planRow.rows[0]?.plan;
    const trialEndsAt = planRow.rows[0]?.trial_ends_at;
    const effective = getEffectivePlan(rawPlan, trialEndsAt);
    const allowed = new Set(['pro', 'agency', 'enterprise', 'owner']);
    if (!allowed.has(effective)) {
      return Response.json({
        error: 'PDF reports are available on Pro plan and above. Upgrade to access this feature.',
        planLimit: true,
      }, { status: 403 });
    }

    const { id } = await params;
    const access = await getBrandWithAccess(id, user.id);
    if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });
    const ask = await readAsk(request);
    if (ask instanceof Response) return ask;

    // Scores are rebuilt on read with the shared rule (run-sov).
    const brand = normalizeBrandRunScores(access.brand as Record<string, unknown>) as Record<string, unknown> & {
      id: string; name?: string;
    };

    // v3: the sections, saved quotes, fixes done, the comparison with the
    // last report and the agency branding. All read for this brand only.
    // The plan is built from the scan alone (lib/report/ai-visibility-data).
    const opts: ReportOptions = { sections: ask.sections, paper: ask.paper };
    const owner = String((brand as Record<string, unknown>).userId || user.id);
    // The agency's own logo and name (Add your logo) replace the Livesov mark on every PDF.
    const branding = await agencyBranding(owner);
    opts.agency = { name: branding.agencyName, logo: await logoDataUri(branding.logoUrl) };
    if (ask.v3) {
      await ensureReportSchema();
      const [history, quotes, fixes] = await Promise.all([
        listHistory(id), savedQuotes(id), fixesDone(id, ask.days),
      ]);
      opts.comparison = comparisonFor(access.brand as Record<string, unknown>, history);
      opts.quotes = ask.quoteIds ? quotes.filter(q => ask.quoteIds!.includes(q.id)) : quotes;
      opts.fixesDone = fixes;
      // The site health section: the latest finished site audit, when there is one.
      if (ask.sections.includes('site')) opts.siteHealth = await reportSiteHealth(id);
      opts.rangeDays = ask.days;
      // "Progress since the start": this client's scans only. A read that
      // fails leaves a calm "not enough data yet" page, never a failed PDF.
      if (ask.sections.includes('progress')) {
        try {
          opts.progress = await progressFor(brand);
        } catch (pe) {
          console.error('[PDF Report] Progress could not be read (the page shows "not enough data yet"):', (pe as Error)?.stack || pe);
          Sentry.captureException(pe, { tags: { route: 'brands.report.pdf', step: 'progress' } });
        }
      }
      if (ask.prompts) {
        const tracked = trackedPrompts(brand);
        const want = new Set(ask.prompts.map(promptKey));
        const picked = tracked.filter(p => want.has(promptKey(p)));
        opts.prompts = picked;
        opts.promptRates = await promptRates(id, picked, ask.days);
      }
    }

    // HTML template rendered to PDF by headless Chrome (see lib/pdf-report.ts).
    const buffer = await generateReport(brand, opts);

    const filename = ask.v3 ? pdfFilename(brand.name, ask.kind) : reportFilename(brand.name);

    // Record in history (best-effort) so it's re-downloadable from /dashboard/reports.
    // Must never block the download: a schema migration glitch or transient DB
    // error here used to surface as a confusing "Could not generate the report"
    // toast for the user even though the PDF rendered fine.
    // A client login downloads; it never adds a row to the agency's report history.
    if (!clientBrandOf(user)) try {
      const brandRec = brand as Record<string, unknown>;
      const runs = (Array.isArray(brandRec.runs) ? brandRec.runs : []) as Record<string, unknown>[];
      // Shared score rule (run-sov); null when no answer came back.
      const lastSov = runs.length ? scoreRun(runs[runs.length - 1]).sov : null;
      await ensureReportSchema();
      const title = ask.v3 ? reportTitle(ask.kind, String(brand.name || '')) : `${brand.name || 'Brand'} - AI Visibility Report`;
      await recordReport(id, user.id, ask.kind, title, filename, buffer, ask.v3 ? { sov: lastSov, sections: ask.sections } : { sov: lastSov });
    } catch (recErr) {
      console.error('[PDF Report] History record failed (non-fatal):', (recErr as Error).message);
      Sentry.captureException(recErr, { tags: { route: 'brands.report.pdf', step: 'history-record' } });
    }

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(buffer.length),
        'Cache-Control': 'no-store, private',
      },
    });
  } catch (e) {
    // The real error, with its stack, always goes to the server log: the
    // person only reads the plain-words line below.
    const reason = e instanceof PdfError ? e.reason : 'data';
    console.error(`[PDF Report] Failed (${reason}):`, (e as Error)?.stack || e);
    Sentry.captureException(e, { tags: { route: 'brands.report.pdf', reason } });
    return Response.json({ error: pdfFailureMessage(reason), reason }, { status: 500 });
  }
}
