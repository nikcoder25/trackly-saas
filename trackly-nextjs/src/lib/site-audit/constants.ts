/**
 * Site audit settings. One place, so the owner can change a number without
 * reading the crawler.
 */

/** The most pages one audit reads. A bigger site ends as "partial" with the first pages checked. */
export const SITE_AUDIT_PAGE_CAP = 200;

/** Days between automatic re-checks of one site (Past audits fills in at this pace). */
export const SITE_AUDIT_RECHECK_DAYS = 30;

/** Pause between two page requests to the same site, in ms. One request at a time. */
export const SITE_AUDIT_DELAY_MS = 300;

/** The longest a robots.txt Crawl-delay is honoured, in ms. */
export const SITE_AUDIT_MAX_DELAY_MS = 3_000;

/** One page must answer within this, in ms. */
export const SITE_AUDIT_FETCH_TIMEOUT_MS = 12_000;

/** One page larger than this is not read, in bytes. */
export const SITE_AUDIT_MAX_PAGE_BYTES = 3 * 1024 * 1024;

/** Reading pages stops after this many minutes in total; the audit then ends as partial. */
export const SITE_AUDIT_MAX_CRAWL_MINUTES = 20;

/** A running audit with no sign of life for this long is picked up again or closed. */
export const SITE_AUDIT_STALE_SECONDS = 180;

/** A running audit older than this is closed with what it has, whatever happens. */
export const SITE_AUDIT_HARD_LIMIT_MINUTES = 60;

/** How many times a stalled audit is picked up again before it is closed. */
export const SITE_AUDIT_MAX_ATTEMPTS = 5;

/** Outbound links and image files checked per audit (one light HEAD request each). */
export const SITE_AUDIT_MAX_OUTBOUND = 100;
export const SITE_AUDIT_MAX_IMAGES = 150;

/** Sitemap files read and sitemap addresses kept. */
export const SITE_AUDIT_MAX_SITEMAPS = 10;
export const SITE_AUDIT_MAX_SITEMAP_URLS = 5_000;

/**
 * The name the checker gives every site. Plain and honest: who it is and where
 * to read about it. Some firewalls drop the connection for an unknown bot
 * that starts with "Mozilla/5.0 (compatible; ...", because that is how fake
 * browsers look, so the plain name comes first.
 */
export const SITE_AUDIT_UA = 'LivesovBot/1.0 (+https://livesov.com)';
/**
 * The same name in the long form search engine bots use. Tried once, and only
 * when a site did not answer the plain name at all (no HTTP answer). Never
 * after a refusal such as 403: a site that says no is not asked again.
 */
export const SITE_AUDIT_UA_LONG = 'Mozilla/5.0 (compatible; LivesovBot/1.0; +https://livesov.com)';

/**
 * A first audit that fails is tried again by itself, with a growing wait:
 * after 10 minutes, then 1 hour, then 6 hours. After that the site waits for
 * the monthly re-check. One entry per retry.
 */
export const SITE_AUDIT_RETRY_WAITS_MIN = [10, 60, 360] as const;

/**
 * Version of the rules the checks use. Stored with each audit. An audit keeps
 * the results it was given; a rule change only shows in the next audit.
 */
export const SITE_AUDIT_RULES = 2;
/** The name this crawler answers to in robots.txt. */
export const SITE_AUDIT_ROBOTS_NAME = 'LivesovBot';

/** AI crawlers the AI readiness group looks for in robots.txt. */
export const AI_CRAWLERS = ['GPTBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended'] as const;

/** Thresholds used by the checks. Documented in the PR and in the tests. */
export const LIMITS = {
  titleMin: 30,
  titleMax: 60,
  thinWords: 200,
  depthMax: 3,
  blockingScripts: 5,
  stylesheets: 60,
  heavyImageBytes: 100 * 1024,
  oversizedImageBytes: 300 * 1024,
  hugeImageBytes: 1024 * 1024,
  directAnswerChars: 1_200,
} as const;
