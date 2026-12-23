import type { Metadata } from 'next';
import Link from 'next/link';
import { Breadcrumbs } from '@/components/seo/SeoLayout';
import SiteShell from '@/components/site/SiteShell';
import { FeatureIcon, type FeatureIconName } from '@/components/site/FeatureIcon';
import RevealOnScroll from '@/components/site/RevealOnScroll';
import { PLAN_LIMITS } from '@/lib/constants';

export const metadata: Metadata = {
  title: { absolute: 'Livesov Features | Share of Voice, Sentiment and Cited Sources' },
  description:
    'Share of voice, sentiment, cited sources and hallucination alerts across ChatGPT, Claude, Gemini, Perplexity and Grok. See every Livesov feature.',
  alternates: { canonical: '/features' },
  openGraph: {
    title: 'Livesov Features | Share of Voice, Sentiment and Cited Sources',
    description:
      'Share of voice, sentiment, cited sources and hallucination alerts across ChatGPT, Claude, Gemini, Perplexity and Grok.',
    url: 'https://livesov.com/features',
    siteName: 'Livesov',
    type: 'website',
    images: [{ url: 'https://livesov.com/og-image.png', width: 1200, height: 630, alt: 'Livesov features' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Livesov Features | Share of Voice, Sentiment and Cited Sources',
    description:
      'Share of voice, sentiment, cited sources and hallucination alerts across ChatGPT, Claude, Gemini, Perplexity and Grok.',
    images: ['https://livesov.com/og-image.png'],
  },
};

/* ──────────────────────────────────────────────────────────────────────────
   /features, built from the "Livesov features page redesign" Claude Design
   canvas (Desktop features 1440). It shares the home page look: the `.lh-*`
   classes (type, preview card, mention rows, cards, icons) plus the `.lf-*`
   block in src/styles/livesov-site.css for the feature panels.
   Sample workspace data is the fictional local client "Acme Plumbing".
   ────────────────────────────────────────────────────────────────────────── */
const ENGINES = [
  { name: 'ChatGPT', pct: 46 },
  { name: 'Claude', pct: 38 },
  { name: 'Google AI Overview', pct: 35 },
  { name: 'Gemini', pct: 31 },
  { name: 'Google AI Mode', pct: 27 },
  { name: 'Perplexity', pct: 24 },
  { name: 'Grok', pct: 18 },
];
// Bar heights only (a shape, not a score); the seventh day is the drop.
const SENTIMENT = [60, 72, 66, 80, 76, 84, 40, 52, 70, 78, 86, 90];
const DROP_INDEX = 6;

const AGENCY: { i: FeatureIconName; t: string; d: string }[] = [
  { i: 'pdf', t: 'Client ready PDF reports', d: 'Export a clean report for each client in one click.' },
  { i: 'layers', t: 'Multi brand workspaces', d: 'Unlimited brands on Pro and Agency plans.' },
  { i: 'audit', t: 'Bulk website audits', d: `Up to ${PLAN_LIMITS.agency.geoAudits} audits a month to win new clients.` },
  { i: 'api', t: 'API access', d: 'Pipe data into your own dashboards on the Agency plan.' },
];

// Word for word the home page's How it works steps.
const STEPS = [
  { n: '01', t: 'Add a client', d: 'Add the domain, service, city and local competitors. Start fast with suggested near me prompts.' },
  { n: '02', t: 'We query the engines', d: 'Prompts run on a schedule. Every answer is parsed for mentions, sentiment and cited sources.' },
  { n: '03', t: 'Watch share of voice', d: 'See wins, losses, and the pages search-enabled engines cite for every client.' },
];

function Arrow({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
  );
}

function Panel({ n, name, icon, title, em, body, flip, testId, children }: {
  n: string; name: string; icon: FeatureIconName; title: string; em: string; body: string;
  flip?: boolean; testId?: string; children: React.ReactNode;
}) {
  return (
    <article className={'lf-panel' + (flip ? ' flip' : '')} data-reveal data-testid={testId}>
      <div className="lf-panel-copy">
        <div className="lf-panel-k"><FeatureIcon name={icon} /><span className="lf-num">{n} · {name}</span></div>
        <h2 className="lf-h2">{title}<span className="lh-em">{em}</span></h2>
        <p className="lf-body">{body}</p>
      </div>
      <div className="lf-panel-vis">{children}</div>
    </article>
  );
}

export default function FeaturesPage() {
  return (
    <SiteShell className="lh lf">
      <Breadcrumbs items={[{ name: 'Features', url: '/features' }]} />
      <RevealOnScroll />

      {/* ── Hero ── */}
      <section className="ls-wrap lf-hero">
        <div className="lh-hero-copy">
          <span className="lh-eyebrow">Features</span>
          <h1 className="lf-h1">Everything AI says about your clients, <span className="lh-em">in one pane of glass.</span></h1>
          <p className="lh-lead lf-lead">
            Share of voice, sentiment, cited sources and hallucination flags across seven AI engines. Proof, not vibes.
          </p>
          <div className="lh-cta-row">
            <Link href="/signup" className="ls-btn ls-btn-pri lh-btn-lg lh-lift">Start free trial<Arrow /></Link>
            <Link href="/geo-audit" className="ls-btn ls-btn-out lh-btn-lg">Run a free audit</Link>
          </div>
        </div>

        <div className="lh-preview lf-preview" data-testid="features-preview" role="img" aria-label="Livesov workspace for a local plumbing client: the seven engines it queries and the latest AI mentions">
          <div className="lh-preview-top">
            <div className="lh-preview-ws">Acme Plumbing · Austin, TX</div>
            <div className="lh-preview-chips"><span>Last 30 days</span><span>7 engines</span></div>
          </div>
          <div className="lf-engines">
            <div className="lh-cap">Queried on schedule</div>
            <div className="lf-engine-chips">
              {ENGINES.map((e) => <span key={e.name}><i aria-hidden="true" />{e.name}</span>)}
            </div>
          </div>
          <div className="lh-mentions">
            <div className="lh-cap">Latest mentions</div>
            <div className="lh-mention"><span className="lh-tag-w"><span className="lh-tag ok">Recommended</span></span><span className="lh-eng">ChatGPT</span><span className="lh-q">&ldquo;best emergency plumber in Austin&rdquo;</span></div>
            <div className="lh-mention"><span className="lh-tag-w"><span className="lh-tag mid">Mentioned</span></span><span className="lh-eng">Perplexity</span><span className="lh-q">&ldquo;who fixes water heaters near me&rdquo;</span></div>
            <div className="lh-mention"><span className="lh-tag-w"><span className="lh-tag bad">Hallucination</span></span><span className="lh-eng">Grok</span><span className="lh-q">Wrong phone number quoted. Proof saved.</span></div>
          </div>
        </div>
      </section>

      {/* ── Feature panels ── */}
      <section className="ls-wrap lf-panels" aria-label="Features">
        <Panel n="01" name="Share of voice" icon="sov" title="Know your slice of " em="every AI answer." testId="feature-panel-1"
          body="A daily percentage across ChatGPT, Claude, Gemini, Perplexity, Grok, Google AI Overview and Google AI Mode. See which engine loves your client and which one ignores them.">
          <div className="lf-vis lf-bars" role="img" aria-label="Sample share of voice by engine">
            <div className="lh-cap">Share of voice · Acme Plumbing</div>
            {ENGINES.map((e) => (
              <div key={e.name} className="lh-sov-row">
                <span>{e.name}</span>
                <i aria-hidden="true"><b style={{ width: `${e.pct * 2}%` }} /></i>
                <strong className="ls-mono">{e.pct}%</strong>
              </div>
            ))}
          </div>
        </Panel>

        <Panel n="02" name="Evidence and proof" icon="proof" title="Drill to " em="the exact line." flip
          body="Every result keeps the verbatim answer, the prompt and the sources the engine cited. Show clients real proof in every report.">
          <div className="ls-proof lf-proof">
            <span className="cap">PROMPT</span>
            <span className="lf-proof-q">&ldquo;Who is the best emergency plumber in Austin?&rdquo;</span>
            <span className="cap" style={{ marginTop: 6 }}>CHATGPT ANSWER</span>
            <span className="lf-proof-a">
              For a burst pipe at night, <span className="ls-hl">Acme Plumbing</span> is a strong pick because of 24/7 service and upfront pricing...
            </span>
            <span className="cap" style={{ marginTop: 6 }}>CITED SOURCES</span>
            <span className="ls-mono lf-proof-src">
              <span>acmeplumbing.example/emergency</span><span>review-site.example/acme-plumbing</span>
            </span>
          </div>
        </Panel>

        <Panel n="03" name="Sentiment" icon="sentiment" title="Tone, " em="scored per mention."
          body="Charted over time with alerts the moment sentiment drops.">
          <div className="lf-vis" role="img" aria-label="Sample sentiment trend by day, with one drop that sent an alert">
            <div className="lh-cap">Sentiment per mention, by day</div>
            <div className="lf-sent">
              {SENTIMENT.map((h, i) => (
                <span key={i} className={i === DROP_INDEX ? 'drop' : undefined}>
                  <i style={{ height: `${h}%` }} /><em>{i + 1}</em>
                </span>
              ))}
            </div>
            <div className="lf-sent-foot">
              <span className="lh-cap">Day</span>
              <span className="lf-legend"><i aria-hidden="true" />Sentiment drop, alert sent</span>
            </div>
          </div>
        </Panel>

        <Panel n="04" name="Hallucination detection" icon="halluc" title="Catch " em="made up facts." flip
          body="Flags invented features, wrong pricing or false claims, so you can correct them fast.">
          <div className="lf-warm">
            <div className="lf-flag">
              <span className="ls-mono lf-flag-k">FLAGGED · GROK</span>
              <span>&ldquo;Acme Plumbing is closed on weekends.&rdquo;</span>
              <span className="lf-flag-fix">Actual: open 24/7. Correction suggested.</span>
            </div>
          </div>
        </Panel>

        <Panel n="05" name="Competitor benchmarks" icon="bench" title="Know when you " em="get overtaken."
          body={`Track up to ${PLAN_LIMITS.agency.competitors} competitors with overtake alerts.`}>
          <div className="lf-vis lf-ranks">
            <div className="lf-rank you"><span>You</span><span className="ls-mono">#1</span></div>
            <div className="lf-rank"><span>Competitor A</span><span className="ls-mono">#2</span></div>
            <div className="lf-rank"><span>Competitor B</span><span className="ls-mono">#3</span></div>
          </div>
        </Panel>

        <Panel n="06" name="Custom queries" icon="custom" title="Ask what " em="buyers ask." flip
          body="Add your own buyer questions and long tail prompts, or start from suggested buyer prompts.">
          <div className="lf-vis lf-chips">
            <span>best hvac company near me</span>
            <span>who installs heat pumps</span>
            <span>top rated plumber</span>
            <span className="dark">+ Add prompt</span>
          </div>
        </Panel>
      </section>

      {/* ── Agencies ── */}
      <section className="ls-wrap lh-sec">
        <div className="lh-head">
          <span className="lh-eyebrow">Made for agencies</span>
          <h2 className="lh-h2">Run every client <span className="lh-em">from one account.</span></h2>
        </div>
        <div className="lh-grid-4">
          {AGENCY.map((a) => (
            <div key={a.t} className="lh-card lf-card" data-reveal>
              <FeatureIcon name={a.i} />
              <h3 className="lh-h3 sm">{a.t}</h3>
              <p className="lh-body">{a.d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── How it works ── */}
      <section className="ls-wrap lh-sec" id="how">
        <div className="lh-head-row">
          <h2 className="lh-h2">How it works, <span className="lh-em">in three steps.</span></h2>
          <Link href="/how-it-works" className="lh-tl">See the full walkthrough<Arrow size={16} /></Link>
        </div>
        <div className="lh-grid-3">
          {STEPS.map((s) => (
            <div key={s.n} className="lh-card lf-card" data-reveal>
              <span className="lh-step-n">{s.n}</span>
              <h3 className="lh-h3">{s.t}</h3>
              <p className="lh-body">{s.d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="ls-wrap lf-cta-wrap">
        <div className="ls-cta-band row dark lf-cta" data-reveal>
          <h2 className="lh-h2 lf-cta-h">Start tracking in <span className="lh-em lime">two minutes.</span></h2>
          <div className="lh-cta-row lf-cta-btns">
            <Link href="/signup" className="ls-btn ls-btn-pri lh-btn-lg lh-lift">Start 7 day free trial<Arrow /></Link>
            <Link href="/pricing" className="ls-btn ls-btn-light lh-btn-lg">See pricing</Link>
          </div>
        </div>
      </section>
    </SiteShell>
  );
}
