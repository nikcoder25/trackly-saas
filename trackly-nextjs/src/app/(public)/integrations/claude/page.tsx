import type { Metadata } from 'next';
import SeoLayout, { SeoHero, Breadcrumbs } from '@/components/seo/SeoLayout';
import {
  Section,
  SectionHeader,
  FeatureGrid,
  ProcessSteps,
  FaqSection,
  Callout,
  LongForm,
  PillarLinks,
} from '@/components/seo/SeoSections';

export const metadata: Metadata = {
  title: 'Claude Connector: Livesov AI Visibility Data in Claude | Livesov',
  description:
    'Connect Livesov to Claude with our MCP connector. Ask Claude about your AI visibility, Google rankings, competitors, buyer questions and fixes. OAuth sign-in, no API key needed.',
  keywords:
    'livesov claude connector, livesov mcp, ai visibility mcp server, claude mcp connector, livesov claude',
  alternates: { canonical: '/integrations/claude' },
  openGraph: {
    title: 'Livesov Connector for Claude',
    description: 'Bring your Livesov AI visibility data into Claude through MCP.',
    url: 'https://livesov.com/integrations/claude',
    siteName: 'Livesov',
    type: 'article',
    images: [{ url: 'https://livesov.com/og-image.png', width: 1200, height: 630, alt: 'Livesov + Claude' }],
  },
};

const features = [
  { icon: '📊', title: 'Visibility scores', description: 'Share of voice, per-engine scores, tone and history for every brand on your account.' },
  { icon: '🏁', title: 'Competitor ranking', description: 'Which rivals AI answers name most, and the gap between you and the next one.' },
  { icon: '❓', title: 'Buyer questions', description: 'The questions you win and lose, and which rival gets named instead.' },
  { icon: '💬', title: 'AI answer excerpts', description: 'Real mentions with position, tone and cited sources, filterable by engine.' },
  { icon: '🛠', title: 'Fix list', description: 'Recommendations sorted by severity. Claude can mark a fix in progress, done or ignored.' },
  { icon: '▶️', title: 'Start scans', description: 'Kick off a new scan from chat and check its progress. Scans use your plan credits.' },
  { icon: '⚙️', title: 'Manage brands', description: 'Create brands, edit settings, add or remove tracked questions, discover new ones and save brand facts.' },
  { icon: '🧰', title: 'Fix Engine', description: 'Scan your site, generate fixes, stage previews, ship, verify or revert, and set automation.' },
  { icon: '📍', title: 'Audits', description: 'Run regional AI audits and NAP citation audits, then read the results in chat.' },
  { icon: '📈', title: 'Rank tracking', description: 'Track, edit, recheck and remove Google keywords, see rank history and set rank alerts.' },
  { icon: '🔔', title: 'Alerts and reports', description: 'Create visibility alerts, schedule PDF reports, read notifications and your activity log.' },
  { icon: '🧭', title: 'Deeper analysis', description: 'Competitors by engine, past answers per question and the AI search fan-out behind each answer.' },
];

const steps = [
  { title: 'Add the connector', description: 'In Claude open Settings → Connectors. Find Livesov in the directory, or click "Add custom connector" and paste https://livesov.com/api/mcp' },
  { title: 'Sign in to Livesov', description: 'Claude opens the Livesov consent screen. Log in and approve access. No API key to copy.' },
  { title: 'Ask Claude', description: 'Turn the connector on in a chat and ask about your brands. Claude calls the Livesov tools for you.' },
];

