/**
 * What a failed rank check says, and to whom.
 *
 * rt_keywords.last_error holds the raw provider error ("serper: HTTP 400
 * (Not enough credits)"). That is ours to read on the admin spend page.
 * Customers never see it: it names our data vendors and their billing
 * state, and there is nothing a customer can do about it. They get one
 * plain line instead, and the check retries on its own.
 */

/** The line a customer sees for any failed check. */
export const PUBLIC_CHECK_ERROR = 'Check delayed. We will retry it automatically.';

export function publicCheckError(raw: string | null | undefined): string | null {
  return raw ? PUBLIC_CHECK_ERROR : null;
}

/**
 * True when the error means a provider account ran out of money: the
 * checks will keep failing until someone tops it up, however often they
 * are retried.
 */
export function isOutOfCredits(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return /not enough credits|out of balance|insufficient (credits|funds|balance)|payment required|HTTP 402\b|quota exceeded|credits? (exhausted|expired)/i.test(raw);
}

/** The provider named at the start of a raw error, if any ("serper: HTTP 400" gives "serper"). */
export function errorProvider(raw: string | null | undefined): string | null {
  const m = /^\s*(litescrape|serper|dataforseo)\b/i.exec(raw || '');
  return m ? m[1].toLowerCase() : null;
}

export interface FailureReason { reason: string; keywords: number; provider: string | null; outOfCredits: boolean }

/** Raw error counts from the database, labelled for the admin page. */
export function failureReasons(rows: { reason: string | null; keywords: number }[]): FailureReason[] {
  return rows
    .filter((r) => r.reason)
    .map((r) => ({
      reason: String(r.reason),
      keywords: Number(r.keywords) || 0,
      provider: errorProvider(r.reason),
      outOfCredits: isOutOfCredits(r.reason),
    }));
}
