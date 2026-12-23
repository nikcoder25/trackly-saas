'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Breadcrumbs } from '@/components/seo/SeoLayout';
import SiteShell from '@/components/site/SiteShell';
import { PRICING_PLANS, PRICING_COMPARISON } from '@/lib/constants';
import { PLAN_CREDITS, ECONOMY_MODEL_BY_PLATFORM, PREMIUM_MODEL_BY_PLATFORM } from '@/lib/plan-config';
import {
  PUBLIC_TIERS, TIER_LABEL, TIER_TO_PLAN, COMPARISON_ROWS, CREDIT_MATH, RANK_STRIP, RUNS_PER_MONTH, SCENARIOS,
  ENGINE_NAMES, GOOGLE_NAMES, TRACKED_ENGINE_COUNT,
  autoRunLabel, buildFaq, creditVerdict, money,
} from './pricing-data';

/* ──────────────────────────────────────────────────────────────────────────
   /pricing in the house look: the home page type, plan cards, tables and
   cards (`.lh-*`), plus the small `.lp-*` block in livesov-site.css.
   Every plan, price and limit is read from the plan source of truth through
   ./pricing-data, so nothing here is typed by hand.
   ────────────────────────────────────────────────────────────────────────── */

const FAQ = buildFaq({ economy: ECONOMY_MODEL_BY_PLATFORM, premium: PREMIUM_MODEL_BY_PLATFORM });
const PLANS = PRICING_PLANS.filter((plan) => plan.name !== 'Free');
const c = (n: number) => n.toLocaleString('en-US');

function Check() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5L20 7" /></svg>
  );
}
function Arrow() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
  );
}
// "30 tracked prompts (shared across all brands)" puts the note on its own line.
const splitNote = (f: string) => {
  const m = f.match(/^(.*?)\s*(\((?:shared|about)\b[^)]*\))$/);
  return m ? { main: m[1], note: m[2] } : { main: f, note: '' };
};
// Comparison cells hold a tick or cross glyph in the data; the page shows words.
const cell = (v: string) => {
  if (v === '\u2713') return { text: 'Yes', no: false };
  if (v === '\u2717') return { text: 'No', no: true };
  return { text: v.replace(/^\u2713\s*/, ''), no: false };
};

