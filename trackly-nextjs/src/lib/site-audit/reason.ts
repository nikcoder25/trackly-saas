/* Pure, with no imports: the dashboard uses it in the browser too. */

/**
 * The reason beside a "Not measured" row: the summary without its leading
 * "Not measured". Never empty, also for audits stored before every row
 * carried a reason.
 */
export function notMeasuredReason(summary: string | null | undefined): string {
  const t = String(summary || '').replace(/^not measured\s*[:.]?\s*/i, '').trim();
  if (!t) return 'This check could not be run in this audit.';
  return t.charAt(0).toUpperCase() + t.slice(1);
}
