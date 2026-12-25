/**
 * What the site audit reads from one page's HTML. Pure: no network.
 *
 * A small tag scanner, not a full parser: it reads the tags the checks need
 * (title, meta, link, a, img, script, headings, JSON-LD) and the visible
 * text. Tested against fixture HTML in tests/site-audit-checks.test.ts.
 */
import { createHash } from 'node:crypto';
import { decodeHtmlEntities } from '@/lib/geo-audit-utils';
import { pageBodyText } from '@/lib/page-check';

export interface LocalBusinessFacts { type: string; name: boolean; address: boolean; telephone: boolean; hours: boolean }

/** Everything the checks need to know about one fetched address. */
export interface PageFacts {
  url: string;
  /** HTTP status; 0 when the page did not answer. */
  status: number;
  /** Why it did not answer: timeout, network, too_large. */
  error?: string;
  /** Clicks from the home page; null when it was only found in the sitemap. */
  depth: number | null;
  inSitemap: boolean;
  ms: number;
  bytes: number;
  /** True for an HTML page that loaded (status 200). The fields below are only set then. */
  html: boolean;
  title: string;
  titleCount: number;
  description: string;
  h1: string[];
  canonical: string | null;
  noindex: boolean;
  viewport: boolean;
  words: number;
  textHash: string;
  /** Visible text, lower case, capped. */
  text: string;
  /** Same-site links, absolute, as written (before redirects). */
  links: string[];
  outLinks: string[];
  imgs: number;
  imgsNoAlt: number;
  imgSrcs: string[];
  /** http:// files loaded by an https:// page. */
  mixed: string[];
  blockingScripts: number;
  stylesheets: number;
  schemaTypes: string[];
  schemaErrors: number;
  localBusiness: LocalBusinessFacts | null;
  questionHeadings: number;
  /** Digits of every tel: link. */
  tel: string[];
  /** Digits of phone numbers written in the text. */
  phones: string[];
  mapEmbed: boolean;
  gbpLink: boolean;
  /**
   * How much of the page's own text comes before its first real paragraph
   * (20 words or more), counted from the main heading, so the site menu is
   * left out. null when the page has no such paragraph.
   */
  firstAnswerAt: number | null;
  /** WordPress says what this is in the body class: a blog post or a page. '' when it does not say. */
  wpKind?: 'post' | 'page' | '';
  /** The page carries a publish date (article:published_time). */
  published?: boolean;
  /** Places named in the page's schema (areaServed, address town). */
  places?: string[];
  /** The page loads with 200 but says "page not found". */
  soft404?: boolean;
  /** Class given when the audit ended (lib/site-audit/classify). */
  kind?: string;
  /** Page check score (lib/page-check), the same number the Page check tab gives. */
  score: number | null;
}

export function emptyFacts(url: string, status: number, extra: Partial<PageFacts> = {}): PageFacts {
  return {
    url, status, depth: null, inSitemap: false, ms: 0, bytes: 0, html: false,
    title: '', titleCount: 0, description: '', h1: [], canonical: null, noindex: false, viewport: false,
    words: 0, textHash: '', text: '', links: [], outLinks: [], imgs: 0, imgsNoAlt: 0, imgSrcs: [], mixed: [],
    blockingScripts: 0, stylesheets: 0, schemaTypes: [], schemaErrors: 0, localBusiness: null, questionHeadings: 0,
    tel: [], phones: [], mapEmbed: false, gbpLink: false, firstAnswerAt: null, score: null,
    ...extra,
  };
}

const ATTR = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** Attributes of every `<name ...>` tag, lower-case keys, decoded values. */
export function tagAttrs(html: string, name: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  const re = new RegExp(`<${name}\\b([^>]*)>`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const attrs: Record<string, string> = {};
    ATTR.lastIndex = 0;
    let a: RegExpExecArray | null;
    while ((a = ATTR.exec(m[1]))) {
      const k = a[1].toLowerCase();
      if (k === '/') continue;
      attrs[k] = decodeHtmlEntities(a[2] ?? a[3] ?? a[4] ?? '').trim();
    }
    out.push(attrs);
  }
  return out;
}

const textOf = (inner: string) => decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

