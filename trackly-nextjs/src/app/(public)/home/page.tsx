'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { PRICING_PLANS } from '@/lib/constants';
import SiteShell from '@/components/site/SiteShell';

/* ──────────────────────────────────────────────────────────────────────────
   Livesov home page, built from the "Livesov home page redesign" Claude
   Design canvas (Desktop home 1440). Styles live in the `.lh-*` block of
   src/styles/livesov-site.css and use the site tokens and fonts. Header links
   render from MARKETING_NAV_LINKS in SiteHeader; #how-it-works is the
   homeHref target of that list.

   Topic rules for this page (pinned by tests/homepage-topic.test.ts):
   - The demo shows a local SEO client, not a SaaS product.
   - No competitor is named in the page body.
   - It renders the shared site footer like every other public page.
   ────────────────────────────────────────────────────────────────────────── */

const ENGINES = [
  { name: 'ChatGPT', pct: 46 },
  { name: 'Claude', pct: 38 },
  { name: 'Gemini', pct: 31 },
  { name: 'Perplexity', pct: 24 },
  { name: 'Grok', pct: 18 },
];

const HEALTH = [
  { k: 'Visibility', v: 80 },
  { k: 'Sentiment', v: 72 },
  { k: 'Accuracy', v: 86 },
  { k: 'Competitive', v: 66 },
];

function Arrow({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
  );
}

function Check({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5L20 7" /></svg>
  );
}

/* ─── Hero + product preview ─── */
function Hero() {
  // Ring: r=35, circumference 220; 78 of 100 fills 171.5.
  return (
    <>
      <section className="ls-wrap lh-hero">
        <div className="lh-hero-copy">
          <div className="lh-pill"><span aria-hidden="true" />Live share of voice for AI search</div>
          <h1 className="lh-h1">AI visibility tracker for <span className="lh-em">agencies.</span></h1>
          <p className="lh-lead">
            Livesov tracks how ChatGPT, Claude, Gemini, Perplexity and Grok answer local buyers&apos; questions, and shows whether each client is mentioned, recommended or ignored. Google rankings by city come with it.
          </p>
          <div className="lh-cta-row">
            <Link href="/geo-audit" className="ls-btn ls-btn-pri lh-btn-lg lh-lift">Run my free audit<Arrow /></Link>
            <Link href="/pricing" className="ls-btn ls-btn-out lh-btn-lg">See pricing</Link>
          </div>
          <p className="lh-trust">No credit card · Report in about 90 seconds · Plans from $19/mo</p>
        </div>

        <div className="lh-preview" data-testid="home-preview" role="img" aria-label="Livesov dashboard for a local plumbing client: brand health, share of voice by engine and latest AI mentions">
          <div className="lh-preview-top">
            <div className="lh-preview-ws">Acme Plumbing · Austin, TX</div>
            <div className="lh-preview-chips"><span>Last 30 days</span><span>5 engines</span></div>
          </div>
          <div className="lh-preview-row">
            <div className="lh-health">
              <div className="lh-cap on-dark">Brand health</div>
              <div className="lh-health-score">
                <svg aria-hidden="true" width="84" height="84" viewBox="0 0 84 84">
                  <circle cx="42" cy="42" r="35" fill="none" stroke="var(--ls-dark-line)" strokeWidth="8" />
                  <circle cx="42" cy="42" r="35" fill="none" stroke="var(--ls-lime)" strokeWidth="8" strokeLinecap="round" strokeDasharray="171.5 220" transform="rotate(-90 42 42)" />
                  <text x="42" y="51" textAnchor="middle" fill="#fff" fontSize="26" fontWeight="700" fontFamily="inherit">78</text>
                </svg>
                <span>of 100</span>
              </div>
              <div className="lh-health-bars">
                {HEALTH.map((h) => (
                  <div key={h.k}><span>{h.k}</span><i aria-hidden="true"><b style={{ width: `${h.v}%` }} /></i></div>
                ))}
              </div>
            </div>
            <div className="lh-sov">
              <div className="lh-cap">Share of voice by engine</div>
              {ENGINES.map((e) => (
                <div key={e.name} className="lh-sov-row">
                  <span>{e.name}</span>
                  <i aria-hidden="true"><b style={{ width: `${e.pct}%` }} /></i>
                  <strong>{e.pct}%</strong>
                </div>
              ))}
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

      <section className="lh-band">
        <div className="ls-wrap lh-band-in">
          <span className="lh-cap">Queried on schedule</span>
          <div className="lh-band-list">
            {ENGINES.map((e) => <span key={e.name}>{e.name}</span>)}
          </div>
        </div>
      </section>
    </>
  );
}

