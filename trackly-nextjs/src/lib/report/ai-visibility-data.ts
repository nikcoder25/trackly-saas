/**
 * Data for the AI Visibility PDF report.
 *
 * Every number here comes from the same summaries the dashboard and the MCP
 * tools use (lib/mcp/summarize.ts), so the report can never disagree with
 * the app. Pure: takes the stored brand object, returns plain data. The
 * renderer (ai-visibility-render.ts) only formats it.
 */

import type { ReportSiteHealth } from '../site-audit/store';
import { plural, points } from '../plural';
import { cleanCompetitorList } from '../rival-standing';
import { isFailedAnswer, normalizeBrandRunScores } from '../run-sov';
import type { Progress } from '../progress-report';
import { DEFAULT_SECTIONS, shortDate, type Comparison, type SectionKey } from '../client-report';
import {
  ENGINES, competitorSummary, engineName, questionSummary, realRuns, visibilitySummary,
} from '@/lib/mcp/summarize';
import { cleanCitationCounts } from '../citation-hosts';
import { buildSourceContext, mergeHosts, sourceType } from '../source-type';

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyObj = Record<string, any>;

export type Band = 'hi' | 'md' | 'lo' | 'vl';

/** Score bands used everywhere in the report. */
export function band(v: number): Band {
  if (v >= 60) return 'hi';
  if (v >= 40) return 'md';
  if (v >= 20) return 'lo';
  return 'vl';
}

/** Short engine label for table columns and notes. */
export const SHORT_ENGINE: Record<string, string> = {
  ChatGPT: 'ChatGPT', Claude: 'Claude', Gemini: 'Gemini', Perplexity: 'Perplexity', Grok: 'Grok',
  'Google AI Overview': 'AI Overview', 'Google AI Mode': 'AI Mode',
};

// Directory, listing and review hosts. A cited host is a "listing or review
// site" when it matches one of these, or its name reads like a list/review
// publication (theprefablist, dwellingindex, aduwizard, ...).
const LISTING_HOSTS = [
  'yelp', 'angi', 'angieslist', 'bbb.org', 'houzz', 'thumbtack', 'homeadvisor', 'yellowpages', 'porch',
  'expertise.com', 'threebestrated', 'trustpilot', 'nextdoor', 'buildzoom', 'clutch.co', 'g2.com', 'capterra',
  'manta', 'superpages', 'birdeye', 'chamberofcommerce', 'mapquest', 'foursquare', 'tripadvisor', 'citysearch',
  'bark.com', 'checkatrade', 'trustatrader', 'mybuilder', 'ratedpeople', 'goodfirms', 'designrush', 'upcity',
  'sortlist', 'networx', 'fixr', 'homeguide', 'zillow', 'realtor.com', 'glassdoor', 'bestprosintown',
];
// Big platforms that are never a "listing site" even when the name matches.
const NOT_LISTING = ['google', 'facebook', 'youtube', 'reddit', 'linkedin', 'instagram', 'x', 'twitter', 'wikipedia', 'tiktok', 'pinterest', 'medium', 'quora'];
const LISTING_WORD = /(list|review|directory|index|rated|ranking|compare|wizard|talk|finder|guide|best|top\d*)/;

export function isListingHost(domain: string): boolean {
  const h = String(domain || '').toLowerCase().replace(/^www\./, '');
  if (!h) return false;
  const labels = h.split('.');
  const nonTld = labels.slice(0, -1);
  if (NOT_LISTING.some(n => nonTld.includes(n))) return false;
  if (LISTING_HOSTS.some(e => (e.includes('.') ? h === e || h.endsWith('.' + e) : nonTld.includes(e)))) return true;
  return LISTING_WORD.test(nonTld.join('.'));
}

function hostOf(raw: string): string {
  try { return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, '').toLowerCase(); }
  catch { return ''; }
}

