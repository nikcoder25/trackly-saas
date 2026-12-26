/**
 * ChatGPT answers read from the real ChatGPT app, for tracking scans.
 *
 * Scans used to ask the OpenAI API with no web search. That model answers
 * from training data, so small local businesses scored a false 0% while the
 * real ChatGPT listed them first.
 *
 * Litescrape ($0.00015 an answer) is asked first. If it fails, DataForSEO's
 * LLM Scraper ($0.004) reads the same app. There is deliberately no fallback
 * to the offline API: an offline guess is not a measurement, so when both
 * fail the question is recorded as failed and left out of the score.
 */
import { logger } from './logger';
import { decodeHtmlEntities } from './geo-audit-utils';
import { chatGptChat, litescrapeConfigured, LITESCRAPE_CALL_USD } from './litescrape';
import { dataForSeoAuthHeader, dataForSeoCredentials } from './dataforseo-auth';

const PATH = '/ai_optimization/chat_gpt/llm_scraper/live/advanced';
const API_BASE = 'https://api.dataforseo.com/v3';
const OK = 20000;

/** Model label stored on results, and the cache-key model for these answers. */
export const CHATGPT_APP_MODEL = 'chatgpt-app';

/** USD per DataForSEO answer, for the cost ledger. */
export const CHATGPT_DFS_CALL_USD = 0.004;

/** On when either reader has a key. CHATGPT_VIA_APP=false goes back to the OpenAI API. */
export function chatGptAppEnabled(): boolean {
  return process.env.CHATGPT_VIA_APP !== 'false'
    && (!!process.env.LITESCRAPE_API_KEY || !!dataForSeoCredentials());
}

/** The scraper searches from a country; the question itself names the city. */
export function chatGptAppCountry(city?: string | null): string {
  const c = (city || '').toLowerCase();
  if (/\b(uk|united kingdom|england|scotland|wales|northern ireland)\b/.test(c) && !/new england/.test(c)) return 'United Kingdom';
  if (/\bcanada\b/.test(c)) return 'Canada';
  if (/\baustralia\b/.test(c)) return 'Australia';
  if (/\bindia\b/.test(c)) return 'India';
  if (/\bgermany\b/.test(c)) return 'Germany';
  return 'United States';
}

interface Source { url?: string }
interface Item {
  type?: string;
  title?: string;
  markdown?: string;
  sources?: Source[] | null;
  items?: Item[] | null;
}
interface ScraperResult {
  items?: Item[] | null;
  sources?: Source[] | null;
  fan_out_queries?: string[] | null;
}

