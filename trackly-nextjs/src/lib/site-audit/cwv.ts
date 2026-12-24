/**
 * Core Web Vitals from Google PageSpeed Insights. Optional.
 *
 * Runs only when PAGESPEED_API_KEY is set. Without the key the check shows
 * "Not measured": the audit never makes up a speed number. One request per
 * audit, for the home page on a phone. Real-visitor data (the Chrome UX
 * Report) is used when Google has it; otherwise the lab test, where INP
 * cannot be measured and stays "not measured".
 */
import type { CwvResult } from './checks';

export const pageSpeedEnabled = () => !!process.env.PAGESPEED_API_KEY;

export const CWV_NO_KEY = 'Not measured. Core Web Vitals need a Google PageSpeed key (PAGESPEED_API_KEY), which is not set.';

type Json = Record<string, unknown>;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const at = (o: unknown, ...path: string[]): unknown => path.reduce<unknown>((cur, k) => (cur && typeof cur === 'object' ? (cur as Json)[k] : undefined), o);

/** Read the three measures out of a PageSpeed answer. Pure. */
export function parsePageSpeed(body: unknown): CwvResult | null {
  const field = at(body, 'loadingExperience', 'metrics') as Json | undefined;
  const fLcp = num(at(field, 'LARGEST_CONTENTFUL_PAINT_MS', 'percentile'));
  const fInp = num(at(field, 'INTERACTION_TO_NEXT_PAINT', 'percentile'));
  const fClsRaw = num(at(field, 'CUMULATIVE_LAYOUT_SHIFT_SCORE', 'percentile'));
  if (fLcp != null || fInp != null || fClsRaw != null) {
    return { lcpMs: fLcp, inpMs: fInp, cls: fClsRaw == null ? null : fClsRaw / 100, source: 'field' };
  }
  const audits = at(body, 'lighthouseResult', 'audits') as Json | undefined;
  const lcp = num(at(audits, 'largest-contentful-paint', 'numericValue'));
  const cls = num(at(audits, 'cumulative-layout-shift', 'numericValue'));
  if (lcp == null && cls == null) return null;
  return { lcpMs: lcp, inpMs: null, cls, source: 'lab' };
}

/** Measure the home page. Returns null (with a plain note) when it cannot. */
export async function measureCwv(url: string, fetchImpl: typeof fetch = fetch): Promise<{ cwv: CwvResult | null; note?: string }> {
  const key = process.env.PAGESPEED_API_KEY;
  if (!key) return { cwv: null, note: CWV_NO_KEY };
  try {
    const api = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=mobile&category=performance&key=${encodeURIComponent(key)}`;
    const res = await fetchImpl(api, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) return { cwv: null, note: `Not measured: Google PageSpeed answered with an error (HTTP ${res.status}).` };
    const cwv = parsePageSpeed(await res.json());
    return cwv ? { cwv } : { cwv: null, note: 'Not measured: Google PageSpeed returned no speed data for this page.' };
  } catch {
    return { cwv: null, note: 'Not measured: Google PageSpeed did not answer.' };
  }
}
