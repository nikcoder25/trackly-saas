import { describe, it, expect } from 'vitest';
import { featureColumns } from '@/lib/feature-columns';

// The shared feature grid and link grid pick their columns from the card
// count so a row never ends in an empty cell (6 cards used to sit 4 + 2).
describe('featureColumns', () => {
  it('keeps the preferred columns when they divide the count', () => {
    expect(featureColumns(6, 3)).toBe(3);
    expect(featureColumns(9, 3)).toBe(3);
    expect(featureColumns(12, 3)).toBe(3);
    expect(featureColumns(4, 2)).toBe(2);
  });
  it('uses one row when there are no more cards than columns', () => {
    expect(featureColumns(1, 3)).toBe(1);
    expect(featureColumns(2, 3)).toBe(2);
    expect(featureColumns(3, 3)).toBe(3);
  });
  it('moves to a neighbour that divides the count', () => {
    expect(featureColumns(4, 3)).toBe(4);
    expect(featureColumns(8, 3)).toBe(4);
    expect(featureColumns(10, 3)).toBe(2);
    expect(featureColumns(3, 2)).toBe(3);
  });
  it('picks the fullest last row when nothing divides the count', () => {
    expect(featureColumns(5, 3)).toBe(3); // 3 + 2
    expect(featureColumns(7, 3)).toBe(4); // 4 + 3
    expect(featureColumns(11, 3)).toBe(4); // 4 + 4 + 3
  });
  it('never returns more than four columns or fewer than one', () => {
    for (let n = 0; n <= 40; n++) for (const p of [2, 3, 4]) {
      const c = featureColumns(n, p);
      expect(c).toBeGreaterThanOrEqual(1);
      expect(c).toBeLessThanOrEqual(4);
    }
  });
});
