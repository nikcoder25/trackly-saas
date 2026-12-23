/**
 * Shared by capture-baseline.cjs and public-polish.cjs: the public pages the
 * polish pass covers, and the crawler-view snapshot taken of each.
 */

// Every page the pass touched or checked. /blog and /pricing are left out on
// purpose (owned by other work); they still get the shared footer, which the
// suite checks on these pages.
const ALTERNATIVES = [
  'profound', 'peec-ai', 'otterly-ai', 'scrunch-ai', 'rankscale', 'athenahq', 'knowatoa', 'llmrefs',
  'waikay', 'xfunnel', 'promptwatch', 'evertune', 'goodie', 'bluefish-ai', 'daydream',
  'accuranker', 'serpfox', 'se-ranking',
].map((s) => `/${s}-alternative`);

const USES = [
  'ai-overview-tracker', 'ai-visibility-for-local-businesses', 'ai-visibility-report-for-agencies',
  'cheap-rank-tracker', 'city-level-rank-tracking', 'daily-rank-tracker', 'mobile-rank-tracker',
  'rank-tracker-for-agencies', 'rank-tracker-for-local-businesses', 'rank-tracker-with-client-reports',
  'rank-tracker-with-slack-alerts', 'white-label-rank-tracker',
].map((s) => `/uses/${s}`);

const PAGES = [
  '/',
  '/solutions/agencies',
  '/contact',
  '/features',
  '/how-it-works',
  '/integrations',
  '/changelog',
  '/uses',
  '/partners',
  '/about',
  '/rank-tracker',
  '/generative-engine-optimization-tool',
  '/chatgpt-rank-tracker', '/claude-rank-tracker', '/gemini-rank-tracker', '/perplexity-rank-tracker',
  '/grok-rank-tracker', '/llm-rank-tracker',
  ...USES,
  ...ALTERNATIVES,
];

/* Runs in the page. Returns only what a crawler reads, so it is the same
   with JavaScript on or off. */
function snapshot() {
  const text = (el) => (el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : null);
  const attr = (sel, name) => { const el = document.querySelector(sel); return el ? el.getAttribute(name) : null; };
  const links = (root) => [...root.querySelectorAll('a[href]')].map((a) => ({
    href: a.getAttribute('href'),
    text: (a.textContent || '').replace(/\s+/g, ' ').trim() || a.getAttribute('aria-label') || '',
  }));
  const footer = document.querySelector('footer');
  const main = document.querySelector('main') || document.body;
  const form = document.querySelector('#contact-form form');
  return {
    title: document.title,
    description: attr('meta[name="description"]', 'content'),
    canonical: attr('link[rel="canonical"]', 'href'),
    h1: [...document.querySelectorAll('h1')].map(text),
    jsonLd: [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.textContent || ''),
    footer: footer ? links(footer) : [],
    body: links(main),
    form: form
      ? [...form.querySelectorAll('input, select, textarea, button')].map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type'),
        id: el.id || null,
        name: el.getAttribute('name'),
        required: el.hasAttribute('required'),
        options: el.tagName === 'SELECT' ? [...el.querySelectorAll('option')].map((o) => o.textContent) : undefined,
      }))
      : null,
  };
}

module.exports = { PAGES, ALTERNATIVES, USES, snapshot };
