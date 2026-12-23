import { describe, expect, it } from 'vitest';
import { buildReportData } from '@/lib/report/ai-visibility-data';
import { renderReportHtml, trendText } from '@/lib/report/ai-visibility-render';
import { heroComparison, shortDate, type SectionKey } from '@/lib/client-report';
import { nestadu } from '../scripts/report-fixtures/fixtures';

/**
 * The client PDF: the toggles really change it, titles have no em dash,
 * it carries the client name and the agency branding, dates read "Dec 22,
 * 2026", and the trend on the cover is the same comparison the page shows.
 */

const EM = /[\u2014\u2013]/;
const titles = (html: string) => [...html.matchAll(/<(h1|h2|h3|title)[^>]*>([\s\S]*?)<\/\1>/g)].map(m => m[2]);
const pageTitles = (html: string) => [...html.matchAll(/<h2>([\s\S]*?)<\/h2>/g)].map(m => m[1]);
// Pages are cut by measured height when the PDF is made (tests/report-pdf-real.test.ts
// reads real page numbers). Here: one <section> per part of the report.
const pageCount = (html: string) => (html.match(/<section data-sec="/g) || []).length;

function render(sections?: SectionKey[], extra: Record<string, unknown> = {}) {
  const b = nestadu();
  return renderReportHtml(buildReportData(b, { sections, ...extra }));
}

describe('client PDF sections', () => {
  it('without sections: the same pages as before sections existed', () => {
    const html = render();
    const t = pageTitles(html);
    expect(t[0]).toBe('Where AI names you');
    expect(t).toContain('What buyers ask, and who AI names');
    expect(t).toContain('Plan for next month');
    expect(t).not.toContain('What AI says about you');
    expect(t).not.toContain('Fixes done');
    expect(html).toContain('class="field"');
  });

  it('each toggle adds or removes its own page', () => {
    const quotes = [{ engine: 'ChatGPT', prompt: 'best adu builder', quote: 'Nestadu is a strong pick for ADUs.', at: '2026-12-20T10:00:00Z' }];
    const fixesDone = [{ action: 'Add FAQ schema', at: '2026-12-18T10:00:00Z' }];
    const all = render(['score', 'engines', 'prompts', 'quotes', 'rivals', 'fixes'], { quotes, fixesDone });
    const t = pageTitles(all);
    expect(t).toContain('What AI says about you');
    expect(t).toContain('Fixes done');
    expect(all).toContain('Nestadu is a strong pick for ADUs.');
    expect(all).toContain('Add FAQ schema');

    const none = render([], { quotes, fixesDone });
    expect(pageTitles(none)).toEqual(['Plan for next month']);
    expect(none).not.toContain('class="field"'); // score left out of the cover
    expect(pageCount(none)).toBe(1);

    const noEngines = render(['score', 'prompts', 'rivals']);
    expect(pageTitles(noEngines)).not.toContain('Where AI names you');
    expect(pageCount(noEngines)).toBe(pageCount(render()) - 1);
    const noRivals = render(['score', 'engines', 'prompts']);
    expect(noRivals).not.toContain('class="stack"');
  });

  it('the parts come in a fixed order whatever is left out', () => {
    const html = render(['engines', 'rivals']);
    expect([...html.matchAll(/<section data-sec="([a-z]+)"/g)].map(m => m[1])).toEqual(['engines', 'rivals', 'plan']);
    // The page number is written into every footer once the pages are cut.
    expect(html).toContain('<span class="pn"></span>');
  });

  it('a quotes or fixes toggle with nothing saved adds no empty page', () => {
    expect(pageCount(render(['score', 'quotes', 'fixes']))).toBe(pageCount(render(['score'])));
  });

  it('custom report: only the picked prompts, with the win rate of the range', () => {
    const b = nestadu();
    const d0 = buildReportData(b);
    const picked = d0.questions.slice(0, 2).map(q => q.question);
    const d = buildReportData(b, {
      sections: ['prompts'], prompts: picked, rangeDays: 7,
      promptRates: [{ prompt: picked[0], rate: 64, named: 9, answered: 14 }, { prompt: picked[1], rate: null, named: 0, answered: 0 }],
    });
    expect(d.questions.map(q => q.question).sort()).toEqual([...picked].sort());
    const html = renderReportHtml(d);
    expect(html).toContain('Win rate, 7 days');
    expect(html).toContain('64%<span>9 of 14</span>');
    expect(html).toContain('no answers');
  });
});

describe('client PDF copy', () => {
  it('no em dash in any title, and the client name on the cover and the tab title', () => {
    const html = render(['score', 'engines', 'prompts', 'quotes', 'rivals', 'fixes'], {
      quotes: [{ engine: 'Claude', prompt: 'p', quote: 'q', at: null }], fixesDone: [{ action: 'Fix', at: '2026-12-01T00:00:00Z' }],
    });
    for (const t of titles(html)) expect(t).not.toMatch(EM);
    expect(html).toContain('<title>Nestadu AI visibility report</title>');
    expect(html).toMatch(/<h1[^>]*>Nestadu<\/h1>/);
  });

  it('dates read like "Dec 22, 2026", never ISO or long form', () => {
    const d = buildReportData(nestadu());
    expect(d.scanDate).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
    const html = renderReportHtml(d);
    expect(html).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(html).not.toMatch(/\b\d{1,2} (January|February|March|April|May|June|July|August|September|October|November|December) \d{4}/);
  });

  it('uses the agency name, or the agency logo, in place of Livesov when set', () => {
    const plain = render();
    expect(plain).toContain('<span class="lg">livesov</span>');
    const named = render(undefined, { agency: { name: 'Growth Atlas' } });
    expect(named).toContain('<span class="lg">Growth Atlas</span>');
    expect(named).not.toContain('<span class="lg">livesov</span>');
    const logo = render(undefined, { agency: { name: 'Growth Atlas', logo: 'data:image/png;base64,AAAA' } });
    expect(logo).toContain('<img class="alogo" src="data:image/png;base64,AAAA" alt="Growth Atlas">');
    expect(logo).not.toContain('livesov</span>');
  });

  it('the cover trend is the page comparison, named with its date', () => {
    const b = nestadu();
    // The fixture's older scans keep counts only. Add one older scan whose
    // answers are stored: the last scan's answers with half the names off.
    const runs = b.runs as Array<Record<string, unknown>>;
    const last = runs[runs.length - 1];
    const t0 = new Date(String(last.time || last.date)).getTime() - 30 * 86_400_000;
    const older = structuredClone(last);
    older.id = 'older'; older.time = older.date = new Date(t0).toISOString();
    (older.allResults as Array<{ mentioned?: boolean }>).forEach((r, i) => { if (i % 2) r.mentioned = false; });
    runs.splice(runs.length - 1, 0, older);
    const at = new Date(t0 + 60_000).toISOString();
    const comparison = heroComparison(b.runs, at);
    expect(comparison.then).not.toBeNull();
    const d = buildReportData(b, { sections: ['score'], comparison });
    const text = trendText(d);
    expect(text).toMatch(/^(Up from|Down from|Same as on) /);
    expect(text).toContain(`${comparison.then!.sov}%`);
    expect(text).toContain(shortDate(comparison.then!.at, { year: true, timeZone: 'UTC' }));
    expect(renderReportHtml(d)).toContain(`<div class="trend">${text}</div>`);
    // The headline number is the same scoreAnswers value the page shows.
    expect(d.sov).toBe(comparison.now!.sov);
  });

  it('no comparison: no trend line, nothing invented', () => {
    const d = buildReportData(nestadu(), { sections: ['score'], comparison: { now: null, then: null } });
    expect(trendText(d)).toBe('');
    expect(renderReportHtml(d)).not.toContain('class="trend"');
  });
});
