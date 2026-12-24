/**
 * The clients the real-PDF tests render (tests/report-pdf-real.test.ts), and
 * scripts/render-report-cases.ts writes to disk for a look by eye.
 * Plain objects shaped like a stored brand. Nothing here scans, spends
 * credits, sends email or touches a database.
 */
import { ALL_SECTIONS } from '@/lib/client-report';
import { buildProgress, scansFromRuns, DAY_MS } from '@/lib/progress-report';
import { displaySite, rivalLabeler, type ReportOptions, type Paper } from '@/lib/report/ai-visibility-data';
import { fixDoneAction } from '@/lib/report/fix-done';
import seed from '../e2e-v3/seed-reports.cjs';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Brand = Record<string, any> & { name: string; runs: any[] };

export const ENGINES = ['ChatGPT', 'Claude', 'Gemini', 'Perplexity', 'Grok', 'Google AI Overview', 'Google AI Mode'];
export const JOHN = "John's Plumbing & Rooter";
/** A fixed "today", so dates in the PDFs do not move with the clock. */
export const NOW = Date.UTC(2026, 11, 23, 18, 0, 0);
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY_MS).toISOString();

/**
 * The live case: a new client, ONE scan, 20 tracked questions, 4 brands
 * (the client and 3 rivals saved as web addresses, one with a business
 * name), 7 engines of which 2 gave no answers. Cited hosts are split the
 * way real scans store them (yelp.com and m.yelp.com).
 */
export function oneScan(extra: Partial<Brand> = {}): Brand {
  const run = seed.thinRun(iso(0.2), { rivals: true });
  (run as { citations: Record<string, number> }).citations = { 'google.com': 29, 'johnsplumbing760.com': 11, 'm.yelp.com': 5, 'yelp.com': 3, 'angi.com': 5, 'request.angi.com': 2, 'www.bbb.org': 1 };
  return {
    id: 'b_one', name: JOHN, website: 'https://johnsplumbing760.com/', city: 'Hesperia, CA', industry: 'plumber',
    aliases: [JOHN], queries: seed.THIN_QUERIES,
    competitors: ['thompsonfamilyplumbing.com', 'https://www.clemmerservicesinc.com/', '855gotclog.com'],
    competitorNames: { 'thompsonfamilyplumbing.com': 'Thompson Family Plumbing' },
    runs: [run], ...extra,
  };
}

/** The same scan with no answer naming the client. */
export function zeroNamed(): Brand {
  const b = oneScan();
  const run = b.runs[0];
  for (const r of run.allResults) { if (!r.error) { r.mentioned = false; r.sentiment = 'neutral'; } }
  for (const e of Object.keys(run.platforms)) { run.platforms[e].sov = 0; run.platforms[e].mentions = 0; }
  Object.assign(run, { sov: 0, totalM: 0 });
  return b;
}

/** The same scan with every answer failed: no score at all. */
export function allFailed(): Brand {
  const b = oneScan();
  const run = b.runs[0];
  for (const r of run.allResults) { r.error = true; r.mentioned = false; r.response = ''; r.errorMessage = 'HTTP 401'; r.competitorMentions = []; r.citations = []; }
  Object.assign(run, { sov: 0, totalM: 0, errorCount: run.allResults.length, competitors: {}, citations: {} });
  return b;
}

export const LONG_NAME = "Bartholomew & Featherstonehaugh's Twenty-Four Hour Emergency Plumbing, Heating, Cooling & Drain Cleaning of Greater San Bernardino County";
const LONG_RIVALS = [
  'Montgomery-Worthington & Associates Residential and Commercial Plumbing Specialists of the Inland Empire',
  'https://www.the-very-long-domain-name-of-a-rival-plumbing-company-in-california.com/locations/san-bernardino',
  'High Desert Rooter', 'Victor Valley Drain Pros', 'Apple Valley Plumbing Co', 'Mojave Water Heater Experts',
  'Cajon Pass Leak Detection and Slab Repair', 'Barstow 24 Hour Plumbers', 'Oak Hills Pipe and Sewer', 'Phelan Family Plumbing',
  'Adelanto Emergency Rooter Service', 'Lucerne Valley Well and Pump',
];