export function displaySite(website: unknown): string {
  return String(website || '').trim().replace(/^[a-z]+:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
}

/** "Dec 22, 2026": short month and day, with the year since a PDF is read later. Never ISO. */
export function fmtReportDate(t: string | number | Date): string {
  return shortDate(new Date(t), { year: true, timeZone: 'UTC' });
}

/** "A", "A and B", "A, B and C". */
export function joinAnd(items: string[]): string {
  if (items.length <= 1) return items[0] || '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const NUM_WORDS = ['zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

export interface EngineRow { engine: string; sov: number; change: number | null; answered: number; band: Band }
export interface QuestionRow {
  question: string;
  named: string[];       // engines that named the brand
  answered: string[];    // engines that gave an answer (named or not)
  rivals: string[];
  /** 'none': a tracked question no engine answered in this scan. */
  group: 'win' | 'weak' | 'miss' | 'none';
}
export interface CompetitorRow { name: string; you: boolean; share: number; mentions: number; change: number | null; other?: boolean }
export interface SourceRow { domain: string; citations: number; type: 'own' | 'list' | ''; merged?: string[] }
export type Paper = 'a4' | 'letter';
export interface Note { title: string; text: string; alert?: boolean }
export interface Step {
  title: string; why: string; todo: string;
  /** The engines this move is about (full names), when it is about engines. */
  engines?: string[];
}

export interface ReportData {
  brand: string;
  site: string;
  location: string;
  scanDate: string;
  scanned: boolean;
  sov: number;
  named: number;
  /** Answers that came back: the score's total. */
  total: number;
  /** Failed answers, not counted in the score. */
  failed: number;
  /** True when no answer of the scan came back (no score). */
  noAnswers: boolean;
  goal: number | null;
  target: number;            // goal, or a suggested next target when no goal is set
  dots: { perDot: number; filled: number; count: number };
  best: EngineRow | null;
  gap: EngineRow | null;
  engines: EngineRow[];
  engineNotes: Note[];
  columns: string[];         // engines that are part of this scan, for the question table
  questions: QuestionRow[];  // grouped and sorted: win, weak, miss
  /** The brand and its rivals, largest share first. */
  competitors: CompetitorRow[];
  /** True when there is no earlier scan to compare with. */
  firstScan: boolean;
  /** Paper size of the PDF. */
  paper: Paper;
  rank: number;
  rivals: number;
  /** Rivals on the tracked list (the count the Rivals page shows). */
  trackedRivals: number;
  leadText: string;
  leader: boolean;
  sources: SourceRow[];
  citationsTotal: number;
  citationsOwn: number;
  listingCitations: number;
  tone: { positive: number; neutral: number; negative: number };
  steps: Step[];
  /** Sections the PDF holds (see lib/client-report REPORT_SECTIONS). */
  sections: SectionKey[];
  /** Score now and at the last report, both from stored answers (scoreAnswers). */
  comparison: Comparison | null;
  quotes: ReportQuote[];
  /** Finished fixes as the action taken (lib/report/fix-done). Never a stored problem title. */
  fixesDone: { action: string; at: string }[];
  /** The latest finished site audit (lib/site-audit). Null: none yet, the section is left out. */
  siteHealth: ReportSiteHealth | null;
  /** The scan before counted rivals with other rules: no share change is shown. */
  rivalsChanged: boolean;
  /** Win rate per prompt over `rangeDays` (Prompts & answers rule), when given. */
  promptRates: Map<string, { rate: number | null; named: number; answered: number }> | null;
  rangeDays: number | null;
  /** Agency branding (Rank tracking, Client access). Empty: Livesov. */
  agency: { name: string; logo: string };
  /** Baseline against month 1, 2, 3... (lib/progress-report). Null: not given. */
  progress: Progress | null;
  /** Parts that could not be built from this client's data, with the real error. Their pages say "Not enough data yet". */
  thin: Partial<Record<PartKey, string>>;
}

/** A part of the PDF that is built on its own, so one cannot break another. */
export type PartKey = SectionKey | 'sources' | 'plan';

export interface ReportQuote { engine: string; prompt: string; quote: string; at: string | null }

export interface ReportOptions {
  /**
   * Not used any more: the plan is built from the scan alone, in words for
   * the client. Kept so older callers still type-check.
   */
  recommendations?: { title: string; description?: string | null }[];
  /** 'a4' or 'letter'. Not given: Letter for a client in the US or Canada, else A4. */
  paper?: Paper | null;
  /** Sections to include. Not given: the default PDF (as before sections existed). */
  sections?: SectionKey[];
  comparison?: Comparison | null;
  quotes?: ReportQuote[];
  fixesDone?: { action: string; at: string }[];
  siteHealth?: ReportSiteHealth | null;
  /** Only these prompts on the prompts page (custom report). */
  prompts?: string[] | null;
  promptRates?: { prompt: string; rate: number | null; named: number; answered: number }[] | null;
  rangeDays?: number | null;
  agency?: { name?: string; logo?: string } | null;
  /** The progress report of this client, for the "Progress since the start" section. */
  progress?: Progress | null;
}

const US_STATES = new Set('AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' '));

/** Paper from a request value: 'a4', 'letter', or null when not given or unknown. */
/** A change between two scans smaller than this is not called a move. */
export const REAL_MOVE_POINTS = 3;

export function parsePaper(v: unknown): Paper | null {
  const s = String(v ?? '').trim().toLowerCase();
  return s === 'a4' || s === 'letter' ? s : null;
}

/**
 * The paper a client's report prints on: Letter in the US and Canada (the
 * saved country, or a city that ends in a US state like "Hesperia, CA"),
 * A4 everywhere else.
 */
export function paperFor(brand: { country?: unknown; city?: unknown } | null | undefined): Paper {
  const country = String(brand?.country || '').trim().toLowerCase().replace(/\./g, '');
  if (/^(us|usa|united states|united states of america|america|canada|ca)$/.test(country)) return 'letter';
  if (country) return 'a4';
  const m = /,\s*([A-Za-z]{2})\s*(\d{5})?$/.exec(String(brand?.city || '').trim());
  return m && US_STATES.has(m[1].toUpperCase()) ? 'letter' : 'a4';
}

/**
 * What a rival is called in the PDF: the business name saved for it when
 * there is one, else a tidy host name ("thompsonfamilyplumbing.com", never
 * "https://www.thompsonfamilyplumbing.com/"), else the saved value.
 */
export function rivalLabeler(brand: AnyObj): (value: unknown) => string {
  const names: AnyObj = brand?.competitorNames && typeof brand.competitorNames === 'object' && !Array.isArray(brand.competitorNames) ? brand.competitorNames : {};
  const byHost = new Map<string, string>();
  for (const [k, v] of Object.entries(names)) {
    const n = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
    if (!n) continue;
    byHost.set(String(k).trim().toLowerCase(), n);
    const h = hostOf(String(k));
    if (h && /\./.test(h)) byHost.set(h, n);
  }
  return (value: unknown) => {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    const saved = byHost.get(raw.toLowerCase());
    if (saved) return saved;
    const looksLikeSite = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || /^[^\s/]+\.[a-z]{2,24}(\/|$)/i.test(raw);
    if (!looksLikeSite) return raw;
    const h = hostOf(raw);
    return (h && byHost.get(h)) || h || raw;
  };
}

const qKey = (q: string) => String(q || '').trim().replace(/\s+/g, ' ').toLowerCase();

function extras(opts: ReportOptions) {
  const rates = opts.promptRates ? new Map(opts.promptRates.map(r => [qKey(r.prompt), { rate: r.rate, named: r.named, answered: r.answered }])) : null;
  return {
    sections: opts.sections ? [...opts.sections] : [...DEFAULT_SECTIONS],
    comparison: opts.comparison ?? null,
    quotes: opts.quotes || [],
    fixesDone: (Array.isArray(opts.fixesDone) ? opts.fixesDone : []).filter(f => f && typeof f.action === 'string' && f.action.trim() && f.at),
    siteHealth: opts.siteHealth ?? null,
    rivalsChanged: false,
    promptRates: rates,
    rangeDays: opts.rangeDays ?? null,
    agency: { name: String(opts.agency?.name || '').trim(), logo: String(opts.agency?.logo || '') },
    progress: opts.progress ?? null,
  };
}

/** Tracked questions of the brand (its own list), trimmed, in order. */
function trackedQuestions(brand: AnyObj): string[] {
  return (Array.isArray(brand?.queries) ? brand.queries : []).filter((q: unknown): q is string => typeof q === 'string' && !!q.trim()).map((q: string) => q.trim());
}

function results(run: AnyObj | null | undefined): AnyObj[] {
  return Array.isArray(run?.allResults) ? run!.allResults : [];
}

/** Dot field: one dot per answer, scaled so it never passes 12 rows of 13. */
function dotField(named: number, total: number) {
  const MAX = 13 * 12;
  const perDot = total > MAX ? Math.ceil(total / MAX) : 1;
  const count = Math.ceil(total / perDot);
  const filled = Math.min(count, Math.round(named / perDot));
  return { perDot, filled, count };
}

export function buildReportData(rawBrand: AnyObj, opts: ReportOptions = {}): ReportData {
  // Rebuild stored scores on a copy with the shared rule (run-sov), so every
  // number here agrees with the dashboard. Stored data is not changed.
  // On the copy, entries that are not a scan or not an answer (a null left
  // by a broken write) are dropped first: they are not data, and one of
  // them must not stop the report.
  const isObj = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x);
  let brand: AnyObj = isObj(rawBrand) ? rawBrand : {};
  if (Array.isArray(brand.runs)) {
    const copy: AnyObj = structuredClone(brand);
    copy.runs = (copy.runs as unknown[]).filter(isObj).map(r => {
      const run = r as AnyObj;
      if (Array.isArray(run.allResults)) run.allResults = run.allResults.filter(isObj);
      return run;
    });
    brand = normalizeBrandRunScores(copy);
  } else if (brand.runs != null) {
    brand = { ...brand, runs: [] };
  }
  const name = String(brand?.name || 'Your brand');
  const site = displaySite(brand?.website);
  const location = String(brand?.city || '').trim();
  const runs = realRuns(brand);
  const last = runs[runs.length - 1] || null;
  const vis: AnyObj = visibilitySummary(brand);
  const goal = Number(brand?.goal) > 0 ? Math.round(Number(brand.goal)) : null;

  const empty: ReportData = {
    brand: name, site, location, scanDate: fmtReportDate(Date.now()), scanned: false,
    sov: 0, named: 0, total: 0, failed: 0, noAnswers: false, goal, target: goal || 20, dots: { perDot: 1, filled: 0, count: 0 },
    best: null, gap: null, engines: [], engineNotes: [], columns: [], questions: [],
    competitors: [], firstScan: true, paper: opts.paper || paperFor(brand), rank: 1, rivals: 0, trackedRivals: cleanCompetitorList(brand?.competitors).length, leadText: '', leader: true, sources: [], citationsTotal: 0,
    citationsOwn: 0, listingCitations: 0, tone: { positive: 0, neutral: 0, negative: 0 }, steps: [],
    ...extras(opts),
    thin: {},
  };
  if (!last || !vis.scanned) return empty;

  // Null, text or number entries can sit in an old scan's answers: skip them.
  const ok = results(last).filter(r => r && typeof r === 'object' && !isFailedAnswer(r));
  // Shared score rule (run-sov), via the same summary the MCP uses.
  const noAnswers = vis.shareOfVoice == null;
  const sov: number = vis.shareOfVoice ?? 0;
  const named: number = vis.answersNamingBrand;
  const total: number = vis.answersTotal;
  const failed: number = vis.failedAnswers || 0;

  // Each part is built on its own. Thin or odd data in one part (a new
  // client, one scan, an engine that failed, no rivals) must never stop the
  // PDF: that part falls back to empty and its page says "Not enough data
  // yet", and the real error goes to the server log.
  const thin: Partial<Record<PartKey, string>> = {};
  const part = <T>(key: PartKey, fn: () => T, fallback: T): T => {
    try { return fn(); } catch (err) {
      thin[key] = (err as Error)?.message || String(err);
      console.error(`[PDF Report] The "${key}" part could not be built for brand ${String(brand?.id || name)}:`, (err as Error)?.stack || err);
      return fallback;
    }
  };

  // ── engines (page 2): every engine in the scan, high to low ──
  const eng = part('engines', () => {
    const answeredBy = new Map<string, number>();
    for (const r of ok) { const e = engineName(r.platform); if (e) answeredBy.set(e, (answeredBy.get(e) || 0) + 1); }
    const engines: EngineRow[] = ((vis.engines || []) as AnyObj[]).map(e => ({
      engine: e.engine, sov: e.sov ?? 0, change: e.change, answered: e.answered ?? answeredBy.get(e.engine) ?? 0, band: band(e.sov ?? 0),
    }));
    // Engines that answered but have no per-platform score stored still count.
    for (const [e, n] of answeredBy) {
      if (!engines.some(x => x.engine === e)) {
        const m = ok.filter(r => engineName(r.platform) === e && r.mentioned).length;
        const v = Math.round((m / n) * 100);
        engines.push({ engine: e, sov: v, change: null, answered: n, band: band(v) });
      }
    }
    engines.sort((a, b) => Number(b.answered > 0) - Number(a.answered > 0) || b.sov - a.sov || ENGINES.indexOf(a.engine as any) - ENGINES.indexOf(b.engine as any));
    const answering = engines.filter(e => e.answered > 0);
    return {
      engines,
      best: ((answering[0] || engines[0]) ?? null) as EngineRow | null,
      gap: ((answering[answering.length - 1] || engines[engines.length - 1]) ?? null) as EngineRow | null,
    };
  }, { engines: [] as EngineRow[], best: null as EngineRow | null, gap: null as EngineRow | null });
  const { engines, best, gap } = eng;

  const label = rivalLabeler(brand);

  // ── questions (page 3) ──
  const columns = ENGINES.filter(e => engines.some(x => x.engine === e));
  const questions = part('prompts', () => {
    const qs: AnyObj = questionSummary(brand, 'all');
    const order = new Map<string, number>();
    ok.forEach((r, i) => { if (r.query && !order.has(r.query)) order.set(r.query, i); });
    // Custom report: only the picked prompts.
    const pick = opts.prompts ? new Set(opts.prompts.map(qKey)) : null;
    const list: QuestionRow[] = ((qs.questions || []) as AnyObj[]).filter(q => typeof q.question === 'string' && (!pick || pick.has(qKey(q.question)))).map(q => {
      const namedE: string[] = q.enginesNamingBrand || [];
      const answered = [...new Set([...namedE, ...(q.enginesNotNamingBrand || [])])];
      const group: QuestionRow['group'] = q.winning ? 'win' : namedE.length > 0 ? 'weak' : 'miss';
      const rivals = [...new Set(((q.rivalsNamedInstead || []) as unknown[]).map(label).filter(Boolean))];
      return { question: q.question, named: namedE, answered, rivals, group };
    });
    // Tracked questions that no engine answered in this scan are listed too,
    // so the table always holds every tracked question exactly once.
    const have = new Set(list.map(q => qKey(q.question)));
    const asked = [...results(last).map(r => (r && typeof r === 'object' && typeof r.query === 'string' ? r.query.trim() : '')), ...trackedQuestions(brand)];
    for (const q of asked) {
      if (!q || have.has(qKey(q)) || (pick && !pick.has(qKey(q)))) continue;
      have.add(qKey(q));
      list.push({ question: q, named: [], answered: [], rivals: [], group: 'none' });
    }
    const gOrder = { win: 0, weak: 1, miss: 2, none: 3 } as const;
    return list.sort((a, b) => gOrder[a.group] - gOrder[b.group] || b.named.length - a.named.length
      || (order.get(a.question) ?? 0) - (order.get(b.question) ?? 0));
  }, [] as QuestionRow[]);

  // ── competitors (page 4) ──
  const meOnly: CompetitorRow = { name, you: true, share: named > 0 ? 100 : 0, mentions: named, change: null };
  const market = part('rivals', () => {
    const comp: AnyObj = competitorSummary(brand);
    const rowsAll: CompetitorRow[] = ((comp.rows || []) as AnyObj[]).map(r => ({
      name: r.you ? name : label(r.name), you: !!r.you, share: Number(r.share) || 0, mentions: Number(r.mentions) || 0, change: typeof r.change === 'number' ? r.change : null,
    }));
    const me = rowsAll.find(r => r.you) || meOnly;
    const others = rowsAll.filter(r => !r.you);
    const shown = others.slice(0, 4);
    const rest = others.slice(4);
    // Largest first, the client in its real place. "N others" closes the row.
    const competitors: CompetitorRow[] = [me, ...shown].sort((a, b) => b.mentions - a.mentions || Number(b.you) - Number(a.you));
    if (rest.length) {
      competitors.push({ name: `${rest.length} other${rest.length > 1 ? 's' : ''}`, you: false, other: true,
        share: rest.reduce((s, r) => s + r.share, 0), mentions: rest.reduce((s, r) => s + r.mentions, 0), change: null });
    }
    const rank: number = comp.rank || 1;
    const leader = rank === 1;
    let leadText = '';
    if (!others.length) leadText = 'No rivals were named in this scan.';
    else if (leader) {
      const next = others[0];
      const ratio = next.mentions > 0 ? me.mentions / next.mentions : Infinity;
      leadText = ratio >= 3 ? `${name} is named more than three times as often as ${next.name}.`
        : ratio >= 2 ? `${name} is named more than twice as often as ${next.name}.`
          : ratio > 1 ? `${name} is named more often than ${next.name}.`
            : `${name} and ${next.name} are named equally often.`;
    } else {
      const ahead = rowsAll[rank - 2] || others[0];
      const gap = Math.max(1, ahead.share - me.share);
      leadText = `${rowsAll[0].name} is named most. ${name} ranks #${rank} of ${rowsAll.length}, ${points(gap)} behind${ahead === rowsAll[0] ? '' : ` ${ahead.name}`}.`;
    }
    return { competitors, others, rank, leader, leadText, rivalsChanged: comp.likeForLike === false };
  }, { competitors: [meOnly], others: [] as CompetitorRow[], rank: 1, leader: true, leadText: '', rivalsChanged: false });
  const { competitors, others, rank, leader, leadText } = market;

  // ── sources (page 4) ──
  // Split hosts are merged the way the Sources page does (lib/source-type):
  // m.yelp.com and yelp.com are one site, request.angi.com is angi.com.
  const cited = part('sources', () => {
    const ctx = buildSourceContext(brand);
    const merged = mergeHosts(cleanCitationCounts(last.citations && typeof last.citations === 'object' && !Array.isArray(last.citations) ? last.citations : {}));
    const typed: SourceRow[] = merged.filter(m => m.site && Number.isFinite(m.cites) && m.cites > 0).map(m => {
      const t = sourceType(m.site, ctx);
      return {
        domain: m.site, citations: m.cites, merged: m.merged,
        type: (t === 'you' ? 'own' : t === 'directory' || (t === 'other' && isListingHost(m.site)) ? 'list' : '') as SourceRow['type'],
      };
    });
    return { typed, total: typed.reduce((s, r) => s + r.citations, 0), own: typed.filter(r => r.type === 'own').reduce((s, r) => s + r.citations, 0) };
  }, { typed: [] as SourceRow[], total: 0, own: 0 });
  const typed = cited.typed;
  const sources = typed.slice(0, 10);
  const listingCitations = typed.filter(s => s.type === 'list').reduce((s, r) => s + r.citations, 0);

  // ── tone ──
  const positive = ok.filter(r => r.mentioned && r.sentiment === 'positive').length;
  const negative = ok.filter(r => r.mentioned && r.sentiment === 'negative').length;
  const tone = { positive, negative, neutral: Math.max(0, ok.length - positive - negative) };

  const target = goal || Math.min(100, [20, 40, 60, 80, 100].find(t => t > sov) || 100);

  const data: ReportData = {
    brand: name, site, location, scanDate: fmtReportDate(vis.lastScanAt), scanned: true,
    sov, named, total, failed, noAnswers, goal, target, dots: dotField(named, total), best, gap, engines,
    engineNotes: [], columns, questions,
    competitors, firstScan: runs.length < 2, paper: opts.paper || paperFor(brand), rank, rivals: others.length, trackedRivals: cleanCompetitorList(brand?.competitors).length, leadText, leader, sources,
    citationsTotal: cited.total, citationsOwn: cited.own, listingCitations, tone, steps: [],
    ...extras(opts),
    rivalsChanged: market.rivalsChanged,
    thin,
  };
  data.engineNotes = part('engines', () => engineNotes(data, runs.length > 1), []);
  data.steps = part('plan', () => planSteps(data, ok, typed, brand), []);
  return data;
}

/* ─── Page 2 takeaways ─── */

function engineNotes(d: ReportData, hasPrev: boolean): Note[] {
  const notes: Note[] = [];
  const S = (e: string) => SHORT_ENGINE[e] || e;
  const list = d.engines.filter(e => e.answered > 0).length ? d.engines.filter(e => e.answered > 0) : d.engines;
  const best = list[0];

  // No engine answered: say that, never "no engine names you".
  if (!d.engines.some(e => e.answered > 0)) {
    return [{ title: 'No engine answered in this scan', text: `Every answer failed, so there is no score for ${d.brand} yet. The next scan fills this page.` }];
  }

  // 1. Best engine
  if (!best || best.sov === 0) {
    notes.push({ title: 'No engine names you yet', text: `Every engine left ${d.brand} out of its answers in this scan.` });
  } else {
    const isG = (e: string) => e === 'Google AI Overview' || e === 'Google AI Mode';
    const otherG = isG(best.engine) ? list.find(e => isG(e.engine) && e.engine !== best.engine) : undefined;
    if (otherG && otherG.sov >= 40) {
      notes.push({ title: 'Google is your home ground', text: `${S(best.engine)} names you in ${best.sov}% of answers, ${S(otherG.engine)} in ${otherG.sov}%.` });
    } else {
      notes.push({ title: `${S(best.engine)} is your strongest engine`, text: `It names you in ${best.sov}% of answers, against your ${d.sov}% average.` });
    }
  }

  // 2. Biggest move since the last scan
  const moved = d.engines.filter(e => typeof e.change === 'number');
  if (!hasPrev || !moved.length) {
    notes.push({ title: 'First scan', text: 'There is no earlier scan to compare with yet. The next scan will show what moved.' });
  } else {
    const up = [...moved].sort((a, b) => (b.change as number) - (a.change as number))[0];
    const down = [...moved].sort((a, b) => (a.change as number) - (b.change as number))[0];
    // A move under 3 points is noise between two scans, not a headline.
    const rise = up.change as number, fall = -(down.change as number);
    if (rise >= REAL_MOVE_POINTS) {
      const from = up.sov - rise;
      notes.push({
        title: from === 0 ? `${S(up.engine)} woke up` : `${S(up.engine)} is climbing`,
        text: `Up ${points(rise)} since the last scan, from ${from}% to ${up.sov}%.`,
      });
    } else if (fall >= REAL_MOVE_POINTS) {
      notes.push({ title: `${S(down.engine)} slipped`, text: `Down ${points(fall)} since the last scan, from ${down.sov + fall}% to ${down.sov}%.` });
    } else {
      notes.push({ title: 'Steady since last scan', text: `No engine moved ${REAL_MOVE_POINTS} points or more since the previous scan.` });
    }
  }

  // 3. Weakest engines
  const weak = list.filter(e => e.sov < 20);
  if (weak.length === 1 || weak.length === 2) {
    const names = weak.map(e => S(e.engine));
    notes.push({
      title: weak.length === 1 ? `${names[0]} is a blind spot` : `${joinAnd(names)} are blind spots`,
      text: `${joinAnd(weak.map(e => `${e.sov}%`))}. Fixing ${weak.length === 1 ? 'this one' : 'these two'} lifts the overall score fastest.`,
      alert: true,
    });
  } else if (weak.length > 2) {
    const names = weak.map(e => S(e.engine));
    notes.push({
      title: `${weak.length} engines are blind spots`,
      text: `${joinAnd(names)} name you in under 20% of answers. Start with the biggest audiences: ChatGPT and Google.`,
      alert: true,
    });
  } else if (list.length) {
    const low = list[list.length - 1];
    notes.push({ title: `${S(low.engine)} trails the rest`, text: `${low.sov}%, ${points(Math.max(0, d.sov - low.sov))} below your average.` });
  }
  return notes;
}

/**
 * The strongest true good news of the last scan, in one line, or null when
 * the scan holds none. Used to lead a report whose progress since the
 * baseline is down: rank against rivals first, then questions won, then the
 * best engine. Every figure is the report's own.
 */
export function strongestPositive(d: ReportData): string | null {
  if (!d.scanned || d.noAnswers) return null;
  const mine = d.competitors.find(c => c.you);
  // The count is the tracked list, the same one the Rivals page counts, so a
  // rival named 0 times in the scan is still one of them.
  const n = d.trackedRivals || d.rivals;
  if (d.rivals > 0 && mine && mine.mentions > 0) {
    if (d.leader) return n === 1 ? `${d.brand} is named more often than its tracked rival in the last scan.` : `${d.brand} is named more often than all ${n} tracked rivals in the last scan.`;
    if (d.rank === 2 && n >= 2) return `${d.brand} ranks #2 of ${n + 1} against tracked rivals in the last scan.`;
  }
  const asked = d.questions.filter(q => q.group !== 'none').length;
  const won = d.questions.filter(q => q.group === 'win').length;
  if (won > 0) return `${d.brand} is winning ${won} of ${plural(asked, 'question')} in the last scan.`;
  if (d.best && d.best.answered > 0 && d.best.sov >= 20) return `${d.best.engine} named ${d.brand} in ${d.best.sov}% of its answers, the best engine in the last scan.`;
  return null;
}

/* ─── Plan ─── */

/**
 * The plan: up to five moves, each from this scan's own numbers, in words
 * for the client. A move is only listed when the scan shows its gap, so a
 * client with two real gaps reads two moves. Nothing is copied from the
 * internal fix list, and nothing claims more than the scan holds.
 */
function planSteps(d: ReportData, ok: AnyObj[], allSources: SourceRow[], brand: AnyObj): Step[] {
  // No answer came back: there is nothing real to plan from.
  if (d.noAnswers) return [];
  const steps: Step[] = [];
  const S = (e: string) => SHORT_ENGINE[e] || e;
  const local = !!d.location;

  // 1. Questions where no engine names the brand.
  const miss = d.questions.filter(q => q.group === 'miss');
  if (miss.length) {
    const rivalCount = new Map<string, number>();
    miss.forEach(q => q.rivals.forEach(r => rivalCount.set(r, (rivalCount.get(r) || 0) + 1)));
    const rivals = [...rivalCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r]) => r);
    const quoted = miss.slice(0, 2).map(q => `“${q.question}”`);
    const more = miss.length > 2 ? ` and ${miss.length - 2} more` : '';
    const one = miss.length === 1;
    steps.push({
      title: `Answer the ${one ? 'buying question' : `${miss.length} buying questions`} AI ${rivals.length ? 'gives to rivals' : 'leaves you out of'}`,
      why: `${more ? quoted.join(', ') : joinAnd(quoted)}${more}. No engine named ${d.brand} for ${one ? 'it' : 'any of them'} in this scan.` +
        (rivals.length ? ` ${joinAnd(rivals)} ${rivals.length === 1 ? 'was' : 'were'} named instead.` : ''),
      todo: `Build one page per question. Put a direct answer, a price range and real proof (photos, reviews, results) at the top of the page.`,
    });
  }

  // 2. Engines under 20%.
  const weak = d.engines.filter(e => e.answered > 0 && e.sov < 20);
  if (weak.length) {
    // The three lowest engines, listed high to low.
    const w = [...weak].sort((a, b) => a.sov - b.sov).slice(0, 3).sort((a, b) => b.sov - a.sov);
    const parts = w.map((e, i) => (i === 0 ? `${S(e.engine)} named ${d.brand} in ${e.sov}% of its answers` : `${S(e.engine)} in ${e.sov}%`));
    steps.push({
      title: `Close the ${joinAnd(w.map(e => S(e.engine)))} gap`,
      engines: w.map(e => e.engine),
      why: `${joinAnd(parts)}, against ${d.sov}% overall.`,
      todo: `Ask ${w.length === 1 ? 'this engine' : 'these engines'} the tracked questions and note the businesses and sites ${w.length === 1 ? 'it names' : 'they name'}. Then earn a mention on those sites: local “best of” articles, trade associations and local news.`,
    });
  }

  // 3. Listing and review sites AI reads.
  const lists = allSources.filter(s => s.type === 'list').slice(0, 5);
  if (lists.length) {
    const n = lists.reduce((s, r) => s + r.citations, 0);
    const word = NUM_WORDS[lists.length] || String(lists.length);
    steps.push({
      title: 'Get onto the lists AI reads',
      why: `${word} listing and review site${lists.length > 1 ? 's' : ''} (${joinAnd(lists.map(s => s.domain))}) ${lists.length > 1 ? 'were' : 'was'} cited ${n} time${n === 1 ? '' : 's'} in this scan.`,
      todo: lists.length > 1
        ? `Claim or update the ${d.brand} profile on each one, with the same name, address and phone. Start with ${lists[0].domain} and ${lists[1].domain}.`
        : `Claim or update the ${d.brand} profile on ${lists[0].domain}, with the same name, address and phone as the website.`,
    });
  }

  // 4. Mentions that do not recommend.
  if (d.named > 0 && d.tone.positive * 2 < d.named) {
    steps.push({
      title: 'Turn mentions into recommendations',
      why: `${d.tone.positive} of the ${d.named} answers that named ${d.brand} spoke positively about it. AI knows the name but rarely says why to choose it.`,
      todo: local
        ? 'Publish two or three customer stories with photos, and ask recent customers for Google reviews that mention the service and the city.'
        : 'Publish two or three customer stories with results, and ask recent customers for reviews that mention what they bought and why.',
    });
  }

  // 5. Mentions without a link to the brand's site.
  const own = hostOf(String(brand?.website || ''));
  if (own) {
    const unlinked = ok.filter(r => r.mentioned).filter(r => {
      const cites: unknown[] = Array.isArray(r.citations) ? r.citations : Array.isArray(r.sources) ? r.sources : [];
      return !cites.some(u => { const h = hostOf(String(u)); return h === own || h.endsWith('.' + own); });
    }).length;
    // Service businesses get LocalBusiness and Service markup, never Product.
    const schema = local ? 'LocalBusiness, Service and FAQ schema' : 'Organization and FAQ schema';
    if (unlinked > 0) {
      steps.push({
        title: `Make AI link to ${d.site}`,
        why: `${unlinked} answer${unlinked === 1 ? '' : 's'} named ${d.brand} without citing the website.`,
        todo: `Add ${schema} to the site, and a clear pricing page AI can quote.`,
      });
    } else if (d.citationsOwn === 0 && d.named === 0 && d.citationsTotal > 0) {
      steps.push({
        title: `Make ${d.site} a source AI can use`,
        why: `None of the ${d.citationsTotal} citations in this scan point to ${d.site}.`,
        todo: `Add ${schema} to the site, and pages that answer the tracked questions directly.`,
      });
    }
  }

  // 6. Questions only a few engines name the brand for.
  const weakQ = d.questions.filter(q => q.group === 'weak');
  if (steps.length < 5 && weakQ.length) {
    steps.push({
      title: weakQ.length === 1 ? 'Lift the weak question' : `Lift the ${weakQ.length} weak questions`,
      why: `For ${weakQ.length === 1 ? 'one question' : `${weakQ.length} questions`}, only a few engines named ${d.brand}.`,
      todo: 'Add a short, direct answer to each of these questions on the page that already covers the topic.',
    });
  }
  return steps.slice(0, 5);
}
