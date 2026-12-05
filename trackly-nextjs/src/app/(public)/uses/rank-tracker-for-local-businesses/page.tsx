import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import SeoLayout, { SeoHero, Breadcrumbs } from '@/components/seo/SeoLayout';
import { Section, FaqSection, LongForm, JsonLd } from '@/components/seo/SeoSections';

// The one rank tracker page for local trades. The four trade pages
// (plumbers, roofers, HVAC, dentists) were near-identical templates and are
// merged in here as sections; their old URLs 301 to this page (next.config.ts).
// Organic Google positions only (no Maps grid or local pack).
const PATH = '/uses/rank-tracker-for-local-businesses';
const PAGE_URL = `https://livesov.com${PATH}`;
const TITLE = 'Rank Tracker for Local Businesses | Google Rankings by City | Livesov';
const DESCRIPTION =
  'Rank tracker for local businesses: plumbers, roofers, HVAC companies and dentists. See where you rank on Google in each city you serve. Free 7-day trial.';

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  keywords:
    'rank tracker for local businesses, local business rank tracker, small business rank tracker, local seo rank tracking, rank tracker for small business, rank tracker for plumbers, rank tracker for roofers, rank tracker for hvac companies, rank tracker for dentists',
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
        alt: 'Rank Tracker for Local Businesses | Livesov',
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

const faqs = [
  {
    question: 'Do I need to know SEO to use it?',
    answer:
      'No. Add your website, list the services you sell and pick your city. Livesov shows where you rank and what changed.',
  },
  {
    question: 'Does it track Google Maps?',
    answer:
      'No. Livesov tracks your organic Google position from the city you pick. Maps and local pack results are not counted.',
  },
  {
    question: 'Which keywords should a local business track?',
    answer:
      'Track each service you want more of, the emergency terms, and a city version for every town you serve. A plumber tracks drain cleaning and water heater replacement, an HVAC company tracks ac repair and furnace repair, a roofer tracks repair, replacement and storm terms, and a dentist tracks each treatment plus emergency dentist.',
  },
  {
    question: 'How much does it cost?',
    answer:
      'Starter is $19 a month for 250 keywords checked weekly. Every plan starts with a 7-day free trial.',
  },
];

const webPageSchema = {
  '@context': 'https://schema.org',
  '@type': 'WebPage',
  name: 'Rank Tracker for Local Businesses',
  url: PAGE_URL,
  description: DESCRIPTION,
  isPartOf: { '@type': 'WebSite', name: 'Livesov', url: 'https://livesov.com/' },
  about: {
    '@type': 'SoftwareApplication',
    name: 'Livesov',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web',
  },
};