/* ─── Problem ─── */
function Problem() {
  const x = <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>;
  return (
    <section className="ls-wrap lh-sec lh-sec-first">
      <div className="lh-head">
        <span className="lh-eyebrow">The problem</span>
        <h2 className="lh-h2">Your SEO tools are <span className="lh-em">blind to AI search.</span></h2>
        <p className="lh-lead">
          SEO suites and Search Console are built around Google rankings. Where a suite tracks AI answers at all, it is a paid add-on on top of the base plan.
        </p>
      </div>
      <div className="lh-vs">
        <div className="lh-vs-card old">
          <h3>The old way</h3>
          <ul>
            {['Google rankings only', 'Counting clicks', 'Keyword based tracking', 'No idea what AI says'].map((t) => <li key={t}>{x}{t}</li>)}
          </ul>
        </div>
        <div className="lh-vs-card new">
          <h3>With Livesov</h3>
          <ul>
            {['Up to five AI engines, on a schedule', 'Share of voice and sentiment', 'Natural language buyer prompts', 'Cited sources and hallucination flags'].map((t) => <li key={t}><Check size={20} />{t}</li>)}
          </ul>
        </div>
      </div>
      <div className="lh-stats">
        <div className="ls-topline"><span className="lh-stat-v">By city</span><span className="lh-body">Google rankings checked from each town a client serves</span></div>
        <div className="ls-topline"><span className="lh-stat-v">$19</span><span className="lh-body">a month to start, no SEO suite or add-on needed</span></div>
        <div className="ls-topline"><span className="lh-stat-v">5</span><span className="lh-body">AI engines you can query on a schedule</span></div>
      </div>
    </section>
  );
}

