/**
 * AI Visibility Report (PDF).
 * The mark on every page is Livesov's, or the agency's own name and logo
 * when the owner set one (Add your logo).
 *
 * Pipeline: stored brand -> buildReportData (same summaries as the dashboard
 * and MCP tools) -> HTML (src/reports/aiVisibilityReport.html: the cover and
 * a list of blocks per section) -> headless Chrome, where the script in the
 * template packs the blocks into A4 or Letter pages by measured height, so
 * nothing overlaps the header or footer and no row is split -> PDF.
 * Real PDFs are checked in tests/report-pdf-real.test.ts.
 */
import { buildReportData, type ReportOptions } from './report/ai-visibility-data';
import { renderReportHtml } from './report/ai-visibility-render';
import { htmlToPdf } from './report/html-to-pdf';

export const BRANDING = { companyName: 'Livesov', tagline: 'AI VISIBILITY REPORT' };

/* eslint-disable @typescript-eslint/no-explicit-any */
export function renderReport(brand: Record<string, any>, opts: ReportOptions = {}): string {
  return renderReportHtml(buildReportData(brand, opts));
}

export async function generateReport(brand: Record<string, any>, opts: ReportOptions = {}): Promise<Buffer> {
  return htmlToPdf(renderReport(brand, opts));
}

/** `<Brand>_AI_Visibility_Report_<YYYY-MM-DD>.pdf` */
export function reportFilename(name: unknown, date = new Date()): string {
  const safeName = String(name || 'report').replace(/[^a-zA-Z0-9_\- ]/g, '').replace(/\s+/g, '_');
  return `${safeName}_AI_Visibility_Report_${date.toISOString().split('T')[0]}.pdf`;
}
