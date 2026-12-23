import type { Metadata } from 'next';
import SeoLayout, { SeoHero, Breadcrumbs } from '@/components/seo/SeoLayout';
import {
  Section,
  SectionHeader,
  FeatureGrid,
  FaqSection,
  Callout,
  LongForm,
  PillarLinks,
} from '@/components/seo/SeoSections';
import EmailOff from '@/components/EmailOff';

export const metadata: Metadata = {
  title: 'Livesov API: REST Endpoints, MCP, Webhooks & Exports',
  description:
    'The Livesov REST API and MCP server, plus outbound webhooks, JSON and CSV exports, Google Sheets sync, Linear and Jira. Every way to get Livesov data into your own systems.',
  keywords:
    'livesov api, ai visibility api, geo api, llm tracking api, ai visibility webhooks, livesov data export',
  alternates: { canonical: '/integrations/api' },
  openGraph: {
    title: 'Livesov API: REST Endpoints, MCP, Webhooks & Exports',
    description: 'Every way to get Livesov data into your own systems today.',
    url: 'https://livesov.com/integrations/api',
    siteName: 'Livesov',
    type: 'article',
    images: [
      {
        url: 'https://livesov.com/og-image.png',
        width: 1200,
        height: 630,
        alt: 'Livesov Data Access',
      },
    ],
  },
};

const available = [
  {
    icon: '🌐',
    title: 'REST API',
    description: 'Brands, visibility, mentions, competitors, cited sources, fixes, audits and Google ranks over plain HTTPS with a bearer key. Reads and writes, including starting a scan.',
  },
  {
    icon: '🤖',
    title: 'MCP server',
    description: 'The same tools for AI apps. Connect Claude, ChatGPT, Cursor or any MCP client to https://livesov.com/api/mcp with OAuth or an API key.',
  },
  {
    icon: '🔑',
    title: 'API keys',
    description: 'Create up to 10 keys per account under Settings → Apps. Each key acts as you, with your plan limits and credits. Delete one and it stops working at once.',
  },
  {
    icon: '🪝',
    title: 'Outbound webhook',
    description: 'A per-brand HTTPS endpoint that receives Fix Engine notifications as a JSON body with a text field. Slack-incoming-webhook compatible, so it also works with Zapier, Make, n8n, or your own service.',
  },
  {
    icon: '📄',
    title: 'JSON brand export',
    description: 'Download a brand and its full run history as JSON, straight from the dashboard. This is the complete record, not a summary.',
  },
  {
    icon: '📊',
    title: 'CSV export',
    description: 'Fix Engine results export to CSV for spreadsheets, BI tools, and client reporting.',
  },
  {
    icon: '📑',
    title: 'Scheduled PDF reports',
    description: 'Weekly or monthly client-ready reports, generated and emailed to a distribution list you configure.',
  },
  {
    icon: '🎫',
    title: 'Linear & Jira',
    description: 'Native tracker integrations. A fix becomes a real issue in your backlog, with the context attached.',
  },
  {
    icon: '🗒',
    title: 'Google Sheets',
    description: 'Connect a sheet and let Livesov write into it - the path most agencies use for always-current client dashboards.',
  },
];

const planned = [
  { icon: '🔐', title: 'Scoped keys', description: 'Read-only and write scopes per key. Today every key has the full access of its owner.' },
  { icon: '✍️', title: 'Signed webhooks', description: 'HMAC-SHA256 signatures and typed event payloads, so you can verify and route by event.' },
  { icon: '📦', title: 'SDKs', description: 'Thin TypeScript and Python wrappers over the REST API.' },
];