function blocks(html: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

const TRACKING = /^(utm_[a-z]+|gclid|fbclid|msclkid|mc_cid|mc_eid|_ga|ref)$/i;

/** Host without a leading www., lower case. */
export const siteHost = (host: string) => host.toLowerCase().replace(/^www\./, '');

/**
 * One address in the form the audit stores it: no #fragment, no tracking
 * parameters, lower-case host. Returns null for anything that is not a web
 * page address (mailto:, tel:, javascript:, data:).
 */
export function normalizeUrl(raw: string, base?: string): string | null {
  const t = String(raw || '').trim();
  if (!t || /^(mailto|tel|sms|javascript|data|blob|about|file|ftp):/i.test(t) || t.startsWith('#')) return null;
  let u: URL;
  try { u = base ? new URL(t, base) : new URL(t); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u.hash = '';
  u.username = ''; u.password = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  if (!u.pathname) u.pathname = '/';
  return u.toString();
}

/** Two addresses are the same page when only the scheme, www. or a trailing slash differ. */
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : '/';
    return `${siteHost(u.host)}${path}${u.search}`;
  } catch { return url; }
}

const SKIP_EXT = /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|zip|rar|gz|tar|7z|mp[34]|mov|avi|wmv|webm|ogg|wav|css|js|mjs|json|xml|rss|atom|txt|docx?|xlsx?|pptx?|csv|woff2?|ttf|eot|exe|dmg|apk)$/i;
const SKIP_PATH = /^\/(wp-admin|wp-json|wp-login|cart|checkout|my-account|feed|cdn-cgi|xmlrpc)(\/|\.|$)/i;

/** True when a same-site address is a page worth reading (not a file, feed, cart or search result). */
export function crawlable(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.search) return false;
  if (SKIP_EXT.test(u.pathname) || SKIP_PATH.test(u.pathname)) return false;
  if (/\/feed\/?$/i.test(u.pathname)) return false;
  return u.pathname.length <= 300;
}

export const digitsOf = (s: string) => {
  const d = String(s || '').replace(/\D/g, '');
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
};

const PHONE_RE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b|\+\d[\d\s().-]{8,16}\d/g;

/** Phone numbers written in a text, as digits (a leading US 1 dropped). */
export function phonesIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.match(PHONE_RE) || []) {
    const d = digitsOf(m);
    if (d.length >= 10 && d.length <= 15) out.add(d);
  }
  return [...out];
}

const LOCAL_BUSINESS = /(^|:)(LocalBusiness|HVACBusiness|Plumber|Electrician|RoofingContractor|GeneralContractor|HousePainter|Locksmith|MovingCompany|HomeAndConstructionBusiness|ProfessionalService|AutoRepair|Dentist|LegalService|Attorney|MedicalBusiness|RealEstateAgent|Store|Restaurant|FoodEstablishment|LodgingBusiness|HealthAndBeautyBusiness|FinancialService|AutomotiveBusiness|EmergencyService|ChildCare|DryCleaningOrLaundry|EntertainmentBusiness|SportsActivityLocation|TravelAgency|AnimalShelter|InsuranceAgency|AccountingService|PestControl|Notary)$/;

interface SchemaScan { types: string[]; errors: number; localBusiness: LocalBusinessFacts | null; /** Places the schema names: areaServed and the address town. */ places: string[] }

function typesOf(node: Record<string, unknown>): string[] {
  const t = node['@type'];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === 'string');
}

/** Every JSON-LD block of a page: the types it declares, blocks that cannot be read, and the business facts. */
export function scanSchema(html: string): SchemaScan {
  const types = new Set<string>();
  let errors = 0;
  let lb: LocalBusinessFacts | null = null;
  const places = new Set<string>();
  const place = (v: unknown, depth = 0) => {
    if (!v || depth > 3 || places.size >= 200) return;
    if (typeof v === 'string') { const t = v.trim(); if (t && t.length <= 60 && !/^https?:/i.test(t)) places.add(t); return; }
    if (Array.isArray(v)) { for (const x of v) place(x, depth + 1); return; }
    if (typeof v === 'object') { const o = v as Record<string, unknown>; place(o.name, depth + 1); place(o.addressLocality, depth + 1); if (o.address && typeof o.address === 'object') place((o.address as Record<string, unknown>).addressLocality, depth + 1); }
  };
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  const walk = (node: unknown, depth: number) => {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) { for (const n of node) walk(n, depth + 1); return; }
    if (typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    const ts = typesOf(o);
    for (const t of ts) types.add(t);
    if (o.areaServed) place(o.areaServed);
    if (typeof o.addressLocality === 'string') place(o.addressLocality);
    const biz = ts.find(t => LOCAL_BUSINESS.test(t));
    if (biz) {
      const facts: LocalBusinessFacts = {
        type: biz,
        name: typeof o.name === 'string' && o.name.trim() !== '',
        address: !!o.address,
        telephone: typeof o.telephone === 'string' && o.telephone.trim() !== '',
        hours: !!(o.openingHours || o.openingHoursSpecification),
      };
      const n = (f: LocalBusinessFacts) => [f.name, f.address, f.telephone, f.hours].filter(Boolean).length;
      if (!lb || n(facts) > n(lb)) lb = facts;
    }
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v, depth + 1);
  };
  while ((m = re.exec(html))) {
    const raw = m[1].trim();
    if (!raw) { errors++; continue; }
    let json: unknown;
    try { json = JSON.parse(raw); } catch { errors++; continue; }
    const top = Array.isArray(json) ? json : [json];
    // A block with no @type anywhere at its top level says nothing to a search engine.
    if (top.every(n => !n || typeof n !== 'object' || (!('@type' in (n as object)) && !('@graph' in (n as object))))) errors++;
    walk(json, 0);
  }
  return { types: [...types], errors, localBusiness: lb, places: [...places] };
}

