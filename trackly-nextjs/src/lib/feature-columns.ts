/** Columns for `count` cards so that rows come out full: the preferred
 *  number when it divides the count, else the neighbour that does, else the
 *  one that leaves the fullest last row (its cards then stretch to fill it).
 *  6 cards at 3 preferred is 3 x 2; 4 is one row of 4; 7 is 4 + 3. */
export function featureColumns(count: number, preferred: number): number {
  if (count <= preferred) return Math.max(count, 1);
  const options = [preferred, preferred + 1, preferred - 1].filter((c) => c >= 2 && c <= 4);
  const exact = options.find((c) => count % c === 0);
  if (exact) return exact;
  return options.slice(0, 2).reduce((best, c) => (count % c > count % best ? c : best), preferred);
}