const faqs = [
  {
    question: 'Does Livesov have a public REST API today?',
    answer:
      'Yes. Create an API key under Settings → Apps, then POST to https://livesov.com/api/v1/tools/<name> with the key as a bearer token. GET https://livesov.com/api/v1 returns the full list of endpoints with their input schemas. The same tools are also served to AI apps over MCP at https://livesov.com/api/mcp.',
  },
  {
    question: 'What can the API do?',
    answer:
      'Everything the Livesov connector for Claude can do: list brands, read share of voice, mentions, competitors and cited sources, manage tracked questions, alerts and report schedules, run the Fix Engine, run regional and listing audits, and read and manage Google rank tracking. Calls that start a scan or an audit spend credits, the same as in the dashboard.',
  },
  {
    question: 'Are there rate limits?',
    answer:
      'Yes. Each key can make 120 calls a minute. Past that the API answers 429 with a Retry-After header. Plan limits and credits apply exactly as they do in the dashboard.',
  },
  {
    question: 'How do I get Livesov data into my own systems right now?',
    answer:
      'Three routes, in rough order of how most teams use them. Point the brand webhook at a Zapier or Make catch hook and fan out from there. Connect a Google Sheet and read from it downstream. Or export the brand as JSON and load it into your own store - that export carries the full run history, so it is the right choice for a one-off backfill or an audit.',
  },
  {
    question: 'Are webhook requests signed?',
    answer:
      'Not today. Livesov POSTs a JSON body to the URL you configured, with no signature header. Treat the webhook URL itself as the secret, and prefer an endpoint that does not act on the payload without its own checks. Signed payloads are in development.',
  },
  {
    question: 'Can I bring my own LLM API keys?',
    answer:
      'Yes, and this one is shipped. Agency-plan tenants can supply their own OpenAI, Anthropic, Google, Perplexity, and xAI keys, so every measurement call is billed and attributed to their own accounts. Everything else - parsing, scoring, dashboards, reports - works identically.',
  },
  {
    question: 'Can my clients use the API in their own systems?',
    answer:
      'Yes. A key works from any language or tool that can send an HTTPS request: your own backend, n8n, Make, Zapier Webhooks, a Google Apps Script. A key acts as the account that created it, so give each client their own Livesov login or team seat rather than sharing your key.',
  },
  {
    question: 'Can I trigger a measurement run programmatically?',
    answer:
      'Yes. POST to /api/v1/tools/start_scan with a brand_id, then poll /api/v1/tools/get_scan_status. A scan spends credits and counts against your daily manual scans, the same as pressing the button in the dashboard.',
  },
];

