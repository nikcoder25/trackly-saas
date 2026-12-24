import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateReport, renderReport } from '@/lib/pdf-report';
import { buildReportData, paperFor, parsePaper, rivalLabeler, type Paper, type ReportData } from '@/lib/report/ai-visibility-data';
import { FOOTER_BAND_MM, HEADER_BAND_MM, NOT_ENOUGH, PAPER_MM, renderReportHtml, reportSections } from '@/lib/report/ai-visibility-render';
import { PdfError, launchBundled, resetPdfLauncher, type LaunchOptions } from '@/lib/report/html-to-pdf';
import { ALL_SECTIONS } from '@/lib/client-report';
import { shownPeriods } from '@/lib/progress-report';
import { mergeHosts, siteOf } from '@/lib/source-type';
import { RIVALS_CHANGED, rivalRulesKey, sameRivalRules } from '@/lib/rival-compare';
import { fixDoneAction } from '@/lib/report/fix-done';
import { moveLine } from '@/lib/report/ai-visibility-render';
import { plural, points, pts } from '@/lib/plural';
import { competitorSummary } from '@/lib/mcp/summarize';
import { buildRivalRows } from '@/lib/rival-standing';
import { MIN_ENGINE_ANSWERS } from '@/lib/progress-report';
import { cleanCitationCounts } from '@/lib/citation-hosts';
import { PT_PER_MM, readPdf, type PdfDoc, type PdfPage, type TextBox } from './helpers/report-pdf-read';
import {
  CASES, JOHN, LONG_NAME, LIVE_DONE_RECS, allFailed, doneFixes, eightMonths, eightMonthsLive, eightMonthsLoss, fullOptions, hundredScans, oneScan, progressOf, zeroNamed, type Brand,
} from './helpers/report-cases';

/**
 * Real PDFs, made by headless Chromium and read back with pdf.js. Every
 * check below is on the PDF itself (text boxes and where they sit on the
 * page), not on the HTML it was made from. Chromium is the one production
 * uses (@sparticuz/chromium), or CHROME_EXECUTABLE_PATH when set.
 *
 * No scan runs, no credit is spent, no email is sent and no database is
 * touched: the clients are plain objects (tests/helpers/report-cases.ts).
 */

const TOL = 1.5; // points
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const count = (hay: string, needle: string) => hay.split(needle).length - 1;
const GROUP_NAMES = { win: 'Winning', weak: 'Weak', miss: 'Missing', none: 'No answer' } as const;

async function make(b: Brand, paper: Paper) {
  const o = fullOptions(b, paper);
  const data = buildReportData(b, o);
  const buf = await generateReport(b, o);
  expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  return { data, pdf: await readPdf(buf) };
}

