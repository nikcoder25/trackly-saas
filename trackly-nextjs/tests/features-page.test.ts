import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// /features redesign ("Livesov features page redesign" canvas). Source-level
// pins for the copy fixes, so the page cannot drift from the home page.
const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');
const features = read('src/app/(public)/features/page.tsx');
const home = read('src/app/(public)/home/page.tsx');

describe('/features page', () => {
  it('keeps its SEO title, canonical and single H1 copy', () => {
    expect(features).toContain("absolute: 'Livesov Features | Share of Voice, Sentiment and Cited Sources'");
    expect(features).toContain("canonical: '/features'");
    expect(features.match(/<h1\b/g)?.length).toBe(1);
    expect(features).toContain('Everything AI says about your clients, <span className="lh-em">in one pane of glass.</span>');
    expect(features).toContain('<Breadcrumbs');
  });

  it('uses the home page How it works steps word for word', () => {
    for (const step of [
      "{ n: '01', t: 'Add a client', d: 'Add the domain, service, city and local competitors. Start fast with suggested near me prompts.' }",
      "{ n: '02', t: 'We query the engines', d: 'Prompts run on a schedule. Every answer is parsed for mentions, sentiment and cited sources.' }",
      "{ n: '03', t: 'Watch share of voice', d: 'See wins, losses, and the pages search-enabled engines cite for every client.' }",
    ]) {
      expect(home).toContain(step);
      expect(features).toContain(step);
    }
  });

  it('calls the audit card Bulk website audits and labels the sentiment drop', () => {
    expect(features).toContain("t: 'Bulk website audits'");
    expect(features).not.toContain('Bulk GEO audits');
    expect(features).toContain('Sentiment drop, alert sent');
  });

  it('keeps the engine bars out of the hero card (panel 01 owns them)', () => {
    const hero = features.slice(features.indexOf('features-preview'), features.indexOf('Feature panels'));
    expect(hero).not.toContain('lh-sov-row');
    expect(hero).toContain('Queried on schedule');
  });

  it('has no em dashes in the page copy', () => {
    expect(features).not.toContain('\u2014');
  });

  it('only hides reveal blocks once JavaScript has run, and honours reduced motion', () => {
    const css = read('src/styles/livesov-site.css');
    expect(css).toMatch(/\.lf-js \[data-reveal\] \{ opacity: 0;/);
    expect(css).not.toMatch(/^\.lf \[data-reveal\] \{[^}]*opacity: 0/m);
    const reveal = read('src/components/site/RevealOnScroll.tsx');
    expect(reveal).toContain('prefers-reduced-motion: reduce');
  });
});