export default function ApiIntegrationPage() {
  return (
    <SeoLayout>
      <Breadcrumbs items={[{ name: 'Integrations', url: '/integrations' }, { name: 'API & data access', url: '/integrations/api' }]} />

      <SeoHero
        title={
          <>
            Getting your data{' '}
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-[var(--brand)] to-[#6366f1]">
              out of Livesov
            </span>
          </>
        }
        subtitle="A REST API and an MCP server for reads and writes, plus webhooks, JSON and CSV exports, Google Sheets, Linear and Jira."
        ctaText="Start free"
        ctaHref="/signup"
      />

      <Section pad="56px 24px 0" width={1000}>
        <Callout title="Quick start" variant="tip">
          Create a key under <strong>Settings → Apps</strong>, then call any endpoint with it:
          <pre style={{ overflowX: 'auto', margin: '12px 0 0' }}>
            <code>{`curl -X POST https://livesov.com/api/v1/tools/get_visibility \\
  -H "Authorization: Bearer lsv_your_key" \\
  -H "Content-Type: application/json" \\
  -d '{"brand_id": "your_brand_id"}'`}</code>
          </pre>
          The answer is <code>{'{ "data": …, "summary": "…" }'}</code> on success and{' '}
          <code>{'{ "error": "…" }'}</code> on failure. The full list of endpoints, with input
          schemas, is at <a href="/api/v1">/api/v1</a>.
        </Callout>
      </Section>

      <Section background="var(--bg-section, #f7f5f1)" pad="64px 24px">
        <SectionHeader
          label="Available today"
          title="Nine ways to get data in and out"
          subtitle="All shipped, all usable without talking to us first."
        />
        <FeatureGrid items={available} columns={3} />
      </Section>

      <Section pad="72px 24px">
        <SectionHeader
          label="In development"
          title="Not shipped — do not plan against these"
          subtitle="Listed so you know what is coming, and so nobody builds against something that does not exist yet."
        />
        <FeatureGrid items={planned} columns={3} />
      </Section>

      <Section background="var(--bg-section, #f7f5f1)" pad="64px 24px">
        <LongForm>
          <h2>Picking a route</h2>
          <p>
            <strong>Your own code or automation → REST API.</strong> Every endpoint is{' '}
            <code>POST /api/v1/tools/&lt;name&gt;</code> with a JSON body. Start with{' '}
            <code>list_brands</code> to get a <code>brand_id</code>, then call{' '}
            <code>get_visibility</code>, <code>get_mentions</code>, <code>get_competitors</code>,{' '}
            <code>get_cited_sources</code> or <code>get_rank_positions</code>. Status codes: 401 for
            a bad key, 404 for an unknown endpoint, 422 when the call cannot be done (wrong brand,
            plan limit, no credits), 429 when you are over 120 calls a minute.
          </p>
          <p>
            <strong>An AI app → MCP.</strong> Point Claude, ChatGPT, Cursor or any MCP client at{' '}
            <code>https://livesov.com/api/mcp</code>. See the{' '}
            <a href="/integrations/claude">Claude connector</a> page for setup.
          </p>
          <p>
            <strong>Real-time push → webhook.</strong> Set a public HTTPS URL per brand in{' '}
            <strong>Dashboard → Alerts</strong>. Livesov POSTs{' '}
            <code>{'{ "text": "…" }'}</code> to it for Fix Engine notifications. Because that shape
            is Slack-compatible, the same field drives{' '}
            <a href="/integrations/slack">Slack</a>, <a href="/integrations/zapier">Zapier</a>,
            Make, n8n, or your own endpoint with no adapter.
          </p>
          <p>
            <strong>A live spreadsheet → Google Sheets.</strong> Connect a sheet and Livesov writes
            into it. For agencies this is usually the fastest path to a client-facing dashboard,
            because the client already knows how to read a spreadsheet.
          </p>
          <p>
            <strong>Everything, once → JSON export.</strong> The brand export carries the full
            historical run record rather than a rollup, which makes it the right input for a
            warehouse load, an analyst notebook, or an audit.
          </p>
          <p>
            <strong>Work that needs doing → Linear or Jira.</strong> Connect a tracker and fixes
            arrive as real issues with their context attached, instead of as messages someone has to
            re-type into a backlog.
          </p>

          <h2>Bring your own keys</h2>
          <p>
            Enterprise and regulated customers often need every AI API call attributed to their own
            org account — for compliance, cost transparency, or a negotiated rate limit. Agency-plan
            tenants can supply their own keys for any combination of OpenAI, Anthropic, Google,
            Perplexity, and xAI. These are your LLM provider keys, separate from Livesov API keys.
          </p>

          <h2>If something is missing</h2>
          <p>
            Tell us what you would call and why. It shapes what gets built next. Email{' '}
            <EmailOff>
              <a href="mailto:hello@livesov.com">hello@livesov.com</a>
            </EmailOff>
            .
          </p>
        </LongForm>
      </Section>

      <FaqSection title="Data access FAQ" items={faqs} />

      <PillarLinks
        title="More ways to plug Livesov in"
        links={[
          { href: '/integrations/wordpress', label: 'WordPress plugin', description: 'Apply approved fixes straight to your site.' },
          { href: '/integrations/slack', label: 'Slack', description: 'Updates in the channel your team lives in.' },
          { href: '/integrations/zapier', label: 'Zapier', description: 'Fan updates out to 5,000+ apps.' },
          { href: '/integrations', label: 'All integrations', description: 'Every LLM, alert route, and export format.' },
        ]}
      />
    </SeoLayout>
  );
}
