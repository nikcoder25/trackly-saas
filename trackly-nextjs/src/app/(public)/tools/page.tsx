import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import {
  MessageSquareText,
  Users,
  Link2,
  ChartPie,
  ClipboardCheck,
  Gauge,
  Bot,
  FileText,
  ListPlus,
  MapPin,
} from 'lucide-react';
import SeoLayout, { Breadcrumbs } from '@/components/seo/SeoLayout';
import '@/styles/site-tools.css';
import '@/styles/tools-hub.css';

/* Access tags. Each one is read from how the tool really works:
   - 'No signup': the tool page runs its check for a signed-out visitor
     (client-side, or an anonymous /api/tools/* or /api/geo-audit call).
   - 'Free, 1 check a day': same, but the API allows 1 call per IP per day
     (src/app/api/tools/chatgpt-mention-checker/route.ts).
   The other two allowed tags ('Free with email', 'Needs account') fit none
   of the ten today: the AI Readiness Audit shows its full result before
   the optional email step, and the NAP tool page runs an anonymous free
   check (/api/tools/nap-checker); only saved audits need an account. */
type AccessTag = 'No signup' | 'Free, 1 check a day' | 'Free with email' | 'Needs account';

interface HubTool {
  slug: string;
  name: string;
  tagline: string;
  bullets: string[];
  access: AccessTag;
  /** Usage cap from the tool's API route, shown when it is tight. */
  limit?: string;
  icon: LucideIcon;
}

interface HubGroup {
  id: string;
  title: string;
  intro: string;
  tools: HubTool[];
}

/* The one tool that best answers "does AI name my business". */
const FEATURED: HubTool = {
  slug: 'chatgpt-mention-checker',
  name: 'ChatGPT Mention Checker',
  tagline: 'See if ChatGPT mentions your brand for any question.',
  bullets: ['Shows the context around your mention', 'Surfaces competitor mentions', '1 query per day per IP'],
  access: 'Free, 1 check a day',
  icon: MessageSquareText,
};

const GROUPS: HubGroup[] = [
  {
    id: 'check-your-brand',
    title: 'Check your brand',
    intro: 'Find out if AI names you, who it names instead, and which pages it cites.',
    tools: [
      FEATURED,
      {
        slug: 'competitor-finder',
        name: 'AI Competitor Finder',
        tagline: 'Discover the top 10 brands AI recommends in your industry.',
        bullets: ['Industry + optional region', 'Ranked list with descriptions'],
        access: 'No signup',
        limit: '3 checks a day per IP',
        icon: Users,
      },
      {
        slug: 'citation-finder',
        name: 'AI Citation Finder',
        tagline: 'See which URLs Perplexity and ChatGPT cite in their answers.',
        bullets: ['Detects markdown and raw URLs', 'Highlights your domain', 'Choose Perplexity or ChatGPT'],
        access: 'No signup',
        limit: '2 checks a day per IP',
        icon: Link2,
      },
      {
        slug: 'share-of-voice-calculator',
        name: 'AI Share of Voice Calculator',
        tagline: 'Compute share of voice across mentions and total responses.',
        bullets: ['Add unlimited competitors', 'Live percentages and bars', 'Export to CSV'],
        access: 'No signup',
        icon: ChartPie,
      },
    ],
  },
  {
    id: 'check-your-site',
    title: 'Check your site',
    intro: 'See if AI crawlers can reach your pages and how ready they are to be quoted.',
    tools: [
      {
        slug: 'ai-readiness-audit',
        name: 'AI Readiness Audit',
        tagline: 'Full breakdown across 50+ AI-readiness checkpoints.',
        bullets: ['Per-category scores and findings', 'Concrete recommendations', 'Optional PDF report by email'],
        access: 'No signup',
        icon: ClipboardCheck,
      },
      {
        slug: 'geo-score-checker',
        name: 'GEO Score Checker',
        tagline: 'Get a single GEO score for any page in seconds.',
        bullets: ['Lightweight version of our audit', 'Per-category scoring'],
        access: 'No signup',
        icon: Gauge,
      },
      {
        slug: 'ai-crawler-checker',
        name: 'AI Crawler Checker',
        tagline: 'Test whether 13 AI crawlers can access your URL.',
        bullets: ['GPTBot, ClaudeBot, PerplexityBot', 'Google-Extended, CCBot and more', 'Reads your live robots.txt'],
        access: 'No signup',
        icon: Bot,
      },
      {
        slug: 'llms-txt-generator',
        name: 'llms.txt Generator',
        tagline: 'Build a valid llms.txt for your site in seconds.',
        bullets: ['Crawls your sitemap', 'Groups URLs by section', 'Copy or download the file'],
        access: 'No signup',
        icon: FileText,
      },
    ],
  },
  {
    id: 'plan-and-fix',
    title: 'Plan and fix',
    intro: 'Pick the questions to track and clean up the listings AI reads about you.',
    tools: [
      {
        slug: 'prompt-generator',
        name: 'Prompt Generator',
        tagline: 'Generate 50+ brand monitoring prompts for any industry.',
        bullets: ['Discovery, comparison, alternative templates', 'Copy or download CSV'],
        access: 'No signup',
        icon: ListPlus,
      },
      {
        slug: 'nap-verification',
        name: 'NAP Verification Tool',
        tagline: 'Audit citation consistency across all your local listings.',
        bullets: [
          'Fetches and extracts NAP from each URL',
          'Flags wrong phone, old address, duplicates',
          'Saved audits, schedules and PDF export need an account',
        ],
        access: 'No signup',
        limit: 'Free check: 5 URLs, 3 runs a day per IP',
        icon: MapPin,
      },
    ],
  },
];

