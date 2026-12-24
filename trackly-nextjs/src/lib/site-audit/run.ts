/**
 * Runs one site audit, in slices.
 *
 * processSiteAudit(id) takes the audit, works on it for a bounded time and
 * either finishes it or hands it back to the queue for the next slice. An
 * audit therefore survives a deploy or a crash: its pages and its crawl
 * state are in the database, and whoever takes it next carries on.
 *
 * It always ends as done, partial or failed with a plain reason:
 *   - the site cannot be opened               failed, at once
 *   - the crawl is cut (cap, time, blocking)   partial, with what was read
 *   - an unexpected error                      partial when pages were read, else failed
 *   - the worker dies                          the sweeper (lib/site-audit/auto)
 *                                              picks it up or closes it
 *
 * No AI engine is called and no credits are spent: plain GET and HEAD
 * requests of the site's own public pages.
 */
import { logger } from '@/lib/logger';
import { safeFetch } from '@/lib/safe-fetch';
import { pageKinds, runChecks, type AuditContext, type CwvResult, type SiteData } from './checks';
import { fixFirst, pageIssueCounts, summarize } from './score';
import { checkImages, checkOutbound, crawlStep, pagesKnown, startCrawl, type CrawlDeps, type CrawlState, type Fetcher, type ImageInfo, type PageResult } from './crawler';
import { CWV_NO_KEY, measureCwv, pageSpeedEnabled } from './cwv';
import { SITE_AUDIT_MAX_IMAGES, SITE_AUDIT_MAX_OUTBOUND, SITE_AUDIT_PAGE_CAP, SITE_AUDIT_RULES, SITE_AUDIT_UA } from './constants';
import {
  claimSiteAudit, countPages, failSiteAudit, finishSiteAudit, heartbeat, loadContext, loadPageFacts, pauseSiteAudit,
  rawAudit, saveProgress, savePage, targetOf, type StoredSummary,
} from './store';

export const CRAWL_GUARD_REASON = 'Site audits are switched off on this server (test mode), so no website was read.';

/** True when this process must not read any website (unit tests, the local e2e server). */
export const crawlGuardOn = () => process.env.LIVESOV_CRAWL_GUARD === 'fail';

