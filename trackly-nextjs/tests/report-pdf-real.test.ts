import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateReport, renderReport } from '@/lib/pdf-report';
import { buildReportData } from '@/lib/report/ai-visibility-data';
import { NOT_ENOUGH, renderReportHtml } from '@/lib/report/ai-visibility-render';
import { PdfError, launchBundled, resetPdfLauncher, type LaunchOptions } from '@/lib/report/html-to-pdf';
import { ALL_SECTIONS } from '@/lib/client-report';
import { buildProgress, scansFromRuns } from '@/lib/progress-report';
import seed from './e2e-v3/seed-reports.cjs';

/**
 * Real PDFs, made by headless Chromium, for the thin and odd clients that
 * must never fail: 1 scan, 0 scans, 100 scans, every engine failed, long
 * names, and names with ' and &. Chromium is the one production uses
 * (@sparticuz/chromium), or CHROME_EXECUTABLE_PATH when set.
 */

type Brand = Record<string, unknown> & { name: string; runs: unknown[] };
const NOW = Date.now();
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();

const JOHN = "John's Plumbing & Rooter";
function thin(extra: Partial<Brand> = {}): Brand {
  return {
    id: 'b_thin', name: JOHN, website: 'https://johnsplumbing760.com/', city: 'Hesperia, CA', industry: 'plumber',
    aliases: [JOHN], queries: seed.THIN_QUERIES, competitors: ['elementplumbingca.com', '855gotclog.com'],
    runs: [seed.thinRun(iso(0.1))], ...extra,
  };
}
function manyScans(n: number): Brand {
  const runs = Array.from({ length: n }, (_, i) =>
    seed.countRun(`r${i}`, iso((n - 1 - i) * 3 + 0.2), 20 + Math.round((i / n) * 30), 35, seed.PROGRESS_QUERIES, 'Summit Ridge Dental'));
  return { id: 'b_many', name: 'Summit Ridge Dental', website: 'summitridgedental.com', queries: seed.PROGRESS_QUERIES, competitors: ['Bright Smile Dental'], runs };
}
function allFailed(): Brand {
  const run = seed.thinRun(iso(0.1));
  for (const r of run.allResults) { r.error = true; r.mentioned = false; r.response = ''; r.errorMessage = 'HTTP 401'; }
  return thin({ runs: [{ ...run, sov: 0, totalM: 0, errorCount: run.allResults.length }] });
}
const LONG = 'Bartholomew & Featherstonehaugh\'s Twenty-Four Hour Emergency Plumbing, Heating, Cooling & Drain Cleaning of Greater San Bernardino County ' + 'Supercalifragilisticexpialidocious'.repeat(3);

const progressOf = (b: Brand) => buildProgress(scansFromRuns(b.runs), { now: NOW });
const opts = (b: Brand) => ({ sections: ALL_SECTIONS, progress: progressOf(b), comparison: undefined, rangeDays: 30 as const });