export default function RankTrackerForLocalBusinessesPage() {
  return (
    <SeoLayout>
      <Breadcrumbs
        items={[
          { name: 'Rank Tracker', url: '/rank-tracker' },
          { name: 'Rank Tracker for Local Businesses', url: PATH },
        ]}
      />
      <JsonLd data={webPageSchema} />

      <SeoHero
        title="Rank Tracker for Local Businesses"
        subtitle="A rank tracker for local businesses that checks Google from your own town. See where you rank for every service, in every city you serve."
        ctaText="Start free trial"
        ctaHref="/signup"
      />

      <Section pad="0 24px 56px" width={1000}>
        <Image
          src="/rank-tracker-shot.webp"
          alt="rank tracker for local businesses"
          width={924}
          height={540}
          priority
          style={{ width: '100%', height: 'auto', borderRadius: 12, border: '1px solid var(--card-border, #e8e5e1)' }}
        />
      </Section>

      <Section pad="24px 24px 64px">
        <LongForm>
          <p>
            A rank tracker for local businesses matters because local businesses win jobs from Google, and
            most of those searches name a service and a city. Livesov tracks your position for
            each one, from the city where the customer searches.
          </p>

          <h2>Track the searches that bring calls</h2>
          <ul>
            <li>[service] near me</li>
            <li>[service] [city]</li>
            <li>best [service] in [city]</li>
            <li>emergency [service]</li>
            <li>[service] prices</li>
          </ul>
          <p>
            Swap in your own service and city, and add them in one batch. Keywords that name a city are checked from
            that city on their own.
          </p>

          <h2>Checked from your town, on mobile</h2>
          <p>
            Most of these searches happen on a phone, close to home. Pick a city for each keyword,
            pick mobile or desktop, and see the result your customers see. Track several towns in
            your service area to find where you are strong and where you are not.
          </p>

          <h2>Simple enough to run yourself</h2>
          <p>
            No SEO background needed. Add your website, type your services one per line, pick your city, and the first check runs within 10 minutes.
          </p>

          <h2>Know when a ranking drops</h2>
          <p>
            Weekly checks come with every plan, daily checks with Agency. Set a rank drop alert and
            get an email or a Slack message when a money keyword falls, before the phone goes quiet.
          </p>

          <h2>For the agencies that serve local businesses</h2>
          <p>
            Track every client from one login, send scheduled PDF reports, and give each client a
            read-only view of their rankings. Starter covers 250 keywords checked weekly for $19 a
            month.
          </p>

          <h2 id="plumbers">Rank tracker for plumbers</h2>
          <p>
            Track drain, water heater and emergency plumbing keywords from every town you serve.
          </p>
          <ul>
            <li>emergency plumber</li>
            <li>drain cleaning</li>
            <li>water heater replacement</li>
            <li>burst pipe repair</li>
            <li>plumber dallas</li>
          </ul>
          <p>
            Emergency searches turn into calls within minutes. Star them, check them daily on
            Agency, and put them at the top of every report so a drop never goes unseen.
          </p>

          <h2 id="hvac">Rank tracker for HVAC companies</h2>
          <ul>
            <li>ac repair</li>
            <li>furnace repair</li>
            <li>heat pump installation</li>
            <li>emergency hvac service</li>
            <li>ac repair austin</li>
          </ul>
          <p>
            AC keywords peak in summer and furnace keywords in winter. Keep the full ranking
            history for both, so you can see whether last season&apos;s work held before the next
            rush starts.
          </p>

          <h2 id="roofers">Rank tracker for roofers</h2>
          <ul>
            <li>roof repair</li>
            <li>roof replacement</li>
            <li>storm damage roof repair</li>
            <li>metal roofing contractor</li>
            <li>roofer tampa</li>
          </ul>
          <p>
            After a storm, searches spike in the towns that were hit. Track those towns ahead of
            time, so you know where you already rank and where you need work before the calls
            start.
          </p>

          <h2 id="dentists">Rank tracker for dentists</h2>
          <ul>
            <li>emergency dentist</li>
            <li>dental implants</li>
            <li>teeth whitening</li>
            <li>family dentist</li>
            <li>dentist denver</li>
          </ul>
          <p>
            Implants and cosmetic work bring in the most per patient. Group those keywords, star
            them, and watch them closely in every report. Track the neighborhoods your patients
            come from, not only the city name.
          </p>

          <h2>And what AI says about you</h2>
          <p>
            More customers now ask ChatGPT or read Google&apos;s AI Overview before they call. See
            if they name you on <Link href="/uses/ai-visibility-for-local-businesses">AI visibility for local businesses</Link>, or see every feature on
            the <Link href="/rank-tracker">rank tracker</Link> page.
          </p>
        </LongForm>
      </Section>

      <FaqSection title="Rank Tracker for Local Businesses: FAQ" items={faqs} />

      <Section pad="56px 24px 80px" width={820}>
        <div style={{ textAlign: 'center' }}>
          <Link href="/signup" className="land-btn land-btn-primary" style={{ padding: '14px 36px', fontSize: 16 }}>
            Start free trial
          </Link>
        </div>
      </Section>
    </SeoLayout>
  );
}
