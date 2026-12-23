import { describe, it, expect } from 'vitest';
import { quoteFor, splitSentences, undoubleNames, clipQuote, cleanStoredQuote, endsClean, quoteStrength, pickFeatured, quoteWords } from '@/lib/quote';
import { draftToSelection } from '@/lib/report-builder';

const N = ['Platinum HVAC LLC', 'Platinum HVAC'];

describe('splitSentences', () => {
  it('keeps a rating like (5.0 stars) inside its sentence', () => {
    expect(splitSentences('Top picks include Platinum HVAC LLC (5.0 stars, 112 reviews) for repairs. Call ahead.'))
      .toEqual(['Top picks include Platinum HVAC LLC (5.0 stars, 112 reviews) for repairs.', 'Call ahead.']);
  });
  it('does not split on Dr., U.S. or approx.', () => {
    expect(splitSentences('Dr. Smith runs the U.S. office. It rates approx. 4.9/5 on Google. Done.'))
      .toEqual(['Dr. Smith runs the U.S. office.', 'It rates approx. 4.9/5 on Google.', 'Done.']);
  });
  it('ends a sentence after LLC when a new sentence starts', () => {
    expect(splitSentences('We like Platinum HVAC LLC. They answer fast.')).toEqual(['We like Platinum HVAC LLC.', 'They answer fast.']);
  });
  it('keeps dots inside brackets and domains', () => {
    expect(splitSentences('See platinumhvacllc.com (open 24/7. Fast.) for details. Next.'))
      .toEqual(['See platinumhvacllc.com (open 24/7. Fast.) for details.', 'Next.']);
  });
});

describe('undoubleNames', () => {
  it('removes a name said twice in a row', () => {
    expect(undoubleNames('Platinum HVAC LLC Platinum HVAC LLC (5.0 stars)', N)).toBe('Platinum HVAC LLC (5.0 stars)');
    expect(undoubleNames('Platinum HVAC LLC: Platinum HVAC LLC is local.', N)).toBe('Platinum HVAC LLC is local.');
  });
  it('collapses a repeated capitalised name with no names given', () => {
    expect(undoubleNames('Big Horn Heating Big Horn Heating (4.8 stars)')).toBe('Big Horn Heating (4.8 stars)');
  });
  it('leaves a single name alone', () => {
    expect(undoubleNames('Platinum HVAC LLC is local.', N)).toBe('Platinum HVAC LLC is local.');
  });
});

describe('quoteFor (real answer shapes)', () => {
  it('Google AI Overview card: bold name then the name again with a rating', () => {
    const a = 'Here are top HVAC options in Billings:\n\n* **Platinum HVAC LLC** Platinum HVAC LLC (5.0 stars) is praised for fast, honest service and fair prices.\n* **Big Horn Heating** (4.7 stars) offers 24/7 repair.';
    const q = quoteFor(a, N)!;
    expect(q).toBe('Platinum HVAC LLC (5.0 stars) is praised for fast, honest service and fair prices.');
    expect(q).not.toMatch(/\d\.$/);
    expect(q.match(/Platinum HVAC LLC/g)).toHaveLength(1);
  });
  it('a mid-sentence rating no longer cuts the quote', () => {
    const q = quoteFor('Highly rated local companies include Platinum HVAC LLC (5.0 stars) and Comfort Heating (4.9 stars). Both offer free quotes.', N);
    expect(q).toBe('Highly rated local companies include Platinum HVAC LLC (5.0 stars) and Comfort Heating (4.9 stars).');
  });
  it('list item with no full stop ends cleanly', () => {
    const q = quoteFor('Options:\n1. Platinum HVAC LLC - family owned, 24/7 emergency service\n2. Aire Serv', N)!;
    expect(q).toBe('Platinum HVAC LLC - family owned, 24/7 emergency service.');
    expect(endsClean(q)).toBe(true);
  });
  it('heading line with a colon takes the sentence after it', () => {
    expect(quoteFor('**Platinum HVAC LLC:**\nThey are known for same-day furnace repair.', N))
      .toBe('Platinum HVAC LLC: They are known for same-day furnace repair.');
  });
  it('keeps Dr., U.S. and approx. inside the quote', () => {
    expect(quoteFor('Founded by Dr. Smith, Platinum HVAC is a U.S. veteran owned firm rated approx. 4.9/5 by customers. Other firms exist.', N))
      .toBe('Founded by Dr. Smith, Platinum HVAC is a U.S. veteran owned firm rated approx. 4.9/5 by customers.');
  });
  it('a long sentence is cut at a word with an ellipsis, never a digit-dot', () => {
    const long = `Platinum HVAC LLC (5.0 stars) ${'offers reliable heating and cooling repairs '.repeat(20)}today.`;
    const q = quoteFor(long, N, 120)!;
    expect(q.length).toBeLessThanOrEqual(120);
    expect(q.endsWith('…')).toBe(true);
  });
  it('null when the client is not named', () => {
    expect(quoteFor('Aire Serv (4.6 stars) is popular.', N)).toBeNull();
  });
});

