/**
 * Per-engine standing for the Overview's engine cards.
 *
 * Every engine that has answers in the latest scan is part of the headline
 * score, so every one of them gets a card (the old grid only knew the five
 * LLMs and silently dropped Google AI Overview and Google AI Mode, which
 * still counted in "46 of 140").
 *
 * An engine whose every answer failed is not a 0% result: AI never got the
 * question. It gets a neutral state that says why, read from the failed
 * answers' own error text (provider out of credits, key rejected...), or
 * from the brand's engine selection / plan when the engine is no longer
 * tracked. It is never the "best" or "weakest" engine.
 */
import { PLATFORM_COLORS, isGoogleAiEngine, capPlatformsForPlan, PLAN_LIMITS, getPlanPlatforms } from './constants';
import { pickFailureMessage, isBreakerMessage, isOwnNote } from './engine-failure';

export { pickFailureMessage };

/** Every engine the scanner can ask, in the app's canonical order. */
export const ALL_ENGINES: string[] = Object.keys(PLATFORM_COLORS);

export type EngineState = 'ok' | 'no-answers' | 'not-in-plan' | 'not-tracked';

export type FailureKind = 'credits' | 'auth' | 'model' | 'stopped' | 'rate-limit' | 'timeout' | 'outage' | 'unknown';

/** Above this share of failed calls, an engine that still answered is "Partly answering". */
export const PARTIAL_FAILURE_SHARE = 0.25;

export interface EngineFailure {
  kind: FailureKind;
  /** One plain sentence for the customer. */
  text: string;
  /** The stored error text, for admins. Empty when none was stored. */
  detail: string;
  /** `detail` is our own scanner's note (a stop, a skip, a time limit), not the provider's words. */
  ours?: boolean;
  /** What the account owner can do about it, for admins. */
  fix?: string;
}

export interface EngineSummary {
  name: string;
  state: EngineState;
  /** Answers the engine was asked in the last scan. */
  total: number;
  /** Answers that came back without an error. */
  answered: number;
  failed: number;
  mentions: number;
  /** Mention rate out of every answer (same total as the headline score). */
  sov: number;
  /** Change since the previous scan, in points. 0 when there is none. */
  delta: number;
  hasPrev: boolean;
  /** Per-scan SOV for this engine, oldest first (scans where it answered). */
  spark: number[];
  /** Why calls failed: set when no answer came back, or when the engine is only partly answering. */
  failure: EngineFailure | null;
  /** Answered, but more than a quarter of its calls failed. */
  partial?: boolean;
  /**
   * Answers where Google showed no AI answer for the question. A real
   * result, not a failure: counted in `answered`, never in `failed`.
   */
  notShown?: number;
}

type ResultRow = { platform?: unknown; error?: unknown; errorMessage?: unknown; mentioned?: unknown; noAnswer?: unknown };
type RunLike = { allResults?: unknown; platforms?: unknown } | null | undefined;

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();

/** Canonical engine name for a stored platform label, or null. */
export function canonicalEngine(raw: unknown): string | null {
  const n = norm(raw);
  if (!n) return null;
  const exact = ALL_ENGINES.find(e => e.toLowerCase() === n);
  if (exact) return exact;
  if (n.includes('overview')) return 'Google AI Overview';
  if (n.includes('ai mode') || n === 'google_ai_mode' || n === 'aimode') return 'Google AI Mode';
  if (n.includes('chatgpt') || n.includes('openai') || n === 'gpt') return 'ChatGPT';
  if (n.includes('claude') || n.includes('anthropic')) return 'Claude';
  if (n.includes('gemini')) return 'Gemini';
  if (n.includes('perplexity') || n.includes('sonar')) return 'Perplexity';
  if (n.includes('grok') || n.includes('xai')) return 'Grok';
  return null;
}

/**
 * Turn a provider error into a plain reason. `scope` is given when only
 * some calls failed, so the sentence says how many instead of "every".
 */
