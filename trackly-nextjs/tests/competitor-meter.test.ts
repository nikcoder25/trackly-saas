import { describe, it, expect } from 'vitest';
import { competitorsUsed } from '@/lib/competitor-meter';

// The plan limit is per client (enforced in PUT /api/brands/[id]). The
// billing meter added every client's competitors together, so an Agency
// account with 3 clients x 10 competitors showed 30 / 20, over a limit it
// was well inside.
describe('competitors meter', () => {
  it('shows the busiest client, not the sum across clients', () => {
    const brands = [
      { competitors: Array(10).fill('x') },
      { competitors: Array(10).fill('x') },
      { competitors: Array(7).fill('x') },
    ];
    expect(competitorsUsed(brands)).toBe(10);
  });
  it('handles no brands and brands with no list', () => {
    expect(competitorsUsed(null)).toBe(0);
    expect(competitorsUsed([{}, { competitors: 'nope' }, { competitors: ['a'] }])).toBe(1);
  });
});