const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 16);

const INLINE = /<\/?(a|span|strong|b|em|i|u|mark|small|sup|sub|abbr|cite|time|font|label)\b[^>]*>/gi;

/**
 * How far into the page's own text the first real paragraph starts.
 *
 * "Own text" starts at the main heading (H1). The site header and its menu
 * come before it and are not part of what the page says, so they are left
 * out: on a real page builder site the menu alone is 1,500 to 2,000
 * characters. With no H1 the count starts at <main>, or after the header.
 * A paragraph is any block of 20 words or more, in a <p> or in the plain
 * <div> a page builder writes. Menus, forms and buttons are skipped.
 * `body` must already have scripts, styles and comments removed.
 */
export function firstAnswerPosition(body: string): number | null {
  let start = body.search(/<h1\b/i);
  if (start < 0) start = body.search(/<main\b/i);
  if (start < 0) { const h = body.search(/<\/header>/i); start = h >= 0 ? h + 9 : 0; }
  const own = body.slice(start)
    .replace(/<(nav|form|select|button|footer|svg|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<img\b[^>]*>/gi, ' ')
    .replace(INLINE, '');
  let at = 0;
  for (const raw of own.split(/<[^>]+>/)) {
    const t = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (t.split(' ').length >= 20) return at;
    at += t.length + 1;
  }
  return null;
}

/** A page that loads with 200 but whose title or heading says it does not exist. */
export function looksNotFound(title: string, h1: string[]): boolean {
  const re = /\b(page not found|404 not found|error 404|404 error|nothing (was )?found|page (does not|doesn't|can't be|cannot be) (exist|found))\b|^404\b/i;
  return re.test(title) || h1.some(h => re.test(h));
}

/**
 * A "checking your browser" page from a firewall, sent in place of the real
 * page. It is short and has one of a few well-known titles.
 */
export function looksLikeChallenge(html: string): boolean {
  if (html.length > 60_000) return false;
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim();
  if (/^(just a moment|one moment,? please|attention required|access denied|please wait|checking your browser|verifying (you are|that you are) human|security check|robot check|are you a robot|bot verification)/i.test(title)) return true;
  return /request is being verified|verify(ing)? (that )?you are (a )?human|enable javascript and cookies to continue|cf-browser-verification|challenge-platform/i.test(html) && html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ').trim().split(/\s+/).length < 120;
}

/** Read one loaded HTML page. `url` is its final address; `siteHostName` the audited site's host without www. */
export function extractPage(html: string, url: string, siteHostName: string): Omit<PageFacts, 'status' | 'depth' | 'inSitemap' | 'ms' | 'bytes' | 'score' | 'error'> {
  const noComments = html.replace(/<!--[\s\S]*?-->/g, '');
  const schema = scanSchema(noComments);
  const headEnd = noComments.search(/<\/head>/i);
  const head = headEnd >= 0 ? noComments.slice(0, headEnd) : noComments.slice(0, 20_000);
  const noCode = noComments.replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ');

  const titles = blocks(head, 'title').map(textOf).filter(Boolean);
  const metas = tagAttrs(head, 'meta');
  const metaBy = (name: string) => metas.find(a => (a.name || a.property || '').toLowerCase() === name)?.content || '';
  const links = tagAttrs(head, 'link');
  const canonicalRaw = links.find(a => (a.rel || '').toLowerCase().split(/\s+/).includes('canonical'))?.href || '';
  const robotsMeta = `${metaBy('robots')} ${metaBy('googlebot')}`.toLowerCase();

  const isHttps = url.startsWith('https://');
  const mixed = new Set<string>();
  const noteMixed = (src?: string) => { if (isHttps && src && /^http:\/\//i.test(src)) mixed.add(src); };

  const inSite: string[] = [];
  const out: string[] = [];
  const tel = new Set<string>();
  let gbpLink = false;
  for (const a of tagAttrs(noCode, 'a')) {
    const href = a.href || '';
    if (/^tel:/i.test(href)) { const d = digitsOf(href.slice(4)); if (d.length >= 7) tel.add(d); continue; }
    const abs = normalizeUrl(href, url);
    if (!abs) continue;
    const h = new URL(abs);
    if (/(^|\.)(g\.page|goo\.gl|maps\.app\.goo\.gl|business\.google\.com)$/i.test(h.host) || (/(^|\.)google\.[a-z.]+$/i.test(h.host) && /^\/(maps|search)/.test(h.pathname) && /maps|cid=|place|ludocid/i.test(abs))) gbpLink = true;
    if (siteHost(h.host) === siteHostName) { if (!inSite.includes(abs)) inSite.push(abs); }
    else if (!out.includes(abs) && out.length < 60) out.push(abs);
  }

  let mapEmbed = false;
  for (const f of tagAttrs(noCode, 'iframe')) {
    const src = f.src || f['data-src'] || '';
    if (/google\.[a-z.]+\/maps|maps\.google\./i.test(src)) mapEmbed = true;
    noteMixed(src);
  }

  const imgTags = tagAttrs(noCode, 'img');
  const imgSrcs: string[] = [];
  let imgsNoAlt = 0;
  for (const i of imgTags) {
    if (!('alt' in i)) imgsNoAlt++;
    // Lazy-load plugins keep the real address in a data attribute and put a tiny placeholder in src.
    const lazy = i['data-src'] || i['data-lazy-src'] || i['data-lzl-src'] || i['data-original'] || i['data-nitro-lazy-src'] || '';
    const src = (i.src && !/^data:/i.test(i.src) ? i.src : '') || lazy || i.src || '';
    noteMixed(src);
    const abs = src && !/^data:/i.test(src) ? normalizeUrl(src, url) : null;
    if (abs && !imgSrcs.includes(abs) && imgSrcs.length < 40) imgSrcs.push(abs);
  }

  let blockingScripts = 0;
  for (const s of tagAttrs(head, 'script')) {
    noteMixed(s.src);
    const type = (s.type || '').toLowerCase();
    if (s.src && !('async' in s) && !('defer' in s) && type !== 'module' && !/json|template/.test(type)) blockingScripts++;
  }
  for (const s of tagAttrs(noComments.slice(headEnd >= 0 ? headEnd : 0), 'script')) noteMixed(s.src);
  let stylesheets = 0;
  for (const l of links) {
    if ((l.rel || '').toLowerCase().split(/\s+/).includes('stylesheet')) { stylesheets++; noteMixed(l.href); }
  }

  const h1 = blocks(noCode, 'h1').map(textOf).filter(Boolean);
  const headings = [...blocks(noCode, 'h2'), ...blocks(noCode, 'h3'), ...blocks(noCode, 'h4')].map(textOf);
  const questionHeadings = headings.filter(h => h.endsWith('?')).length;

  const text = pageBodyText(noComments);
  const decoded = decodeHtmlEntities(text).replace(/\s+/g, ' ').trim();
  const lower = decoded.toLowerCase();
  const words = decoded ? decoded.split(/\s+/).length : 0;

  const bodyStart = noCode.search(/<body\b/i);
  const body = bodyStart >= 0 ? noCode.slice(bodyStart) : noCode;
  const firstAnswerAt = firstAnswerPosition(body);

  const bodyClass = ` ${(tagAttrs(noCode, 'body')[0]?.class || '').toLowerCase()} `;
  const wpKind: 'post' | 'page' | '' = /\s(single-post|postid-\d+)\s/.test(bodyClass) ? 'post' : /\s(page-id-\d+|page)\s/.test(bodyClass) && /\swp-|\spage-template/.test(bodyClass) ? 'page' : '';
  const published = !!metaBy('article:published_time');
  const soft404 = looksNotFound(titles[0] || '', h1);

  const canonical = canonicalRaw ? normalizeUrl(canonicalRaw, url) : null;
  return {
    url,
    html: true,
    title: titles[0] || '',
    titleCount: titles.length,
    description: metaBy('description'),
    h1,
    canonical,
    noindex: /\bnoindex\b|\bnone\b/.test(robotsMeta),
    viewport: !!metaBy('viewport'),
    words,
    textHash: words >= 50 ? hash(lower) : '',
    text: lower.slice(0, 8_000),
    links: inSite.slice(0, 400),
    outLinks: out,
    imgs: imgTags.length,
    imgsNoAlt,
    imgSrcs,
    mixed: [...mixed].slice(0, 5),
    blockingScripts,
    stylesheets,
    schemaTypes: schema.types,
    schemaErrors: schema.errors,
    localBusiness: schema.localBusiness,
    questionHeadings,
    tel: [...tel],
    phones: phonesIn(decoded).slice(0, 8),
    mapEmbed,
    gbpLink,
    firstAnswerAt,
    wpKind,
    published,
    places: schema.places,
    soft404,
  };
}
