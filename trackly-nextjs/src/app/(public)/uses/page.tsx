import type { Metadata } from 'next';
import Link from 'next/link';
import SeoLayout, { SeoHero, Breadcrumbs } from '@/components/seo/SeoLayout';
import { Section, FaqSection, LongForm, PillarLinks, JsonLd } from '@/components/seo/SeoSections';

const PATH = '/uses';
const PAGE_URL = `https://livesov.com${PATH}`;
const TITLE = 'AI Visibility Use Cases for Local SEO Agencies | Livesov';
const DESCRIPTION =
  'AI visibility use cases for local SEO agencies: track how ChatGPT, Gemini and Perplexity recommend local businesses, HVAC, plumbing, roofing and dental, and report it.';

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  keywords:
    'ai visibility use cases, local seo agency ai visibility, ai visibility for local businesses, ai visibility for hvac companies, ai visibility report for clients',
  alternates: { canonical: PATH },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: PAGE_URL,
    siteName: 'Livesov',
    type: 'website',
    images: [
      {
        url: 'https://livesov.com/og-image.png',
        width: 1200,
        height: 630,
        alt: 'AI visibility use cases for local SEO agencies | Livesov',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: TITLE,
    description: DESCRIPTION,
    images: ['https://livesov.com/og-image.png'],
  },
};

const USES = [
  {
    href: '/uses/ai-visibility-for-local-businesses',
    label: 'AI visibility for local businesses',
    description: 'Near me and city prompts for plumbers, HVAC, roofers and dentists. See who AI names instead.',
  },
  {
    href: '/uses/ai-visibility-report-for-agencies',
    label: 'AI visibility reports for clients',
    description: 'What Livesov client reports include and how agencies brand the data today.',
  },
  {
    href: '/uses/ai-overview-tracker',
    label: 'AI Overview tracker',
    description: 'See when Google shows an AI Overview for a keyword and whether it cites the client.',
  },
];

const RANK_USES = [
  {
    href: '/uses/rank-tracker-for-local-businesses',
    label: 'Rank tracker for local businesses',
    description: 'Google rankings by service and city for plumbers, HVAC, roofers and dentists.',
  },
  {
    href: '/uses/rank-tracker-for-agencies',
    label: 'Rank tracker for agencies',
    description: 'Every client in one login, with scheduled reports.',
  },
  { href: '/uses/white-label-rank-tracker', label: 'White label rank tracker', description: 'Rank reports with your logo and a share link for every client.' },
  {
    href: '/uses/city-level-rank-tracking',
    label: 'City level rank tracking',
    description: 'See the Google position in each city a client serves.',
  },
  {
    href: '/uses/rank-tracker-with-client-reports',
    label: 'Rank tracker with client reports',
    description: 'PDF, HTML and CSV reports, emailed weekly or monthly.',
  },
  {
    href: '/uses/daily-rank-tracker',
    label: 'Daily rank tracker',
    description: 'Fresh positions every day, with rank drop alerts.',
  },
];

// Carried over from the old /use-cases page, which 301s here.
const faqs = [
  {
    question: 'Is Livesov agency-friendly?',
    answer:
      'Yes. The Agency plan supports multi-brand tracking under one workspace, client-ready PDF reports, API access for your own reporting, and a partner program with recurring commissions. Reports carry Livesov branding today.',
  },
  {
    question: 'Can a single person manage this, or do I need a team?',
    answer:
      'A single operator is the most common pattern. Setup takes about 5 minutes per client and Livesov runs automatically after that. Most agencies check the dashboard once or twice a week and respond to email alerts as they come in.',
  },
  {
    question: 'How does Livesov fit next to the SEO tools an agency already uses?',
    answer:
      'Livesov covers what AI assistants say about a client, plus Google rankings by city. It does not replace backlink tools or on-site analytics. Most agencies run it next to them.',
  },
  {
    question: 'What does a typical first month look like?',
    answer:
      'Week 1: add the client, approve prompts and start tracking. Week 2: review the baseline and find the biggest gaps. Weeks 3 and 4: fix citations, listings and content. From week 5: measure the change and repeat.',
  },
];

const collectionSchema = {
  '@context': 'https://schema.org',
  '@type': 'CollectionPage',
  name: 'AI Visibility Use Cases for Local SEO Agencies',
  url: PAGE_URL,
  description: DESCRIPTION,
  isPartOf: { '@type': 'WebSite', name: 'Livesov', url: 'https://livesov.com/' },
  hasPart: [...USES, ...RANK_USES].map((u) => ({
    '@type': 'WebPage',
    name: u.label,
    url: `https://livesov.com${u.href}`,
  })),
};

export default function UsesHubPage() {
  return (
    <SeoLayout>
      <Breadcrumbs items={[{ name: 'Use Cases', url: PATH }]} />
      <JsonLd data={collectionSchema} />

      <SeoHero
        title="AI Visibility Use Cases for Local SEO Agencies"
        subtitle="How local SEO agencies use Livesov to see whether ChatGPT, Gemini, Perplexity, Claude and Grok recommend their clients, and to prove it in a report."
        ctaText="Start free"
        ctaHref="/signup"
      />

      <PillarLinks title="AI visibility use cases" links={USES} />
      <PillarLinks title="Rank tracking use cases" links={RANK_USES} />

      <Section pad="24px 24px 80px">
        <LongForm>
          <p>
            AI visibility use cases for local SEO agencies all start the same way: pick the
            questions a client&apos;s customers ask an AI assistant, run them on a schedule, and
            see who gets named. Livesov handles the tracking, the competitor comparison and the
            client report. Your agency handles the fixes.
          </p>

          <h2>A new measurable deliverable for the retainer</h2>
          <p>
            AI visibility tracking is new to most local clients and easy to measure: mention rate,
            share of voice, position in the answer and cited sources. It fits into SEO and content
            retainers and gives the agency a clear number for every monthly review. See the full
            setup on <Link href="/solutions/agencies">Livesov for agencies</Link>.
          </p>

          <h2>The same loop for every client</h2>
          <p>
            Measure the baseline, find the biggest gap, fix it, then measure again in the next
            cycle. Livesov is the measurement. Your team is the action.
          </p>
        </LongForm>
      </Section>

      <FaqSection title="Use cases: FAQ" items={faqs} />
    </SeoLayout>
  );
}