/** The checks every report must pass, whatever the client's data. */
function checkLayout(pdf: PdfDoc, d: ReportData, paper: Paper) {
  const mm = PAPER_MM[paper];
  const footTop = (p: PdfPage) => p.height - FOOTER_BAND_MM * PT_PER_MM;
  const headBottom = HEADER_BAND_MM * PT_PER_MM;
  const total = pdf.pages.length;
  const mark = d.agency.name || 'livesov';

  // Title, language and outline, for PDF viewers and screen readers.
  expect(pdf.title).toBe(`${d.brand} AI visibility report`);
  expect(pdf.lang).toBe('en');
  for (const t of ['Where AI names you', 'What buyers ask, and who AI names', 'Plan for next month']) expect(pdf.outline).toContain(t);

  for (const p of pdf.pages) {
    // The paper asked for, on every page.
    expect(Math.abs(p.width - mm.w * PT_PER_MM)).toBeLessThan(1);
    expect(Math.abs(p.height - mm.h * PT_PER_MM)).toBeLessThan(1);

    // Footer band: only the mark, the report name and the page number.
    const inFoot = p.boxes.filter(b => b.bottom > footTop(p) + TOL);
    const isFoot = (b: TextBox) => {
      const t = b.str.trim();
      return t === mark || t === `${p.n} / ${total}` || /AI visibility report, [A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(t);
    };
    for (const b of inFoot) expect(isFoot(b), `page ${p.n}: "${b.str}" is drawn in the footer band`).toBe(true);
    expect(inFoot.filter(b => b.str.trim() === `${p.n} / ${total}`), `page ${p.n}: page number`).toHaveLength(1);
    // No footer text reaches up into the content.
    for (const b of inFoot) expect(b.top, `page ${p.n}: footer text "${b.str}" starts above its band`).toBeGreaterThan(footTop(p) - TOL);

    if (p.n === 1) continue;
    // Header band of an inner page: only the mark and the client's name.
    const inHead = p.boxes.filter(b => b.top < headBottom - TOL);
    for (const b of inHead) {
      const t = b.str.trim();
      expect(t === mark || d.brand.startsWith(t), `page ${p.n}: "${b.str}" is drawn in the header band`).toBe(true);
      expect(b.bottom, `page ${p.n}: header text "${b.str}" runs into the content`).toBeLessThan(headBottom + TOL);
    }
    // No page but the last is more than about half empty. One exception: a
    // section whose first unit is never split (the engine chart with its
    // legend and cards, the share bar with its legend) starts the next page
    // when it did not fit, so the page before it can end early.
    const next = pdf.pages[p.n];
    const first = next?.boxes.filter(b => b.top > headBottom - TOL).sort((x, y) => x.top - y.top)[0];
    const beforeUnit = !!first && first.size >= 18;
    if (p.n < total) {
      const body = p.boxes.filter(b => !inFoot.includes(b) && !inHead.includes(b));
      const lowest = Math.max(...body.map(b => b.bottom));
      const room = footTop(p) - headBottom;
      expect((lowest - headBottom) / room, `page ${p.n} is more than half empty`).toBeGreaterThan(beforeUnit ? 0.2 : 0.45);
    }
  }

  // Copied text and screen readers get real words: every heading reads with its spaces.
  const strict = norm(pdf.strict);
  for (const t of pdf.outline.filter(x => !x.startsWith(d.brand.slice(0, 6)))) expect(strict, `"${t}" lost its spaces`).toContain(norm(t));
  for (const s of d.steps) expect(strict).toContain(norm(s.title));

  // Real data only, in plain words.
  const text = norm(pdf.text);
  expect(text).not.toMatch(/NaN|undefined|\[object Object\]|null%/);
  expect(text).not.toMatch(/[\u2014\u2013\u2026]/); // no dashes, no name cut with an ellipsis
  expect(text).not.toMatch(/Product schema|multiple runs|fix list|\(\+\d+ more\)/i);
  if (!d.agency.name) expect(count(text.toLowerCase(), 'livesov')).toBe(2 * total - 1 + 1); // the mark: cover top and footer, then header and footer
}

/** Every tracked question once, whole, under the engine names and its group title. */
function checkQuestions(pdf: PdfDoc, d: ReportData, tracked: string[]) {
  expect(d.questions.map(q => q.question).sort()).toEqual([...new Set(tracked)].sort());
  const pagesWithRows = new Set<number>();
  for (const q of d.questions) {
    const want = norm(q.question);
    // The plan quotes two questions inside “ ”: those are not table rows.
    const on = pdf.pages.filter(p => count(norm(p.text).replace(new RegExp(`“${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g'), ''), want) > 0);
    expect(on.map(p => p.n), `"${q.question}" must be on exactly one page, whole`).toHaveLength(1);
    const page = on[0];
    expect(count(norm(page.text).replace(new RegExp(`“${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g'), ''), want)).toBe(1);
    pagesWithRows.add(page.n);
    // Its group title is on the same page ("Missing" or "Missing, continued").
    expect(page.boxes.some(b => b.str.trim().startsWith(GROUP_NAMES[q.group])), `page ${page.n}: no "${GROUP_NAMES[q.group]}" title above "${q.question}"`).toBe(true);
  }
  let continued = 0;
  for (const n of pagesWithRows) {
    const page = pdf.pages[n - 1];
    const t = norm(page.text);
    // The column header is repeated on every page of the table.
    expect(t).toContain('Question');
    expect(t).toContain('Found');
    for (const c of ['ChatGPT', 'Gemini']) if (d.columns.includes(c)) expect(t, `page ${n}: engine names not repeated`).toContain(c);
    // A group title never sits alone at the foot of a page.
    const titles = page.boxes.filter(b => Object.values(GROUP_NAMES).some(g => b.str.trim() === g || b.str.trim() === `${g}, continued`) && Math.abs(b.size - 12) < 0.6);
    for (const g of titles) expect(page.boxes.some(b => b.top > g.bottom && b.bottom < page.height - FOOTER_BAND_MM * PT_PER_MM), `page ${n}: "${g.str}" sits alone at the foot`).toBe(true);
    continued += titles.filter(g => g.str.includes(', continued')).length;
  }
  return { pages: pagesWithRows.size, continued };
}

/** Every segment of the share bar has a readable value, and the legend shows each share. */
function checkShareBar(pdf: PdfDoc, d: ReportData) {
  const page = pdf.pages.find(p => norm(p.text).includes('of mentions,'))!;
  expect(page, 'the share bar page').toBeTruthy();
  // Bar values are the only "NN%" text set at 17px (12.75pt).
  const values = page.boxes.filter(b => /^\d+%$/.test(b.str.trim()) && Math.abs(b.size - 12.75) < 0.4).map(b => b.str.trim());
  expect(values.sort()).toEqual(d.competitors.map(c => `${c.share}%`).sort());
  const t = norm(page.text);
  for (const c of d.competitors) expect(t).toContain(`${c.share}% of mentions, ${c.mentions} mention${c.mentions === 1 ? '' : 's'}`);
  // Largest first, and the client is in the list.
  const m = d.competitors.filter(c => !c.other).map(c => c.mentions);
  expect(m).toEqual([...m].sort((a, b) => b - a));
  expect(d.competitors.filter(c => c.you)).toHaveLength(1);
}

describe('real PDFs: the layout holds for every kind of client, on A4 and on Letter', () => {
  let logs: ReturnType<typeof vi.spyOn>;
  beforeAll(() => { logs = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterAll(() => { logs.mockRestore(); });

  for (const paper of ['a4', 'letter'] as const) {
    it(`${paper}: 1 scan, 20 questions, 4 brands, 7 engines of which 2 gave no answers`, async () => {
      const b = oneScan();
      const { data: d, pdf } = await make(b, paper);
      checkLayout(pdf, d, paper);
      const q = checkQuestions(pdf, d, b.queries);
      // The table is taller than a page: it continues, with the group title repeated.
      expect(q.pages).toBeGreaterThan(1);
      expect(q.continued).toBeGreaterThan(0);
      expect(d.questions.filter(x => x.group === 'miss')).toHaveLength(10);
      checkShareBar(pdf, d);
      const text = norm(pdf.text);

      // Rivals: the saved business name, else a tidy host. Never a raw address.
      expect(text).toContain('Thompson Family Plumbing');
      expect(text).not.toContain('thompsonfamilyplumbing.com');
      expect(text).toContain('clemmerservicesinc.com');
      expect(text).not.toMatch(/https?:\/\/|www\./);

      // One scan: said once, no pill per brand or per engine.
      expect(count(text, 'First scan, no change to show yet.')).toBe(1);
      expect(text).not.toMatch(/\bnew\b|first scan first scan/);
      // The two numbers are explained where they meet.
      expect(d.sov).toBe(22);
      expect(d.competitors.find(c => c.you)!.share).toBe(36);
      expect(text).toContain('That is 36%, the share among the brands named. The 22% on the cover is a different number: the share of all answers that named');

      // Progress with little to show is a small note on a neighbouring page, with two real dates.
      expect(pdf.outline).toContain('Progress since the start');
      const prog = pdf.pages.find(p => norm(p.text).includes('Progress since the start'))!;
      expect(norm(prog.text)).toContain('Where AI names you');
      expect(text).toContain('Baseline is being set. The baseline is ready on Dec 30 and month 1 is ready on Jan 22, 2027.');

      // The failed answers stay, as a small note on the cover.
      const fail = pdf.pages[0].boxes.find(x => x.str.includes('answers failed'))!;
      expect(norm(pdf.pages[0].text)).toContain('55 answers failed and are not counted.');
      expect(fail.size).toBeLessThan(9);

      // Sites: one row per site, merged the way the Sources page merges them.
      expect(d.sources.map(s => [s.domain, s.citations])).toEqual([['google.com', 29], ['johnsplumbing760.com', 11], ['yelp.com', 8], ['angi.com', 7], ['bbb.org', 1]]);
      expect(text).toContain('with m.yelp.com');

      // The plan: distinct moves, true for one scan, for a service business.
      expect(new Set(d.steps.map(s => s.title)).size).toBe(d.steps.length);
      expect(d.steps.length).toBeLessThanOrEqual(5);
      for (const s of d.steps) { expect(s.todo.length).toBeGreaterThan(30); expect(`${s.title} ${s.why} ${s.todo}`).not.toMatch(/Livesov|Product|multiple|despite/); }
    }, 90_000);

    it(`${paper}: 100 scans, 60 questions, 12 rivals, long names`, async () => {
      const b = hundredScans();
      const { data: d, pdf } = await make(b, paper);
      checkLayout(pdf, d, paper);
      const q = checkQuestions(pdf, d, b.queries);
      expect(d.questions).toHaveLength(60);
      expect(q.pages).toBeGreaterThanOrEqual(3);
      checkShareBar(pdf, d);
      const text = norm(pdf.text);
      // Long names are wrapped, never cut.
      expect(text).toContain(LONG_NAME);
      expect(text).toContain('Montgomery-Worthington & Associates Residential and Commercial Plumbing Specialists of the Inland Empire');
      expect(d.competitors[d.competitors.length - 1]).toMatchObject({ other: true, name: '8 others' });
      // Progress: every bar has its value.
      const p = progressOf(b);
      expect(p.state).toBe('ready');
      expect(text).toContain(p.headline);
    }, 120_000);

    it(`${paper}: 0 named answers`, async () => {
      const b = zeroNamed();
      const { data: d, pdf } = await make(b, paper);
      expect([d.sov, d.named]).toEqual([0, 0]);
      checkLayout(pdf, d, paper);
      checkQuestions(pdf, d, b.queries);
      checkShareBar(pdf, d);
      expect(d.questions.every(x => x.group === 'miss')).toBe(true);
      expect(norm(pdf.text)).toContain('No engine names you yet');
    }, 90_000);

    it(`${paper}: all engines failed`, async () => {
      const b = allFailed();
      const { data: d, pdf } = await make(b, paper);
      expect(d.noAnswers).toBe(true);
      checkLayout(pdf, d, paper);
      // No answer came back, and still no tracked question is dropped.
      checkQuestions(pdf, d, b.queries);
      expect(d.questions.every(x => x.group === 'none')).toBe(true);
      const text = norm(pdf.text);
      expect(text).toContain('No engine answered in this scan');
      expect(text).toContain('No scans yet. The baseline starts with the first scan.');
      expect(d.steps).toEqual([]);
      expect(text).toContain('there is no score to plan from yet');
    }, 90_000);

    it(`${paper}: 8 months of history, a progress section with 9 bars`, async () => {
      const b = eightMonths();
      const { data: d, pdf } = await make(b, paper);
      checkLayout(pdf, d, paper);
      checkQuestions(pdf, d, b.queries);
      checkShareBar(pdf, d);
      const p = progressOf(b);
      const { shown } = shownPeriods(p.periods);
      expect(shown).toHaveLength(9);
      const page = pdf.pages.find(x => norm(x.text).includes(p.headline))!;
      // Each bar's value is the only bare number set at 17px on the page.
      const values = page.boxes.filter(x => /^\d+$/.test(x.str.trim()) && Math.abs(x.size - 12.75) < 0.4).map(x => Number(x.str));
      expect(values).toEqual(shown.map(x => x.sov));
      const t = norm(page.text);
      for (const x of shown) expect(t).toContain(x.label);
      expect(t).toContain('Month 8 so far');
      expect(t).toContain('Change vs baseline');
      // Scans exist before this one, so each brand shows its change, not a first-scan line.
      expect(norm(pdf.text)).not.toContain('First scan');
    }, 120_000);
  }

  it('paper: Letter for a client in the US or Canada, A4 elsewhere, or what the request asks for', async () => {
    expect(paperFor({ city: 'Hesperia, CA' })).toBe('letter');
    expect(paperFor({ country: 'United States' })).toBe('letter');
    expect(paperFor({ country: 'United Kingdom', city: 'Boise, ID' })).toBe('a4');
    expect(paperFor({ city: 'Leeds' })).toBe('a4');
    expect([parsePaper('Letter'), parsePaper('a4'), parsePaper('legal'), parsePaper(null)]).toEqual(['letter', 'a4', null, null]);
    expect(buildReportData(oneScan()).paper).toBe('letter');
    expect(buildReportData(eightMonths()).paper).toBe('a4');
    expect(buildReportData(oneScan(), { paper: 'a4' }).paper).toBe('a4');
  });

  it('the agency name and logo replace the Livesov mark on every page', async () => {
    const b = oneScan();
    const o = { ...fullOptions(b, 'a4'), agency: { name: 'Growth Atlas' } };
    const pdf = await readPdf(await generateReport(b, o));
    const d = buildReportData(b, o);
    checkLayout(pdf, d, 'a4');
    expect(norm(pdf.text).toLowerCase()).not.toContain('livesov');
    expect(count(norm(pdf.text), 'Growth Atlas')).toBe(2 * pdf.pages.length);
    const logo = renderReport(b, { ...o, agency: { name: 'Growth Atlas', logo: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' } });
    expect(logo).toContain('<img class="alogo"');
    expect(logo).not.toContain('class="lg"');
  }, 90_000);

  it('0 scans: a one-page report that says so', async () => {
    const b = oneScan({ runs: [] });
    const pdf = await readPdf(await generateReport(b, fullOptions(b, 'a4')));
    expect(pdf.pages).toHaveLength(1);
    expect(norm(pdf.text)).toContain('No scan yet.');
    expect(norm(pdf.pages[0].text)).toContain('1 / 1');
  }, 90_000);

  it('the 4 sections of the classic download, and names with markup characters as text', async () => {
    const b = oneScan({ name: `O'Neil & Sons <b>"Plumbing"</b>` });
    const pdf = await readPdf(await generateReport(b, { sections: ['score', 'engines', 'prompts', 'rivals'] }));
    expect(norm(pdf.text)).toContain(`O'Neil & Sons <b>"Plumbing"</b>`);
    expect(pdf.outline).not.toContain('Progress since the start');
  }, 90_000);
});

describe('real PDFs: the content of the 8-month client that showed the defects', () => {
  let logs: ReturnType<typeof vi.spyOn>;
  beforeAll(() => { logs = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterAll(() => { logs.mockRestore(); });
  const cache = new Map<Paper, Promise<{ data: ReportData; pdf: PdfDoc }>>();
  const live = (paper: Paper) => { if (!cache.has(paper)) cache.set(paper, make(eightMonthsLive(), paper)); return cache.get(paper)!; };

  for (const paper of ['a4', 'letter'] as const) {
    it(`${paper}: the layout rules still hold (100 questions, every section on)`, async () => {
      const { data: d, pdf } = await live(paper);
      checkLayout(pdf, d, paper);
      checkQuestions(pdf, d, eightMonthsLive().queries);
      checkShareBar(pdf, d);
    }, 120_000);

    it(`${paper}: (1) "Fixes done" prints what was done with its date, never a problem title`, async () => {
      const { data: d, pdf } = await live(paper);
      const text = norm(pdf.text);
      expect(pdf.outline).toContain('Fixes done');
      for (const r of LIVE_DONE_RECS) expect(text, `the stored title "${r.title}" is printed`).not.toContain(r.title);
      expect(text).not.toMatch(/Visibility declined|Low visibility on|dominates with|crawler budget/i);
      // Four have an action, the one with no client-safe words is left out.
      expect(d.fixesDone).toHaveLength(4);
      expect(text).toContain('4 fixes finished in the last 30 days.');
      const page = pdf.pages.find(p => norm(p.text).includes('4 fixes finished'))!;
      const t = norm(page.text);
      expect(t).toContain('Reviewed the answers that stopped naming Summit Ridge Plumbing and worked on winning them back.');
      expect(t).toContain('Worked on getting Summit Ridge Plumbing named in Grok answers.');
      expect(t).toContain('Checked the yelp.com listing and matched its name, address and phone.');
      // A rival is printed by its saved business name, never its address.
      expect(t).toContain('Worked on the answers where AI named Thompson Family Plumbing and left Summit Ridge Plumbing out.');
      for (const day of ['Dec 20, 2026', 'Dec 18, 2026', 'Dec 15, 2026', 'Dec 12, 2026']) expect(t).toContain(day);
      // An action line carries no score.
      for (const f of d.fixesDone) expect(f.action).not.toMatch(/\d+\s*%/);
    }, 120_000);

    it(`${paper}: (2) no share change when rivals were counted differently in the scan before, one calm line`, async () => {
      const { data: d, pdf } = await live(paper);
      expect(d.rivalsChanged).toBe(true);
      expect(d.competitors.every(c => c.change == null)).toBe(true);
      const page = pdf.pages.find(p => norm(p.text).includes('of mentions,'))!;
      const t = norm(page.text);
      expect(count(t, RIVALS_CHANGED)).toBe(1);
      expect(t).not.toMatch(/[+−-]\s?\d+ pts?\b|not in the last scan|no change$/);
      // Pills are the only text set at 9.5px in the legend: none is drawn.
      expect(page.boxes.filter(b => /^[+−]\d+ pts?$|^no change$|^not in the last scan$/.test(b.str.trim()))).toEqual([]);
    }, 120_000);

    it(`${paper}: (3) the engine list stays whole with its heading on one page`, async () => {
      const { data: d, pdf } = await live(paper);
      const moves = d.progress!.engineMoves;
      expect(moves.length).toBeGreaterThanOrEqual(5);
      const page = pdf.pages.find(p => p.boxes.some(b => b.str.trim() === 'Engines that moved 5 points or more'))!;
      expect(page, 'the heading').toBeTruthy();
      const t = norm(page.text);
      for (const m of moves) expect(t, `"${m.engine}" is not on the heading's page`).toContain(norm(m.text.replace('the client', d.brand)));
      // The heading is above every line of its list.
      const head = page.boxes.find(b => b.str.trim() === 'Engines that moved 5 points or more')!;
      for (const m of moves) expect(page.boxes.find(b => b.str.startsWith(`${m.engine} named`))!.top).toBeGreaterThan(head.bottom - 1);
    }, 120_000);

    it(`${paper}: (4) "1 point", never "1 points", and no move under 3 points is called climbing`, async () => {
      const { data: d, pdf } = await live(paper);
      const text = norm(pdf.text);
      expect(text).not.toMatch(/\b1 points\b|\b1 pts\b/);
      expect(text).toContain('+1 point'); // month 1 in the progress table
      // The last scan is within 2 points of the one before on every engine.
      const biggest = Math.max(...d.engines.map(e => Math.abs(e.change ?? 0)));
      expect(biggest).toBeGreaterThan(0);
      expect(biggest).toBeLessThan(3);
      expect(text).not.toMatch(/is climbing|woke up|slipped/);
      expect(d.engineNotes[1]).toEqual({ title: 'Steady since last scan', text: 'No engine moved 3 points or more since the previous scan.' });
      expect(text).toContain('Steady since last scan');
    }, 120_000);

    it(`${paper}: (5) an engine with under 10 baseline answers is not printed as a move, and the PDF says so`, async () => {
      const { data: d, pdf } = await live(paper);
      const p = d.progress!;
      const base = p.baseline!.engines.find(e => e.engine === 'ChatGPT')!;
      const now = p.latest!.engines.find(e => e.engine === 'ChatGPT')!;
      // The raw figures would read "down 60 points or more from 100%".
      expect(base).toMatchObject({ sov: 100, answered: 6 });
      expect(base.sov - now.sov).toBeGreaterThan(50);
      expect(p.engineMoves.map(m => m.engine)).not.toContain('ChatGPT');
      expect(p.engineMovesLeftOut).toEqual(['ChatGPT']);
      const text = norm(pdf.text);
      expect(text).not.toMatch(/ChatGPT named Summit Ridge Plumbing in \d+% of answers in month/);
      expect(text).toContain(`ChatGPT is not compared: fewer than ${MIN_ENGINE_ANSWERS} answers in the baseline week or the latest month, too few for a fair change.`);
      // Every move that is printed has 10 answers or more on both sides, failed answers out.
      for (const m of p.engineMoves) {
        expect(p.baseline!.engines.find(e => e.engine === m.engine)!.answered).toBeGreaterThanOrEqual(MIN_ENGINE_ANSWERS);
        expect(p.latest!.engines.find(e => e.engine === m.engine)!.answered).toBeGreaterThanOrEqual(MIN_ENGINE_ANSWERS);
      }
    }, 120_000);
  }

  it('a long list never leaves fewer than 3 lines alone at the top of a page', async () => {
    const b = eightMonthsLive();
    const fixes = Array.from({ length: 20 }, (_, i) => ({ action: `Checked the listing number ${i + 1} and matched its name, address and phone.`, at: '2026-12-10T10:00:00Z' }));
    const pdf = await readPdf(await generateReport(b, { ...fullOptions(b, 'a4'), fixesDone: fixes }));
    const on = pdf.pages.map(p => p.boxes.filter(x => x.str.startsWith('Checked the listing number')).length);
    expect(on.reduce((a, c) => a + c, 0)).toBe(20);
    for (const n of on) if (n > 0) expect(n, `lines per page: ${on.join(', ')}`).toBeGreaterThanOrEqual(3);
  }, 120_000);

  it('nothing left to print: the "Fixes done" section is hidden', async () => {
    const b = eightMonthsLive();
    const o = { ...fullOptions(b, 'a4'), fixesDone: doneFixes({ ...b, doneRecs: LIVE_DONE_RECS.filter(r => r.type === 'internal_note') }) };
    expect(o.fixesDone).toEqual([]);
    const pdf = await readPdf(await generateReport(b, o));
    expect(pdf.outline).not.toContain('Fixes done');
    expect(norm(pdf.text)).not.toContain('Fixes done');
    // A stored title handed in the old shape is never printed either.
    const old = await readPdf(await generateReport(b, { ...fullOptions(b, 'a4'), fixesDone: [{ title: 'Visibility declined 23% over the tracking period', at: '2026-12-20T10:00:00Z' }] as never }));
    expect(norm(old.text)).not.toMatch(/Visibility declined|Fixes done/);
  }, 120_000);

  it('same rivals in both scans: the change is shown, with "pt" for 1', async () => {
    const { data: d, pdf } = await make(eightMonths(), 'a4');
    expect(d.rivalsChanged).toBe(false);
    expect(d.competitors.every(c => typeof c.change === 'number')).toBe(true);
    expect(norm(pdf.text)).not.toContain(RIVALS_CHANGED);
  }, 120_000);
});

describe('real PDFs: the progress change says when it is not like for like', () => {
  it.each(['a4', 'letter'] as const)('%s: the line is under the progress headline when the baseline was thin, and absent when it was not', async (paper) => {
    const thin = eightMonths();
    const line = progressOf(thin).likeForLike;
    expect(line).toMatch(/baseline week had only \d scans?, so the change is not like for like\. Read it as a rough guide\.$/);
    const pdf = await readPdf(await generateReport(thin, fullOptions(thin, paper)));
    const text = norm(pdf.text);
    expect(text).toContain(norm(line));
    expect(text.indexOf(norm(line))).toBeGreaterThan(text.indexOf(norm(progressOf(thin).headline)));
    // A full baseline week on the same prompts and engines: no line.
    const full = eightMonths();
    const first = full.runs[0];
    const t0 = Date.parse(first.time);
    for (let i = 1; i <= 4; i++) full.runs.push({ ...first, id: `bw${i}`, time: new Date(t0 + i * 86400_000).toISOString(), date: new Date(t0 + i * 86400_000).toISOString() });
    full.runs.sort((x: { time: string }, y: { time: string }) => Date.parse(x.time) - Date.parse(y.time));
    expect(progressOf(full).baseline?.scans).toBeGreaterThan(3);
    expect(progressOf(full).likeForLike).toBe('');
    const pdf2 = await readPdf(await generateReport(full, fullOptions(full, paper)));
    expect(norm(pdf2.text)).not.toContain('not like for like');
  }, 180_000);
});

describe('real PDFs: the engine unit, calm loss lines and continued headers', () => {
  let logs: ReturnType<typeof vi.spyOn>;
  beforeAll(() => { logs = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterAll(() => { logs.mockRestore(); });
  const cache = new Map<string, Promise<{ data: ReportData; pdf: PdfDoc }>>();
  const get = (name: 'live' | 'loss', paper: Paper) => {
    const k = `${name}-${paper}`;
    if (!cache.has(k)) cache.set(k, make(name === 'live' ? eightMonthsLive() : eightMonthsLoss(), paper));
    return cache.get(k)!;
  };
  const LEGEND = ['Strong, 60% and up', 'Good, 40 to 59%', 'Weak, 20 to 39%', 'Very low, under 20%'];

  for (const paper of ['a4', 'letter'] as const) {
    for (const name of ['live', 'loss'] as const) {
      it(`${paper}, ${name}: (1) heading, chart, legend and insight cards share one page, in that order`, async () => {
        const { data: d, pdf } = await get(name, paper);
        if (name === 'loss') checkLayout(pdf, d, paper);
        expect(d.engineNotes).toHaveLength(3);
        const pages = pdf.pages.filter(p => p.boxes.some(b => b.str.trim() === 'Where AI names you'));
        expect(pages).toHaveLength(1);
        const page = pages[0];
        const top = (str: string, exact = false) => {
          const b = page.boxes.find(x => x.str.trim() === str || (!exact && x.str.trim().startsWith(str)));
          expect(b, `"${str}" is not on the page of the engine chart (page ${page.n})`).toBeTruthy();
          return b!.top;
        };
        const head = top('Where AI names you');
        const rows = d.engines.map(x => top(x.engine, true));
        const key = LEGEND.map(top);
        // A card title can wrap: its first words are enough to find it.
        const cards = d.engineNotes.map(n => top(n.title.split(' ').slice(0, 2).join(' ')));
        expect(Math.min(...rows)).toBeGreaterThan(head);
        expect(Math.min(...key)).toBeGreaterThan(Math.max(...rows));
        expect(Math.min(...cards)).toBeGreaterThan(Math.max(...key));
        // No other page holds a part of the unit.
        for (const p of pdf.pages) {
          if (p === page) continue;
          for (const l of LEGEND) expect(norm(p.text)).not.toContain(l);
          for (const n of d.engineNotes) expect(norm(p.text), `card "${n.title}" on page ${p.n}`).not.toContain(norm(n.text));
        }
      }, 120_000);
    }

    it(`${paper}: (2) gains first, then the loss, said calmly with both figures and the plan move`, async () => {
      const { data: d, pdf } = await get('loss', paper);
      const moves = d.progress!.engineMoves;
      const signs = moves.map(m => Math.sign(m.delta));
      expect(signs).toContain(1);
      expect(signs.filter(x => x < 0)).toHaveLength(1);
      expect(signs).toEqual([...signs].sort((a, b) => b - a));
      const loss = moves[moves.length - 1];
      expect(loss).toMatchObject({ engine: 'ChatGPT', from: 80 });
      expect(loss.delta).toBeLessThan(-50);
      // The plan really has a move for ChatGPT, and the line names that move.
      const n = d.steps.findIndex(x => x.engines?.includes('ChatGPT'));
      expect(n).toBeGreaterThanOrEqual(0);
      expect(d.steps[n].title).toBe('Close the ChatGPT gap');
      const line = `ChatGPT now names Summit Ridge Plumbing less often than at the start (${loss.to}% in month 8 so far, was 80% in the baseline week). Winning it back is move ${n + 1} of the plan at the end of this report.`;
      const text = norm(pdf.text);
      expect(text).toContain(line);
      expect(text).not.toMatch(/ChatGPT named Summit Ridge Plumbing in \d+% of answers in month 8 so far, down/);
      expect(text).not.toMatch(/down \d+ points from/);
      // The step is printed under that number on the plan page.
      const plan = pdf.pages.find(p => norm(p.text).includes('Close the ChatGPT gap'))!;
      const title = plan.boxes.find(b => b.str.includes('Close the ChatGPT gap'))!;
      const num = plan.boxes.find(b => b.str.trim() === String(n + 1) && Math.abs(b.top - title.top) < 12 && b.x < title.x);
      expect(num, `the number ${n + 1} beside the plan step`).toBeTruthy();
      // On the page, every gain line is above the loss line.
      const page = pdf.pages.find(p => p.boxes.some(b => b.str.trim() === 'Engines that moved 5 points or more'))!;
      const at = (start: string) => page.boxes.find(b => b.str.startsWith(start))!.top;
      const lossTop = at('ChatGPT now names');
      for (const m of moves.slice(0, -1)) expect(at(`${m.engine} named`)).toBeLessThan(lossTop);
    }, 120_000);

    it(`${paper}: (3) a continued group header drops the count badge, the first header keeps it`, async () => {
      for (const name of ['live', 'loss'] as const) {
        const { data: d, pdf } = await get(name, paper);
        const counts = { Winning: 0, Weak: 0, Missing: 0 } as Record<string, number>;
        d.questions.forEach(q => { if (q.group === 'win') counts.Winning++; else if (q.group === 'weak') counts.Weak++; else if (q.group === 'miss') counts.Missing++; });
        let continued = 0;
        for (const g of Object.keys(counts)) {
          let first = 0;
          for (const page of pdf.pages) {
            for (const h of page.boxes.filter(b => b.str.trim() === g || b.str.trim() === `${g}, continued`)) {
              // The badge sits on the header's line, right of the name.
              const badge = page.boxes.filter(b => /^\d+$/.test(b.str.trim()) && Math.abs((b.top + b.bottom) / 2 - (h.top + h.bottom) / 2) < 6 && b.x > h.x);
              if (h.str.includes('continued')) {
                continued++;
                expect(badge.map(b => b.str), `"${h.str}" on page ${page.n} repeats a count`).toEqual([]);
              } else {
                first++;
                expect(badge.map(b => b.str.trim())).toEqual([String(counts[g])]);
              }
            }
          }
          if (counts[g]) expect(first, `"${g}" header`).toBe(1);
        }
        expect(continued, 'the fixture has continued headers').toBeGreaterThan(1);
      }
      const { pdf } = await get('loss', paper);
      expect(norm(pdf.text)).toContain('Weak, continued Named, but by under 30% of the engines');
    }, 120_000);
  }

  it('a loss the plan has no move for: the facts only, no claim', () => {
    const d = buildReportData(eightMonthsLoss(), fullOptions(eightMonthsLoss(), 'a4'));
    const loss = d.progress!.engineMoves.find(m => m.delta < 0)!;
    const bare = `ChatGPT now names Summit Ridge Plumbing less often than at the start (${loss.to}% in month 8 so far, was 80% in the baseline week).`;
    expect(moveLine({ ...d, steps: d.steps.filter(s => !s.engines) }, loss)).toBe(bare);
    // A step about another engine is not this engine's step.
    expect(moveLine({ ...d, steps: [{ title: 'Close the Grok gap', why: '', todo: '', engines: ['Grok'] }] }, loss)).toBe(bare);
    // A gain is said as it was.
    const gain = d.progress!.engineMoves[0];
    expect(gain.delta).toBeGreaterThan(0);
    expect(moveLine(d, gain)).toBe(gain.text.replace('the client', d.brand));
  });
});

describe('content rules behind the PDF', () => {
  it('one plural helper', () => {
    expect([points(1), points(-1), points(0), points(2), pts(1), pts(46), plural(1, 'fix', 'fixes'), plural(3, 'fix', 'fixes')])
      .toEqual(['1 point', '1 point', '0 points', '2 points', '1 pt', '46 pts', '1 fix', '3 fixes']);
  });

  it('like for like: the stored rules when both scans have them, else the same counted rivals', () => {
    const a = { competitors: ['x.com'], competitorNames: {} };
    const named = { competitors: ['x.com'], competitorNames: { 'x.com': 'X Plumbing' } };
    expect(rivalRulesKey(a)).not.toBe(rivalRulesKey(named));
    expect(rivalRulesKey({ competitors: ['B', 'a '], competitorNames: {} })).toBe(rivalRulesKey({ competitors: ['a', 'b'] }));
    expect(sameRivalRules({ rivalRules: rivalRulesKey(a) }, { rivalRules: rivalRulesKey(a) })).toBe(true);
    // A name saved between the scans: not like for like, whatever was counted.
    expect(sameRivalRules({ rivalRules: rivalRulesKey(a), competitors: { 'x.com': 3 } }, { rivalRules: rivalRulesKey(named), competitors: { 'x.com': 3 } })).toBe(false);
    // Older scans keep no rules: only the same counted rivals is proof.
    expect(sameRivalRules({ competitors: { A: 2, B: 1 } }, { competitors: { b: 4, a: 1 } })).toBe(true);
    expect(sameRivalRules({ competitors: {} }, { competitors: { A: 9 } })).toBe(false);
    expect(sameRivalRules(null, { competitors: {} })).toBe(false);
  });

  it('the same guard on the summary the MCP tools read and on the classic overview', () => {
    const s = competitorSummary(eightMonthsLive());
    expect(s.likeForLike).toBe(false);
    expect((s as { changeNote?: string }).changeNote).toBe(RIVALS_CHANGED);
    expect(s.rows.every((r: { change: number | null }) => r.change == null)).toBe(true);
    const ok = competitorSummary(eightMonths());
    expect(ok.likeForLike).toBe(true);
    expect(ok.rows.every((r: { change: number | null }) => typeof r.change === 'number')).toBe(true);
    const rows = buildRivalRows({ brandName: 'Me', brandSov: 40, prevBrandSov: 50, competitors: ['A'], results: [{ competitorMentions: ['A'] }, { competitorMentions: [] }], prevResults: [{ competitorMentions: [] }], likeForLike: false });
    expect(rows.find(r => r.me)).toMatchObject({ d: -10 }); // the client's own score is not a rival number
    expect(rows.find(r => !r.me)).toMatchObject({ d: 0, noChange: true });
  });

  it('a finished fix: an action in plain words, or nothing', () => {
    const ctx = { brand: 'Acme', site: 'acme.com', rivalLabel: (r: string) => (r === 'x.com' ? 'X Plumbing' : r) };
    expect(fixDoneAction({ type: 'missing_citations' }, ctx)).toBe('Worked on getting AI to link to acme.com when it names Acme.');
    expect(fixDoneAction({ type: 'query_blind_spot', payload: { queries: ['best plumber', 'b', 'c'] } }, ctx)).toBe('Added a direct answer for “best plumber” and 2 more questions.');
    expect(fixDoneAction({ type: 'competitor_domination', payload: { competitor: 'x.com' } }, ctx)).toBe('Worked on the answers where AI named X Plumbing and left Acme out.');
    // The owner's own note wins when it is safe to print, and is dropped when it reads as a problem.
    expect(fixDoneAction({ type: 'low_visibility', payload: { resolution: 'Rewrote the services page' } }, ctx)).toBe('Rewrote the services page.');
    expect(fixDoneAction({ type: 'low_visibility', payload: { resolution: 'Visibility declined 23%' } }, ctx)).toBe('Worked on getting Acme named in more AI answers.');
    for (const r of [{ type: 'unknown_kind' }, { type: 'get_listed' }, { type: 'platform_gap', prompt: '' }, { type: 'query_blind_spot', payload: {} }, {}]) expect(fixDoneAction(r, ctx)).toBe('');
  });
});

describe('report rules behind the PDF', () => {
  it('rivals: the saved business name, else a tidy host name', () => {
    const label = rivalLabeler({ competitorNames: { 'thompsonfamilyplumbing.com': ' Thompson Family  Plumbing ', 'https://www.b.com/': 'B Co' } });
    expect(label('thompsonfamilyplumbing.com')).toBe('Thompson Family Plumbing');
    expect(label('https://www.thompsonfamilyplumbing.com/')).toBe('Thompson Family Plumbing');
    expect(label('b.com')).toBe('B Co');
    expect(label('https://www.clemmerservicesinc.com/contact?x=1')).toBe('clemmerservicesinc.com');
    expect(label('855gotclog.com')).toBe('855gotclog.com');
    expect(label('Bright Smile Dental')).toBe('Bright Smile Dental');
  });

  it('sites: the same merge as the Sources page, so counts agree', () => {
    for (const make of Object.values(CASES)) {
      const b = make();
      const d = buildReportData(b, fullOptions(b));
      const last = b.runs[b.runs.length - 1];
      const merged = mergeHosts(cleanCitationCounts(last.citations)).filter(m => m.cites > 0);
      expect(d.sources.map(s => [s.domain, s.citations])).toEqual(merged.slice(0, 10).map(m => [m.site, m.cites]));
      expect(new Set(d.sources.map(s => siteOf(s.domain))).size).toBe(d.sources.length);
      expect(d.citationsTotal).toBe(merged.reduce((s, m) => s + m.cites, 0));
    }
  });

  it('the plan: fewer than five moves when fewer are real, never a filler', () => {
    const d = buildReportData(eightMonths(), fullOptions(eightMonths()));
    expect(d.steps.length).toBeGreaterThan(0);
    expect(d.steps.length).toBeLessThan(5);
    expect(d.steps.map(s => s.title)).not.toContain('Keep the scans running');
    // A stored fix-list title is never printed as a move.
    const withRecs = buildReportData(oneScan(), { ...fullOptions(oneScan()), recommendations: [{ title: 'Never mentioned for "x" (+5 more)', description: 'despite multiple runs' }] });
    expect(JSON.stringify(withRecs.steps)).not.toMatch(/Never mentioned|multiple runs|fix list/);
  });

  it('nothing is written: the client object is the same after a report', () => {
    const b = oneScan();
    const before = JSON.stringify(b);
    renderReport(b, fullOptions(b));
    expect(JSON.stringify(b)).toBe(before);
  });
});

describe('the report never throws on bad stored data', () => {
  let logs: ReturnType<typeof vi.spyOn>;
  beforeAll(() => { logs = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterAll(() => { logs.mockRestore(); });
  const run = () => oneScan().runs[0];
  const body = (html: string) => html.slice(html.lastIndexOf('</style>'), html.indexOf('<script>'));

  const shapes: Array<[string, unknown]> = [
    ['runs is not a list', { name: JOHN, runs: 'x' }],
    ['a run of nulls', { name: JOHN, runs: [{ id: 'r', time: new Date().toISOString(), allResults: [null, 5, 'x', {}] }] }],
    ['a run without answers', { name: JOHN, runs: [{ id: 'r', time: new Date().toISOString() }] }],
    ['odd counts', { name: JOHN, runs: [{ ...run(), competitors: 'none', citations: null, platforms: 7 }] }],
    ['no name', { runs: [run()] }],
    ['null brand fields', { name: null, website: null, queries: null, competitors: null, competitorNames: 'x', runs: [run()] }],
  ];
  for (const [label, brand] of shapes) {
    it(label, () => {
      const b = brand as Record<string, unknown>;
      let html = '';
      expect(() => { html = renderReportHtml(buildReportData(b, { sections: ALL_SECTIONS, progress: null })); }).not.toThrow();
      expect(html).toContain('<div class="page cover"');
      expect(body(html)).not.toMatch(/NaN|\[object Object\]|\{\{/);
    });
  }

  it('a part that cannot be drawn becomes a calm line and the real error is logged', () => {
    logs.mockClear();
    const d = buildReportData(oneScan(), { sections: ALL_SECTIONS, progress: progressOf(eightMonths()) });
    // Break the progress section's data after it was built.
    (d.progress as unknown as { periods: unknown }).periods = null;
    const sec = reportSections(d).find(s => s.key === 'progress')!;
    expect(sec.html).toContain('Progress since the start');
    expect(sec.html).toContain(NOT_ENOUGH);
    expect(logs.mock.calls.some(c => String(c[0]).includes('"Progress since the start" page could not be drawn'))).toBe(true);
  });
});

describe('Chromium start on a server without its libraries', () => {
  const fake = { close: async () => {} } as never;
  const deps = (launch: (o: LaunchOptions) => Promise<never>) => {
    const unpackLibs = vi.fn(async () => '/tmp/al2023');
    return { d: { launch, executablePath: async () => '/tmp/chromium', args: ['--no-sandbox'], unpackLibs }, unpackLibs };
  };
  let logs: ReturnType<typeof vi.spyOn>;
  const forced = process.env.LIVESOV_PDF_BUNDLED_LIBS;
  beforeAll(() => { delete process.env.LIVESOV_PDF_BUNDLED_LIBS; logs = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterAll(() => { if (forced != null) process.env.LIVESOV_PDF_BUNDLED_LIBS = forced; logs.mockRestore(); resetPdfLauncher(); });

  it('the root cause: libnss3 missing. It retries with the bundled libraries and starts', async () => {
    resetPdfLauncher();
    const seen: LaunchOptions[] = [];
    const { d, unpackLibs } = deps(async o => {
      seen.push(o);
      if (!o.env) throw new Error('Failed to launch the browser process: Code: 127 stderr: /tmp/chromium: error while loading shared libraries: libnss3.so: cannot open shared object file');
      return fake;
    });
    await expect(launchBundled(d)).resolves.toBe(fake);
    expect(unpackLibs).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(2);
    expect(String(seen[1].env!.LD_LIBRARY_PATH)).toContain('/tmp/al2023/lib');
    expect(logs.mock.calls.some(c => String(c.join(' ')).includes('libnss3'))).toBe(true);

    // The next report goes straight to the bundled libraries.
    seen.length = 0;
    await launchBundled(d);
    expect(seen).toHaveLength(1);
    expect(seen[0].env).toBeTruthy();
  });

  it('system libraries present: one start, nothing unpacked', async () => {
    resetPdfLauncher();
    const { d, unpackLibs } = deps(async () => fake);
    await launchBundled(d);
    expect(unpackLibs).not.toHaveBeenCalled();
  });

  it('both fail: a PdfError that names both real errors', async () => {
    resetPdfLauncher();
    const { d } = deps(async o => { throw new Error(o.env ? 'bundled boom' : 'system boom'); });
    const err = await launchBundled(d).catch(e => e);
    expect(err).toBeInstanceOf(PdfError);
    expect(err.reason).toBe('launch');
    expect(err.message).toContain('system boom');
    expect(err.message).toContain('bundled boom');
  });
});