/** 60 distinct questions; a few are very long. */
export function manyQuestions(): string[] {
  const towns = ['Hesperia', 'Victorville', 'Apple Valley', 'Adelanto', 'Barstow', 'Phelan', 'Oak Hills', 'Lucerne Valley', 'Helendale', 'Wrightwood'];
  const jobs = ['fixes a burst pipe at night', 'replaces a tankless water heater', 'clears a main sewer line', 'repairs a slab leak', 'installs a water softener', 'does a whole house repipe'];
  const out: string[] = [];
  for (const j of jobs) for (const t of towns) out.push(`Which plumber ${j} in ${t}, CA?`);
  out[7] = `Which plumber ${'really '.repeat(40)}answers the phone on a holiday weekend, gives a written price before starting and guarantees the work for a year in Adelanto, CA?`;
  out[31] = 'Which licensed and insured plumbing contractor offers financing, senior discounts, same day service and a lifetime warranty on repipes in Victorville, CA?';
  return out;
}

/** A scan over `queries`: engine e names the client for question i by a fixed pattern. */
function patternRun(id: string, time: string, queries: string[], name: string, rivals: string[], pct: number): any {
  const allResults: any[] = [];
  queries.forEach((q, i) => {
    ENGINES.forEach((engine, e) => {
      // Two engines fail now and then, so some questions have fewer answers.
      if ((engine === 'Grok' && i % 9 === 0) || (engine === 'Perplexity' && i % 13 === 0)) {
        allResults.push({ query: q, platform: engine, mentioned: false, competitorMentions: [], citations: [], response: '', error: true, errorMessage: 'timeout' });
        return;
      }
      const mentioned = ((i * 7 + e * 3) % 100) < pct - (i % 3 === 0 ? 100 : 0) + (i % 5 === 0 ? 30 : 0);
      allResults.push({
        query: q, platform: engine, mentioned, sentiment: mentioned && (i + e) % 4 === 0 ? 'positive' : mentioned && (i + e) % 11 === 0 ? 'negative' : 'neutral',
        competitorMentions: mentioned ? [] : [rivals[(i + e) % rivals.length], rivals[(i * 3 + e) % rivals.length]],
        citations: mentioned ? ['https://example-client.com/services'] : ['https://www.yelp.com/biz/x', 'https://m.yelp.com/biz/y'],
        response: mentioned ? `${name} is a licensed plumber.` : 'Several local plumbers serve the area.',
      });
    });
  });
  const ok = allResults.filter(r => !r.error);
  const platforms: Record<string, any> = {};
  for (const engine of ENGINES) {
    const rows = ok.filter(r => r.platform === engine);
    const m = rows.filter(r => r.mentioned).length;
    platforms[engine] = { sov: rows.length ? Math.round((m / rows.length) * 100) : 0, total: queries.length, mentions: m, errors: queries.length - rows.length };
  }
  const competitors: Record<string, number> = {};
  for (const r of ok) for (const c of r.competitorMentions) competitors[c] = (competitors[c] || 0) + 1;
  const named = ok.filter(r => r.mentioned).length;
  return {
    id, time, date: time, sov: Math.round((named / ok.length) * 100), totalM: named, totalQ: allResults.length, errorCount: allResults.length - ok.length,
    platforms, competitors,
    citations: { 'yelp.com': 140, 'm.yelp.com': 88, 'example-client.com': 61, 'google.com': 55, 'angi.com': 31, 'request.angi.com': 12, 'bbb.org': 22, 'www.bbb.org': 9,
      'thumbtack.com': 18, 'homeadvisor.com': 14, 'nextdoor.com': 11, 'reddit.com': 9, 'facebook.com': 7, 'youtube.com': 5, 'the-very-long-domain-name-of-a-rival-plumbing-company-in-california.com': 4 },
    allResults,
  };
}

/** 100 scans, 60 questions, 12 rivals, long names everywhere. */
export function hundredScans(): Brand {
  const queries = manyQuestions();
  const runs: any[] = [];
  for (let i = 0; i < 99; i++) runs.push(seed.countRun(`r${i}`, iso((99 - i) * 3 + 0.2), 12 + Math.round((i / 100) * 20), 70, queries.slice(0, 10), LONG_NAME));
  runs.push(patternRun('r99', iso(0.2), queries, LONG_NAME, LONG_RIVALS, 34));
  return { id: 'b_big', name: LONG_NAME, website: 'https://example-client.com', city: 'San Bernardino, CA', industry: 'plumber', aliases: [LONG_NAME], queries, competitors: LONG_RIVALS, runs };
}

