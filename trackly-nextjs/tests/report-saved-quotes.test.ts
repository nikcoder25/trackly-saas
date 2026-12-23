import { describe, expect, it, vi } from 'vitest';

/**
 * Saved proof quotes feed the v3 Reports custom panel, the PDF and the
 * scheduled report. Quotes saved before the sentence fix were cut at "(5."
 * and repeated the client name; savedQuotes repairs them at read time (no
 * row is rewritten), and an old item that stored the whole answer shows the
 * sentence that names the client.
 */
const ITEMS = [
  { id: 'old_cut', payload: { platform: 'Google AI Overview', query: 'best hvac billings', quote: 'Platinum HVAC LLC Platinum HVAC LLC (5.' } },
  { id: 'old_cut2', payload: { platform: 'Google AI Mode', query: 'top rated hvac', quote: 'Top options in Billings include Platinum HVAC LLC (5.' } },
  { id: 'answer_only', payload: { platform: 'Gemini', query: 'hvac near me', answer: '## Picks\n* **Platinum HVAC LLC** Platinum HVAC LLC (5.0 stars) is praised by Dr. Lee for fast, honest repairs.\n* Aire Serv (4.6 stars).' } },
  { id: 'good', payload: { platform: 'ChatGPT', query: 'q', quote: 'Platinum HVAC LLC is a top pick.' } },
];
const writes: string[] = [];
vi.mock('../src/lib/db', () => ({
  pool: {
    query: async (sql: string) => {
      if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) writes.push(sql);
      if (/FROM report_items/.test(sql)) return { rows: ITEMS.map(i => ({ ...i, created_at: new Date('2026-12-22T10:14:44Z') })) };
      if (/FROM brands/.test(sql)) return { rows: [{ name: 'Platinum HVAC LLC', aliases: ['Platinum HVAC'] }] };
      return { rows: [] };
    },
  },
}));

describe('savedQuotes (Reports panel, PDF, scheduled report)', () => {
  it('repairs cut and doubled quotes at read time and writes nothing', async () => {
    const { savedQuotes } = await import('../src/lib/client-report-data');
    const q = await savedQuotes('brand_a');
    expect(q.map(x => x.quote)).toEqual([
      'Platinum HVAC LLC…',
      'Top options in Billings include Platinum HVAC LLC…',
      'Platinum HVAC LLC (5.0 stars) is praised by Dr. Lee for fast, honest repairs.',
      'Platinum HVAC LLC is a top pick.',
    ]);
    for (const x of q) expect(x.quote).not.toMatch(/\d\.$/);
    expect(writes.filter(w => /report_items/.test(w))).toEqual([]);
  });

  it('the PDF quotes page cuts long quotes at a word with an ellipsis', async () => {
    const { clipQuote } = await import('../src/lib/quote');
    const long = `Platinum HVAC LLC (5.0 stars) ${'is known for fast and honest work '.repeat(30)}overall.`;
    const out = clipQuote(long, 600);
    expect(out.length).toBeLessThanOrEqual(600);
    expect(out.endsWith('…')).toBe(true);
  });
});
