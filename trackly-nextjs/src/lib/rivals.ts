/**
 * Rivals for the v3 Competitors area. Pure functions, unit tested in
 * tests/rivals.test.ts; the API routes only load rows and call these.
 *
 * Two different numbers, never under one name:
 *   - "Named in answers": answers that named the business / answers that
 *     came back (run-sov's scoreAnswers rule, failed answers out).
 *   - "Share vs rivals": the business's mentions against the mentions of
 *     the brand plus every tracked rival in the same answers (adds to 100).
 *
 * Rival mentions are counted at read time from the stored answer text with
 * the current matcher (domain AND business name), so fixing a rival's name
 * changes the next read without a scan, without credits, and without
 * rewriting any stored answer.
 */
import { buildBrandMatcher, detectCompetitors, rivalHost } from './parser';
import { computeShareOfVoice, isFailedAnswer } from './run-sov';
import { canonicalEngine, ALL_ENGINES } from './engine-status';
import { isNonCompetitorHost } from './non-competitor-hosts';
import { siteOf, hostOf, DIRECTORY_SITES } from './source-type';

/* ─────────────────────────── names ─────────────────────────── */

/** A tracked rival saved as a web address rather than a business name. */
export function isWebAddress(value: string): boolean {
  const v = String(value || '').trim();
  return !!rivalHost(v) || /^[a-z][a-z0-9+.-]*:\/\//i.test(v) || /\/$/.test(v);
}

/** The owner's name for a rival, if they gave one. */
export function rivalName(value: string, names: Record<string, string> | null | undefined): string {
  const n = names && typeof names[value] === 'string' ? names[value].trim() : '';
  return n;
}

/**
 * What a tracked rival is called everywhere: the saved business name exactly
 * as typed, else the plain web address. A name is never guessed from a domain.
 */
export function rivalDisplay(value: string, names: Record<string, string> | null | undefined): string {
  return rivalName(value, names) || cleanRivalValue(value);
}

/** Saved names from a brand object, or {} when none are stored. */
export function savedRivalNames(brand: unknown): Record<string, string> {
  const n = (brand as { competitorNames?: unknown } | null | undefined)?.competitorNames;
  return n && typeof n === 'object' && !Array.isArray(n) ? n as Record<string, string> : {};
}

/** Saved as a web address and no business name given yet. */
export function needsName(value: string, names: Record<string, string> | null | undefined): boolean {
  return isWebAddress(value) && !rivalName(value, names);
}

/** "bryant.com/en/us" from any saved form, for display. */
export function cleanRivalValue(value: string): string {
  if (!isWebAddress(value)) return String(value || '').trim();
  return String(value || '').trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^www\./i, '')
    .replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase() || String(value || '');
}

/**
 * Clean and validate a names map from a request. Keys must be tracked
 * rivals; empty names are dropped; names are capped at 80 characters.
 */
export function sanitizeRivalNames(input: unknown, competitors: string[]): Record<string, string> | { error: string } {
  if (input == null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'competitorNames must be an object' };
  const out: Record<string, string> = {};
  const tracked = new Set(competitors);
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!tracked.has(k)) continue;
    if (v == null) continue;
    if (typeof v !== 'string') return { error: 'Each rival name must be text' };
    const name = v.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (name) out[k] = name;
  }
  return out;
}

/* ─────────────────────────── not-rivals rule ─────────────────────────── */

export type NotRivalReason = 'directory' | 'booking' | 'news' | 'maker' | 'own';

/** One sentence per reason, shown next to each host in the Not rivals group. */
export const NOT_RIVAL_REASON: Record<NotRivalReason, string> = {
  directory: 'Directory, review or social site',
  booking: 'Booking or scheduling page',
  news: 'News or media site',
  maker: 'Equipment brand or retailer',
  own: 'Your own site',
};

/** The rule, in the words the page shows. */
export const NOT_RIVALS_RULE = 'Equipment brands, retailers, directories, review sites, booking pages and news sites are sources, not rivals.';

