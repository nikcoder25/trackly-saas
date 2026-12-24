import { describe, expect, it } from 'vitest';
import {
  ALL_SECTIONS, DEFAULT_SECTIONS, REPORT_SECTIONS, agoText, direction, frequencyLine, heroComparison, heroLine,
  lastReportNudge, noDashes, parseRecipients, parseSections, pdfFilename, reportTitle, shortDate,
} from '../src/lib/client-report';
import { scoreAnswers } from '../src/lib/run-sov';

const EM = /[\u2014\u2013]/;

describe('report sections', () => {
  it('lists the eight toggles, in PDF order', () => {
    expect(REPORT_SECTIONS.map(s => s.label)).toEqual(['Score and trend', 'Progress since the start', 'By engine', 'Top prompts', 'Proof quotes', 'Rivals', 'Fixes done', 'Site health']);
    expect(ALL_SECTIONS).toEqual(['score', 'progress', 'engines', 'prompts', 'quotes', 'rivals', 'fixes', 'site']);
  });
  it('not sent: the default PDF, the pages it always had', () => {
    expect(parseSections(null)).toEqual(DEFAULT_SECTIONS);
    expect(parseSections(undefined)).toEqual(['score', 'engines', 'prompts', 'rivals']);
  });
  it('keeps known keys in PDF order, drops unknown ones and duplicates', () => {
    expect(parseSections('fixes,score,bogus,score, Rivals')).toEqual(['score', 'rivals', 'fixes']);
    expect(parseSections(['quotes', 'engines'])).toEqual(['engines', 'quotes']);
    expect(parseSections('')).toEqual([]);
    expect(parseSections([])).toEqual([]);
  });
});

describe('dates', () => {
  const now = new Date('2026-12-22T12:00:00Z');
  it('reads "Dec 22", with the year only when it is not this year', () => {
    expect(shortDate('2026-12-22T10:00:00Z', { now, timeZone: 'UTC' })).toBe('Dec 22');
    expect(shortDate('2026-05-30T10:00:00Z', { now, timeZone: 'UTC' })).toBe('May 30');
    expect(shortDate('2025-05-30T10:00:00Z', { now, timeZone: 'UTC' })).toBe('May 30, 2025');
    expect(shortDate('2026-12-22T10:00:00Z', { now, year: true, timeZone: 'UTC' })).toBe('Dec 22, 2026');
  });
  it('never ISO, empty for a missing date', () => {
    expect(shortDate('2026-03-04T00:00:00Z', { now, timeZone: 'UTC' })).not.toMatch(/\d{4}-\d{2}/);
    expect(shortDate(null)).toBe('');
    expect(shortDate('not a date')).toBe('');
  });
  it('uses the given time zone for the day', () => {
    expect(shortDate('2026-12-22T03:00:00Z', { now, timeZone: 'America/Los_Angeles' })).toBe('Dec 21');
  });
  it('says how long ago in plain words', () => {
    expect(agoText('2026-12-22T08:00:00Z', now)).toBe('today');
    expect(agoText('2026-12-21T08:00:00Z', now)).toBe('yesterday');
    expect(agoText('2026-12-17T12:00:00Z', now)).toBe('5 days ago');
    expect(agoText('2026-12-01T12:00:00Z', now)).toBe('3 weeks ago');
    expect(agoText('2026-05-20T12:00:00Z', now)).toBe('7 months ago');
    expect(agoText('2024-11-01T12:00:00Z', now)).toBe('2 years ago');
  });
  it('the nudge comes from the newest real report date', () => {
    expect(lastReportNudge([{ createdAt: '2026-04-01T00:00:00Z' }, { createdAt: '2026-05-20T12:00:00Z' }], now)).toBe('Last report was 7 months ago.');
    expect(lastReportNudge([], now)).toBe('');
  });
});

describe('titles and file names', () => {
  it('shows no em dash or hyphen separator, whatever was stored', () => {
    expect(reportTitle('standard', 'Platinum HVAC LLC', 'Platinum HVAC LLC - AI Visibility Report')).toBe('Platinum HVAC LLC AI visibility report');
    expect(reportTitle('standard', 'Platinum HVAC LLC', 'Platinum HVAC LLC \u2014 AI Visibility Report')).toBe('Platinum HVAC LLC AI visibility report');
    expect(reportTitle('custom', 'Acme', 'Acme - Custom Report')).toBe('Acme custom report');
    expect(reportTitle('custom', 'Acme', 'Acme \u2014 Custom Report')).toBe('Acme custom report');
    expect(reportTitle('custom', 'Acme', 'Q2 review \u2014 highlights')).toBe('Q2 review, highlights');
    expect(reportTitle('custom', 'Acme', '')).toBe('Acme custom report');
    for (const t of ['A \u2014 B', 'x \u2013 y']) expect(noDashes(t)).not.toMatch(EM);
  });
  it('file names carry the client name and the date', () => {
    const d = new Date('2026-12-22T09:00:00Z');
    expect(pdfFilename('Platinum HVAC LLC', 'standard', d)).toBe('Platinum_HVAC_LLC_AI_Visibility_Report_2026-12-22.pdf');
    expect(pdfFilename('Café & Co', 'custom', d)).toBe('Caf_Co_Custom_Report_2026-12-22.pdf');
  });
});

