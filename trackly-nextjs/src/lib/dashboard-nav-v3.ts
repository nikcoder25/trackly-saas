/**
 * Sidebar model for the v3 dashboard design.
 *
 * The 23 classic sidebar links are grouped into sections. A section with
 * more than one page shows its pages as tabs at the top of the content, so
 * every old URL keeps working and keeps its own route - the grouping is
 * navigation only.
 *
 * Keep in sync with LvxShell's NAV and lib/dashboard-nav's navGroups: the
 * parity test in tests/dashboard-nav-v3.test.ts fails when a visible classic
 * page is missing here.
 */

export type V3SectionId =
  | 'overview' | 'rankings' | 'prompts' | 'competitors' | 'sources' | 'fixes' | 'reports' | 'audits' | 'settings';

export interface V3Tab {
  href: string;
  label: string;
  adminOnly?: boolean;
  /** Extra route prefixes that belong to this tab (detail pages). */
  also?: string[];
}

export interface V3Section {
  id: V3SectionId;
  label: string;
  /** Short label for the phone bottom bar. */
  short?: string;
  tabs: V3Tab[];
  /** Rendered in the sidebar footer group rather than the main list. */
  bottom?: boolean;
}

export const V3_SECTIONS: V3Section[] = [
  { id: 'overview', label: 'Overview', tabs: [{ href: '/dashboard', label: 'Overview' }] },
  {
    id: 'rankings', label: 'Rank tracking', short: 'Ranks',
    tabs: [
      { href: '/dashboard/rank-tracking', label: 'Websites' },
      { href: '/dashboard/rank-tracking/overview', label: 'Overview' },
      { href: '/dashboard/rank-tracking/alerts', label: 'Alerts' },
      { href: '/dashboard/rank-tracking/reports', label: 'Reports' },
    ],
  },
  {
    id: 'prompts', label: 'Prompts & answers', short: 'Prompts',
    tabs: [
      // Four tabs (see lib/prompts-answers). Query Tracker and Results
      // redirect here: Query Tracker + Tracked Prompts are Prompts, Mentions +
      // Results are Answers.
      { href: '/dashboard/prompts', label: 'Prompts', also: ['/dashboard/prompt-details', '/dashboard/query-performance'] },
      { href: '/dashboard/mentions', label: 'Answers' },
      { href: '/dashboard/proof', label: 'Proof' },
      { href: '/dashboard/fanout', label: 'Hidden searches' },
    ],
  },
  {
    id: 'competitors', label: 'Competitors', short: 'Rivals',
    tabs: [
      { href: '/dashboard/competitors', label: 'Rivals' },
      { href: '/dashboard/competitors/trend', label: 'Trend' },
      { href: '/dashboard/competitors/engines', label: 'Engine health' },
    ],
  },
  { id: 'sources', label: 'Sources AI cites', short: 'Sources', tabs: [{ href: '/dashboard/citations', label: 'Citations' }] },
  {
    id: 'fixes', label: 'Fixes to make', short: 'Fixes',
    tabs: [
      { href: '/dashboard/recommendations', label: 'To do' },
      { href: '/dashboard/accuracy', label: 'Facts AI gets wrong' },
    ],
  },
  { id: 'reports', label: 'Reports', tabs: [{ href: '/dashboard/reports', label: 'Reports' }] },
  {
    id: 'audits', label: 'Audits',
    tabs: [
      // Site audit is the first tab and owns /dashboard/audits. Page check moved to /dashboard/audits/page.
      { href: '/dashboard/audits', label: 'Site audit', also: ['/dashboard/audits/site'] },
      { href: '/dashboard/audits/page', label: 'Page check' },
      { href: '/dashboard/audits/city', label: 'By city', also: ['/dashboard/geo-audits'] },
      { href: '/dashboard/audits/listings', label: 'Listings', also: ['/dashboard/nap-audits'] },
    ],
  },
  {
    id: 'settings', label: 'Settings', bottom: true,
    tabs: [
      // Settings draws its own left nav (components/dashboard/v3/settings):
      // "This client" (the first three, follow the top-left switcher) and
      // "Your account" (account-wide). The admin page is not a Settings
      // section: it is the owner-only "Owner area" link under that nav.
      { href: '/dashboard/settings/client', label: 'Client details' },
      { href: '/dashboard/settings/prompts', label: 'Prompts' },
      { href: '/dashboard/settings/alerts', label: 'Alerts' },
      // Who can sign in to see this client. The old Rank tracking tab lands here.
      { href: '/dashboard/settings/access', label: 'Client access', also: ['/dashboard/rank-tracking/clients'] },
      { href: '/dashboard/settings/profile', label: 'Profile and security' },
      { href: '/dashboard/settings/plan', label: 'Plan and usage', also: ['/dashboard/billing/ledger'] },
      { href: '/dashboard/settings/team', label: 'Team access' },
      { href: '/dashboard/settings/apps', label: 'Connected apps' },
      { href: '/dashboard/admin', label: 'Owner area', adminOnly: true },
    ],
  },
];