/** 8 months of history: a scan every 6 days, so the progress section draws the baseline and 8 months (9 bars). */
export function eightMonths(): Brand {
  const queries = seed.THIN_QUERIES as string[];
  const rivals = ['Thompson Family Plumbing', 'Clemmer Services', '855 Got Clog'];
  const runs: any[] = [];
  const days = 232;
  for (let d = days, i = 0; d >= 0; d -= 6, i++) runs.push(patternRun(`m${i}`, iso(d + 0.2), queries, 'Summit Ridge Plumbing', rivals, 18 + Math.round(((days - d) / days) * 30)));
  return { id: 'b_8m', name: 'Summit Ridge Plumbing', website: 'https://example-client.com', city: 'Boise', country: 'United Kingdom', industry: 'plumber', goal: 60, queries, competitors: rivals, runs };
}

/**
 * The client whose real 7-page PDF showed the content defects: 8 months of
 * scans, and
 *  - rivals were saved as web addresses and got their business names between
 *    the last two scans, so only the last scan could count them;
 *  - in the baseline week ChatGPT answered 3 questions per scan (6 answers),
 *    all naming the client: a "100%" that is not a fair baseline;
 *  - 100 tracked questions, so one answer moves an engine by 1 point and the
 *    last scan is 1 point from the one before;
 *  - fixes marked done whose stored titles name a problem.
 */
export function eightMonthsLive(): Brand {
  const base = seed.THIN_QUERIES as string[];
  const queries = [...base, ...Array.from({ length: 80 }, (_, i) => `Who is the best plumber near ${TOWNS[i % TOWNS.length]} ${Math.floor(i / TOWNS.length) + 1}?`)];
  const name = 'Summit Ridge Plumbing';
  const rivals = ['thompsonfamilyplumbing.com', 'https://www.clemmerservicesinc.com/', '855gotclog.com'];
  const runs: any[] = [];
  const days = 232;
  for (let d = days, i = 0; d >= 0; d -= 6, i++) {
    const last = d - 6 < 0;
    const run = patternRun(`l${i}`, iso(d + 0.2), queries, name, rivals, 18 + Math.round(((days - d) / days) * 30) + (last ? 1 : 0));
    for (const r of run.allResults) {
      // Before the names were saved no rival could be matched in an answer.
      if (!last) r.competitorMentions = [];
      // Baseline week: ChatGPT gave 3 answers per scan, all naming the client.
      if (i < 2 && r.platform === 'ChatGPT') {
        const qi = queries.indexOf(r.query);
        if (qi < 3) { r.error = false; delete r.errorMessage; r.mentioned = true; r.competitorMentions = []; }
        else { r.error = true; r.errorMessage = 'timeout'; r.mentioned = false; r.competitorMentions = []; }
      }
    }
    runs.push(restat(run, queries));
  }
  return {
    id: 'b_8m_live', name, website: 'https://example-client.com', city: 'Boise', country: 'United Kingdom', industry: 'plumber', goal: 60, queries,
    competitors: rivals, doneRecs: LIVE_DONE_RECS,
    competitorNames: { 'thompsonfamilyplumbing.com': 'Thompson Family Plumbing', 'https://www.clemmerservicesinc.com/': 'Clemmer Services', '855gotclog.com': '855 Got Clog' },
    runs,
  };
}
/**
 * 8 months where one engine really fell: ChatGPT named the client in 80% of
 * its answers in the baseline week (100 answers per scan, so a fair
 * baseline) and in 9% ever since. It is under 20% now, so the plan has a
 * move for it. Rivals are the same in every scan.
 */
