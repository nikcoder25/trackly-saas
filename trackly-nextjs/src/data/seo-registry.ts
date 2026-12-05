// ─────────────────────────────────────────────────────────────────────────────
// Keyword ownership registry — the single source of truth for which URL owns
// which commercial-intent search term.
//
// WHY THIS EXISTS
// One page per competitor: the "/vs/{tool}" pages were merged into the
// matching "{tool} alternative" page (301s in next.config.ts), because two
// URLs per competitor is one careless keyword edit away from competing for
// the same query.
// When that happens Google splits link equity and ranking signals across both
// and neither wins. The alternative page now owns both "{tool} alternative"
// and "livesov vs {tool}".
//
// THE CONTRACT (enforced by tests/keyword-ownership.test.ts)
//   1. Every commercial page declares exactly ONE primary keyword here.
//   2. No two pages may declare the same primary keyword.
//   3. No page's full `keywords` list may CONTAIN another page's primary
//      keyword — not even as a secondary term.
//
// Adding a new competitor page? Add its row here first. If CI goes red, the
// keyword you picked is already owned — pick the angle that page uniquely
// serves instead. That red build is the guard working.
// ─────────────────────────────────────────────────────────────────────────────

import { alternatives } from './alternatives';

export interface CommercialPage {
  /** Site-relative URL, e.g. "/profound-alternative". */
  url: string;
  /** The one term this page is the designated owner of. */
  primaryKeyword: string;
}

/** Alternative pages, derived from their data module so this can never drift. */
export const ALTERNATIVE_PAGES: readonly CommercialPage[] = alternatives.map((a) => ({
  url: `/${a.slug}`,
  primaryKeyword: a.primaryKeyword,
}));

/** Every commercial-intent competitor page, in one list. */
export const COMMERCIAL_PAGES: readonly CommercialPage[] = [
  ...ALTERNATIVE_PAGES,
];