const tools = [
  ['list_brands', 'Brands on your account with latest share of voice and last scan', 'Read'],
  ['get_visibility', 'Share of voice, change, per-engine scores, tone, goal and history', 'Read'],
  ['get_competitors', 'Rival ranking by share of mentions and gap to the next rival', 'Read'],
  ['get_questions', 'Winning and losing buyer questions and the rivals named instead', 'Read'],
  ['get_mentions', 'AI answer excerpts with position, tone and sources', 'Read'],
  ['get_cited_sources', 'Most cited domains and your own-site citations', 'Read'],
  ['get_recommendations', 'Fix list, most severe first', 'Read'],
  ['update_recommendation', 'Set a fix to open, in progress, done or ignored', 'Write'],
  ['get_accuracy', 'Wrong facts AI states compared to your saved brand facts', 'Read'],
  ['get_credits', 'Plan, credits left and manual scans left today', 'Read'],
  ['start_scan', 'Starts a new scan (spends credits) and returns a run id', 'Write'],
  ['get_scan_status', 'Progress of a running scan', 'Read'],
  ['list_rank_websites', 'Rank-tracked websites with average position and top 10 count', 'Read'],
  ['get_rank_positions', 'Google position, change and ranking URL for each keyword', 'Read'],
  ['add_rank_keywords', 'Start tracking keywords on Google (uses rank credits)', 'Write'],
  ['get_rank_credits', 'Rank tracking credits used and left', 'Read'],
  ['get_brand', 'A brand\'s settings, questions, competitors and engines', 'Read'],
  ['create_brand', 'Add a new brand to track', 'Write'],
  ['update_brand', 'Change brand settings, competitors, engines, goal or schedule', 'Write'],
  ['delete_brand', 'Delete a brand and its data (asks for confirm)', 'Write'],
  ['add_questions', 'Add tracked buyer questions', 'Write'],
  ['remove_questions', 'Stop tracking questions', 'Write'],
  ['discover_questions', 'Find new buyer questions with AI', 'Write'],
  ['get_discovered_questions', 'Results of a question discovery job', 'Read'],
  ['get_brand_facts', 'True facts saved for the brand', 'Read'],
  ['set_brand_facts', 'Add or update brand facts', 'Write'],
  ['set_accuracy_issue_fixed', 'Mark a wrong-fact issue fixed or open', 'Write'],
  ['recheck_accuracy', 'Re-check one fact against an engine', 'Write'],
  ['list_alerts', 'AI visibility alert rules', 'Read'],
  ['create_alert', 'Add an AI visibility alert', 'Write'],
  ['update_alert', 'Turn an alert on or off, rename or change it', 'Write'],
  ['delete_alert', 'Delete an alert', 'Write'],
  ['get_competitor_analysis', 'Rivals named per AI engine, all time', 'Read'],
  ['get_question_history', 'Past answers per question and engine', 'Read'],
  ['get_fanout', 'Sub-searches AI engines ran behind the answers', 'Read'],
  ['get_report_schedule', 'Automatic PDF report schedule', 'Read'],
  ['set_report_schedule', 'Turn the weekly or monthly PDF report on or off', 'Write'],
  ['get_notifications', 'Latest in-app notifications', 'Read'],
  ['mark_notifications_read', 'Mark notifications read', 'Write'],
  ['get_activity_log', 'Recent account activity', 'Read'],
  ['list_team', 'Team members and roles', 'Read'],
  ['list_fixes', 'Fix Engine website fixes, modules and GEO health', 'Read'],
  ['get_fix', 'One fix with its generated change and history', 'Read'],
  ['scan_for_fixes', 'Crawl the site to detect fixes', 'Write'],
  ['get_fix_scan_status', 'Progress of a fix scan', 'Read'],
  ['fix_action', 'Generate, approve, stage, ship, verify, revert or dismiss a fix', 'Write'],
  ['update_fix', 'Note, assignee or archive a fix', 'Write'],
  ['get_automation', 'Fix Engine automation settings', 'Read'],
  ['update_automation', 'Change Fix Engine automation', 'Write'],
  ['list_regional_audits', 'Regional AI audits', 'Read'],
  ['start_regional_audit', 'Ask AI engines from chosen regions (spends credits)', 'Write'],
  ['get_regional_audit', 'Regional audit results per region', 'Read'],
  ['cancel_regional_audit', 'Stop a running regional audit', 'Write'],
  ['list_nap_audits', 'NAP citation audits', 'Read'],
  ['start_nap_audit', 'Check name, address and phone on listing URLs', 'Write'],
  ['get_nap_audit', 'NAP audit score and mismatches', 'Read'],
  ['rerun_nap_audit', 'Run a NAP audit again', 'Write'],
  ['set_nap_audit_schedule', 'Re-run a NAP audit weekly or monthly', 'Write'],
  ['get_rank_history', 'Every Google check for one keyword', 'Read'],
  ['update_rank_keywords', 'Star, group, relocate or change keyword settings', 'Write'],
  ['remove_rank_keywords', 'Stop tracking keywords', 'Write'],
  ['recheck_rank_keywords', 'Check keyword positions now', 'Write'],
  ['search_rank_locations', 'Find Google locations to track from', 'Read'],
  ['list_rank_alerts', 'Rank alert rules and recent alerts', 'Read'],
  ['create_rank_alert', 'Add a rank alert', 'Write'],
  ['delete_rank_alert', 'Delete a rank alert', 'Write'],
  ['remove_rank_website', 'Stop tracking a whole website (asks for confirm)', 'Write'],
];

