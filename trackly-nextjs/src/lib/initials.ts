/**
 * The two letters on a client badge. One rule for every page: the first
 * letters of the first two words, or the first two letters of a single
 * word. "John's Plumbing & Rooter" is JP on every page.
 */
export function initials(name: string | undefined | null): string {
  const words = String(name || '').trim().split(/\s+/).map(w => w.replace(/^[^\p{L}\p{N}]+/u, '')).filter(Boolean);
  if (words.length === 0) return 'BR';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