const BOOKING_LABEL = /^(book|booking|bookings|schedule|scheduling|appointments?|portal|pay|payments|app|secure|my|customer|client|clients)$/;
const BOOKING_PLATFORMS = [
  'housecallpro.com', 'servicetitan.com', 'calendly.com', 'getjobber.com', 'jobber.com', 'schedulicity.com',
  'vagaro.com', 'acuityscheduling.com', 'setmore.com', 'square.site', 'squareup.com', 'booksy.com', 'opentable.com',
  'zocdoc.com', 'servicefusion.com', 'fieldedge.com', 'workiz.com', 'kickserv.com', 'markate.com', 'simplybook.me',
];
const NEWS_LABEL = /^(news|markets|finance|money|press|media|stocks|investor|investors|ir)$/;
const NEWS_SITES = [
  'financialcontent.com', 'todayshomeowner.com', 'thisoldhouse.com', 'bobvila.com', 'familyhandyman.com', 'hgtv.com',
  'consumerreports.org', 'usatoday.com', 'nytimes.com', 'washingtonpost.com', 'apnews.com', 'reuters.com',
  'bloomberg.com', 'cnbc.com', 'businessinsider.com', 'investopedia.com', 'nerdwallet.com', 'thespruce.com',
  'bhg.com', 'architecturaldigest.com', 'marketwatch.com', 'globenewswire.com', 'businesswire.com', 'einpresswire.com',
  'newswire.com', 'accesswire.com', 'fool.com', 'kiplinger.com', 'cnet.com', 'theverge.com', 'wired.com',
  'homeguide.com', 'fixr.com', 'modernize.com', 'forbes.com', 'bankrate.com', 'lendingtree.com', 'realtor.com',
];
const NEWS_WORD = /(news|times|gazette|tribune|herald|magazine|journal|chronicle|courier|dispatch|observer|ledger)$/;
const MAKERS = [
  'lennox', 'carrier', 'trane', 'rheem', 'goodman', 'goodmanmfg', 'amana', 'amana-hac', 'daikin', 'daikincomfort',
  'mitsubishicomfort', 'mitsubishielectric', 'york', 'ruud', 'bryant', 'americanstandardair', 'heil-hvac', 'tempstar',
  'coleman', 'payne', 'fujitsugeneral', 'lg', 'samsung', 'honeywell', 'honeywellhome', 'resideo', 'nest', 'ecobee',
  'kohler', 'moen', 'delta', 'deltafaucet', 'aosmith', 'hotwater', 'bradfordwhite', 'navien', 'navieninc', 'rinnai',
  'generac', 'boschhomecomfort', 'bosch-home', 'whirlpool', 'geappliances', 'homedepot', 'lowes', 'amazon', 'walmart',
  'ferguson', 'supplyhouse', 'acwholesalers', 'grainger',
];

/** Registrable-ish base: the label before the public suffix ("lennox" for www.lennox.com). */
function baseLabel(host: string): string {
  const parts = host.split('.');
  if (parts.length >= 3 && /^(co|com|org|net|gov|ac)$/.test(parts[parts.length - 2])) return parts[parts.length - 3];
  return parts.length >= 2 ? parts[parts.length - 2] : host;
}

function endsWithSite(host: string, site: string): boolean {
  return host === site || host.endsWith('.' + site);
}

/**
 * Why a cited host is not a rival, or null when it may be one. The owner
 * can move any host back to rivals (overrides[host] === 'rival').
 */
export function notRivalReason(rawHost: string, ownHost = '', overrides: Record<string, string> | null = null): NotRivalReason | null {
  const host = hostOf(rawHost);
  if (!host) return null;
  const site = siteOf(host);
  const own = siteOf(ownHost);
  if (own && site === own) return 'own';
  if (overrides && (overrides[host] === 'rival' || overrides[site] === 'rival')) return null;
  const labels = host.split('.');
  const first = labels[0];
  const base = baseLabel(host);
  if (BOOKING_PLATFORMS.some(s => endsWithSite(host, s))) return 'booking';
  if (labels.length >= 3 && BOOKING_LABEL.test(first)) return 'booking';
  if (NEWS_SITES.some(s => endsWithSite(host, s))) return 'news';
  if (labels.length >= 3 && NEWS_LABEL.test(first)) return 'news';
  if (NEWS_WORD.test(base)) return 'news';
  // Same directory list the Sources page uses (lib/source-type), plus the
  // shared non-competitor hosts (social, gov, big platforms).
  if (DIRECTORY_SITES.has(site) || isNonCompetitorHost(host)) return 'directory';
  if (MAKERS.includes(base)) return 'maker';
  return null;
}