export function eightMonthsLoss(): Brand {
  const base = seed.THIN_QUERIES as string[];
  const queries = [...base, ...Array.from({ length: 80 }, (_, i) => `Who is the best plumber near ${TOWNS[i % TOWNS.length]} ${Math.floor(i / TOWNS.length) + 1}?`)];
  const name = 'Summit Ridge Plumbing';
  const rivals = ['Thompson Family Plumbing', 'Clemmer Services', '855 Got Clog'];
  const runs: any[] = [];
  const days = 232;
  for (let d = days, i = 0; d >= 0; d -= 6, i++) {
    const run = patternRun(`s${i}`, iso(d + 0.2), queries, name, rivals, 18 + Math.round(((days - d) / days) * 30));
    for (const r of run.allResults) {
      if (r.platform !== 'ChatGPT') continue;
      const qi = queries.indexOf(r.query);
      r.error = false; delete r.errorMessage;
      r.mentioned = i < 2 ? qi % 5 !== 0 : qi % 11 === 0;
      r.competitorMentions = r.mentioned ? [] : [rivals[qi % rivals.length]];
    }
    runs.push(restat(run, queries));
  }
  return { id: 'b_8m_loss', name, website: 'https://example-client.com', city: 'Boise', country: 'United Kingdom', industry: 'plumber', goal: 60, queries, competitors: rivals, runs };
}
const TOWNS = ['Meridian', 'Nampa', 'Caldwell', 'Eagle', 'Kuna', 'Star', 'Garden City', 'Emmett'];

/** Recount a scan's stored totals after its answers were edited. */
function restat(run: any, queries: string[]): any {
  const ok = run.allResults.filter((r: any) => !r.error);
  const platforms: Record<string, any> = {};
  for (const engine of ENGINES) {
    const rows = ok.filter((r: any) => r.platform === engine);
    const m = rows.filter((r: any) => r.mentioned).length;
    platforms[engine] = { sov: rows.length ? Math.round((m / rows.length) * 100) : 0, total: queries.length, mentions: m, errors: queries.length - rows.length };
  }
  const competitors: Record<string, number> = {};
  for (const r of ok) for (const c of r.competitorMentions) competitors[c] = (competitors[c] || 0) + 1;
  const named = ok.filter((r: any) => r.mentioned).length;
  return { ...run, sov: Math.round((named / ok.length) * 100), totalM: named, errorCount: run.allResults.length - ok.length, platforms, competitors };
}

/** Fixes marked done for that client, as the recommendations table stores them. */
export const LIVE_DONE_RECS = [
  { type: 'visibility_declining', prompt: null, title: 'Visibility declined 23% over the tracking period', payload: { trend: { changePercent: -23 } }, at: '2026-12-20T10:00:00Z' },
  { type: 'platform_gap', prompt: 'Grok', title: 'Low visibility on Grok (0% vs 29% average)', payload: { platform: 'Grok', rate: 0, avgRate: 0.29 }, at: '2026-12-18T10:00:00Z' },
  { type: 'get_listed', prompt: 'yelp.com', title: 'Get listed on yelp.com', payload: { site: 'yelp.com', cites: 228 }, at: '2026-12-15T10:00:00Z' },
  { type: 'competitor_domination', prompt: null, title: 'Competitor "thompsonfamilyplumbing.com" dominates with 61% visibility', payload: { competitor: 'thompsonfamilyplumbing.com' }, at: '2026-12-12T10:00:00Z' },
  // No client-safe action for this kind: left out of the PDF.
  { type: 'internal_note', prompt: null, title: 'Check crawler budget on staging', payload: {}, at: '2026-12-10T10:00:00Z' },
];

/** The client's finished fixes as the PDF gets them (the same step lib/client-report-data takes from the rows). */
export function doneFixes(b: Brand): { action: string; at: string }[] {
  const ctx = { brand: b.name, site: displaySite(b.website), rivalLabel: rivalLabeler(b) };
  return (b.doneRecs as typeof LIVE_DONE_RECS).map(r => ({ action: fixDoneAction(r, ctx), at: r.at })).filter(f => f.action);
}

export const progressOf = (b: Brand) => buildProgress(scansFromRuns(b.runs), { now: NOW });

/** Every section on, with the client's own progress, on the paper asked for. */
export function fullOptions(b: Brand, paper?: Paper): ReportOptions {
  return { sections: ALL_SECTIONS, progress: progressOf(b), rangeDays: 30, paper, ...(b.doneRecs ? { fixesDone: doneFixes(b) } : {}) };
}

export const CASES: Record<string, () => Brand> = { 'one-scan': oneScan, 'hundred-scans': hundredScans, 'zero-named': zeroNamed, 'all-failed': allFailed, 'eight-months': eightMonths, 'eight-months-live': eightMonthsLive, 'eight-months-loss': eightMonthsLoss };