export function classifyFailure(engine: string, message: string, scope?: { failed: number; total: number }): EngineFailure {
  const f = classify(engine, message, scope);
  return isOwnNote(message) ? { ...f, ours: true } : f;
}

function classify(engine: string, message: string, scope?: { failed: number; total: number }): EngineFailure {
  const m = message.toLowerCase();
  const detail = message.slice(0, 400);
  const part = !!scope && scope.failed < scope.total;
  const q = part ? `${scope!.failed} of ${scope!.total} questions` : 'every question';
  const noBack = part ? `${scope!.failed} of ${scope!.total} answers did not come back` : 'no answers came back';
  if (/credit|quota|spending limit|billing|insufficient.?funds|payment|balance/.test(m)) {
    return { kind: 'credits', detail, text: `The ${engine} account used for your scans is out of credits or hit its spending limit, so ${engine} refused ${q}. This is not your plan or your brand.`,
      fix: `Top up the ${engine} account or raise its spending limit. The next scan picks it up.` };
  }
  if (/model.{0,60}(not found|does not exist|not exist|deprecated|decommission|retired|no longer (available|supported)|not supported)|(invalid|unknown|unsupported) model|model_not_found/.test(m)) {
    return { kind: 'model', detail, text: `${engine} has retired or renamed the model used for your scans, so it refused ${q}. This is not your plan or your brand.`,
      fix: `Switch the scans to a current ${engine} model.` };
  }
  if (/invalid.{0,20}(api )?key|unauthori[sz]ed|incorrect api key|permission|forbidden|revoked|\b401\b|\b403\b/.test(m)) {
    return { kind: 'auth', detail, text: `${engine} rejected the API key used for your scans, so it refused ${q}. This is not your plan or your brand.`,
      fix: `Create a new ${engine} API key and replace the one the scans use.` };
  }
  if (isBreakerMessage(message)) {
    return { kind: 'stopped', detail, text: `${engine} rejected the key or account used for your scans several times in a row (a bad key, or the account is out of credit), so we stopped asking it and ${q} went unanswered. This is not your plan or your brand.`,
      fix: `Check the ${engine} account balance first, then its API key. ${engine}'s exact words were not saved for this scan. The next scan saves them.` };
  }
  if (/rate.?limit|too many requests|\b429\b/.test(m)) {
    return { kind: 'rate-limit', detail, text: `${engine} was rate limiting requests during the scan, so ${noBack}.`,
      fix: 'Nothing to change. The next scan asks again.' };
  }
  if (/timeout|timed out|aborted/.test(m)) {
    return { kind: 'timeout', detail, text: `${engine} took too long to answer ${q} in the scan.`,
      fix: `Nothing to change. The next scan asks again. If it repeats on every scan, check the service that reads ${engine}.` };
  }
  if (/\b5\d\d\b|unavailable|overloaded|bad gateway|internal server error/.test(m)) {
    return { kind: 'outage', detail, text: `${engine} was down or overloaded during the scan, so ${noBack}.`,
      fix: 'Nothing to change. The next scan asks again.' };
  }
  return { kind: 'unknown', detail, text: `${engine} returned an error for ${q} in the last scan.` };
}

function resultsOf(run: RunLike): ResultRow[] {
  return run && Array.isArray(run.allResults) ? (run.allResults as ResultRow[]) : [];
}

function platformStat(run: RunLike, engine: string): { sov: number; total: number; errors: number } | null {
  const p = run && run.platforms && typeof run.platforms === 'object' ? (run.platforms as Record<string, unknown>) : null;
  if (!p) return null;
  const key = Object.keys(p).find(k => canonicalEngine(k) === engine);
  if (!key) return null;
  const v = p[key];
  if (typeof v === 'number') return { sov: v, total: 0, errors: 0 };
  if (v && typeof v === 'object') {
    const o = v as Record<string, number>;
    return { sov: Number(o.sov) || 0, total: Number(o.total ?? o.queries) || 0, errors: Number(o.errors) || 0 };
  }
  return null;
}

