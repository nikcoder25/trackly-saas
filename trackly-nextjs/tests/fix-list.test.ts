import { describe, it, expect } from 'vitest';
import {
  buildFix, fmtWhen, orderFixes, progressOf, realScans, answersHref, rangeScores, TEMPLATES,
  type ScanLike, type RecRow, type FixContext,
} from '@/lib/fix-list/fix-steps';
import { factRows, factLabel, factGroup, factDisplay } from '@/lib/fix-list/facts';
import {
  factEngines, enginesNotAnswering, trackedFactEngines, checkedLine, accuracyTrend, appendAccuracy,
} from '@/lib/fix-list/fact-engines';
import { scoreAnswers, scoreRun } from '@/lib/run-sov';
import { ALL_ENGINES } from '@/lib/engine-status';

/* ───────── fixtures ───────── */

const Q1 = 'best ac repair near me';
const Q2 = 'emergency furnace repair';

function row(platform: string, query: string, mentioned: boolean, extra: Record<string, unknown> = {}) {
  return { platform, query, mentioned, citations: [] as unknown[], competitorMentions: [] as unknown[], ...extra };
}
const fail = (platform: string, query: string) => ({ platform, query, mentioned: false, error: 'quota exceeded' });

function scan(time: string, rows: ReturnType<typeof row>[] | Record<string, unknown>[], extra: Record<string, unknown> = {}): ScanLike {
  return { id: time, time, allResults: rows as never, ...extra };
}

const S1 = scan('2026-12-01T15:00:00Z', [
  row('ChatGPT', Q1, true), row('ChatGPT', Q2, true),
  row('Claude', Q1, true), row('Claude', Q2, true),
  row('Gemini', Q1, true), row('Gemini', Q2, false),
]);
const S2 = scan('2026-12-08T15:00:00Z', [
  row('ChatGPT', Q1, false, { citations: ['https://www.yelp.com/biz/x', 'https://bbb.org/y'], competitorMentions: ['Rival Air'] }),
  row('ChatGPT', Q2, false, { citations: ['https://yelp.com/z'], competitorMentions: ['Rival Air', 'Cool Breeze HVAC'] }),
  row('Claude', Q1, true, { citations: ['https://coolbreeze.example/'] }),
  row('Claude', Q2, true, { citations: ['https://angi.com/a'] }),
  row('Gemini', Q1, true), row('Gemini', Q2, false),
  fail('Perplexity', Q1), fail('Perplexity', Q2),
]);
const REAP = scan('2026-12-09T15:00:00Z', [row('ChatGPT', Q1, true)], { watchdogReap: true });

const ctx: FixContext = {
  brandId: 'brand_a',
  brandName: 'Cool Breeze HVAC',
  website: 'https://www.coolbreeze.example',
  scans: [S2, REAP, S1],
  facts: [{ key: 'company_name', value: 'Cool Breeze HVAC' }, { key: 'phone', value: '555-0100' }],
};

function rec(type: string, extra: Partial<RecRow> = {}): RecRow {
  return { id: `r_${type}`, type, title: 'Stored remark', description: 'Stored description', severity: 'high', status: 'open', ...extra };
}

const VERB = /^(Get|Win|Check|Close|Fix|Move|Keep|Wait|Run)\b/;

/* ───────── step templates ───────── */

