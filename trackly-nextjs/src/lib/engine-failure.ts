/**
 * Which stored error explains an engine's failed answers. No imports, so
 * server code (engine-outage) can use it without pulling in app constants.
 */

const SKIP_RE = /^skipped\b|consecutive failures|circuit open/i;

/**
 * Pick the message that explains a failure. Answers after the first few
 * failures are skipped with "Skipped - X had 5 consecutive failures", which
 * says nothing about the cause, so the provider's own error wins.
 */
export function pickFailureMessage(messages: unknown[]): string {
  const list = messages.map(m => String(m ?? '').trim()).filter(Boolean);
  const real = list.filter(m => !SKIP_RE.test(m));
  const pool = real.length > 0 ? real : list;
  if (pool.length === 0) return '';
  const counts = new Map<string, number>();
  for (const m of pool) counts.set(m, (counts.get(m) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}
