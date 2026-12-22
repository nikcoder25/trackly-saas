/**
 * Signed download link for one saved report (report_history row), for the
 * scheduled email. Works without a login for 30 days, and only for that
 * brand's row: the brand id and the report id are both signed.
 */
import crypto from 'crypto';

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is required to sign report links');
  return `client-report:${s}`;
}

function sign(brandId: string, reportId: string, exp: number): string {
  return crypto.createHmac('sha256', secret()).update(`${brandId}.${reportId}.${exp}`).digest('base64url');
}

/** Path (no origin) of the signed download link. */
export function signHistoryLink(brandId: string, reportId: string, days = 30, now = Date.now()): string {
  const exp = Math.floor(now / 1000) + days * 86400;
  return `/api/brands/${encodeURIComponent(brandId)}/report/history/${encodeURIComponent(reportId)}?exp=${exp}&sig=${sign(brandId, reportId, exp)}`;
}

export function verifyHistoryLink(brandId: string, reportId: string, exp: string | null, sig: string | null, now = Date.now()): boolean {
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < now / 1000) return false;
  let want: string;
  try { want = sign(brandId, reportId, Number(exp)); } catch { return false; }
  return want.length === sig.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig));
}
