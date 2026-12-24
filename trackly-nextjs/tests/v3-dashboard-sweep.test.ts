/**
 * Rules behind the v3 dashboard sweep: one fix title, failed engines by
 * count, one initials helper, quotes that are sentences, an average rank
 * change (never a sum), and an honest Reports hero.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initials } from '@/lib/initials';
import { buildFix, fixTitle, withDisplayTitles, type FixContext, type RecRow, type ScanLike } from '@/lib/fix-list/fix-steps';
import { failedEngineOrder, listShort, moveTitle } from '@/components/dashboard/v3/overview-model';
import { failedByEngine } from '@/lib/prompts-answers';
import { cleanStoredQuote, isBareList, pickFeatured, quoteFor, quoteStrength, unpipe } from '@/lib/quote';
import { rankStats, type KeywordFacts } from '@/lib/rank-tracking/stats';
import { siteRollup } from '@/lib/rank-tracking/sites';
import { HERO_NEUTRAL, HERO_WIN, heroHeading, likeForLikeLine } from '@/lib/progress-report';
import { buildReportData, strongestPositive } from '@/lib/report/ai-visibility-data';
import { eightMonths, eightMonthsLoss, fullOptions, progressOf, zeroNamed } from './helpers/report-cases';

const src = (p: string) => readFileSync(join(process.cwd(), 'src', p), 'utf8');

describe('(1) one title and figure for a fix', () => {
  const Q = ['best plumber in Hesperia', 'emergency plumber near me', 'water heater repair', 'drain cleaning', 'slab leak repair', 'repipe cost'];
  const rows = [
    ...Q.map(q => ({ platform: 'ChatGPT', query: q, mentioned: false, citations: [], competitorMentions: [] })),
    ...Q.map((q, i) => ({ platform: 'Claude', query: q, mentioned: i < 2, citations: [], competitorMentions: [] })),
  ];
  const scans = [{ id: 's1', time: '2026-12-20T10:00:00Z', allResults: rows }] as unknown as ScanLike[];
  const ctx: FixContext = { brandId: 'b1', brandName: "John's Plumbing & Rooter", website: 'https://johns.example', scans };
  const stored: RecRow[] = [
    { id: 'r1', type: 'platform_gap', prompt: 'ChatGPT', title: 'Low visibility on ChatGPT (0% vs 26% average)', severity: 'high', status: 'open' },
    { id: 'r2', type: 'query_blind_spot', prompt: Q[2], title: `Never mentioned for "${Q[2]}" (+5 more)`, severity: 'high', status: 'open', payload: { queries: Q.slice(2) } },
    { id: 'r3', type: 'not_a_known_type', title: 'Stored words', severity: 'low', status: 'open' },
  ];

  it('the API rows carry the same words as the Fixes page card', () => {
    const titled = withDisplayTitles(stored, ctx);
    for (const r of titled) expect(r.displayTitle).toBe(buildFix(r, ctx).title);
    expect(titled[0].displayTitle).toBe('Get ChatGPT to name you (0% of answers now)');
    expect(titled[1].displayTitle).toMatch(/^Get named for /);
    // No stored remark and no second figure survives.
    for (const r of titled.slice(0, 2)) expect(r.displayTitle).not.toMatch(/Low visibility|Never mentioned|vs \d+% average|\+\d+ more/);
    // A fix with no template keeps its stored title; the stored row is not changed.
    expect(titled[2].displayTitle).toBe('Stored words');
    expect(stored[0].title).toBe('Low visibility on ChatGPT (0% vs 26% average)');
    expect(fixTitle(stored[0], ctx)).toBe(titled[0].displayTitle);
  });

  it('Overview moves and the MCP list print that title', () => {
    expect(moveTitle({ title: 'Low visibility on ChatGPT (0% vs 26% average)', displayTitle: 'Get ChatGPT to name you (0% of answers now)' })).toBe('Get ChatGPT to name you (0% of answers now)');
    expect(moveTitle({ title: 'Stored words' })).toBe('Stored words');
    expect(src('components/dashboard/v3/OverviewV3.tsx')).toContain('{moveTitle(m)}');
    expect(src('components/dashboard/v3/OverviewV3.tsx')).not.toContain('{m.title}');
    expect(src('lib/mcp/tools.ts')).toContain('r.displayTitle || r.title');
    expect(src('app/api/brands/[id]/recommendations/route.ts')).toContain('withDisplayTitles(');
  });
});

describe('(2) failed engines, the worst first', () => {
  it('orders by failed count like the Answers page, so the worst is never hidden', () => {
    const engines = [
      { name: 'ChatGPT', failed: 0 }, { name: 'Google AI Overview', failed: 4 }, { name: 'Google AI Mode', failed: 11 },
      { name: 'Perplexity', failed: 20 }, { name: 'Grok', failed: 20 },
    ];
    const order = failedEngineOrder(engines);
    expect(order).toEqual(['Grok', 'Perplexity', 'Google AI Mode', 'Google AI Overview']);
    expect(listShort(order)).toBe('Grok, Perplexity, Google AI Mode and 1 more');
    const answers = engines.flatMap(e => Array.from({ length: e.failed }, () => ({ platform: e.name, error: 'x', mentioned: false })));
    expect(failedByEngine(answers as never).map(([e]) => e)).toEqual(order);
  });
});

describe('(3) one initials helper, two letters', () => {
  it('gives JP for the client on every page', () => {
    expect(initials("John's Plumbing & Rooter")).toBe('JP');
    expect(initials('Acme')).toBe('AC');
    expect(initials('  summit   ridge plumbing ')).toBe('SR');
    expect(initials('& Sons Roofing')).toBe('SR');
    expect(initials('')).toBe('BR');
  });
  it('no page header cuts the name to one letter', () => {
    const files = ['components/dashboard/v3/competitors/CompetitorsV3.tsx', 'components/dashboard/v3/SourcesV3.tsx', 'components/dashboard/v3/ReportsV3.tsx',
      'components/dashboard/v3/audits/AuditsV3.tsx', 'components/dashboard/v3/fixes/common.tsx', 'components/dashboard/v3/pa/common.tsx',
      'components/rank-tracking/v3/common.tsx', 'components/dashboard/v3/ClientSwitcher.tsx'];
    for (const f of files) {
      const s = src(f);
      expect(s, f).toMatch(/initials\(/);
      expect(s, f).not.toMatch(/name\.trim\(\)\.charAt\(0\)|initials\([^)]*\)\.charAt\(0\)/);
    }
    expect(src('components/dashboard/v3/hooks.tsx')).toContain("export { initials } from '@/lib/initials'");
  });
});

describe('(4) a client page shows that client only', () => {
  it('the unlinked block is not on the client tabs, and lives in the own websites view', () => {
    const audits = src('components/dashboard/v3/audits/AuditsV3.tsx');
    expect(audits).not.toContain('data-testid="unlinked"');
    expect(audits).not.toContain('Not linked to a client');
    expect(src('components/dashboard/v3/audits/UnlinkedChecks.tsx')).toContain('data-testid="unlinked"');
    expect(src('components/dashboard/v3/ShellV3.tsx')).toMatch(/startsWith\('\/dashboard\/audits'\) \? <UnlinkedChecks \/>/);
    // Read only: the unlinked routes select, nothing else.
    for (const f of ['app/api/page-audits/route.ts', 'app/api/nap-audits/route.ts']) expect(src(f)).toContain("get('unlinked') === '1'");
  });
});

describe('(5) the featured quote is a sentence', () => {
  const N = ["John's Plumbing & Rooter"];
  const ROW = "John's Plumbing & Rooter | 4.9/5 (144) | Mon-Sat | Repairs, water heaters, lower-pressure quotes.";
  it('a table row is skipped while a sentence names the client', () => {
    const answer = `## Top plumbers\n| Company | Rating | Hours | Notes |\n|---|---|---|---|\n| ${ROW} |\n\n- Rooter pros\n\nJohn's Plumbing & Rooter is a strong pick for same day repairs in Hesperia.`;
    const q = quoteFor(answer, N)!;
    expect(q).toBe("John's Plumbing & Rooter is a strong pick for same day repairs in Hesperia.");
    expect(quoteStrength(q)).toBe('full');
  });
  it('only a table row names the client: commas, never pipes, and never rated a full sentence', () => {
    const q = quoteFor(`| ${ROW} |`, N)!;
    expect(q).toBe("John's Plumbing & Rooter, 4.9/5 (144), Mon-Sat, Repairs, water heaters, lower-pressure quotes.");
    expect(q).not.toContain('|');
    expect(quoteStrength(q)).toBe('short');
    expect(quoteStrength(ROW)).toBe('short');
    expect(isBareList(q)).toBe(true);
    expect(isBareList('We fixed the leak, replaced the heater, and cleaned up before the family came home that night.')).toBe(false);
    // A real sentence from another answer is featured ahead of it.
    expect(pickFeatured([q, 'Acme Plumbing is the best choice for a burst pipe in the high desert.'])).toBe(1);
    // A stored quote saved with pipes is repaired for display.
    expect(cleanStoredQuote(ROW, N)).not.toContain('|');
    expect(unpipe('| a | b |\n')).toBe('a, b');
  });
  it('a heading fragment alone is not featured: the card is hidden', () => {
    expect(pickFeatured(['Acme Customer Experience.'])).toBe(-1);
  });
});

describe('(6) the best prompt wraps', () => {
  it('two lines and the full text in the title', () => {
    const tab = src('components/dashboard/v3/pa/PromptsTab.tsx');
    expect(tab).toMatch(/className="pa-kpi-s pa-wrap2" title=\{t\.best\?\.prompt \|\| undefined\} data-testid="pa-best-prompt"/);
    expect(src('components/dashboard/v3/pa/pa.css')).toMatch(/\.pa-wrap2 \{[^}]*-webkit-line-clamp: 2;[^}]*white-space: normal/);
  });
});

describe('(7, 8) rank change is an average per keyword, never a sum', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  const kw = (rank: number | null, prev: number | null, has_prev = true): KeywordFacts & { location_name: string; device: string } =>
    ({ rank, prev_rank: prev, has_prev, checked_at: now, frequency: 'daily', depth: 30, location_name: 'Hesperia,California,United States', device: 'desktop' });
  it('6 up and 21 down reads as about -2.4 per keyword, not -66', () => {
    const rows = [
      ...Array.from({ length: 6 }, () => kw(5, 8)),      // +3 each: +18
      ...Array.from({ length: 21 }, () => kw(14, 10)),   // -4 each: -84
      kw(3, 3), kw(7, null, false),
    ];
    const st = rankStats(rows, now);
    expect(st).toMatchObject({ up: 6, down: 21, net: -66, compared: 28, avgChange: -2.4 });
    const site = siteRollup({ id: 'w1', domain: 'example.com' }, rows as never);
    expect(site.change).toBe(st.avgChange);
    expect(site.compared).toBe(28);
    expect(Math.abs(site.change)).toBeLessThan(30);
  });
  it('nothing compared: no figure to show', () => {
    const st = rankStats([kw(4, null, false)], now);
    expect(st).toMatchObject({ compared: 0, avgChange: 0 });
  });
  it('the shared site row prints it, with a plain label', () => {
    const w = src('components/rank-tracking/v3/WebsitesV3.tsx');
    expect(w).toContain('<div className="rk-stat-k">Avg change</div>');
    expect(w).toContain('site.compared ? <ChangePill v={site.change} avg />');
    expect(src('lib/rank-tracking/sites.ts')).not.toContain('st.net');
  });
});

describe('(9) the Reports hero is honest', () => {
  it('never "a win" while progress since the baseline is down', () => {
    expect(heroHeading({ state: 'ready', delta: -60 })).toBe(HERO_NEUTRAL);
    expect(HERO_NEUTRAL).toBe('Send your client this month’s report');
    expect(heroHeading({ state: 'ready', delta: 0 })).toBe(HERO_WIN);
    expect(heroHeading({ state: 'ready', delta: 12 })).toBe(HERO_WIN);
    expect(heroHeading({ state: 'pending', delta: null })).toBe(HERO_WIN);
    expect(heroHeading(null)).toBe(HERO_WIN);
  });
  it('leads with the strongest true positive of the last scan, or none', () => {
    const b = eightMonthsLoss();
    const d = buildReportData(b, fullOptions(b));
    const line = strongestPositive(d)!;
    expect(line).toBeTruthy();
    if (d.leader) expect(line).toContain('named more often than');
    else if (d.rank === 2) expect(line).toContain('ranks #2 of');
    else expect(line).toMatch(/is winning \d+ of \d+ questions/);
    const z = zeroNamed();
    expect(strongestPositive(buildReportData(z, fullOptions(z)))).toBeNull();
  });
  it('says when the baseline and the latest month were not measured alike', () => {
    const eng = (n: number) => Array.from({ length: n }, (_, i) => ({ engine: `E${i}`, sov: 50, answered: 20 }));
    const P = (scans: number, prompts: number, engines: number) => ({ scans, engines: eng(engines), promptsWon: { won: 1, of: prompts } });
    expect(likeForLikeLine(P(5, 65, 7), P(5, 65, 7))).toBe('');
    expect(likeForLikeLine(P(5, 60, 6), P(5, 65, 7))).toBe('');
    expect(likeForLikeLine(P(5, 12, 4), P(5, 65, 7)))
      .toBe('The baseline week and the latest month were not measured alike (12 prompts then, 65 now; 4 engines then, 7 now), so the change is not like for like. Read it as a rough guide.');
    expect(likeForLikeLine(P(3, 12, 7), P(5, 65, 7)))
      .toBe('The baseline week and the latest month were not measured alike (12 prompts then, 65 now), and the baseline week had only 3 scans, so the change is not like for like. Read it as a rough guide.');
    expect(likeForLikeLine(P(1, 65, 7), P(5, 65, 7))).toBe('The baseline week had only 1 scan, so the change is not like for like. Read it as a rough guide.');
    expect(likeForLikeLine(null, P(5, 65, 7))).toBe('');
  });
  it('the line is on the progress of a real fixture, and no stored number moves', () => {
    const b = eightMonths();
    const before = JSON.stringify(b.runs);
    const p = progressOf(b);
    expect(p.baseline!.scans).toBeLessThanOrEqual(3);
    expect(p.likeForLike).toMatch(/^The baseline week had only \d scans?, so the change is not like for like\./);
    expect(JSON.stringify(b.runs)).toBe(before);
    expect(src('components/dashboard/v3/ReportsV3.tsx')).toContain('data-testid="progress-like"');
    expect(src('lib/report/ai-visibility-render.ts')).toContain('p.likeForLike ?');
  });
});