/* ─────────────────────────── board ─────────────────────────── */

export interface AnswerRow {
  platform?: unknown;
  mentioned?: unknown;
  error?: unknown;
  errorMessage?: unknown;
  /** Full answer text (raw), else the display copy. */
  text?: string | null;
}

export interface Named { found: number; answered: number; pct: number | null }

export interface BoardRow {
  key: string;
  /** What the page shows: the owner's name, else the cleaned web address. */
  label: string;
  value: string;
  host: string;
  me: boolean;
  needsName: boolean;
  named: Named;
  perEngine: Record<string, Named>;
  /** Share vs rivals, null until every rival has a usable name. */
  share: number | null;
  mentions: number;
}

export interface Board {
  engines: string[];
  rows: BoardRow[];
  answered: number;
  failed: number;
  /** Rivals saved as web addresses with no business name yet. */
  needNames: string[];
  shareReady: boolean;
}

function named(found: number, answered: number): Named {
  return { found, answered, pct: answered > 0 ? Math.round((found / answered) * 100) : null };
}

/**
 * Score the brand and every tracked rival on one scan's answers. The brand
 * uses the stored `mentioned` flag (the same number the Overview shows); a
 * rival is matched in the answer text by its domain and its business name.
 */
export function buildBoard(input: {
  brandName: string;
  website?: string;
  competitors: string[];
  competitorNames?: Record<string, string> | null;
  answers: AnswerRow[];
}): Board {
  const names = input.competitorNames || {};
  const competitors = input.competitors.filter(c => typeof c === 'string' && c.trim());
  const matcher = buildBrandMatcher({ name: input.brandName || '', website: input.website, competitors, competitorNames: names });
  const engineSet = new Set<string>();
  const brandEng: Record<string, { f: number; a: number }> = {};
  const compEng: Record<string, Record<string, { f: number; a: number }>> = {};
  for (const c of competitors) compEng[c] = {};
  let answered = 0, failed = 0, brandFound = 0;
  const compFound: Record<string, number> = Object.fromEntries(competitors.map(c => [c, 0]));
  for (const r of input.answers) {
    const eng = canonicalEngine(r.platform);
    if (!eng) continue;
    engineSet.add(eng);
    brandEng[eng] ??= { f: 0, a: 0 };
    for (const c of competitors) compEng[c][eng] ??= { f: 0, a: 0 };
    if (isFailedAnswer(r as { error?: unknown; errorMessage?: unknown })) { failed++; continue; }
    answered++;
    brandEng[eng].a++;
    if (r.mentioned) { brandFound++; brandEng[eng].f++; }
    const hits = new Set(r.text ? detectCompetitors(String(r.text), matcher) : []);
    for (const c of competitors) {
      compEng[c][eng].a++;
      if (hits.has(c)) { compFound[c]++; compEng[c][eng].f++; }
    }
  }
  const engines = ALL_ENGINES.filter(e => engineSet.has(e));
  const needNames = competitors.filter(c => needsName(c, names));
  const shareReady = competitors.length > 0 && needNames.length === 0;
  const ME = '\u0000you';
  const shares = computeShareOfVoice({ [ME]: brandFound, ...compFound });
  const per = (m: Record<string, { f: number; a: number }>) =>
    Object.fromEntries(engines.map(e => [e, named(m[e]?.f || 0, m[e]?.a || 0)]));
  const rows: BoardRow[] = [
    {
      key: ME, label: input.brandName || 'Your brand', value: '', host: rivalHost(input.website || ''), me: true, needsName: false,
      named: named(brandFound, answered), perEngine: per(brandEng), share: shareReady ? shares[ME] ?? 0 : null, mentions: brandFound,
    },
    ...competitors.map(c => ({
      key: c, label: rivalName(c, names) || cleanRivalValue(c), value: c, host: rivalHost(c), me: false,
      needsName: needsName(c, names), named: named(compFound[c], answered), perEngine: per(compEng[c]),
      share: shareReady ? shares[c] ?? 0 : null, mentions: compFound[c],
    })),
  ];
  return { engines, rows, answered, failed, needNames, shareReady };
}