const isPdf = (buf: Buffer) => buf.subarray(0, 5).toString('latin1') === '%PDF-';
const pdfPages = (buf: Buffer) => (buf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) || []).length;
const htmlPages = (html: string) => (html.match(/<div class="page/g) || []).length;
// The pages only: the template's head holds base64 fonts.
const pagesOf = (html: string) => html.slice(html.lastIndexOf('</style>'));
const h2 = (html: string) => [...html.matchAll(/<h2>([\s\S]*?)<\/h2>/g)].map(m => m[1]);

async function make(b: Brand) {
  const o = opts(b);
  const html = renderReport(b, o);
  const pdf = await generateReport(b, o);
  expect(isPdf(pdf)).toBe(true);
  expect(pdf.length).toBeGreaterThan(8_000);
  expect(pdfPages(pdf)).toBe(htmlPages(html));
  expect(pagesOf(html)).not.toMatch(/NaN|undefined|\[object Object\]/);
  expect(pagesOf(html)).not.toMatch(/[\u2014\u2013]/);
  return { html, pdf };
}

describe('a real PDF for thin and odd clients', () => {
  let logs: ReturnType<typeof vi.spyOn>;
  beforeAll(() => { logs = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterAll(() => { logs.mockRestore(); });

  it('1 scan, a name with \' and &, failed engine answers, no quotes, no rivals, no past reports', async () => {
    const { html } = await make(thin());
    expect(html).toContain('John&#39;s Plumbing &amp; Rooter');
    expect(h2(html)).toContain('Progress since the start');
    expect(html).toContain('Baseline is being set. Your first monthly comparison is ready on');
    // 19 of 85 answers: failed answers are not in the score.
    expect(buildReportData(thin(), opts(thin())).sov).toBe(22);
  }, 90_000);

  it('the same client with the 4 sections of the failed download', async () => {
    const b = thin();
    const pdf = await generateReport(b, { sections: ['score', 'engines', 'prompts', 'rivals'] });
    expect(isPdf(pdf)).toBe(true);
  }, 90_000);

  it('0 scans', async () => {
    // The page keeps the button off for this client; the PDF itself still builds.
    const { html } = await make(thin({ runs: [] }));
    expect(html).toContain('No scan yet.');
    expect(progressOf(thin({ runs: [] })).headline).toBe('No scans yet. The baseline starts with the first scan.');
  }, 90_000);

  it('100 scans', async () => {
    const b = manyScans(100);
    const { html } = await make(b);
    const p = progressOf(b);
    expect(p.state).toBe('ready');
    expect(html).toContain(p.headline);
    expect(html).toContain('Change vs baseline');
    expect(html).toContain('Month 10 so far');
  }, 120_000);

  it('all engines failed', async () => {
    const { html } = await make(allFailed());
    expect(html).toContain('No engine answered in this scan');
    expect(html).toContain('No scans yet. The baseline starts with the first scan.');
  }, 90_000);

  it('long names', async () => {
    const b = thin({ name: LONG, aliases: [LONG], queries: [`Who is the best ${'very '.repeat(60)}long plumber question in Hesperia, CA?`, ...seed.THIN_QUERIES.slice(1)] });
    await make(b);
  }, 90_000);

  it('names with markup characters are text, never markup', async () => {
    const b = thin({ name: `O'Neil & Sons <b>"Plumbing"</b>` });
    const { html } = await make(b);
    expect(html).toContain('O&#39;Neil &amp; Sons &lt;b&gt;');
    expect(html).not.toContain('<b>"Plumbing"</b>');
  }, 90_000);
});

describe('the report never throws on bad stored data', () => {
  let logs: ReturnType<typeof vi.spyOn>;
  beforeAll(() => { logs = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterAll(() => { logs.mockRestore(); });

  const shapes: Array<[string, unknown]> = [
    ['runs is not a list', { name: JOHN, runs: 'x' }],
    ['a run of nulls', { name: JOHN, runs: [{ id: 'r', time: iso(1), allResults: [null, 5, 'x', {}] }] }],
    ['a run without answers', { name: JOHN, runs: [{ id: 'r', time: iso(1) }] }],
    ['odd counts', { name: JOHN, runs: [{ ...seed.thinRun(iso(1)), competitors: 'none', citations: null, platforms: 7 }] }],
    ['no name', { runs: [seed.thinRun(iso(1))] }],
    ['null brand fields', { name: null, website: null, queries: null, competitors: null, runs: [seed.thinRun(iso(1))] }],
  ];
  for (const [label, brand] of shapes) {
    it(label, () => {
      const b = brand as Record<string, unknown>;
      let html = '';
      expect(() => { html = renderReportHtml(buildReportData(b, { sections: ALL_SECTIONS, progress: null })); }).not.toThrow();
      expect(html).toContain('<div class="page');
      expect(pagesOf(html)).not.toMatch(/NaN|\[object Object\]/);
    });
  }

  it('a part that cannot be drawn becomes a calm line and the real error is logged', () => {
    logs.mockClear();
    const d = buildReportData(thin(), { sections: ALL_SECTIONS, progress: progressOf(manyScans(40)) });
    // Break the progress page's data after it was built.
    (d.progress as unknown as { periods: unknown }).periods = null;
    const html = renderReportHtml(d);
    expect(h2(html)).toContain('Progress since the start');
    expect(html).toContain(NOT_ENOUGH);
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
