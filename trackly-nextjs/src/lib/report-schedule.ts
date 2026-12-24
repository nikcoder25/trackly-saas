/**
 * Scheduled-report runner - generates the standard AI Visibility PDF for every
 * brand whose auto-generate schedule matches the given cadence and saves it to
 * report history. Invoked from the existing /api/cron/reports cron (which fires
 * weekly on Monday and monthly on the 1st), so no new schedule/infra is needed.
 *
 * A schedule saved with "Send to" addresses (v3 Reports page) also emails each
 * of them a signed download link to the saved PDF. A schedule without any
 * (every row saved before that field existed) is only saved to history, as
 * before: nothing is emailed for it.
 */
import { reportSiteHealth } from './site-audit/store';
import { pool } from './db';
import { scoreRun } from './run-sov';
import { logger } from './logger';
import { getEffectivePlan } from './constants';
import { generateReport, reportFilename } from './pdf-report';
import { ensureReportSchema, recordReport, markScheduleRun, listHistory } from './report-builder';
import { enqueueEmail } from './email';
import { pdfFilename, reportTitle, shortDate, storedSections } from './client-report';
import { agencyBranding, comparisonFor, fixesDone, logoDataUri, progressFor, savedQuotes } from './client-report-data';
import { signHistoryLink } from './report-link';
import type { ReportOptions } from './report/ai-visibility-data';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** The email a "Send to" address gets: what it is, and the signed link. No score claims beyond the PDF. */
export function scheduledEmail(brandName: string, frequency: 'weekly' | 'monthly', link: string, agencyName: string, date = new Date()) {
  const name = brandName || 'Your client';
  const from = agencyName ? ` from ${agencyName}` : '';
  const subject = `${name} AI visibility report, ${shortDate(date, { year: true, timeZone: 'UTC' })}`;
  const html = `<p>The ${frequency} AI visibility report for <strong>${esc(name)}</strong>${esc(from)} is ready.</p><p><a href="${esc(link)}">Download the report (PDF)</a></p><p style="color:#6b7280;font-size:12px">The link works for 30 days.</p>`;
  const text = `The ${frequency} AI visibility report for ${name}${from} is ready.\nDownload (PDF, link works for 30 days): ${link}`;
  return { subject, html, text };
}

const PRO_PLANS = new Set(['pro', 'agency', 'enterprise', 'owner']);
// Guard against a manual re-trigger re-generating within the same period.
const MIN_GAP_MS: Record<'weekly' | 'monthly', number> = {
  weekly: 6 * 24 * 60 * 60 * 1000,
  monthly: 27 * 24 * 60 * 60 * 1000,
};

export async function runDueReportSchedules(frequency: 'weekly' | 'monthly'): Promise<{ generated: number; skipped: number; failed: number }> {
  await ensureReportSchema();
  let generated = 0, skipped = 0, failed = 0;

  let rows: Array<Record<string, unknown>> = [];
  try {
    const res = await pool.query(
      `SELECT s.brand_id, s.last_run_at, s.recipients, s.sections, b.user_id, b.data, u.plan, u.trial_ends_at
         FROM report_schedules s
         JOIN brands b ON b.id = s.brand_id
         JOIN users  u ON u.id = b.user_id
        WHERE s.frequency = $1`,
      [frequency]
    );
    rows = res.rows;
  } catch (e) {
    logger.error('cron.reports.schedule_query_failed', { error: (e as Error).message, frequency });
    return { generated, skipped, failed };
  }

  for (const row of rows) {
    try {
      // Plan gate - only Pro+ brands auto-generate (matches the manual download).
      const plan = getEffectivePlan(row.plan as string, row.trial_ends_at as string | undefined);
      if (!PRO_PLANS.has(plan)) { skipped++; continue; }

      // Skip if we already generated within this period (manual re-trigger guard).
      if (row.last_run_at) {
        const since = Date.now() - new Date(row.last_run_at as string).getTime();
        if (since < MIN_GAP_MS[frequency]) { skipped++; continue; }
      }

      const data = (row.data || {}) as { name?: string; website?: string; runs?: Array<{ sov?: number }> } & Record<string, unknown>;
      const runs = Array.isArray(data.runs) ? data.runs : [];
      if (!runs.length) { skipped++; continue; }

      // Full brand blob (city, goal, runs) so the scheduled PDF matches the manual download.
      const brand = { ...data, id: row.brand_id as string, runs };
      const brandId = row.brand_id as string;
      const recipients = Array.isArray(row.recipients) ? (row.recipients as string[]) : [];
      const v3 = Array.isArray(row.sections);
      // Saved from the v3 page: the same sections, quotes, fixes, comparison
      // and branding as its "Download report". Older rows: the default PDF.
      const opts: ReportOptions = {};
      let agencyName = '';
      if (v3) {
        // Progress is in unless it was turned off (also for rows saved before it existed).
        const sections = storedSections(row.sections);
        const [history, quotes, fixes, branding] = await Promise.all([
          listHistory(brandId), savedQuotes(brandId), fixesDone(brandId, frequency === 'weekly' ? 7 : 30), agencyBranding(row.user_id as string),
        ]);
        Object.assign(opts, {
          sections, quotes, fixesDone: fixes, rangeDays: frequency === 'weekly' ? 7 : 30,
          siteHealth: sections.includes('site') ? await reportSiteHealth(brandId) : null,
          comparison: comparisonFor(brand, history),
          agency: { name: branding.agencyName, logo: await logoDataUri(branding.logoUrl) },
        });
        agencyName = branding.agencyName;
        if (sections.includes('progress')) {
          try { opts.progress = await progressFor(brand); } catch (pe) {
            logger.error('cron.reports.progress_failed', { error: (pe as Error).message, brand_id: brandId });
          }
        }
      }
      const buffer = await generateReport(brand, opts);
      const filename = v3 ? pdfFilename(data.name, 'standard') : reportFilename(data.name);
      // Shared score rule (run-sov); null when no answer came back.
      const lastSov = scoreRun(runs[runs.length - 1] as Record<string, unknown>).sov;

      const title = v3 ? reportTitle('standard', String(data.name || '')) : `${data.name || 'Brand'} - AI Visibility Report`;
      const reportId = await recordReport(brandId, row.user_id as string, 'standard', title, filename, buffer, { sov: lastSov, auto: true });
      if (reportId && recipients.length) {
        const base = (process.env.APP_URL || 'https://livesov.com').replace(/\/+$/, '');
        const link = base + signHistoryLink(brandId, reportId);
        const mail = scheduledEmail(String(data.name || ''), frequency, link, agencyName);
        for (const to of recipients) {
          await enqueueEmail({ to, subject: mail.subject, html: mail.html, text: mail.text, templateKey: 'client_report', idempotencyKey: `client_report:${reportId}:${to}` });
        }
      }
      await markScheduleRun(brandId);
      generated++;
    } catch (e) {
      failed++;
      logger.error('cron.reports.schedule_generate_failed', { error: (e as Error).message, stack: (e as Error).stack, brand_id: row.brand_id });
    }
  }

  logger.info('cron.reports.schedules', { frequency, generated, skipped, failed });
  return { generated, skipped, failed };
}