const ALL_TOOLS = GROUPS.flatMap((g) => g.tools);

function AccessBadge({ tag }: { tag: AccessTag }) {
  const tone = tag === 'No signup' ? 'free' : tag === 'Needs account' ? 'acct' : 'cap';
  return <span className={`ls-th-tag ${tone}`} data-access-tag>{tag}</span>;
}

function ToolIcon({ icon: Icon, size = 22 }: { icon: LucideIcon; size?: number }) {
  return (
    <span className="ls-th-ic">
      <Icon aria-hidden="true" size={size} strokeWidth={1.8} />
    </span>
  );
}

function ToolCard({ tool }: { tool: HubTool }) {
  return (
    <Link href={`/tools/${tool.slug}`} className="ls-th-card" data-tool-card={tool.slug}>
      <div className="ls-th-top">
        <ToolIcon icon={tool.icon} />
        <AccessBadge tag={tool.access} />
      </div>
      <h3 className="ls-th-name">{tool.name}</h3>
      <p className="ls-th-desc">{tool.tagline}</p>
      <ul className="ls-th-list">
        {tool.bullets.map((b) => (
          <li key={b}>{b}</li>
        ))}
      </ul>
      {tool.limit && <p className="ls-th-limit">{tool.limit}</p>}
      <span className="ls-th-go" aria-hidden="true">Open tool →</span>
    </Link>
  );
}

function FeaturedCard({ tool }: { tool: HubTool }) {
  return (
    <Link href={`/tools/${tool.slug}`} className="ls-th-card ls-th-feat" data-tool-card={tool.slug}>
      <div className="ls-th-feat-main">
        <div className="ls-th-top">
          <span className="ls-th-start">Start here</span>
          <AccessBadge tag={tool.access} />
        </div>
        <div className="ls-th-feat-title">
          <ToolIcon icon={tool.icon} size={26} />
          <h3 className="ls-th-name lg">{tool.name}</h3>
        </div>
        <p className="ls-th-desc lg">
          {tool.tagline} One check tells you if ChatGPT names your business.
        </p>
      </div>
      <div className="ls-th-feat-side">
        <ul className="ls-th-list">
          {tool.bullets.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
        <span className="ls-th-go" aria-hidden="true">Open tool →</span>
      </div>
    </Link>
  );
}

const itemListLd = {
  '@context': 'https://schema.org',
  '@type': 'ItemList',
  name: 'Free GEO & AI visibility tools',
  numberOfItems: ALL_TOOLS.length,
  itemListElement: ALL_TOOLS.map((t, i) => ({
    '@type': 'ListItem',
    position: i + 1,
    name: t.name,
    url: `https://livesov.com/tools/${t.slug}`,
  })),
};

export default function ToolsHubPage() {
  return (
    <SeoLayout>
      <Breadcrumbs items={[{ name: 'Free Tools', url: '/tools' }]} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(itemListLd) }} />
      <section className="ls-wrap ls-tool-hero ls-th-hero">
        <span className="ls-eyebrow">Free tools</span>
        <h1 className="ls-h1">
          Free GEO &amp; AI visibility <span className="ls-em acc">tools.</span>
        </h1>
        <p className="ls-lead">
          Ten free utilities to help you understand and improve how AI platforms see your brand.
          No signup required for most. Built by the team behind Livesov.
        </p>
        <nav className="ls-th-jump" aria-label="Tool groups">
          {GROUPS.map((g) => (
            <a key={g.id} href={`#${g.id}`}>{g.title}</a>
          ))}
        </nav>
      </section>

      <div className="ls-wrap ls-th-body">
        {GROUPS.map((g) => {
          const featured = g.tools.find((t) => t === FEATURED);
          const rest = g.tools.filter((t) => t !== FEATURED);
          return (
            <section key={g.id} id={g.id} className="ls-th-group" aria-labelledby={`${g.id}-h`}>
              <div className="ls-th-head">
                <h2 id={`${g.id}-h`} className="ls-th-h2">{g.title}</h2>
                <p className="ls-small">{g.intro}</p>
              </div>
              {featured && <FeaturedCard tool={featured} />}
              <div className={`ls-th-grid n${rest.length}`}>
                {rest.map((t) => (
                  <ToolCard key={t.slug} tool={t} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </SeoLayout>
  );
}