/* ─── How it works ─── */
function HowItWorks() {
  const steps = [
    { n: '01', t: 'Add a client', d: 'Add the domain, service, city and local competitors. Start fast with suggested near me prompts.' },
    { n: '02', t: 'We query the engines', d: 'Prompts run on a schedule. Every answer is parsed for mentions, sentiment and cited sources.' },
    { n: '03', t: 'Watch share of voice', d: 'See wins, losses, and the pages search-enabled engines cite for every client.' },
  ];
  return (
    <section className="ls-wrap lh-sec" id="how-it-works">
      <div className="lh-head-row">
        <div className="lh-head">
          <span className="lh-eyebrow">How it works</span>
          <h2 className="lh-h2">Set up in <span className="lh-em">under two minutes.</span></h2>
        </div>
        <Link href="/features" className="lh-tl">Explore all features<Arrow size={16} /></Link>
      </div>
      <div className="lh-grid-3">
        {steps.map((s) => (
          <div key={s.n} className="lh-card">
            <span className="lh-step-n">{s.n}</span>
            <h3 className="lh-h3">{s.t}</h3>
            <p className="lh-body">{s.d}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ─── Features ─── */
const FEATURE_ICONS: Record<string, React.ReactNode> = {
  sov: <><path d="M21.2 15.9A10 10 0 1 1 8 2.8" /><path d="M22 12A10 10 0 0 0 12 2v10z" /></>,
  proof: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /><path d="M8 13h8M8 17h5" /></>,
  sentiment: <><circle cx="12" cy="12" r="10" /><path d="M8 14s1.5 2 4 2 4-2 4-2" /><path d="M9 9.5h.01M15 9.5h.01" /></>,
  halluc: <><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4M12 17h.01" /></>,
  bench: <><path d="M3 21h18" /><path d="M7 21V11M12 21V5M17 21v-7" /></>,
  custom: <><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /><path d="M12 7v6M9 10h6" /></>,
};

function Features() {
  const feats = [
    { i: 'sov', t: 'Share of voice', d: 'A daily percentage of how often each client shows up across the engines you track.' },
    { i: 'proof', t: 'Evidence and proof', d: 'Verbatim output, the exact prompt and every cited source. Drill to the exact line.' },
    { i: 'sentiment', t: 'Sentiment', d: 'Every mention scored and charted, with alerts when tone drops.' },
    { i: 'halluc', t: 'Hallucination detection', d: 'Flags invented features, wrong pricing or false facts before buyers see them.' },
    { i: 'bench', t: 'Competitor benchmarks', d: 'Track rivals in real time and get alerted the day one overtakes you.' },
    { i: 'custom', t: 'Custom queries', d: 'Add your own buyer questions and long tail prompts for every client.' },
  ];
  return (
    <section className="ls-wrap lh-sec" id="features">
      <div className="lh-head">
        <span className="lh-eyebrow">Features</span>
        <h2 className="lh-h2">Your complete <span className="lh-em">AI visibility tracker.</span></h2>
      </div>
      <div className="lh-grid-3">
        {feats.map((f) => (
          <div key={f.t} className="lh-card">
            <span className="lh-feat-ic">
              <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{FEATURE_ICONS[f.i]}</svg>
            </span>
            <h3 className="lh-h3 sm">{f.t}</h3>
            <p className="lh-body">{f.d}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ─── Compare ─── */
function Compare() {
  // Generic columns on purpose: this page names no competitor.
  const rows = [
    { k: 'Google rankings', a: 'Yes, by city', b: 'Yes', c: 'Yes' },
    { k: 'AI answer tracking', a: 'Up to five engines', b: 'Paid add-on', c: 'No' },
    { k: 'AI share of voice', a: 'Yes', b: 'With add-on', c: 'No' },
    { k: 'Sentiment', a: 'Yes', b: 'Rarely', c: 'No' },
    { k: 'Hallucination detection', a: 'Yes', b: 'No', c: 'No' },
    { k: 'Cited source attribution', a: 'Yes', b: 'With add-on', c: 'No' },
    { k: 'Client PDF reports', a: 'Yes', b: 'Yes', c: 'Some' },
    { k: 'Starting price', a: '$19/mo', b: 'About $100/mo and up', c: 'Varies' },
  ];
  return (
    <section className="ls-wrap lh-sec" id="compare">
      <div className="lh-head">
        <span className="lh-eyebrow">Compare</span>
        <h2 className="lh-h2">The SEO tools <span className="lh-em">haven&apos;t caught up yet.</span></h2>
      </div>
      <div className="lh-table-box">
        <table className="lh-table">
          <caption className="ls-sr">Livesov compared with a typical SEO suite and a rank tracker</caption>
          <thead>
            <tr>
              <th scope="col"><span className="ls-sr">Feature</span></th>
              <th scope="col" className="hl">Livesov</th>
              <th scope="col">Typical SEO suite</th>
              <th scope="col">Rank tracker only</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.k} className={i === rows.length - 1 ? 'price' : undefined}>
                <th scope="row">{r.k}</th>
                <td className="hl">{r.a}</td>
                <td className={r.b === 'No' ? 'no' : undefined}>{r.b}</td>
                <td className={r.c === 'No' ? 'no' : undefined}>{r.c}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="lh-note">A general picture of each kind of tool, not one vendor. Plans and add-ons change, so check a vendor&apos;s own pricing page before comparing.</p>
    </section>
  );
}

/* ─── Who it's for ─── */
function UseCases() {
  const cards = [
    { t: 'Local SEO agencies', d: 'Client ready PDF reports, multi brand workspaces and bulk audits. 100 tracked prompts per Agency workspace.', ic: <><rect x="2" y="7" width="20" height="14" rx="2" /><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2M2 13h20" /></> },
    { t: 'Home service marketers', d: 'Plumbing, HVAC and roofing clients. Track emergency and near me prompts in every city they serve.', ic: <><path d="M3 11l9-8 9 8" /><path d="M5 10v11h14V10" /><path d="M10 21v-6h4v6" /></> },
    { t: 'Dental and medical marketers', d: 'See which practices AI recommends for each treatment, and catch wrong hours or phone numbers.', ic: <><rect x="3" y="3" width="18" height="18" rx="4" /><path d="M12 8v8M8 12h8" /></> },
    { t: 'Local business owners', d: 'No SEO background needed. Add your service and city, and see who AI names instead of you.', ic: <><path d="M3 9l1.5-5h15L21 9" /><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" /><path d="M4.5 12v9h15v-9" /><path d="M10 21v-5h4v5" /></> },
  ];
  return (
    <section className="ls-wrap lh-sec">
      <div className="lh-head">
        <span className="lh-eyebrow">Who it&apos;s for</span>
        <h2 className="lh-h2">Built for teams who <span className="lh-em">market local businesses.</span></h2>
      </div>
      <div className="lh-grid-4">
        {cards.map((c) => (
          <div key={c.t} className="lh-card">
            <svg aria-hidden="true" className="lh-use-ic" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{c.ic}</svg>
            <h3 className="lh-h3 sm">{c.t}</h3>
            <p className="lh-body">{c.d}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ─── Pricing ─── */
// Display order for plan features on the home cards (same items as
// PRICING_PLANS, grouped the way the design lists them).
const FEATURE_ORDER = [/brand/i, /tracked prompts/i, /platforms/i, /competitor/i, /auto-run|manual run/i, /geo audit/i, /sentiment/i, /premium/i, /support/i, /api/i];
const featureRank = (f: string) => {
  const i = FEATURE_ORDER.findIndex((re) => re.test(f));
  return i === -1 ? FEATURE_ORDER.length : i;
};
// "15 tracked prompts (shared across all brands)" renders the note on its own line.
const splitNote = (f: string) => {
  const m = f.match(/^(.*?)\s*(\((?:shared|about)\b[^)]*\))$/);
  return m ? { main: m[1], note: m[2] } : { main: f, note: '' };
};

function Pricing() {
  // Derived from PRICING_PLANS in src/lib/constants.ts - the same source the
  // /pricing page reads - so the homepage can never disagree with /pricing.
  // Free is hidden here as on /pricing: the copy promises trial-backed plans.
  const tiers = PRICING_PLANS.filter((p) => p.name !== 'Free').map((p) => ({
    k: p.name,
    price: p.price,
    // headline is "8,000 AI credits/month" - the card renders the unit itself.
    credits: p.headline.replace(/\s*AI credits\/month\s*$/i, ''),
    f: [...p.features].sort((a, b) => featureRank(a) - featureRank(b)).map(splitNote),
    pop: !!p.featured,
  }));
  return (
    <section className="ls-wrap lh-sec" id="pricing-plans">
      <div className="lh-head-row">
        <div className="lh-head">
          <span className="lh-eyebrow">Pricing</span>
          <h2 className="lh-h2">Simple plans for every <span className="lh-em">client list.</span></h2>
        </div>
        <Link href="/pricing" className="lh-tl">Compare all plans<Arrow size={16} /></Link>
      </div>
      <div className="lh-plans">
        {tiers.map((t) => (
          <div key={t.k} className={'lh-plan' + (t.pop ? ' pop' : '')}>
            <div className="lh-plan-h">
              <h3>{t.k}</h3>
              {t.pop && <span className="ls-badge">Most popular</span>}
            </div>
            <div className="lh-plan-p">
              <div className="lh-plan-price"><b>{t.price}</b><span>/mo</span></div>
              <div className="lh-plan-cred">{t.credits} AI credits / month</div>
            </div>
            <Link href="/signup" className={'ls-btn ls-btn-block lh-plan-btn ' + (t.pop ? 'ls-btn-pri lh-lift' : 'ls-btn-out')}>Start 7 day trial</Link>
            <ul className="lh-plan-feat">
              {t.f.map((f) => (
                <li key={f.main}>
                  <Check />
                  {f.note ? <span className="lh-plan-two"><span>{f.main}</span><small>{f.note}</small></span> : <span>{f.main}</span>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="lh-note center">No credit card. 1 credit = 1 prompt checked on 1 engine. Annual billing saves 20%.</p>
    </section>
  );
}

/* ─── Final CTA ─── */
function CTA() {
  const router = useRouter();
  const [domain, setDomain] = useState('');
  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const d = domain.trim();
    router.push(d ? `/geo-audit?url=${encodeURIComponent(d)}` : '/geo-audit');
  };
  return (
    <section className="lh-cta" id="audit">
      <div className="lh-cta-in">
        <h2 className="lh-h2 cta">
          See what AI says about your brand <span className="lh-em lime">in 90 seconds.</span>
        </h2>
        <p>Free audit, no signup. We score how easy your page is for ChatGPT, Perplexity and Google AI to quote.</p>
        <form className="lh-cta-form" onSubmit={go}>
          <label htmlFor="home-domain" className="ls-sr">Website to audit</label>
          <input id="home-domain" type="text" placeholder="yourclient.com" value={domain} onChange={(e) => setDomain(e.target.value)} />
          <button type="submit" className="ls-btn ls-btn-dark">Run my audit</button>
        </form>
      </div>
    </section>
  );
}

export default function LivesovHomePage() {
  return (
    <SiteShell className="lh">
      <Hero />
      <Problem />
      <HowItWorks />
      <Features />
      <Compare />
      <UseCases />
      <Pricing />
      <CTA />
    </SiteShell>
  );
}
