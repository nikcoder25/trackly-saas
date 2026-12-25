/**
 * Which stored error explains an engine's failed answers. No imports, so
 * server code (engine-outage) can use it without pulling in app constants.
 */

const SKIP_RE = /^skipped\b|consecutive failures|circuit open/i;
const BREAKER_RE = /^circuit breaker open for api key/i;
const SAID_RE = /provider said:\s*([\s\S]+)$/i;

/** "Circuit breaker open for API key": we stopped calling after repeated key or billing rejections. */
export function isBreakerMessage(message: unknown): boolean {
  return BREAKER_RE.test(String(message ?? '').trim());
}

/**
 * Text our own scanner wrote (a stop, a skip, a time limit), not words the
 * provider sent. Shown as "Our note", never as "Provider said".
 */
const OWN_RE = /^skipped\b|consecutive failures|circuit (breaker )?open|timed out after \d+ ?ms|^platform timeout$|sleep budget exhausted|retries exhausted|^server error \d{3}$|^auth error \d{3}$|^no usable api key|^google ai is temporarily unavailable|^unknown error$/i;
export function isOwnNote(message: unknown): boolean {
  const m = String(message ?? '').trim();
  return !!m && OWN_RE.test(m) && !SAID_RE.test(m);
}

/** The breaker message, with the provider's last words when we have them. */
export function breakerMessage(providerSaid?: string | null): string {
  const said = String(providerSaid ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return 'Circuit breaker open for API key - too many auth failures' + (said ? `. Provider said: ${said}` : '');
}

/**
 * Pick the message that explains a failure. Answers after the first few
 * failures are skipped with "Skipped - X had 5 consecutive failures", which
 * says nothing about the cause, so the provider's own error wins. A breaker
 * message that carries the provider's words counts as the provider's error;
 * a bare one still beats "Skipped", because it says the key was rejected.
 */
export function pickFailureMessage(messages: unknown[]): string {
  const list = messages.map(m => String(m ?? '').trim()).filter(Boolean)
    .map(m => (BREAKER_RE.test(m) ? (m.match(SAID_RE)?.[1]?.trim() || m) : m));
  const real = list.filter(m => !SKIP_RE.test(m) && !BREAKER_RE.test(m));
  const breaker = list.filter(m => BREAKER_RE.test(m));
  const pool = real.length > 0 ? real : breaker.length > 0 ? breaker : list;
  if (pool.length === 0) return '';
  const counts = new Map<string, number>();
  for (const m of pool) counts.set(m, (counts.get(m) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}