const faqs = [
  { question: 'Do I need a paid Livesov plan?', answer: 'You need a Livesov account. The connector works on every plan, including the trial. Tools that start scans use your normal plan credits.' },
  { question: 'Which Claude apps work?', answer: 'Claude on the web, Claude Desktop and Claude mobile through Connectors, plus Claude Code and any other MCP client that supports remote servers over Streamable HTTP.' },
  { question: 'What can Claude see?', answer: 'Only the brands your Livesov user can already see in the dashboard. Team roles, brand access and plan limits apply exactly as they do in the app.' },
  { question: 'How do I disconnect?', answer: 'Remove the connector in Claude, or go to Dashboard → Account & Plan → Connected apps in Livesov and disconnect Claude. That revokes every token it holds.' },
  { question: 'Can I use an API key instead of OAuth?', answer: 'Yes, for clients that do not support OAuth. Create a key in Account & Plan and send it as Authorization: Bearer lsv_... to https://livesov.com/api/mcp.' },
  { question: 'Who do I contact for help?', answer: 'Email hello@livesov.com. We reply within one business day.' },
];

export default function ClaudeIntegrationPage() {
  return (
    <SeoLayout>
      <Breadcrumbs items={[{ name: 'Integrations', url: '/integrations' }, { name: 'Claude', url: '/integrations/claude' }]} />

      <SeoHero
        title={
          <>
            Livesov +{' '}
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-[var(--brand)] to-[#6366f1]">Claude</span>
          </>
        }
        subtitle="The Livesov connector brings your AI visibility data into Claude. Ask how your brand shows up in ChatGPT, Gemini, Perplexity, Claude and Google AI Overviews, see which competitors win, and work your fix list from chat."
        ctaText="Start free"
        ctaHref="/signup"
      />

      <Section background="var(--bg-section, #f7f5f1)" pad="72px 24px">
        <SectionHeader label="What Claude can do" title="Your Livesov dashboard, inside the chat" subtitle={`${tools.length} tools over a secure MCP connection.`} />
        <FeatureGrid items={features} columns={3} />
      </Section>

      <Section pad="72px 24px">
        <SectionHeader label="Setup" title="Connect in under a minute" />
        <ProcessSteps steps={steps} />
      </Section>

      <Section background="var(--bg-section, #f7f5f1)" pad="64px 24px">
        <LongForm>
          <Callout title="Connection details" variant="note">
            Server URL: <code>https://livesov.com/api/mcp</code>
            <br />
            Transport: Streamable HTTP. Auth: OAuth 2.1 with PKCE and dynamic client registration.
          </Callout>

          <h2>Example prompts</h2>
          <ul>
            <li>&quot;How visible is my brand in AI answers this month, and which engine dropped the most?&quot;</li>
            <li>&quot;Which competitors does ChatGPT recommend instead of us, and for which buyer questions?&quot;</li>
            <li>&quot;Show me the top five fixes for my brand and mark the first one as in progress.&quot;</li>
            <li>&quot;Which websites do AI answers cite most in my category? Is my own site cited?&quot;</li>
            <li>&quot;Start a new scan for my brand and tell me when it finishes.&quot;</li>
          </ul>

          <h2>Tools</h2>
          <table>
            <thead>
              <tr><th>Tool</th><th>What it does</th><th>Type</th></tr>
            </thead>
            <tbody>
              {tools.map(([name, desc, type]) => (
                <tr key={name}><td><code>{name}</code></td><td>{desc}</td><td>{type}</td></tr>
              ))}
            </tbody>
          </table>

          <h2>Security and data</h2>
          <p>
            Access tokens last one hour and refresh tokens rotate every 30 days. Codes and tokens
            are stored only as hashes. Requests are limited to 120 per minute per connection. Claude
            only receives data your Livesov user can already see. Read our{' '}
            <a href="/privacy">privacy policy</a> and <a href="/terms">terms</a>.
          </p>

          <h2>Support</h2>
          <p>
            Email <a href="mailto:hello@livesov.com">hello@livesov.com</a> for help with the connector.
          </p>
        </LongForm>
      </Section>

      <FaqSection title="Claude connector FAQ" items={faqs} />

      <PillarLinks
        title="More ways to plug Livesov in"
        links={[
          { href: '/integrations/api', label: 'API & webhooks', description: 'What is available today.' },
          { href: '/integrations/wordpress', label: 'WordPress plugin', description: 'Apply approved fixes straight to your site.' },
          { href: '/integrations/slack', label: 'Slack', description: 'Fix Engine updates in any channel.' },
          { href: '/integrations', label: 'All integrations', description: 'Every LLM, alert route, and export format.' },
        ]}
      />
    </SeoLayout>
  );
}