/** Phone bottom tab bar, in order. */
export const V3_BOTTOM_TABS: V3SectionId[] = ['overview', 'prompts', 'competitors', 'fixes'];

/**
 * Classic pages that v3 folds into another tab. In v3 the old URL redirects
 * to the new tab and keeps its query string (?brand= and the rest).
 */
export const V3_REDIRECTS: Record<string, string> = {
  '/dashboard/trends': '/dashboard/competitors/trend',
  '/dashboard/volatility': '/dashboard/competitors/trend',
  '/dashboard/platforms': '/dashboard/competitors/engines',
  '/dashboard/geo-audit': '/dashboard/audits/page',
  '/dashboard/geo-audits': '/dashboard/audits/city',
  '/dashboard/nap-audits': '/dashboard/audits/listings',
  // Settings: the old tabs land on their new section.
  '/dashboard/setup': '/dashboard/settings/client',
  '/dashboard/account': '/dashboard/settings/profile',
  '/dashboard/billing': '/dashboard/settings/plan',
  '/dashboard/alerts': '/dashboard/settings/alerts',
  '/dashboard/settings': '/dashboard/settings/client',
  // Client access moved out of Rank tracking into Settings.
  '/dashboard/rank-tracking/clients': '/dashboard/settings/access',
};

/**
 * Classic has no Settings sections: a new Settings URL opened in classic
 * goes to the classic page that holds the same things.
 */
export const CLASSIC_SETTINGS_FALLBACK: Record<string, string> = {
  client: '/dashboard/setup',
  prompts: '/dashboard/setup',
  alerts: '/dashboard/alerts',
  access: '/dashboard/rank-tracking/clients',
  profile: '/dashboard/account',
  plan: '/dashboard/billing',
  team: '/dashboard/account',
  apps: '/dashboard/account',
};

/** Where an old URL lands in v3, with its query kept; null when it does not move. */
export function v3RedirectFor(path: string, search = ''): string | null {
  const to = V3_REDIRECTS[path.replace(/\/+$/, '') || path];
  if (!to) return null;
  const q = search ? (search.startsWith('?') ? search : `?${search}`) : '';
  return q === '?' ? to : to + q;
}

function tabMatches(tab: V3Tab, path: string): boolean {
  if (tab.href === '/dashboard') return path === '/dashboard';
  const roots = [tab.href, ...(tab.also || [])];
  return roots.some(r => path === r || path.startsWith(r + '/'));
}

/** The tab (page) a path belongs to, longest match first. */
export function v3TabForPath(path: string | null | undefined): { section: V3Section; tab: V3Tab } | null {
  if (!path) return null;
  let best: { section: V3Section; tab: V3Tab; len: number } | null = null;
  for (const section of V3_SECTIONS) {
    for (const tab of section.tabs) {
      if (tabMatches(tab, path) && (!best || tab.href.length > best.len)) {
        best = { section, tab, len: tab.href.length };
      }
    }
  }
  return best ? { section: best.section, tab: best.tab } : null;
}

export function v3SectionForPath(path: string | null | undefined): V3Section | null {
  return v3TabForPath(path)?.section ?? null;
}