describe('fix templates', () => {
  it('real scans skip reaper stamps and sort oldest first', () => {
    expect(realScans(ctx.scans).map(s => s.id)).toEqual([S1.id, S2.id]);
  });

  it('every template title starts with a verb and has no em dash', () => {
    const recs = [
      rec('platform_gap', { prompt: 'ChatGPT' }), rec('visibility_declining'), rec('missing_citations'),
      rec('query_blind_spot', { prompt: Q1 }), rec('competitor_domination', { prompt: 'Rival Air' }),
      rec('negative_sentiment'), rec('low_visibility'), rec('low_rank'),
    ];
    expect(Object.keys(TEMPLATES).sort()).toEqual(recs.map(r => r.type).sort());
    for (const r of recs) {
      const f = buildFix(r, ctx);
      expect(f.title, r.type!).toMatch(VERB);
      const text = [f.title, f.why, ...f.steps, f.noSteps || '', f.where || ''].join(' ');
      expect(text, r.type!).not.toMatch(/\u2014/);
      expect(f.why.length).toBeGreaterThan(0);
      // Either real steps, or a plain reason there are none: never both, never neither.
      if (f.steps.length > 0) expect(f.noSteps).toBeNull();
      else expect(f.noSteps).toMatch(/\S/);
      if (f.proof) expect(f.proof.href).toContain('brand=brand_a');
    }
  });

  it('platform gap uses the shared score rule and names the scan', () => {
    const f = buildFix(rec('platform_gap', { prompt: 'chatgpt' }), ctx);
    const chat = scoreAnswers(S2.allResults!.filter(r => r.platform === 'ChatGPT') as never);
    const rest = scoreAnswers(S2.allResults!.filter(r => r.platform !== 'ChatGPT') as never);
    expect(f.title).toBe(`Get ChatGPT to name you (${chat.sov}% of answers now)`);
    expect(f.why).toContain(`${chat.found} of ${chat.answered} answers`);
    expect(f.why).toContain(`${rest.sov}% (${rest.found} of ${rest.answered})`);
    expect(f.why).toContain(`the last scan (${fmtWhen(S2.time)})`);
    // Steps come from the answers: the question, the cited sites, the rivals.
    expect(f.steps[0]).toContain(`\u201c${Q1}\u201d`);
    expect(f.steps.join(' ')).toContain('yelp.com (2 answers)');
    expect(f.steps.join(' ')).toContain('Rival Air (2 answers)');
    // The client is never listed as its own rival.
    expect(f.steps.join(' ')).not.toContain('Cool Breeze HVAC (');
    expect(f.where).toContain('yelp.com');
    // Proof opens Answers on that scan, that engine, Not named.
    expect(f.proof?.href).toBe(`/dashboard/mentions?run=${encodeURIComponent(String(S2.id))}&engine=ChatGPT&filter=not_named&brand=brand_a`);
  });

  it('an engine that failed every answer gets no score and no fake steps', () => {
    const f = buildFix(rec('platform_gap', { prompt: 'Perplexity' }), ctx);
    expect(f.title).toBe('Wait for Perplexity to answer again');
    expect(f.steps).toEqual([]);
    expect(f.noSteps).toMatch(/No steps/);
    expect(f.title).not.toMatch(/%/);
    expect(f.proof?.href).toMatch(/^\/dashboard\/mentions\?.*engine=Perplexity&filter=failed&brand=brand_a$/);
  });

  it('decline is absolute points between the first and last scan of the range', () => {
    const f = buildFix(rec('visibility_declining'), ctx);
    const a = scoreRun(S1 as never).sov!;
    const b = scoreRun(S2 as never).sov!;
    expect(b).toBeLessThan(a);
    expect(f.title).toBe(`Win back answers you lost (down ${a - b} points)`);
    expect(f.why).toContain(`from ${a}% on ${fmtWhen(S1.time)} to ${b}% in the last scan`);
    expect(f.why).toContain('(2 scans)');
    expect(f.steps[0]).toContain('2 answers that named you');
  });

  it('range scores ignore scans where nothing answered', () => {
    const dead = scan('2026-12-10T15:00:00Z', [fail('ChatGPT', Q1)]);
    const r = rangeScores(realScans([S1, S2, dead]))!;
    expect(r.last.id).toBe(S2.id);
  });

  it('missing citations counts only engines that cite sources, and uses stored facts', () => {
    const f = buildFix(rec('missing_citations'), ctx);
    // Claude named the client twice and linked once; ChatGPT never named it; Gemini cites nothing.
    expect(f.title).toBe('Get AI to link to coolbreeze.example when it names you');
    expect(f.why).toContain('1 of 2 answers that named you');
    expect(f.steps[0]).toContain('Cool Breeze HVAC, 555-0100');
    expect(f.steps.join(' ')).toContain('angi.com (1 answer)');
    expect(f.where).toBe('coolbreeze.example');
  });

  it('a question blind spot scores that question only', () => {
    const f = buildFix(rec('query_blind_spot', { prompt: Q2 }), ctx);
    const rows = [...S1.allResults!, ...S2.allResults!].filter(r => r.query === Q2);
    const sc = scoreAnswers(rows as never);
    expect(f.why).toContain(`${sc.found} of ${sc.answered} answers to this question (${sc.sov}%)`);
    expect(f.proof?.href).toContain(`prompt=${encodeURIComponent(Q2).replace(/%20/g, '+')}`);
  });

  it('no scans: says so instead of guessing', () => {
    const f = buildFix(rec('low_visibility'), { ...ctx, scans: [] });
    expect(f.title).toBe('Run a scan to see this fix');
    expect(f.steps).toEqual([]);
    expect(f.noSteps).toBeTruthy();
  });

  it('an unknown type keeps its stored words, shows proof and says there are no steps', () => {
    const f = buildFix(rec('content', { title: 'Publish an FAQ page' }), ctx);
    expect(f.title).toBe('Publish an FAQ page');
    expect(f.why).toBe('Stored description');
    expect(f.steps).toEqual([]);
    expect(f.noSteps).toBe('There are no step by step instructions for this kind of fix yet.');
    expect(f.proof?.label).toBe('See the answers from the last scan');
  });

  it('auto closed fixes are marked', () => {
    expect(buildFix(rec('low_visibility', { status: 'done', payload: { superseded: true } }), ctx).autoClosed).toBe(true);
    expect(buildFix(rec('low_visibility', { status: 'done', payload: '{"superseded":true}' }), ctx).autoClosed).toBe(true);
    expect(buildFix(rec('low_visibility', { status: 'done' }), ctx).autoClosed).toBe(false);
  });
});

