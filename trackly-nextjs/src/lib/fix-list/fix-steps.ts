/**
 * Turns a stored recommendation row into a fix someone can act on: a title
 * that starts with a verb, one "Why" line, real steps, where to do it and a
 * link to the answers behind it.
 *
 * Everything is built at read time from data the app already stores (the
 * brand's scans with their answers, the sites those answers cite, the rivals
 * they name, and the brand's facts) with one fixed template per fix type.
 * No AI model is called and nothing is written back.
 *
 * Every number uses the shared score rule (run-sov: scoreAnswers): answers
 * that named the brand out of answers that came back. Failed answers are
 * never counted. Each number names its time window (the last scan and its
 * date, or the first and last scan of a range).
 *
 * The stored title ("Visibility declined 23% over the tracking period",
 * "Low visibility on ChatGPT (9% vs 44% average)") was written when the rule
 * ran, pooled the last 7 scans and averaged engines without weights, so it
 * disagreed with every other page. It is not shown for these types.
 */
import { isFailedAnswer, scoreAnswers, scoreRun, type ScanScore } from '../run-sov';
import { canonicalEngine } from '../engine-status';

export interface ScanRow {
  query?: unknown;
  platform?: unknown;
  mentioned?: unknown;
  error?: unknown;
  errorMessage?: unknown;
  citations?: unknown;
  competitorMentions?: unknown;
  sentiment?: unknown;
  position?: unknown;
}

export interface ScanLike {
  id?: unknown;
  time?: unknown;
  date?: unknown;
  created_at?: unknown;
  allResults?: ScanRow[] | null;
  watchdogReap?: unknown;
  emergencySave?: unknown;
  [k: string]: unknown;
}

export interface RecRow {
  id: string;
  type?: string | null;
  prompt?: string | null;
  title: string;
  description?: string | null;
  severity: string;
  status: string;
  payload?: Record<string, unknown> | string | null;
  created_at?: string;
  updated_at?: string;
}

export interface FixContext {
  brandId: string;
  brandName: string;
  website?: string | null;
  /** The brand's stored scans, any order. */
  scans: ScanLike[];
  facts?: { key: string; value: string }[];
}

export interface FixView {
  id: string;
  type: string;
  severity: string;
  status: string;
  title: string;
  why: string;
  steps: string[];
  /** Shown in place of steps when this fix has no honest steps. */
  noSteps: string | null;
  where: string | null;
  proof: { href: string; label: string } | null;
  updatedAt: string | null;
  /** Closed by the app after a scan showed the problem was gone. */
  autoClosed: boolean;
}

/** How many recent scans a range covers (the rules judge the same number). */
export const RANGE_SCANS = 7;

/* ───────────────────────── small helpers ───────────────────────── */

/** "Dec 22, 3:44 PM" in the viewer's time zone. */
export function fmtWhen(iso: unknown, timeZone?: string): string {
  const d = new Date(String(iso ?? ''));
  if (!iso || isNaN(d.getTime())) return '';
  const opts = timeZone ? { timeZone } : {};
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...opts });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...opts });
  return `${day}, ${time}`.replace(/[\u202f\u00a0]/g, ' ');
}

/** "Dec 22" in the viewer's time zone. */
export function fmtDay(iso: unknown, timeZone?: string): string {
  const d = new Date(String(iso ?? ''));
  if (!iso || isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(timeZone ? { timeZone } : {}) });
}

export function scanTime(s: ScanLike): string {
  return String(s.time || s.date || s.created_at || '');
}

function plural(n: number, one: string, many = one + 's'): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Bare host of a URL or domain: "yelp.com". */
export function hostOf(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return u.hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function asList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map(x => (typeof x === 'string' ? x : x && typeof x === 'object' ? String((x as { url?: unknown; name?: unknown }).url ?? (x as { name?: unknown }).name ?? '') : ''))
    .filter(Boolean);
}