describe('stored quotes (read-time repair, nothing rewritten)', () => {
  it('repairs a quote saved with the old cut', () => {
    expect(cleanStoredQuote('Platinum HVAC LLC Platinum HVAC LLC (5.', N)).toBe('Platinum HVAC LLC…');
    expect(cleanStoredQuote('Top options in Billings include Platinum HVAC LLC (5.', N)).toBe('Top options in Billings include Platinum HVAC LLC…');
  });
  it('clipQuote never ends with a digit and a dot', () => {
    for (const s of ['Rated 4.', 'Platinum (5.', 'Call 406.']) expect(clipQuote(s)).not.toMatch(/\d\.$/);
  });
  it('report PDF selection shows the repaired quote when no answer was saved', () => {
    const sel = draftToSelection({ title: '', note: '', items: [
      { id: '1', kind: 'mention', position: 0, payload: { platform: 'Google AI Overview', query: 'best HVAC', quote: 'Platinum HVAC LLC Platinum HVAC LLC (5.' } },
      { id: '2', kind: 'mention', position: 1, payload: { platform: 'Gemini', query: 'q', answer: 'Full answer.' } },
    ] } as never);
    expect(sel.mentions[0].answer).toBe('Platinum HVAC LLC…');
    expect(sel.mentions[1].answer).toBe('Full answer.');
  });
});

// Real answer shapes: a markdown heading that names the client, then a
// paragraph. The heading alone ("Platinum HVAC Customer Experience.") used to
// win, because the picker took the first text that named the client.
describe('quoteFor prefers a full sentence over a heading', () => {
  it('markdown heading followed by a paragraph that names the client', () => {
    const a = '## Platinum HVAC Customer Experience\n\nCustomers say Platinum HVAC shows up on time and explains every repair before starting work. Most reviews mention fair pricing.';
    expect(quoteFor(a, N)).toBe('Customers say Platinum HVAC shows up on time and explains every repair before starting work.');
  });
  it('bold heading line followed by a paragraph that names the client', () => {
    const a = '**Platinum HVAC Customer Experience**\n\nReviewers describe Platinum HVAC as fast, honest and fairly priced for furnace repair in Billings.';
    expect(quoteFor(a, N)).toBe('Reviewers describe Platinum HVAC as fast, honest and fairly priced for furnace repair in Billings.');
  });
  it('a full sentence later in the answer beats an earlier heading and a short list label', () => {
    const a = '### Top picks\n\n1. **Platinum HVAC LLC**\n2. **Big Horn Heating**\n\n### Platinum HVAC LLC Reviews\n\nOverall, Platinum HVAC LLC is a strong choice for same-day furnace repair in Billings.';
    expect(quoteFor(a, N)).toBe('Overall, Platinum HVAC LLC is a strong choice for same-day furnace repair in Billings.');
  });
  it('heading whose paragraph never repeats the name: the heading takes the sentence under it', () => {
    const a = '## Platinum HVAC Customer Experience\n\nThey answer the phone at night and most jobs are finished the same day.';
    expect(quoteFor(a, N)).toBe('Platinum HVAC Customer Experience: They answer the phone at night and most jobs are finished the same day.');
  });
  it('heading only, nothing under it: the fragment comes back and is marked a fragment', () => {
    const q = quoteFor('## Platinum HVAC Customer Experience\n\n## Pricing', N)!;
    expect(q).toBe('Platinum HVAC Customer Experience.');
    expect(quoteStrength(q)).toBe('fragment');
  });
  it('a heading is not joined to a list of other firms', () => {
    const q = quoteFor('**Platinum HVAC LLC**\n- Big Horn Heating\n- Aire Serv', N)!;
    expect(q).toBe('Platinum HVAC LLC.');
  });
  it('an all Title Case line is never a full sentence, even with 8 words', () => {
    expect(quoteStrength('Platinum HVAC LLC Customer Experience And Service Quality Review')).toBe('short');
  });
  it('a label that ends in a colon is not a full sentence', () => {
    expect(quoteStrength('Here is what customers say about Platinum HVAC LLC in Billings:')).toBe('short');
  });
  it('counts words, not dashes', () => {
    expect(quoteWords('Platinum HVAC LLC - family owned')).toHaveLength(5);
  });
});

describe('pickFeatured', () => {
  const FULL = 'Customers say Platinum HVAC shows up on time and explains every repair.';
  const SHORT = 'Platinum HVAC LLC - local family business, 24/7 emergency service.';
  const FRAG = 'Platinum HVAC Customer Experience.';
  it('skips a fragment that ranks first and takes the full sentence', () => {
    expect(pickFeatured([FRAG, SHORT, FULL])).toBe(2);
  });
  it('falls back to the next best quote of at least 6 words', () => {
    expect(pickFeatured([FRAG, SHORT])).toBe(1);
  });
  it('never features a fragment under 6 words', () => {
    expect(pickFeatured([FRAG, 'Platinum HVAC.'])).toBe(-1);
    expect(pickFeatured([])).toBe(-1);
  });
});
