/**
 * The AI engines a city check (Regional Audit) asks. One list for the run
 * (src/lib/geo-audits.ts), the credit reservation (/api/geo-audits) and the
 * copy and credit estimate on the page, so the number shown is always the
 * number the run uses. Client-safe: no server imports.
 *
 * Every city check asks all of these, whatever engines the client tracks in
 * its normal scans.
 */
export const GEO_AUDIT_PLATFORMS = [
  'ChatGPT',
  'Perplexity',
  'Gemini',
  'Claude',
  'Grok',
] as const;
export type GeoAuditPlatform = typeof GEO_AUDIT_PLATFORMS[number];