/** Per-engine numbers for one run: from its answers when stored, else its platform map. */
function engineInRun(run: RunLike, engine: string): { total: number; answered: number; mentions: number; sov: number; messages: unknown[]; notShown: number } | null {
  const rows = resultsOf(run).filter(r => canonicalEngine(r.platform) === engine);
  if (rows.length > 0) {
    const answered = rows.filter(r => !r.error).length;
    const mentions = rows.filter(r => !r.error && r.mentioned).length;
    return {
      total: rows.length, answered, mentions,
      // Shared score rule (run-sov): named / answers that came back.
      sov: answered > 0 ? Math.round((mentions / answered) * 100) : 0,
      messages: rows.filter(r => r.error).map(r => r.errorMessage ?? (typeof r.error === 'string' ? r.error : '')),
      notShown: rows.filter(r => !r.error && r.noAnswer === true).length,
    };
  }
  const st = platformStat(run, engine);
  if (!st) return null;
  return { total: st.total, answered: Math.max(0, st.total - st.errors), mentions: 0, sov: Math.round(st.sov), messages: [], notShown: 0 };
}

/**
 * The stored error that explains an engine's failed calls. When this scan
 * only kept "we stopped asking" (the key was already blocked before the
 * first call), the provider's own words from the newest earlier scan that
 * has them are used instead, as long as they are a key, credit or model
 * rejection: the same kind of stop.
 */
function failureMessage(engine: string, messages: unknown[], earlier: RunLike[]): string {
  const now = pickFailureMessage(messages);
  if (now && !isBreakerMessage(now)) return now;
  if (!now) return now;
  for (let i = earlier.length - 1; i >= 0; i--) {
    const old = engineInRun(earlier[i], engine);
    if (!old || old.messages.length === 0) continue;
    const msg = pickFailureMessage(old.messages);
    if (!msg || isBreakerMessage(msg)) continue;
    const kind = classifyFailure(engine, msg).kind;
    if (kind === 'credits' || kind === 'auth' || kind === 'model') return msg;
  }
  return now;
}

/**
 * One summary per engine present in the latest scan, best first; engines
 * with no answers last. `runs` is every run oldest first, for sparklines.
 */
export function summarizeEngines(lastRun: RunLike, prevRun: RunLike, runs: RunLike[] = []): EngineSummary[] {
  const present = new Set<string>();
  for (const r of resultsOf(lastRun)) {
    const e = canonicalEngine(r.platform);
    if (e) present.add(e);
  }
  if (present.size === 0 && lastRun && lastRun.platforms && typeof lastRun.platforms === 'object') {
    for (const k of Object.keys(lastRun.platforms as object)) {
      const e = canonicalEngine(k);
      if (e) present.add(e);
    }
  }
  const out: EngineSummary[] = [];
  for (const name of ALL_ENGINES) {
    if (!present.has(name)) continue;
    const cur = engineInRun(lastRun, name);
    if (!cur) continue;
    const prev = prevRun ? engineInRun(prevRun, name) : null;
    const prevOk = !!prev && prev.answered > 0;
    const spark = runs
      .map(r => engineInRun(r, name))
      .filter((v): v is NonNullable<typeof v> => !!v && v.answered > 0)
      .map(v => v.sov)
      .slice(-13);
    const noAnswers = cur.total > 0 && cur.answered === 0;
    const failed = cur.total - cur.answered;
    const partial = !noAnswers && cur.total > 0 && failed / cur.total > PARTIAL_FAILURE_SHARE;
    const why = noAnswers || partial ? failureMessage(name, cur.messages, runs.filter(r => r !== lastRun)) : '';
    out.push({
      name,
      state: noAnswers ? 'no-answers' : 'ok',
      total: cur.total,
      answered: cur.answered,
      failed,
      mentions: cur.mentions,
      sov: cur.sov,
      delta: prevOk && !noAnswers ? cur.sov - (prev as { sov: number }).sov : 0,
      hasPrev: prevOk,
      spark,
      failure: noAnswers ? classifyFailure(name, why)
        : partial ? classifyFailure(name, why, { failed, total: cur.total }) : null,
      partial,
      notShown: cur.notShown,
    });
  }
  return sortEngines(out);
}