function topCounts(values: string[], n = 3): { name: string; count: number }[] {
  const m = new Map<string, number>();
  for (const v of values) m.set(v, (m.get(v) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([name, count]) => ({ name, count }));
}

function countList(items: { name: string; count: number }[]): string {
  return items.map(i => `${i.name} (${plural(i.count, 'answer')})`).join(', ');
}

function nameList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function quote(q: string): string {
  return `\u201c${q}\u201d`;
}

function payloadOf(r: RecRow): Record<string, unknown> {
  if (!r.payload) return {};
  if (typeof r.payload === 'string') {
    try { const p = JSON.parse(r.payload); return p && typeof p === 'object' ? p : {}; } catch { return {}; }
  }
  return r.payload;
}

/** Real scans, oldest first: skips reaper stamps and scans with no answers asked. */
export function realScans(scans: ScanLike[]): ScanLike[] {
  return scans
    .filter(s => s && !s.watchdogReap && !s.emergencySave && Array.isArray(s.allResults) && s.allResults.length > 0)
    .filter(s => !isNaN(new Date(scanTime(s)).getTime()))
    .sort((a, b) => new Date(scanTime(a)).getTime() - new Date(scanTime(b)).getTime());
}

function rowsOf(s: ScanLike | undefined): ScanRow[] {
  return s && Array.isArray(s.allResults) ? s.allResults : [];
}

function answered(rows: ScanRow[]): ScanRow[] {
  return rows.filter(r => !isFailedAnswer(r as never));
}

function engineOf(r: ScanRow): string {
  return canonicalEngine(r.platform) || String(r.platform ?? '');
}

function q(r: ScanRow): string {
  return String(r.query ?? '').trim();
}

function uniqueQuestions(rows: ScanRow[]): string[] {
  return [...new Set(rows.map(q).filter(Boolean))];
}

/** Hosts cited in these answers, own site left out. */
function citedHosts(rows: ScanRow[], ownHost: string): { name: string; count: number }[] {
  const hosts: string[] = [];
  for (const r of rows) {
    // One count per answer per host.
    const set = new Set(asList(r.citations).map(hostOf).filter(h => h && h !== ownHost));
    hosts.push(...set);
  }
  return topCounts(hosts);
}

function rivalsIn(rows: ScanRow[], brandName: string): { name: string; count: number }[] {
  const own = brandName.trim().toLowerCase();
  const names: string[] = [];
  for (const r of rows) {
    const set = new Set(asList(r.competitorMentions).map(s => s.trim()).filter(s => s && s.toLowerCase() !== own));
    names.push(...set);
  }
  return topCounts(names);
}

function citesOwn(r: ScanRow, ownHost: string): boolean {
  if (!ownHost) return false;
  return asList(r.citations).some(c => { const h = hostOf(c); return h === ownHost || h.endsWith('.' + ownHost); });
}

/** The scan id the Answers and Proof tabs open (their ?run=). */
function runOf(s: ScanLike | undefined): string {
  return s && s.id != null ? String(s.id) : '';
}

/**
 * Link to the answers behind a fix, scoped to this client, on the Prompts &
 * answers tabs: answers that name the client open Proof (their quotes), the
 * rest open Answers with its filter (Not named, Failed), engine, prompt and scan.
 */
export function answersHref(brandId: string, f: { engine?: string; mentioned?: 'yes' | 'no' | 'failed'; prompt?: string; run?: string }): string {
  const p = new URLSearchParams();
  if (f.run) p.set('run', f.run);
  if (f.engine) p.set('engine', f.engine);
  if (f.mentioned === 'yes') {
    p.set('brand', brandId);
    return `/dashboard/proof?${p.toString()}`;
  }
  if (f.prompt) p.set('prompt', f.prompt);
  if (f.mentioned === 'no') p.set('filter', 'not_named');
  if (f.mentioned === 'failed') p.set('filter', 'failed');
  p.set('brand', brandId);
  return `/dashboard/mentions?${p.toString()}`;
}

function factValue(facts: FixContext['facts'], keys: string[]): string {
  for (const k of keys) {
    const f = (facts || []).find(x => x.key.toLowerCase() === k);
    if (f && f.value.trim()) return f.value.trim();
  }
  return '';
}

/* ───────────────────────── the templates ───────────────────────── */

interface Built { title: string; why: string; steps: string[]; noSteps?: string | null; where?: string | null; proof?: FixView['proof'] }

type Template = (rec: RecRow, ctx: FixContext, scans: ScanLike[]) => Built | null;

const NO_SCAN: Built = {
  title: 'Run a scan to see this fix',
  why: 'There are no scanned answers for this client yet, so this fix cannot be checked.',
  steps: [],
  noSteps: 'No steps yet: there are no answers to build them from.',
};

function lastScanLabel(s: ScanLike): string {
  return `the last scan (${fmtWhen(scanTime(s))})`;
}

const platformGap: Template = (rec, ctx, scans) => {
  const latest = scans[scans.length - 1];
  if (!latest) return NO_SCAN;
  const engine = canonicalEngine(rec.prompt || payloadOf(rec).platform) || String(rec.prompt || payloadOf(rec).platform || 'this engine');
  const all = rowsOf(latest);
  const mine = all.filter(r => engineOf(r) === engine);
  const others = all.filter(r => engineOf(r) !== engine);
  const es = scoreAnswers(mine as never);
  const os = scoreAnswers(others as never);
  const day = runOf(latest);
  const ownHost = hostOf(ctx.website);
  if (es.answered === 0) {
    return {
      title: `Wait for ${engine} to answer again`,
      why: mine.length > 0
        ? `${engine} did not answer any question in ${lastScanLabel(latest)}, so there is no score to fix.`
        : `${engine} was not asked in ${lastScanLabel(latest)}, so there is no score to fix.`,
      steps: [],
      noSteps: `No steps: there are no ${engine} answers in the last scan to learn from.`,
      proof: mine.length > 0 ? { href: answersHref(ctx.brandId, { engine, mentioned: 'failed', run: day }), label: `See the failed ${engine} answers` } : null,
    };
  }
  const missed = answered(mine).filter(r => !r.mentioned);
  const qs = uniqueQuestions(missed);
  const cited = citedHosts(missed, ownHost);
  const rivals = rivalsIn(missed, ctx.brandName);
  const steps: string[] = [];
  if (qs.length > 0) {
    steps.push(`Read the ${plural(missed.length, 'answer')} where ${engine} left you out, starting with ${quote(qs[0])}${qs[1] ? ` and ${quote(qs[1])}` : ''}.`);
  }
  if (cited.length > 0) steps.push(`Get listed on the sites ${engine} cited in those answers: ${countList(cited)}.`);
  if (rivals.length > 0) steps.push(`Compare your listings with the businesses ${engine} named instead: ${countList(rivals)}.`);
  if (ownHost && qs.length > 0) steps.push(`Make sure ${ownHost} has a page that answers ${quote(qs[0])} in plain words.`);
  const why = `${engine} named you in ${es.found} of ${es.answered} answers in ${lastScanLabel(latest)}.`
    + (os.answered > 0 ? ` The other engines named you in ${os.sov}% (${os.found} of ${os.answered}).` : '');
  return {
    title: `Get ${engine} to name you (${es.sov}% of answers now)`,
    why,
    steps,
    noSteps: steps.length === 0 ? `No steps: ${engine} named you in every answer in the last scan.` : null,
    where: cited.length > 0 ? cited.map(c => c.name).join(', ') : ownHost || null,
    proof: { href: answersHref(ctx.brandId, { engine, mentioned: 'no', run: day }), label: `See the ${engine} answers without you` },
  };
};

/** First and last scan of the recent range, with their scores. */
export function rangeScores(scans: ScanLike[], n = RANGE_SCANS): { first: ScanLike; last: ScanLike; a: ScanScore; b: ScanScore; count: number } | null {
  const recent = scans.slice(-n).filter(s => scoreRun(s as never).answered > 0);
  if (recent.length < 2) return null;
  const first = recent[0];
  const last = recent[recent.length - 1];
  return { first, last, a: scoreRun(first as never), b: scoreRun(last as never), count: recent.length };
}

const visibilityDeclining: Template = (rec, ctx, scans) => {
  const r = rangeScores(scans);
  if (!r) return NO_SCAN;
  const d = (r.b.sov ?? 0) - (r.a.sov ?? 0);
  const d1 = fmtDay(scanTime(r.first));
  const lastDay = runOf(r.last);
  const pts = (n: number) => plural(Math.abs(n), 'point');
  const firstRows = answered(rowsOf(r.first)).filter(x => x.mentioned);
  const lastRows = answered(rowsOf(r.last));
  const lost = lastRows.filter(x => !x.mentioned && firstRows.some(f => q(f) === q(x) && engineOf(f) === engineOf(x)));
  const steps: string[] = [];
  if (lost.length > 0) {
    steps.push(`Open the ${plural(lost.length, 'answer')} that named you on ${d1} but not in the last scan, starting with ${quote(q(lost[0]))} on ${engineOf(lost[0])}.`);
    const rivals = rivalsIn(lost, ctx.brandName);
    if (rivals.length > 0) steps.push(`See who those answers name now: ${countList(rivals)}.`);
    const cited = citedHosts(lost, hostOf(ctx.website));
    if (cited.length > 0) steps.push(`Check the sites those answers cite now and get listed there: ${countList(cited)}.`);
  }
  const title = d < 0
    ? `Win back answers you lost (down ${pts(d)})`
    : `Check the trend again after the next scan (${d === 0 ? 'no change' : `up ${pts(d)}`} now)`;
  return {
    title,
    why: `Your score went from ${r.a.sov}% on ${fmtWhen(scanTime(r.first))} to ${r.b.sov}% in the last scan, ${fmtWhen(scanTime(r.last))} (${plural(r.count, 'scan')}).`,
    steps,
    noSteps: steps.length === 0 ? 'No steps: no answer that named you on the first scan has dropped you since.' : null,
    where: null,
    proof: { href: answersHref(ctx.brandId, { mentioned: 'no', run: lastDay }), label: 'See the answers without you' },
  };
};

const missingCitations: Template = (rec, ctx, scans) => {
  const latest = scans[scans.length - 1];
  if (!latest) return NO_SCAN;
  const ownHost = hostOf(ctx.website);
  const rows = answered(rowsOf(latest));
  // Only engines that cite sources at all in this scan can link to you.
  const citing = new Set(rows.filter(r => asList(r.citations).length > 0).map(engineOf));
  const named = rows.filter(r => r.mentioned && citing.has(engineOf(r)));
  const noLink = named.filter(r => !citesOwn(r, ownHost));
  const day = runOf(latest);
  const site = ownHost || 'your site';
  if (named.length === 0 || noLink.length === 0) {
    return {
      title: `Keep AI linking to ${site}`,
      why: named.length === 0
        ? `No engine that cites sources named you in ${lastScanLabel(latest)}.`
        : `Every answer that named you in ${lastScanLabel(latest)} linked to ${site}.`,
      steps: [],
      noSteps: 'No steps: there is no answer that named you without a link in the last scan.',
      where: ownHost || null,
      proof: { href: answersHref(ctx.brandId, { mentioned: 'yes', run: day }), label: 'See the quotes that name you' },
    };
  }
  const steps: string[] = [];
  const name = factValue(ctx.facts, ['company_name', 'name']) || ctx.brandName;
  const addr = factValue(ctx.facts, ['address', 'headquarters_address']);
  const phone = factValue(ctx.facts, ['phone_number', 'phone']);
  const details = [name, addr, phone].filter(Boolean);
  if (ownHost) {
    steps.push(`Add business details code (LocalBusiness schema) to ${ownHost} with your ${addr || phone ? 'name, address and phone' : 'name'}: ${details.join(', ')}.`);
  }
  const cited = citedHosts(noLink, ownHost);
  if (cited.length > 0) steps.push(`Make sure your listings on the sites AI linked instead point to ${site}: ${countList(cited)}.`);
  const qs = uniqueQuestions(noLink);
  if (qs.length > 0 && ownHost) steps.push(`Check that ${ownHost} has a page AI can link for ${quote(qs[0])}${qs[1] ? ` and ${quote(qs[1])}` : ''}.`);
  return {
    title: `Get AI to link to ${site} when it names you`,
    why: `In ${lastScanLabel(latest)}, ${noLink.length} of ${named.length} answers that named you did not link to ${site}.`,
    steps,
    noSteps: steps.length === 0 ? 'No steps: add the client website in settings so steps can name it.' : null,
    where: ownHost || null,
    proof: { href: answersHref(ctx.brandId, { mentioned: 'yes', run: day }), label: 'See the quotes that name you' },
  };
};

const queryBlindSpot: Template = (rec, ctx, scans) => {
  const question = String(rec.prompt || '').trim();
  const recent = scans.slice(-RANGE_SCANS);
  const rows = recent.flatMap(rowsOf).filter(r => q(r).toLowerCase() === question.toLowerCase());
  const sc = scoreAnswers(rows as never);
  if (!question || sc.answered === 0) {
    return {
      title: `Check the question ${quote(question || 'this question')}`,
      why: 'This question has no answers in the recent scans, so there is nothing to measure.',
      steps: [],
      noSteps: 'No steps: the question is not in the recent scans. It may no longer be tracked.',
      proof: question ? { href: answersHref(ctx.brandId, { prompt: question }), label: 'See the answers for this question' } : null,
    };
  }
  const first = recent.find(s => rowsOf(s).some(r => q(r).toLowerCase() === question.toLowerCase()));
  const last = [...recent].reverse().find(s => rowsOf(s).some(r => q(r).toLowerCase() === question.toLowerCase()));
  const lastRows = answered(rowsOf(last)).filter(r => q(r).toLowerCase() === question.toLowerCase());
  const ownHost = hostOf(ctx.website);
  const cited = citedHosts(lastRows.filter(r => !r.mentioned), ownHost);
  const rivals = rivalsIn(lastRows.filter(r => !r.mentioned), ctx.brandName);
  const steps: string[] = [];
  if (cited.length > 0) steps.push(`Get listed on the sites AI cites for this question: ${countList(cited)}.`);
  if (rivals.length > 0) steps.push(`See the businesses AI names for it instead: ${countList(rivals)}.`);
  if (ownHost) steps.push(`Publish a page on ${ownHost} that answers ${quote(question)} directly.`);
  const span = first && last && first !== last ? `from ${fmtDay(scanTime(first))} to ${fmtDay(scanTime(last))}` : `on ${fmtDay(scanTime(last || first || {}))}`;
  return {
    title: `Get named for ${quote(question)}`,
    why: sc.found === 0
      ? `No engine named you in ${plural(sc.answered, 'answer')} to this question, ${span}.`
      : `You were named in ${sc.found} of ${sc.answered} answers to this question (${sc.sov}%), ${span}.`,
    steps,
    noSteps: steps.length === 0 ? 'No steps: the answers to this question cite no sites and name no rivals.' : null,
    where: cited.length > 0 ? cited.map(c => c.name).join(', ') : ownHost || null,
    proof: { href: answersHref(ctx.brandId, { prompt: question, run: runOf(last) }), label: 'See the answers for this question' },
  };
};

const competitorDomination: Template = (rec, ctx, scans) => {
  const latest = scans[scans.length - 1];
  if (!latest) return NO_SCAN;
  const rival = String(rec.prompt || payloadOf(rec).competitor || '').trim();
  const rows = answered(rowsOf(latest));
  const sc = scoreAnswers(rowsOf(latest) as never);
  const hasRival = (r: ScanRow) => asList(r.competitorMentions).some(c => c.trim().toLowerCase() === rival.toLowerCase());
  const rc = rows.filter(hasRival).length;
  const rivalOnly = rows.filter(r => hasRival(r) && !r.mentioned);
  const qs = uniqueQuestions(rivalOnly);
  const cited = citedHosts(rivalOnly, hostOf(ctx.website));
  const steps: string[] = [];
  if (qs.length > 0) steps.push(`Read the ${plural(rivalOnly.length, 'answer')} that name ${rival} but not you, starting with ${quote(qs[0])}.`);
  if (cited.length > 0) steps.push(`Get listed on the sites those answers cite: ${countList(cited)}.`);
  const day = runOf(latest);
  return {
    title: `Close the gap with ${rival || 'your top rival'}`,
    why: `${rival} was named in ${rc} of ${sc.answered} answers in ${lastScanLabel(latest)}. You were named in ${sc.found}.`,
    steps,
    noSteps: steps.length === 0 ? `No steps: no answer in the last scan named ${rival} without you.` : null,
    where: cited.length > 0 ? cited.map(c => c.name).join(', ') : null,
    proof: { href: answersHref(ctx.brandId, { mentioned: 'no', run: day }), label: 'See the answers without you' },
  };
};

const negativeSentiment: Template = (rec, ctx, scans) => {
  const latest = scans[scans.length - 1];
  if (!latest) return NO_SCAN;
  const named = answered(rowsOf(latest)).filter(r => r.mentioned);
  const neg = named.filter(r => String(r.sentiment || '').toLowerCase() === 'negative');
  const day = runOf(latest);
  const steps: string[] = [];
  if (neg.length > 0) {
    steps.push(`Read the negative answers: ${neg.slice(0, 3).map(r => `${quote(q(r))} on ${engineOf(r)}`).join(', ')}.`);
    const cited = citedHosts(neg, hostOf(ctx.website));
    if (cited.length > 0) steps.push(`Check what these sites say about you and reply or correct it there: ${countList(cited)}.`);
  }
  return {
    title: 'Fix what AI says against you',
    why: `${neg.length} of ${named.length} answers that named you in ${lastScanLabel(latest)} were negative.`,
    steps,
    noSteps: steps.length === 0 ? 'No steps: no answer in the last scan was negative about you.' : null,
    where: null,
    proof: { href: answersHref(ctx.brandId, { mentioned: 'yes', run: day }), label: 'See the quotes that name you' },
  };
};

const lowVisibility: Template = (rec, ctx, scans) => {
  const latest = scans[scans.length - 1];
  if (!latest) return NO_SCAN;
  const rows = answered(rowsOf(latest));
  const sc = scoreAnswers(rowsOf(latest) as never);
  const byQ = new Map<string, ScanRow[]>();
  for (const r of rows) { const k = q(r); if (k) byQ.set(k, [...(byQ.get(k) || []), r]); }
  const zero = [...byQ.entries()].filter(([, list]) => list.every(r => !r.mentioned)).map(([k]) => k);
  const missed = rows.filter(r => !r.mentioned);
  const cited = citedHosts(missed, hostOf(ctx.website));
  const rivals = rivalsIn(missed, ctx.brandName);
  const steps: string[] = [];
  if (zero.length > 0) steps.push(`Start with the ${plural(zero.length, 'question')} where no engine named you: ${zero.slice(0, 3).map(quote).join(', ')}.`);
  if (cited.length > 0) steps.push(`Get listed on the sites AI cited when it left you out: ${countList(cited)}.`);
  if (rivals.length > 0) steps.push(`Compare your listings with the businesses AI named instead: ${countList(rivals)}.`);
  const day = runOf(latest);
  return {
    title: `Get named in more answers (${sc.sov ?? 0}% now)`,
    why: `You were named in ${sc.found} of ${sc.answered} answers in ${lastScanLabel(latest)}.`,
    steps,
    noSteps: steps.length === 0 ? 'No steps: the answers that left you out cite no sites and name no rivals.' : null,
    where: cited.length > 0 ? cited.map(c => c.name).join(', ') : null,
    proof: { href: answersHref(ctx.brandId, { mentioned: 'no', run: day }), label: 'See the answers without you' },
  };
};

const lowRank: Template = (rec, ctx, scans) => {
  const latest = scans[scans.length - 1];
  if (!latest) return NO_SCAN;
  const placed = answered(rowsOf(latest)).filter(r => r.mentioned && Number(r.position) > 0);
  const day = runOf(latest);
  if (placed.length === 0) {
    return {
      title: 'Check your place in AI lists after the next scan',
      why: `No answer in ${lastScanLabel(latest)} listed you with a place number.`,
      steps: [],
      noSteps: 'No steps: there are no listed places in the last scan.',
      proof: { href: answersHref(ctx.brandId, { mentioned: 'yes', run: day }), label: 'See the quotes that name you' },
    };
  }
  const avg = placed.reduce((s, r) => s + Number(r.position), 0) / placed.length;
  const low = placed.filter(r => Number(r.position) > 3).sort((a, b) => Number(b.position) - Number(a.position));
  const steps: string[] = [];
  if (low.length > 0) steps.push(`Start with the answers that list you below 3rd: ${low.slice(0, 3).map(r => `${quote(q(r))} on ${engineOf(r)} (place ${Number(r.position)})`).join(', ')}.`);
  const rivals = rivalsIn(low, ctx.brandName);
  if (rivals.length > 0) steps.push(`See who is listed with you there: ${countList(rivals)}.`);
  return {
    title: `Move up in AI lists (average place ${avg.toFixed(1)})`,
    why: `When AI listed you in ${lastScanLabel(latest)}, your average place was ${avg.toFixed(1)} across ${plural(placed.length, 'answer')}.`,
    steps,
    noSteps: steps.length === 0 ? 'No steps: every answer lists you in the top 3.' : null,
    where: null,
    proof: { href: answersHref(ctx.brandId, { mentioned: 'yes', run: day }), label: 'See the quotes that name you' },
  };
};

export const TEMPLATES: Record<string, Template> = {
  platform_gap: platformGap,
  visibility_declining: visibilityDeclining,
  missing_citations: missingCitations,
  query_blind_spot: queryBlindSpot,
  competitor_domination: competitorDomination,
  negative_sentiment: negativeSentiment,
  low_visibility: lowVisibility,
  low_rank: lowRank,
};

/** True when a fix type has a step template. */
export function hasTemplate(type: string | null | undefined): boolean {
  return !!type && type in TEMPLATES;
}

/** Build one fix. Types without a template keep their stored words and say there are no steps. */
export function buildFix(rec: RecRow, ctx: FixContext, scans = realScans(ctx.scans)): FixView {
  const type = String(rec.type || '');
  const tpl = TEMPLATES[type];
  const built = tpl ? tpl(rec, ctx, scans) : null;
  const latest = scans[scans.length - 1];
  const day = runOf(latest);
  const payload = payloadOf(rec);
  return {
    id: rec.id,
    type,
    severity: rec.severity,
    status: rec.status,
    title: built?.title ?? rec.title,
    why: built?.why ?? (rec.description || ''),
    steps: built?.steps ?? [],
    noSteps: built ? (built.steps.length === 0 ? built.noSteps || 'No steps for this fix.' : null) : 'There are no step by step instructions for this kind of fix yet.',
    where: built?.where ?? null,
    proof: built ? built.proof ?? null : latest ? { href: answersHref(ctx.brandId, { run: day }), label: 'See the answers from the last scan' } : null,
    updatedAt: rec.updated_at || null,
    autoClosed: rec.status === 'done' && payload.superseded === true,
  };
}

/**
 * The words and the figure a fix is shown with, everywhere: the Fixes page,
 * the Overview moves, the API (and so the MCP tools). One builder, so a fix
 * never reads "0% vs 26% average" in one place and "0% of answers now" in
 * another. The stored title is only the fallback for a fix with no template.
 */
export function fixTitle(rec: RecRow, ctx: FixContext, scans = realScans(ctx.scans)): string {
  return buildFix(rec, ctx, scans).title;
}

/** Each stored row with its `displayTitle`, built once from the same scans. */
export function withDisplayTitles<T extends RecRow>(rows: T[], ctx: FixContext): (T & { displayTitle: string })[] {
  const scans = realScans(ctx.scans);
  return rows.map(r => {
    let displayTitle = r.title;
    try { displayTitle = fixTitle(r, ctx, scans) || r.title; } catch { /* a bad stored row keeps its own title */ }
    return { ...r, displayTitle };
  });
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** The fix list in the order shown: Doing first, then To do by severity, newest first. */
export function orderFixes<T extends { status: string; severity: string; created_at?: string; id: string }>(list: T[]): T[] {
  const st = (s: string) => (s === 'in_progress' ? 0 : s === 'open' ? 1 : 2);
  return [...list].sort((a, b) => st(a.status) - st(b.status)
    || (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9)
    || String(b.created_at || '').localeCompare(String(a.created_at || ''))
    || a.id.localeCompare(b.id));
}

/** Progress counts. Ignored fixes are out of the list and out of the total. */
export function progressOf(list: { status: string }[]): { total: number; done: number; open: number; doing: number; left: number } {
  const live = list.filter(r => r.status !== 'ignored');
  const done = live.filter(r => r.status === 'done').length;
  const doing = live.filter(r => r.status === 'in_progress').length;
  const open = live.filter(r => r.status === 'open').length;
  return { total: live.length, done, open, doing, left: open + doing };
}
