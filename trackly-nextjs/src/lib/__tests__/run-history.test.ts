import { describe, it, expect } from 'vitest';
import { compactRuns } from '../run-history';

const mk = (i: number) => ({ id: `r${i}`, sov: i, allResults: [{ query: 'q', raw: 'x'.repeat(100), response: 'y', context: 'c', snippet: 's', mentioned: true }] });

describe('compactRuns', () => {
  it('keeps the last 30 runs', () => {
    const out = compactRuns(Array.from({ length: 35 }, (_, i) => mk(i)));
    expect(out).toHaveLength(30);
    expect(out[0].id).toBe('r5');
  });
  it('strips raw/response from all but the newest 3 runs, keeps other fields', () => {
    const out = compactRuns(Array.from({ length: 5 }, (_, i) => mk(i)));
    expect(out[0].allResults[0]).toEqual({ query: 'q', context: 'c', snippet: 's', mentioned: true });
    expect(out[1].allResults[0]).not.toHaveProperty('raw');
    expect(out[2].allResults[0].raw).toHaveLength(100);
    expect(out[4].allResults[0].response).toBe('y');
    expect(out[0].sov).toBe(0);
  });
  it('tolerates runs without allResults', () => {
    const out = compactRuns([{ id: 'a' }, null, { id: 'b', allResults: null }, mk(1), mk(2), mk(3)] as never[]);
    expect(out).toHaveLength(6);
  });
});