export default function PricingPage() {
  const [annual, setAnnual] = useState(false);

  return (
    <SiteShell className="lh lp">
      <Breadcrumbs items={[{ name: 'Pricing', url: '/pricing' }]} />
      {/* FAQPage JSON-LD for the FAQ below, which renders its own markup. */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: FAQ.map((f) => ({
              '@type': 'Question',
              name: f.q,
              acceptedAnswer: { '@type': 'Answer', text: f.a },
            })),
          }),
        }}
      />

      {/* ── Hero ── */}
      <section className="ls-wrap lp-hero">
        <span className="lh-eyebrow">Pricing</span>
        <h1 className="lf-h1 lp-h1">Google rankings and AI visibility. <span className="lh-em">One tool, one bill.</span></h1>
        <p className="lh-lead lp-lead" data-testid="pricing-lead">
          Track where your clients rank in Google from their own city, and whether {ENGINE_NAMES} recommend them.
        </p>
        <p className="lh-trust">
          Plans from {TIER_TO_PLAN.starter.price}/mo. Every plan has a 7 day free trial. No credit card needed.
        </p>
        <div className="ls-toggle" role="group" aria-label="Billing period">
          <button type="button" aria-pressed={!annual} onClick={() => setAnnual(false)}>Monthly</button>
          <button type="button" aria-pressed={annual} onClick={() => setAnnual(true)}>Annual <span className="save">-20%</span></button>
        </div>
      </section>

      {/* ── Plan cards ── */}
      <section className="ls-wrap lp-plans-sec" id="plans">
        <h2 className="ls-sr">Plans</h2>
        <div className="lh-plans">
          {PLANS.map((plan) => {
            const pop = !!plan.featured;
            const tier = plan.name.toLowerCase();
            const cfg = PLAN_CREDITS[tier];
            return (
              <div
                key={plan.name}
                className={'lh-plan' + (pop ? ' pop' : '')}
                data-testid="plan-card"
                data-plan={tier}
                data-credits={cfg.monthlyCredits}
                data-prompts={cfg.trackedPromptsPerAccount}
                data-chatbots={cfg.maxPlatforms}
              >
                <div className="lh-plan-h">
                  <h3>{plan.name}</h3>
                  {pop && <span className="ls-badge">Most popular</span>}
                </div>
                <p className="lp-plan-sub">{plan.sub}</p>
                <div className="lh-plan-p">
                  <div className="lh-plan-price" data-testid="plan-price">
                    <b>{annual ? plan.annualPrice : plan.price}</b>
                    {annual && <s>{plan.price}</s>}
                    <span>{annual ? '/mo, billed yearly' : '/mo'}</span>
                  </div>
                  <div className="lh-plan-cred" data-testid="plan-credits">{plan.headline.replace(/\/month$/, ' / month')}</div>
                </div>
                <Link
                  href={`/signup?plan=${tier}&billing=${annual ? 'annual' : 'monthly'}`}
                  className={'ls-btn ls-btn-block lh-plan-btn ' + (pop ? 'ls-btn-pri lh-lift' : 'ls-btn-out')}
                >
                  {plan.cta}
                </Link>
                <p className="lp-plan-trial">7 day free trial. No credit card.</p>
                {plan.rankFeatures.length > 0 && (
                  <>
                    <h4 className="lp-plan-group">Google rank tracking</h4>
                    <ul className="lh-plan-feat" aria-label={`${plan.name} Google rank tracking`}>
                      {plan.rankFeatures.map((f) => <li key={f}><Check /><span>{f}</span></li>)}
                    </ul>
                  </>
                )}
                <h4 className="lp-plan-group">AI visibility</h4>
                <ul className="lh-plan-feat" aria-label={`${plan.name} AI visibility`}>
                  {plan.features.map(splitNote).map((f) => (
                    <li key={f.main}>
                      <Check />
                      {f.note ? <span className="lh-plan-two"><span>{f.main}</span><small>{f.note}</small></span> : <span>{f.main}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
        <p className="lh-note center" data-testid="pricing-engines-note">
          {TRACKED_ENGINE_COUNT} AI engines: {ENGINE_NAMES}. {GOOGLE_NAMES} are on every plan, outside the chatbot engine limit.
        </p>
        <p className="lh-note center">
          1 AI credit = 1 prompt checked on 1 engine. 1 rank credit = 1 keyword checked to the top 30 (top 100 uses 2). Cancel anytime. No setup fees.
        </p>
        <div className="lh-grid-4 lp-strip">
          {RANK_STRIP.map((i) => (
            <div key={i.t} className="lh-card lp-strip-card">
              <h3 className="lh-h3 sm">{i.t}</h3>
              <p className="lh-body">{i.d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── Plan comparison (same rows as the dashboard) ── */}
      <section className="ls-wrap lh-sec" id="compare-plans">
        <div className="lh-head">
          <span className="lh-eyebrow">Plan limits</span>
          <h2 className="lh-h2">Compare <span className="lh-em">every plan.</span></h2>
          <p className="lh-body">The same comparison your dashboard shows after sign in. The numbers come straight from the plan settings the product enforces.</p>
        </div>
        <div className="lh-table-box">
          <table className="lh-table lp-table" data-testid="plan-table">
            <caption className="ls-sr">Plan limits for Starter, Pro and Agency</caption>
            <thead>
              <tr>
                <th scope="col">Feature</th>
                {PUBLIC_TIERS.map((t) => (
                  <th key={t} scope="col" className={t === 'pro' ? 'hl' : undefined}>
                    {TIER_LABEL[t]} <span className="lp-th-price">{annual ? TIER_TO_PLAN[t].annualPrice : TIER_TO_PLAN[t].price}/mo</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {COMPARISON_ROWS.map((row) => (
                <tr key={row.feature}>
                  <th scope="row">{row.feature}</th>
                  {PUBLIC_TIERS.map((t) => (
                    <td key={t} className={(t === 'pro' ? 'hl' : '') + (row.values[t] === 'No' ? ' no' : '') || undefined}>{row.values[t]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── Credit maths ── */}
      <section className="ls-wrap lh-sec" id="credit-maths">
        <div className="lh-head">
          <span className="lh-eyebrow">Credit maths</span>
          <h2 className="lh-h2">
            What {PUBLIC_TIERS.map((t) => c(PLAN_CREDITS[t].monthlyCredits)).join(', ')} credits <span className="lh-em">really buy.</span>
          </h2>
          <p className="lh-body">
            One AI credit is one prompt checked on one engine, so a full scan (every tracked prompt on every engine your plan allows, both Google AI engines included) uses prompts &times; engines credits. Here is that sum for each plan.
          </p>
        </div>
        <div className="lh-grid-3">
          {PUBLIC_TIERS.map((t) => {
            const m = CREDIT_MATH[t];
            const capped = RUNS_PER_MONTH[PLAN_CREDITS[t].autoRunFrequency] > m.scheduledRuns;
            return (
              <div key={t} className={'lh-card lp-math' + (t === 'pro' ? ' pop' : '')} data-testid="credit-math" data-plan={t}>
                <span className="lh-step-n">{TIER_LABEL[t]}</span>
                <div className="lp-math-v">{c(m.monthlyCredits)}<span> credits / mo</span></div>
                <dl>
                  <div><dt>One full scan uses</dt><dd>{c(m.prompts)} x {m.engines} = {c(m.fullScanCost)} credits</dd></div>
                  <div><dt>Full scans a month</dt><dd>{m.fullScansPerMonth}</dd></div>
                  <div><dt>Scheduled scans covered</dt><dd>{m.scheduledRuns} ({autoRunLabel(PLAN_CREDITS[t].autoRunFrequency).toLowerCase()}{capped ? ', capped by credits' : ''})</dd></div>
                </dl>
                <p className="lh-body">{creditVerdict(m)}</p>
              </div>
            );
          })}
        </div>
        <p className="lh-note">
          Scheduled scan counts assume a 30 day month. Credits reset at the start of every UTC month and do not roll over. Failed provider calls are refunded automatically, so an engine outage never costs you credits.
        </p>
      </section>

      {/* ── Total cost ── */}
      <section className="ls-wrap lh-sec" id="total-cost">
        <div className="lh-head">
          <span className="lh-eyebrow">Total cost</span>
          <h2 className="lh-h2">Total cost, <span className="lh-em">written out in full.</span></h2>
          <p className="lh-body">What you are charged over twelve months, on both billing cycles. No setup fee, no per-seat fee, no overage billing.</p>
        </div>
        <div className="lh-table-box">
          <table className="lh-table lp-table lp-cost" data-testid="cost-table">
            <caption className="ls-sr">Twelve month total cost for each Livesov plan on monthly and annual billing</caption>
            <thead>
              <tr>
                {['Plan', 'Billed monthly', '12 month total', 'Billed annually', '12 month total', 'You save'].map((h, i) => (
                  <th key={h + i} scope="col" className={i === 0 ? undefined : 'num'}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PUBLIC_TIERS.map((t) => {
                const m = CREDIT_MATH[t];
                const monthlyYear = m.monthlyPrice * 12;
                const annualYear = m.annualMonthlyPrice * 12;
                return (
                  <tr key={t}>
                    <th scope="row">{TIER_LABEL[t]}</th>
                    <td className="num">{money(m.monthlyPrice)}/mo</td>
                    <td className="num strong">{money(monthlyYear)}</td>
                    <td className="num">{money(m.annualMonthlyPrice)}/mo</td>
                    <td className="num strong">{money(annualYear)}</td>
                    <td className="num save">{money(monthlyYear - annualYear)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="lh-grid-3">
          {SCENARIOS.map((s) => (
            <div key={s.plan} className="lh-card">
              <span className="lh-step-n">{s.plan}</span>
              <h3 className="lh-h3">{s.who}</h3>
              <p className="lh-body">{s.body}</p>
            </div>
          ))}
        </div>
        <p className="lh-note">
          Prices in USD. Annual plans are charged once for the full 12 months, and the credit allowance still resets monthly. Cancel anytime and keep access to the end of the paid period.
        </p>
      </section>

      {/* ── Competitor comparison ── */}
      <section className="ls-wrap lh-sec" id="compare-tools">
        <div className="lh-head">
          <span className="lh-eyebrow">Compare</span>
          <h2 className="lh-h2">How our GEO tools <span className="lh-em">compare.</span></h2>
          <p className="lh-body">Built as AI brand monitoring software from day one, not bolted on to a legacy SEO suite.</p>
        </div>
        <div className="lh-table-box">
          <table className="lh-table" data-testid="competitor-table">
            <caption className="ls-sr">Feature comparison between Livesov, Ahrefs and Semrush</caption>
            <thead>
              <tr>
                {PRICING_COMPARISON.headers.map((h, i) => (
                  <th key={h} scope="col" className={i === 1 ? 'hl' : undefined}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PRICING_COMPARISON.rows.map((row) => (
                <tr key={row[0]}>
                  {row.map((v, ci) => {
                    if (ci === 0) return <th key={ci} scope="row">{v}</th>;
                    const { text, no } = cell(v);
                    return <td key={ci} className={(ci === 1 ? 'hl' : '') + (no ? ' no' : '') || undefined}>{text}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="lh-note" data-testid="pricing-note">Ahrefs Brand Radar and the Semrush AI Toolkit track AI answers as paid add-ons on top of the base plan, and both only report. Livesov also ships the fixes with its Fix Engine, includes a 7-day free trial and charges no per-seat fee. Check their current engine list before comparing.</p>
      </section>

      {/* ── FAQ ── */}
      <section className="ls-wrap lh-sec lp-faq-sec" id="faq">
        <div className="lh-head lp-faq-head">
          <h2 className="lh-h2">Questions, <span className="lh-em">answered.</span></h2>
          <p className="lh-body">Still unsure? <Link href="/contact">Talk to us</Link>.</p>
        </div>
        <div className="ls-faq lp-faq">
          {FAQ.map((item) => (
            <details key={item.q}>
              <summary><span>{item.q}</span><span className="pm" aria-hidden="true">+</span></summary>
              <p>{item.a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* ── Free audit CTA ── */}
      <section className="ls-wrap lf-cta-wrap">
        <div className="ls-cta-band row dark lp-cta">
          <div className="lp-cta-copy">
            <h2 className="lh-h2 lf-cta-h">Not ready to pay? <span className="lh-em lime">Run a free audit.</span></h2>
            <p>No signup. About 90 seconds.</p>
          </div>
          <Link href="/geo-audit" className="ls-btn ls-btn-pri lh-btn-lg lh-lift">Run my free audit<Arrow /></Link>
        </div>
      </section>
    </SiteShell>
  );
}