const liveFetcher: Fetcher = async (url, o) => {
  if (crawlGuardOn()) throw new Error('Site audit fetch attempted while LIVESOV_CRAWL_GUARD=fail');
  return safeFetch(url, {
    method: o.method,
    timeoutMs: o.timeoutMs,
    maxBytes: o.maxBytes,
    followRedirects: !!o.follow,
    maxRedirects: 5,
    headers: { 'User-Agent': o.ua || SITE_AUDIT_UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' },
  });
};

export const liveDeps = (): CrawlDeps => ({
  fetcher: liveFetcher,
  sleep: ms => new Promise(r => setTimeout(r, ms)),
  now: () => Date.now(),
});

export interface ProcessOptions {
  /** How long this slice may read pages, in ms. */
  budgetMs?: number;
  /** Network access; the tests pass a fetcher that only reaches a local fixture server. */
  deps?: CrawlDeps;
  /** Skip the optional Core Web Vitals request (tests). */
  measureSpeed?: (url: string) => Promise<{ cwv: CwvResult | null; note?: string }>;
  /** Business details, for tests that do not seed a client. */
  context?: AuditContext;
}

export type ProcessResult = 'finished' | 'more' | 'skipped';

function uniqueCapped(lists: string[][], cap: number): string[] {
  const out = new Set<string>();
  for (const l of lists) for (const u of l) { if (out.size >= cap) return [...out]; out.add(u); }
  return [...out];
}

/** Build the results from the stored pages and close the audit. */
async function analyseAndFinish(id: string, state: CrawlState, extra: { outbound: Record<string, number> | null; images: Record<string, ImageInfo> | null; cwv: CwvResult | null; cwvNote?: string; context?: AuditContext; stop?: string | null }): Promise<void> {
  const audit = await rawAudit(id);
  if (!audit) return;
  const pages = await loadPageFacts(id);
  const ctx = extra.context ?? await loadContext(await targetOf(audit));
  if (extra.stop !== undefined) state.stop = extra.stop;
  const data: SiteData = { ctx, state, pages, outbound: extra.outbound, images: extra.images, cwv: extra.cwv, cwvNote: extra.cwvNote };
  const checks = runChecks(data);
  const summary: StoredSummary = {
    ...summarize(checks),
    rules: SITE_AUDIT_RULES,
    checks,
    fixFirst: fixFirst(checks).map(c => c.id),
    pagesRead: pages.length,
    pageCap: SITE_AUDIT_PAGE_CAP,
    sitemapPages: state.sitemap.count,
  };
  await finishSiteAudit(id, { status: state.stop ? 'partial' : 'done', reason: state.stop, summary, pageCounts: pageIssueCounts(checks), kinds: pageKinds(data) });
}

/**
 * Close an audit that cannot go on, with whatever it has: partial when pages
 * were read, failed otherwise. Used after an unexpected error and by the sweeper.
 */
export async function closeWithWhatItHas(id: string, why: string): Promise<void> {
  try {
    const audit = await rawAudit(id);
    if (!audit || !['queued', 'running'].includes(audit.status)) return;
    const n = await countPages(id);
    if (audit.state && n > 0) {
      await analyseAndFinish(id, audit.state, { outbound: null, images: null, cwv: null, cwvNote: 'Not measured: the audit stopped early.', stop: `${why} ${n} ${n === 1 ? 'page was' : 'pages were'} checked before that.` });
      return;
    }
    await failSiteAudit(id, why, 'stopped');
  } catch (e) {
    logger.error('site_audit.close_failed', { id, err: (e as Error).message });
    try { await failSiteAudit(id, why, 'stopped'); } catch { /* the sweeper tries again */ }
  }
}

/** Work on one audit for one slice. Never throws. */
export async function processSiteAudit(id: string, opts: ProcessOptions = {}): Promise<ProcessResult> {
  let claimed;
  try { claimed = await claimSiteAudit(id); } catch (e) { logger.error('site_audit.claim_failed', { id, err: (e as Error).message }); return 'skipped'; }
  if (!claimed) return 'skipped';

  if (!opts.deps && crawlGuardOn()) { await failSiteAudit(id, CRAWL_GUARD_REASON, 'guard'); return 'finished'; }
  const deps = opts.deps ?? liveDeps();
  const deadline = deps.now() + (opts.budgetMs ?? 240_000);
  const beat = setInterval(() => { heartbeat(id).catch(() => {}); }, 30_000);
  if (typeof beat === 'object' && 'unref' in beat) beat.unref();

  try {
    let state = claimed.state;
    // Keep the checker name the site answered to for the whole audit.
    if (state?.ua) deps.ua = state.ua;
    let stored = claimed.pagesDone;
    const sink = async (p: PageResult) => {
      await savePage(id, p.facts, p.report);
      stored++;
      if (stored % 5 === 0 && state) await saveProgress(id, { state, pagesDone: stored, pagesTotal: pagesKnown(state, deps.pageCap) });
    };

    if (!state) {
      const start = await startCrawl(claimed.domain, deps);
      if (!start.ok) { await failSiteAudit(id, start.reason, start.cause); return 'finished'; }
      state = start.state;
      await savePage(id, start.home.facts, start.home.report);
      stored = 1;
      await saveProgress(id, { state, phase: 'reading', pagesDone: stored, pagesTotal: pagesKnown(state, deps.pageCap) });
    }

    if (!state.done) {
      const finished = await crawlStep(state, deps, sink, () => deps.now() >= deadline);
      if (!finished) { await pauseSiteAudit(id, state, stored, pagesKnown(state, deps.pageCap)); return 'more'; }
    }
    stored = await countPages(id);
    await saveProgress(id, { state, phase: 'links', pagesDone: stored, pagesTotal: stored });

    const pages = await loadPageFacts(id);
    const live = pages.filter(p => p.status === 200 && p.html);
    const outbound = await checkOutbound(uniqueCapped(live.map(p => p.outLinks), SITE_AUDIT_MAX_OUTBOUND), deps);
    await saveProgress(id, { phase: 'images' });
    const images = await checkImages(uniqueCapped(live.map(p => p.imgSrcs), SITE_AUDIT_MAX_IMAGES), deps);
    await saveProgress(id, { phase: 'scoring' });
    const speed = opts.measureSpeed ? await opts.measureSpeed(state.home)
      : pageSpeedEnabled() && !crawlGuardOn() ? await measureCwv(state.home) : { cwv: null, note: CWV_NO_KEY };

    await analyseAndFinish(id, state, { outbound, images, cwv: speed.cwv, cwvNote: speed.note, context: opts.context });
    return 'finished';
  } catch (e) {
    logger.error('site_audit.slice_failed', { id, err: (e as Error).message });
    await closeWithWhatItHas(id, 'The audit hit an unexpected error and stopped.');
    return 'finished';
  } finally {
    clearInterval(beat);
  }
}

/** Run an audit to its end in this process, slice after slice. Never throws. */
export async function runSiteAuditToEnd(id: string, opts: ProcessOptions = {}): Promise<void> {
  for (let i = 0; i < 12; i++) {
    const r = await processSiteAudit(id, opts);
    if (r !== 'more') return;
  }
}