function cleanMarkdown(md: string): string {
  return decodeHtmlEntities(md)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    // The scraper escapes punctuation ("1\. Name"), which hides list numbers.
    .replace(/\\([\\`*_{}[\]()#+\-.!:&|>~$])/g, '$1');
}

function cleanUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.searchParams.get('utm_source') === 'chatgpt.com') u.searchParams.delete('utm_source');
    return u.toString();
  } catch {
    return url;
  }
}

export interface ChatGptAppAnswer { text: string; citations: string[]; fanout?: string[]; costUsd?: number }

export function parseChatGptApp(r: ScraperResult | null | undefined): ChatGptAppAnswer {
  const parts: string[] = [];
  const cards: string[] = [];
  const links = new Set<string>();
  const addSources = (list?: Source[] | null) => {
    for (const s of list || []) if (s?.url) links.add(cleanUrl(s.url));
  };
  for (const it of r?.items || []) {
    addSources(it?.sources);
    if (it?.type === 'chat_gpt_images') continue;
    if (it?.type === 'chat_gpt_local_businesses') {
      for (const b of it.items || []) if (b?.title) cards.push(b.title);
    } else if (it?.markdown) {
      parts.push(cleanMarkdown(it.markdown).trim());
    }
  }
  addSources(r?.sources);
  let text = parts.filter(Boolean).join('\n\n');
  // Business cards are part of what the user sees; add the ones the prose left out.
  const missing = cards.filter((c) => !text.toLowerCase().includes(c.toLowerCase()));
  if (missing.length) text = [text, ...missing.map((c) => `- ${c}`)].filter(Boolean).join('\n');
  const fanout = Array.isArray(r?.fan_out_queries)
    ? r.fan_out_queries.filter((q): q is string => typeof q === 'string' && !!q.trim())
    : undefined;
  return { text: text.trim(), citations: [...links], ...(fanout ? { fanout } : {}) };
}

function fail(message: string, flags: { isTransient?: boolean; isRateLimit?: boolean; budgetExhausted?: boolean } = {}): Error {
  return Object.assign(new Error(`ChatGPT answer service: ${message}`), flags);
}

async function viaDataForSeo(query: string, city?: string | null, signal?: AbortSignal): Promise<ChatGptAppAnswer> {
  const authorization = dataForSeoAuthHeader();
  if (!authorization) throw fail('DataForSEO is not configured', { budgetExhausted: true });
  const timeout = AbortSignal.timeout(Number(process.env.CHATGPT_DFS_TIMEOUT_MS) || 90_000);
  const res = await fetch(`${API_BASE}${PATH}`, {
    method: 'POST',
    headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify([{
      // DataForSEO decodes %xx and turns "+" into a space.
      keyword: query.slice(0, 2000).replace(/%/g, '%25').replace(/\+/g, '%2B'),
      location_name: chatGptAppCountry(city),
      language_code: 'en',
    }]),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) {
    throw fail(`HTTP ${res.status}`, {
      isRateLimit: res.status === 429,
      isTransient: res.status === 429 || res.status >= 500,
      budgetExhausted: res.status === 402,
    });
  }
  const body = await res.json() as {
    status_code?: number; status_message?: string;
    tasks?: Array<{ status_code?: number; status_message?: string; result?: ScraperResult[] | null }>;
  };
  const task = body.tasks?.[0];
  const code = body.status_code !== OK ? body.status_code : task?.status_code;
  if (code !== OK) {
    const said = (body.status_code !== OK ? body.status_message : task?.status_message) || `status ${code}`;
    throw fail(said, { isTransient: (code || 0) >= 50000, budgetExhausted: code === 40200 || code === 40210 });
  }
  const answer = parseChatGptApp(task?.result?.[0]);
  // ChatGPT always writes something. Empty is a broken read, not "not named".
  if (!answer.text) throw fail('returned an empty answer', { isTransient: true });
  return answer;
}

/** A failure slower than this is not worth asking Litescrape again: the scan's time per question is limited. */
const QUICK_FAIL_MS = 30_000;

async function viaLitescrape(query: string, signal?: AbortSignal): Promise<ChatGptAppAnswer> {
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    try {
      const a = await chatGptChat(query, signal);
      if (a.empty) throw fail('returned an empty answer', { isTransient: true });
      return { text: a.text, citations: a.citations.map(cleanUrl), costUsd: LITESCRAPE_CALL_USD };
    } catch (e) {
      const accountProblem = !!(e as { budgetExhausted?: boolean }).budgetExhausted;
      if (signal?.aborted || accountProblem || attempt >= 1 || Date.now() - started > QUICK_FAIL_MS) throw e;
    }
  }
}

export async function askChatGptApp(query: string, city?: string | null, signal?: AbortSignal): Promise<ChatGptAppAnswer> {
  let first: unknown;
  if (litescrapeConfigured()) {
    try {
      return await viaLitescrape(query, signal);
    } catch (e) {
      if (signal?.aborted || !dataForSeoCredentials()) throw e;
      first = e;
    }
  }
  if (first) logger.warn('[chatgpt_app.dataforseo_fallback]', { errorMessage: String((first as Error).message || '').slice(0, 240) });
  return { ...(await viaDataForSeo(query, city, signal)), costUsd: CHATGPT_DFS_CALL_USD };
}