/** Rows sorted for the leaderboard: brand first, then rivals by how often AI names them. */
export function sortBoard(rows: BoardRow[]): BoardRow[] {
  return [...rows].sort((a, b) => Number(b.me) - Number(a.me) || (b.named.pct ?? -1) - (a.named.pct ?? -1) || a.label.localeCompare(b.label));
}

/* ─────────────────────────── discovered rivals ─────────────────────────── */

export interface Discovered { host: string; count: number }
export interface NotRival extends Discovered { reason: NotRivalReason; why: string }

/**
 * Split hosts AI cited into possible rivals and not rivals. Hosts already
 * tracked (by host) and the brand's own site are left out of both.
 */
export function splitDiscovered(
  counts: Record<string, number>,
  opts: { ownHost?: string; tracked: string[]; overrides?: Record<string, string> | null },
): { rivals: Discovered[]; notRivals: NotRival[] } {
  // One row per site, merged the way the Sources page merges them
  // (lib/source-type siteOf: www.aireserv.com and aireserv.com are one).
  const own = siteOf(opts.ownHost || '');
  const ownLabel = own.split('.')[0] || '';
  const tracked = new Set(opts.tracked.map(t => siteOf(rivalHost(t) || t)).filter(Boolean));
  const bySite = new Map<string, { count: number; hosts: Map<string, number> }>();
  for (const [h, n] of Object.entries(counts)) {
    const host = hostOf(h);
    const site = siteOf(host);
    if (!site || !site.includes('.')) continue;
    const e = bySite.get(site) || { count: 0, hosts: new Map<string, number>() };
    const c = Number(n) || 0;
    e.count += c;
    e.hosts.set(host, (e.hosts.get(host) || 0) + c);
    bySite.set(site, e);
  }
  const rivals: Discovered[] = [];
  const notRivals: NotRival[] = [];
  for (const [site, e] of bySite) {
    if (e.count <= 0 || tracked.has(site)) continue;
    // Sister domains of the brand's own site (acme.com / acme.net) are not rivals either.
    if (own && (site === own || (ownLabel.length >= 6 && site.split('.')[0] === ownLabel))) continue;
    // A site is not a rival when the site itself is, or when every cited
    // host of it is (book.someco.com alone is a booking page).
    const moved = !!opts.overrides && [site, ...e.hosts.keys()].some(h => opts.overrides![h] === 'rival');
    let reason = moved ? null : notRivalReason(site, own, opts.overrides || null);
    if (!reason && !moved) {
      const reasons = [...e.hosts.keys()].map(h => notRivalReason(h, own, opts.overrides || null));
      if (reasons.every(Boolean)) reason = reasons[0];
    }
    const top = [...e.hosts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const host = reason === 'booking' || reason === 'news' ? top : site;
    if (reason) notRivals.push({ host, count: e.count, reason, why: NOT_RIVAL_REASON[reason] });
    else rivals.push({ host: site, count: e.count });
  }
  const byCount = (a: Discovered, b: Discovered) => b.count - a.count || a.host.localeCompare(b.host);
  return { rivals: rivals.sort(byCount), notRivals: notRivals.sort(byCount) };
}

/** Clean overrides from a request: host -> 'rival'. */
export function sanitizeHostOverrides(input: unknown): Record<string, 'rival'> | { error: string } {
  if (input == null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'rivalHostOverrides must be an object' };
  const out: Record<string, 'rival'> = {};
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > 200) return { error: 'Too many rival overrides' };
  for (const [k, v] of entries) {
    const host = k.toLowerCase().trim().replace(/^www\./, '');
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || host.length > 200) continue;
    if (v === 'rival') out[host] = 'rival';
  }
  return out;
}