describe('fix list order and progress', () => {
  it('orders Doing, then To do by severity, then done', () => {
    const list = [
      { id: 'a', status: 'done', severity: 'critical' },
      { id: 'b', status: 'open', severity: 'low' },
      { id: 'c', status: 'open', severity: 'critical' },
      { id: 'd', status: 'in_progress', severity: 'low' },
    ];
    expect(orderFixes(list).map(x => x.id)).toEqual(['d', 'c', 'b', 'a']);
  });

  it('progress counts real rows and leaves ignored out', () => {
    expect(progressOf([{ status: 'done' }, { status: 'open' }, { status: 'in_progress' }, { status: 'ignored' }]))
      .toEqual({ total: 3, done: 1, open: 1, doing: 1, left: 2 });
  });

  it('dates read like "Dec 22, 3:44 PM"', () => {
    expect(fmtWhen('2026-12-22T15:44:00Z', 'UTC')).toBe('Dec 22, 3:44 PM');
    expect(fmtWhen('')).toBe('');
    expect(fmtWhen('nope')).toBe('');
  });

  it('answer links always carry the client', () => {
    expect(answersHref('b1', {})).toBe('/dashboard/mentions?brand=b1');
    // Answers that name the client open their quotes on Proof.
    expect(answersHref('b1', { mentioned: 'yes', run: 'r1', engine: 'Claude' })).toBe('/dashboard/proof?run=r1&engine=Claude&brand=b1');
    expect(answersHref('b1', { mentioned: 'no', run: 'r1', prompt: 'a b' })).toBe('/dashboard/mentions?run=r1&prompt=a+b&filter=not_named&brand=b1');
  });
});

/* ───────── facts ───────── */