/** Tabs a user can see in a section (drops admin-only tabs for non-admins). */
export function v3VisibleTabs(section: V3Section, isAdmin: boolean): V3Tab[] {
  return section.tabs.filter(t => !t.adminOnly || isAdmin);
}

/** Every page href in the v3 sidebar. */
export const V3_ALL_HREFS: string[] = V3_SECTIONS.flatMap(s => s.tabs.map(t => t.href));

/**
 * One plain-English sentence per page, shown under the page title in v3.
 */
export const V3_PAGE_BLURBS: Record<string, string> = {
  '/dashboard': 'How often AI engines name you, and what to do next.',
  '/dashboard/rank-tracking': 'Google rankings checked from each client\'s city, next to their AI share of voice.',
  '/dashboard/rank-tracking/overview': 'Google rankings and AI mentions across all your clients.',
  '/dashboard/rank-tracking/alerts': 'Get an email or Slack message when a ranking or AI mention moves the way you care about.',
  '/dashboard/rank-tracking/reports': 'PDF and CSV reports with your logo. One-off, or emailed to clients on a schedule.',
  '/dashboard/rank-tracking/clients': 'Give each client their own read-only login with your branding, showing only their keywords.',
  '/dashboard/mentions': "Every answer the AI engines gave for this client's prompts. Open one to read the exact words.",
  '/dashboard/proof': 'Saved quotes you can show a client.',
  '/dashboard/results': 'The full answer each AI engine gave for every prompt in your last scans.',
  '/dashboard/query-tracker': 'How each tracked question is doing across the AI engines over time.',
  '/dashboard/prompt-details': 'One question, every engine, and how the answers changed.',
  '/dashboard/prompts': 'The buyer questions you track for this client, and how often AI engines name the client in the answers.',
  '/dashboard/fanout': 'The follow-up searches AI engines ran behind the scenes to answer your prompts. These are the searches you are really competing in.',
  '/dashboard/competitors': 'Who AI names next to this client, and who is worth tracking.',
  '/dashboard/competitors/trend': 'How often AI names this client, scan by scan.',
  '/dashboard/competitors/engines': 'Whether each AI engine answered in the last scan.',
  '/dashboard/trends': 'Your share of voice over time, next to your competitors.',
  '/dashboard/volatility': 'How much the AI answers move from one scan to the next.',
  '/dashboard/platforms': 'Whether each AI engine answered on the last scan, and how it sees you.',
  '/dashboard/citations': 'The websites AI engines quote when they answer questions in your category.',
  '/dashboard/recommendations': 'A to-do list of changes most likely to get you named more often.',
  '/dashboard/accuracy': 'Facts AI engines get wrong about your business, so you can correct them.',
  '/dashboard/reports': 'Build and download reports to share with your team or clients.',
  '/dashboard/geo-audit': 'Check how ready one web page is to be quoted by AI engines.',
  '/dashboard/geo-audits': 'See how AI engines answer in different cities and regions.',
  '/dashboard/nap-audits': 'Check that your name, address and phone match across the web.',
  '/dashboard/audits': 'A full SEO and AI check of the whole website.',
  '/dashboard/audits/page': 'See how ready one page is for AI answers.',
  '/dashboard/audits/city': 'See what AI answers in each city you serve.',
  '/dashboard/audits/listings': 'Is your name, address and phone the same everywhere?',
  '/dashboard/setup': 'Your brand details, competitors and the engines we scan.',
  '/dashboard/account': 'Your login, plan and security settings.',
  '/dashboard/billing': 'Your plan, scan credits and invoices.',
  '/dashboard/alerts': 'Get an email when something important changes.',
  '/dashboard/settings/client': 'What Livesov tracks for this client.',
  '/dashboard/settings/prompts': 'The prompts Livesov asks the AI engines for this client.',
  '/dashboard/settings/alerts': 'Messages about this client only.',
  '/dashboard/settings/access': 'Who can sign in to see this client.',
  '/dashboard/settings/profile': 'For your whole account, all clients.',
  '/dashboard/settings/plan': 'For your whole account, all clients.',
  '/dashboard/settings/team': 'Share chosen clients with another Livesov account.',
  '/dashboard/settings/apps': 'Apps linked to your Livesov account.',
  '/dashboard/admin': 'Owner tools for users, runs and system health.',
};