/** Best score first; engines without answers after every engine with them. */
export function sortEngines(list: EngineSummary[]): EngineSummary[] {
  const rank = (e: EngineSummary) => (e.state === 'ok' ? 0 : 1);
  return [...list].sort((a, b) => rank(a) - rank(b) || b.sov - a.sov || ALL_ENGINES.indexOf(a.name) - ALL_ENGINES.indexOf(b.name));
}

/**
 * The engines a brand scans today: its own selection, else the plan default,
 * capped to the plan's LLM limit (Google AI engines don't count toward it).
 */
export function trackedEngines(brandPlatforms: unknown, plan: string): { tracked: Set<string>; allowed: Set<string> } {
  const limit = (PLAN_LIMITS[plan] || PLAN_LIMITS.free).platforms;
  const planDefault = getPlanPlatforms(plan);
  const selected = Array.isArray(brandPlatforms) && brandPlatforms.length > 0
    ? (brandPlatforms as unknown[]).map(canonicalEngine).filter((e): e is string => !!e)
    : planDefault;
  const tracked = new Set(capPlatformsForPlan(selected, limit));
  // What the plan would allow if the user picked it: every Google AI engine,
  // and every LLM while the plan has room for it among their picks.
  const allowed = new Set<string>(ALL_ENGINES.filter(e => isGoogleAiEngine(e) || limit >= 5 || tracked.has(e)));
  return { tracked, allowed };
}

/**
 * When an engine with no answers is no longer scanned for the brand, that is
 * the reason, not a provider failure: say "Not in your plan" or "Not tracked".
 */
export function applyEngineAccess(list: EngineSummary[], access: { tracked: Set<string>; allowed: Set<string> }): EngineSummary[] {
  return list.map(e => {
    if (e.state !== 'no-answers' || access.tracked.has(e.name)) return e;
    if (!access.allowed.has(e.name)) {
      return { ...e, state: 'not-in-plan', failure: { kind: 'unknown', detail: e.failure?.detail || '', text: `${e.name} is not included in your plan, so it was not asked.` } };
    }
    return { ...e, state: 'not-tracked', failure: { kind: 'unknown', detail: e.failure?.detail || '', text: `${e.name} is not one of the engines you track for this brand.` } };
  });
}

/** "No AI Overview shown for 11 of 20 questions": a real Google result, not a failure. */
export function notShownNote(e: { name: string; notShown?: number; total: number }): string {
  const n = e.notShown || 0;
  if (n <= 0) return '';
  const what = e.name === 'Google AI Overview' ? 'No AI Overview shown' : `No ${e.name} answer shown`;
  return `${what} for ${n} of ${e.total} ${e.total === 1 ? 'question' : 'questions'}`;
}

/** Short card label for a state that has no score. */
export function engineStateLabel(state: EngineState): string {
  if (state === 'not-in-plan') return 'Not in your plan';
  if (state === 'not-tracked') return 'Not tracked';
  return 'No answers in last scan';
}

/** The best engine: the top real score, only when it has a score above 0. */
export function bestEngine(list: EngineSummary[]): EngineSummary | null {
  const ok = list.filter(e => e.state === 'ok');
  if (ok.length < 2) return null;
  const top = [...ok].sort((a, b) => b.sov - a.sov)[0];
  return top.sov > 0 ? top : null;
}

/**
 * The weakest engine, only among engines that answered, and only when it
 * sits well below the rest (10+ points and under 60% of their average).
 */
export function weakestEngine(list: EngineSummary[]): EngineSummary | null {
  const ok = list.filter(e => e.state === 'ok');
  if (ok.length < 2) return null;
  const weakest = [...ok].sort((a, b) => a.sov - b.sov)[0];
  const others = ok.filter(e => e !== weakest);
  const avg = others.reduce((s, e) => s + e.sov, 0) / others.length;
  return avg - weakest.sov >= 10 && weakest.sov < avg * 0.6 ? weakest : null;
}