describe('fact labels and dedupe', () => {
  it('labels read like people write them', () => {
    expect(factLabel('bbb_accreditation_date')).toBe('BBB accredited since');
    expect(factLabel('hvac_license_number')).toMatch(/^HVAC license/);
    expect(factLabel('some_new_key')).toBe('Some new key');
  });

  it('groups', () => {
    expect(factGroup('phone')).toBe('Contact');
    expect(factGroup('operating_hours')).toBe('Hours');
    expect(factGroup('service_area_towns')).toBe('Service area');
    expect(factGroup('founded_year')).toBe('Company');
  });

  it('true and false read Yes and No', () => {
    expect(factDisplay('true')).toBe('Yes');
    expect(factDisplay('FALSE')).toBe('No');
  });

  it('the same fact stored under two keys shows once, and keeps both keys', () => {
    const rows = factRows([
      { key: 'headquarters_address', value: '1 Main St, Billings, MT' },
      { key: 'address', value: '1 main st billings mt' },
      { key: 'company_type', value: 'LLC' },
      { key: 'ownership_type', value: 'llc' },
      { key: 'operating_hours', value: '24/7' },
      { key: 'availability', value: '24/7' },
      { key: 'phone', value: '555-0100' },
    ]);
    const addr = rows.filter(r => /address/i.test(r.label));
    expect(addr).toHaveLength(1);
    expect(addr[0].label).toBe('Address');
    expect(addr[0].keys.sort()).toEqual(['address', 'headquarters_address']);
    expect(rows.filter(r => r.keys.includes('company_type'))[0].keys).toHaveLength(2);
    expect(rows.filter(r => r.group === 'Hours')).toHaveLength(1);
    expect(rows).toHaveLength(4);
    // Group order: Contact, Hours, Service area, Company.
    expect(rows.map(r => r.group)).toEqual(['Contact', 'Contact', 'Hours', 'Company']);
  });

  it('different values under similar keys both stay', () => {
    const rows = factRows([
      { key: 'address', value: '1 Main St' },
      { key: 'headquarters_address', value: '9 Other Rd' },
    ]);
    expect(rows).toHaveLength(2);
  });

  it('dedupe works on the input only: nothing is dropped from it', () => {
    const input = [{ key: 'address', value: 'A' }, { key: 'headquarters_address', value: 'a' }];
    const copy = JSON.parse(JSON.stringify(input));
    factRows(input);
    expect(input).toEqual(copy);
  });
});

/* ───────── engines on the facts tab ───────── */

describe('fact engines', () => {
  it('counts every tracked engine, not only checked ones', () => {
    expect(trackedFactEngines(null)).toEqual(ALL_ENGINES);
    expect(ALL_ENGINES).toHaveLength(7);
    expect(trackedFactEngines(['chatgpt', 'Claude'])).toEqual(['ChatGPT', 'Claude']);
  });

  it('an engine that failed every answer is Not answering, never 100% and never worst', () => {
    const notAnswering = enginesNotAnswering(S2.allResults as never);
    expect([...notAnswering]).toEqual(['Perplexity']);
    const list = factEngines({
      engines: ALL_ENGINES,
      notAnswering,
      platformStats: { ChatGPT: { total: 3, accurate: 3 }, Claude: { total: 2, accurate: 1 }, perplexity: { total: 0, accurate: 0 } },
      openIssues: [{ platform: 'Claude' }],
    });
    const by = Object.fromEntries(list.map(e => [e.name, e]));
    expect(by.Perplexity.state).toBe('not-answering');
    expect(by.Perplexity.label).toBe('Not answering');
    expect(by.ChatGPT.label).toBe('All correct');
    expect(by.Claude.label).toBe('1 wrong');
    expect(by.Grok.label).toBe('No claims checked');
    for (const e of list) expect(e.label).not.toMatch(/100%|worst/i);
    expect(list).toHaveLength(7);
    expect(checkedLine(list)).toBe('Facts checked on 2 of 7 engines');
  });

  it('the trend plots the stored accuracy, the same number as the card', () => {
    const h = accuracyTrend([{ at: '2026-12-02T00:00:00Z', rate: 80 }, { at: '2026-12-01T00:00:00Z', rate: 100.4 }, { bad: 1 }, { at: 'x', rate: 3 }]);
    expect(h).toEqual([{ at: '2026-12-01T00:00:00Z', rate: 100 }, { at: '2026-12-02T00:00:00Z', rate: 80 }]);
    expect(accuracyTrend(null)).toEqual([]);
    const many = Array.from({ length: 40 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, i + 1)).toISOString(), rate: i }));
    const out = appendAccuracy(many, { at: '2026-12-22T00:00:00Z', rate: 100 }, 30);
    expect(out).toHaveLength(30);
    expect(out[out.length - 1].rate).toBe(100);
  });
});
