import type { NextConfig } from 'next';
import { withSentryConfig } from '@sentry/nextjs';
import { V3_REDIRECTS, CLASSIC_SETTINGS_FALLBACK } from './src/lib/dashboard-nav-v3';

// v3 folds SOV Trends, AI Volatility and Platform Status into the
// Competitors tabs. The old URLs redirect there (query, e.g. ?brand=, kept)
// unless the user chose the classic design: ?ui=classic or lvx_ui=classic.
// Same precedence as lib/ui-flag: URL param, then cookie, then v3.
const V3_ON = '(?:v3|new)';
const v3FoldRedirects = Object.entries(V3_REDIRECTS).flatMap(([source, destination]) => [
  { source, destination, permanent: false, has: [{ type: 'query' as const, key: 'ui', value: V3_ON }] },
  { source, destination, permanent: false, missing: [{ type: 'query' as const, key: 'ui' }], has: [{ type: 'cookie' as const, key: 'lvx_ui', value: V3_ON }] },
  { source, destination, permanent: false, missing: [{ type: 'query' as const, key: 'ui' }, { type: 'cookie' as const, key: 'lvx_ui' }] },
]);

// Settings sections are v3 only: in classic (?ui=classic, or the classic
// cookie with no ?ui) each opens the classic page that holds the same things.
// The page does this too; here it is a real 307 before any HTML.
const CLASSIC_ON = '(?:classic|old|off|v2)';
const classicSettingsRedirects = Object.entries(CLASSIC_SETTINGS_FALLBACK).flatMap(([section, destination]) => [
  { source: `/dashboard/settings/${section}`, destination, permanent: false, has: [{ type: 'query' as const, key: 'ui', value: CLASSIC_ON }] },
  { source: `/dashboard/settings/${section}`, destination, permanent: false, missing: [{ type: 'query' as const, key: 'ui' }], has: [{ type: 'cookie' as const, key: 'lvx_ui', value: CLASSIC_ON }] },
]);

const nextConfig: NextConfig = {
    reactStrictMode: true,
    poweredByHeader: false,
    // PDFKit (NAP / custom reports) reads font-metric files from disk, and
    // @sparticuz/chromium unpacks its Chromium binary from node_modules at
    // runtime. Both break when bundled, so Next requires them from node_modules.
    serverExternalPackages: ['pdfkit', '@sparticuz/chromium', 'puppeteer-core'],
    // Dashboard pages are client components behind a dynamic layout, so each
    // click used to wait on a fresh server round trip. Reusing a visited
    // page's payload for 30s makes going back and forth between pages
    // instant; their data still comes from the client-side brand cache.
    experimental: {
          staleTimes: { dynamic: 30 },
    },
    images: {
          remotePatterns: [
            { protocol: 'https', hostname: 'lh3.googleusercontent.com' },
                ],
    },
    redirects: async () => [
      ...v3FoldRedirects,
      ...classicSettingsRedirects,
      {
        source: '/home',
        destination: '/',
        permanent: true,
      },
      {
        // The free tools live at /tools; /free-tools never shipped as a page.
        // 301 so old/external links and cached crawler entries don't 404.
        source: '/free-tools',
        destination: '/tools',
        permanent: true,
      },
      // Cannibalization fix: each engine had a /x-brand-tracking and a
      // /x-rank-tracker page chasing the same search. The rank-tracker page
      // is the one money page per engine; the brand-tracking URLs 301 to it.
      ...['chatgpt', 'perplexity', 'claude', 'gemini', 'grok'].map((engine) => ({
        source: `/${engine}-brand-tracking`,
        destination: `/${engine}-rank-tracker`,
        permanent: true,
      })),
      // Three near-duplicate "track mentions in Perplexity" posts merged
      // into the strongest one.
      ...['track-brand-mentions-citations-perplexity-ai', 'is-tracking-brand-mentions-in-perplexity-effective'].map((slug) => ({
        source: `/blog/${slug}`,
        destination: '/blog/how-to-track-brand-mentions-in-perplexity',
        permanent: true,
      })),
      // ── Topical consolidation (one URL per topic) ──────────────────────
      // Trade pages were near-identical templates: merged into the two
      // local-business pages, which carry a section per trade.
      ...['plumbers', 'roofers', 'hvac-companies', 'dentists'].flatMap((trade) => [
        {
          source: `/uses/rank-tracker-for-${trade}`,
          destination: '/uses/rank-tracker-for-local-businesses',
          permanent: true,
        },
        {
          source: `/uses/ai-visibility-for-${trade}`,
          destination: '/uses/ai-visibility-for-local-businesses',
          permanent: true,
        },
      ]),
      // Two "use cases" hubs merged into one.
      { source: '/use-cases', destination: '/uses', permanent: true },
      // One page per competitor: every /vs/{tool} page folds into the
      // matching alternative page.
      ...Object.entries({
        'profound': 'profound-alternative',
        'peec-ai': 'peec-ai-alternative',
        'otterly': 'otterly-ai-alternative',
        'scrunch-ai': 'scrunch-ai-alternative',
        'rankscale': 'rankscale-alternative',
        'athenahq': 'athenahq-alternative',
        'knowatoa': 'knowatoa-alternative',
        'llmrefs': 'llmrefs-alternative',
        'waikay': 'waikay-alternative',
      }).map(([tool, alternative]) => ({
        source: `/vs/${tool}`,
        destination: `/${alternative}`,
        permanent: true,
      })),
      // The two SEO suites have no alternative page; their comparison lives
      // in the category roundup.
      ...['ahrefs', 'semrush'].map((tool) => ({
        source: `/vs/${tool}`,
        destination: '/best-ai-search-optimization-tools',
        permanent: true,
      })),
      // Two GEO blog posts merged into the GEO guide.
      ...['generative-engine-optimization-guide-saas', 'what-is-generative-engine-optimization-geo'].map((slug) => ({
        source: `/blog/${slug}`,
        destination: '/geo-optimization',
        permanent: true,
      })),
    ],
    headers: async () => [
      {
              source: '/(.*)',
              headers: [
                { key: 'X-Frame-Options', value: 'DENY' },
                { key: 'X-Content-Type-Options', value: 'nosniff' },
                { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
                { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
                // X-XSS-Protection intentionally omitted: deprecated, ignored
                // by modern browsers, and its legacy filter enabled XS-Leaks.
                // CSP (set per-request in middleware.ts) covers XSS.
                { key: 'X-DNS-Prefetch-Control', value: 'on' },
                // Content-Security-Policy is set per-request in middleware.ts
                // so it can embed a unique nonce that replaces 'unsafe-inline'
                // for script-src.
                      ],
      },
      {
              source: '/dashboard/:path*',
              headers: [
                { key: 'Cache-Control', value: 'no-store, must-revalidate' },
                      ],
      },
      {
              source: '/api/:path*',
              headers: [
                { key: 'Cache-Control', value: 'no-store, must-revalidate' },
                      ],
      },
      {
              source: '/(login|signup|reset-password)',
              headers: [
                { key: 'Cache-Control', value: 'no-store, must-revalidate' },
                      ],
      },
        ],
};

// Always wrap with Sentry so the webpack plugin instruments the bundle at build time.
// The DSN is checked at runtime inside sentry.client.config.ts / sentry.server.config.ts.
export default withSentryConfig(nextConfig, {
    silent: true,
});