/** Blurbs for pages that are not in the sidebar or are detail views. */
const V3_EXTRA_BLURBS: Record<string, { eyebrow: string; blurb: string }> = {
  '/dashboard/activity': { eyebrow: 'Activity', blurb: 'Everything that happened on your account, newest first.' },
  '/dashboard/connect': { eyebrow: 'Tools', blurb: 'Connect your website so fixes can be applied for you.' },
  '/dashboard/fixes': { eyebrow: 'Tools', blurb: 'Changes we can make to your site to help AI engines quote it.' },
  '/dashboard/billing/ledger': { eyebrow: 'Settings · Plan and usage', blurb: 'Every credit added to or taken from your account.' },
  '/dashboard/rank-tracking/add': { eyebrow: 'Rank tracking · Websites', blurb: 'We check Google from the city you pick, the way a local customer searches.' },
  '/dashboard/admin/rank-spend': { eyebrow: 'Owner area', blurb: 'What rank tracking data costs per day, per provider.' },
  '/dashboard/admin/runs': { eyebrow: 'Owner area', blurb: 'Every scan running or recently finished, across all users.' },
  '/dashboard/geo-audits/': { eyebrow: 'Audits · By city', blurb: 'One city check, question by question.' },
  '/dashboard/nap-audits/': { eyebrow: 'Audits · Listings', blurb: 'Where your name, address and phone match, and where they do not.' },
  '/dashboard/audits/page/': { eyebrow: 'Audits · Page check', blurb: 'One page check and what to fix on the page.' },
  '/dashboard/audits/site/': { eyebrow: 'Audits · Site audit', blurb: 'One site audit and its pages.' },
};

/** Eyebrow (section label) and one-sentence blurb for a page header. */
export function v3PageMeta(path: string | null | undefined): { eyebrow: string; blurb: string | null } {
  const p = path || '';
  if (V3_EXTRA_BLURBS[p]) return V3_EXTRA_BLURBS[p];
  for (const [k, v] of Object.entries(V3_EXTRA_BLURBS)) {
    if (k.endsWith('/') && p.startsWith(k) && p.length > k.length) return v;
  }
  const match = v3TabForPath(p);
  if (!match) return { eyebrow: 'Dashboard', blurb: V3_PAGE_BLURBS[p] ?? null };
  const eyebrow = match.section.tabs.length > 1 ? `${match.section.label} · ${match.tab.label}` : match.section.label;
  return { eyebrow, blurb: V3_PAGE_BLURBS[p] ?? V3_PAGE_BLURBS[match.tab.href] ?? null };
}

/**
 * Pages that show a client's AI visibility. While one of the owner's own
 * websites is picked (rank tracking only, no client), v3 shows a calm note
 * here instead of the page. Rank tracking and Settings draw themselves
 * (Settings keeps its account sections); account-wide pages are untouched.
 */
const V3_NO_CLIENT_NEEDED = [/^\/dashboard\/rank-tracking(\/|$)/, /^\/dashboard\/settings(\/|$)/, /^\/dashboard\/admin(\/|$)/,
  /^\/dashboard\/billing(\/|$)/, /^\/dashboard\/account$/, /^\/dashboard\/activity$/];

/** The Site audit tab also works for one of the owner's own websites. */
const V3_OWN_SITE_PAGES = [/^\/dashboard\/audits$/, /^\/dashboard\/audits\/site(\/|$)/];

export function v3NeedsClient(path: string | null | undefined): boolean {
  const p = (path || '').replace(/\/+$/, '') || '/';
  if (V3_OWN_SITE_PAGES.some(r => r.test(p))) return false;
  return p.startsWith('/dashboard') && !V3_NO_CLIENT_NEEDED.some(r => r.test(p));
}

/** The page title shown above that note: the sidebar section the page sits in. */
export function v3SectionTitle(path: string | null | undefined): string {
  return v3TabForPath(path)?.section.label ?? v3PageMeta(path).eyebrow.split(' · ')[0];
}