/* ─── the hero: score parity with scoreAnswers ─── */

const ans = (mentioned: boolean, failed = false) => (failed
  ? { mentioned: false, error: true, errorMessage: 'HTTP 429' }
  : { mentioned });
const run = (id: string, time: string, rows: ReturnType<typeof ans>[], sov?: number) => ({ id, time, sov, allResults: rows });

describe('heroComparison', () => {
  // May: 3 named of 10 answered, 5 failed. Stored sov 20 (old rule: 3/15).
  const may = run('r_may', '2026-05-29T10:00:00Z', [...Array(3).fill(ans(true)), ...Array(7).fill(ans(false)), ...Array(5).fill(ans(false, true))], 20);
  // Now: 6 named of 13 answered, 7 failed (a whole engine out).
  const dec = run('r_dec', '2026-12-22T10:00:00Z', [...Array(6).fill(ans(true)), ...Array(7).fill(ans(false)), ...Array(7).fill(ans(false, true))], 30);

  it('both numbers are scoreAnswers of the stored answers, failed left out', () => {
    const c = heroComparison([dec, may], '2026-05-30T08:00:00Z');
    expect(c.now?.sov).toBe(scoreAnswers(dec.allResults).sov);
    expect(c.then?.sov).toBe(scoreAnswers(may.allResults).sov);
    expect(c.now?.sov).toBe(46); // 6/13, not the stored 30 (6/20)
    expect(c.then?.sov).toBe(30); // 3/10, not the stored 20 (3/15)
    expect(c.now?.failed).toBe(7);
    expect(c.then?.at).toBe('2026-05-29T10:00:00.000Z');
    expect(direction(c)).toBe('up');
    expect(heroLine(c, { timeZone: 'UTC', now: new Date('2026-12-22T12:00:00Z') })).toBe('Named in 30% of answers on May 29, 46% on Dec 22');
  });
  it('no report yet: only the current score, with its date', () => {
    const c = heroComparison([may, dec], null);
    expect(c.then).toBeNull();
    expect(heroLine(c, { timeZone: 'UTC', now: new Date('2026-12-22T12:00:00Z') })).toBe('Named in 46% of answers on Dec 22');
  });
  it('the old report\'s answers are not stored: no comparison, never the stored score', () => {
    const old = { id: 'r_old', time: '2026-05-29T10:00:00Z', sov: 23 }; // counts only, no answers
    const c = heroComparison([old, dec], '2026-05-30T08:00:00Z');
    expect(c.then).toBeNull();
    expect(c.now?.sov).toBe(46);
  });
  it('the last report came after the newest scan: nothing older to compare', () => {
    expect(heroComparison([may, dec], '2026-12-22T11:00:00Z').then).toBeNull();
  });
  it('a scan where every answer failed is not a score', () => {
    const allFailed = run('r_f', '2026-12-23T10:00:00Z', Array(5).fill(ans(false, true)));
    const c = heroComparison([may, dec, allFailed], '2026-05-30T08:00:00Z');
    expect(c.now?.sov).toBeNull();
    expect(c.then).toBeNull();
    expect(heroLine(c, { timeZone: 'UTC', now: new Date('2026-12-23T12:00:00Z') })).toBe('No answers came back in the Dec 23 scan.');
  });
  it('the old scan got no answers: no comparison', () => {
    const mayFailed = run('r_mf', '2026-05-29T10:00:00Z', Array(4).fill(ans(false, true)));
    expect(heroComparison([mayFailed, dec], '2026-05-30T00:00:00Z').then).toBeNull();
  });
  it('no scans: no line to make up', () => {
    expect(heroComparison([], null)).toEqual({ now: null, then: null });
    expect(heroLine({ now: null, then: null })).toBe('No scan yet.');
  });
});

describe('schedule input', () => {
  it('parses Send to, dedupes, and lists what is not an email', () => {
    expect(parseRecipients('a@x.com, B@x.com; a@x.com\nnope')).toEqual({ ok: ['a@x.com', 'b@x.com'], bad: ['nope'] });
    expect(parseRecipients('')).toEqual({ ok: [], bad: [] });
  });
  it('says plainly what happens, no em dashes', () => {
    for (const f of ['off', 'weekly', 'monthly'] as const) expect(frequencyLine(f)).not.toMatch(EM);
    expect(frequencyLine('off')).toMatch(/^Off/);
  });
});
