import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The scheduler emails a signed download link only to the "Send to"
 * addresses saved for that one client. Rows saved before that field existed
 * have no recipients and stay exactly as before: PDF saved to history, no
 * email. Nothing is sent here: enqueueEmail is a mock.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret';
process.env.APP_URL = 'https://livesov.test';

const ROWS = [
  { brand_id: 'brand_a', last_run_at: null, recipients: ['client@acme.test'], sections: ['score', 'rivals'], user_id: 'owner_a', plan: 'pro', trial_ends_at: null,
    data: { name: 'Platinum HVAC LLC', runs: [{ id: 'r1', time: '2026-12-21T10:00:00Z', allResults: [{ platform: 'ChatGPT', query: 'q', mentioned: true }, { platform: 'Claude', query: 'q', mentioned: false }] }] } },
  { brand_id: 'brand_b', last_run_at: null, recipients: [], sections: null, user_id: 'owner_b', plan: 'pro', trial_ends_at: null,
    data: { name: 'Old Row Plumbing', runs: [{ id: 'r2', time: '2026-12-21T10:00:00Z', allResults: [{ platform: 'ChatGPT', query: 'q', mentioned: true }] }] } },
];

const recorded: unknown[][] = [];
const sent: Array<Record<string, string>> = [];
const pdfOpts: Array<Record<string, unknown>> = [];

vi.mock('../src/lib/db', () => ({ pool: { query: vi.fn(async (sql: string) => (/FROM report_schedules s/.test(sql) ? { rows: ROWS } : { rows: [] })) } }));
vi.mock('../src/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('../src/lib/email', () => ({ enqueueEmail: vi.fn(async (m: Record<string, string>) => { sent.push(m); return { queued: true }; }) }));
vi.mock('../src/lib/pdf-report', () => ({
  generateReport: vi.fn(async (_b: unknown, opts: Record<string, unknown>) => { pdfOpts.push(opts); return Buffer.from('%PDF'); }),
  reportFilename: (n: string) => `${n}.pdf`,
}));
vi.mock('../src/lib/report-builder', () => ({
  ensureReportSchema: vi.fn(async () => {}),
  listHistory: vi.fn(async () => []),
  markScheduleRun: vi.fn(async () => {}),
  recordReport: vi.fn(async (...args: unknown[]) => { recorded.push(args); return `rep_${args[0]}`; }),
}));
vi.mock('../src/lib/client-report-data', () => ({
  savedQuotes: vi.fn(async () => []),
  fixesDone: vi.fn(async () => []),
  agencyBranding: vi.fn(async () => ({ agencyName: 'Growth Atlas', logoUrl: '', logoSrc: '' })),
  logoDataUri: vi.fn(async () => ''),
  progressFor: vi.fn(async (b: { id: string }) => ({ state: 'pending', forBrand: b.id })),
  comparisonFor: vi.fn(() => ({ now: { sov: 50, at: '2026-12-21T10:00:00Z', answered: 2, named: 1, failed: 0 }, then: null })),
}));

import { runDueReportSchedules, scheduledEmail } from '../src/lib/report-schedule';
import { verifyHistoryLink } from '../src/lib/report-link';

beforeEach(() => { recorded.length = 0; sent.length = 0; pdfOpts.length = 0; });

describe('runDueReportSchedules', () => {
  it('emails a signed link to the saved addresses of that client only', async () => {
    const r = await runDueReportSchedules('weekly');
    expect(r).toEqual({ generated: 2, skipped: 0, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('client@acme.test');
    expect(sent[0].subject).toMatch(/^Platinum HVAC LLC AI visibility report, [A-Z][a-z]{2} \d{1,2}, \d{4}$/);
    expect(sent[0].idempotencyKey).toBe('client_report:rep_brand_a:client@acme.test');
    const url = new URL(sent[0].text.match(/https:\S+/)![0]);
    expect(url.origin).toBe('https://livesov.test');
    expect(url.pathname).toBe('/api/brands/brand_a/report/history/rep_brand_a');
    expect(verifyHistoryLink('brand_a', 'rep_brand_a', url.searchParams.get('exp'), url.searchParams.get('sig'))).toBe(true);
    expect(verifyHistoryLink('brand_b', 'rep_brand_a', url.searchParams.get('exp'), url.searchParams.get('sig'))).toBe(false);
    for (const m of sent) expect(`${m.subject} ${m.html} ${m.text}`).not.toContain('\u2014');
  });

  it('a row saved before recipients existed: PDF to history as before, no email', async () => {
    await runDueReportSchedules('weekly');
    const b = recorded.find(a => a[0] === 'brand_b')!;
    expect(b[3]).toBe('Old Row Plumbing - AI Visibility Report');
    expect(pdfOpts[1]).toEqual({});
    expect(sent.some(m => m.text.includes('brand_b'))).toBe(false);
  });

  it('v3 rows get the saved sections, branding and a clean title', async () => {
    await runDueReportSchedules('weekly');
    const a = recorded.find(x => x[0] === 'brand_a')!;
    expect(a[3]).toBe('Platinum HVAC LLC AI visibility report');
    expect(a[6]).toEqual({ sov: 50, auto: true });
    // "Progress since the start" is in a scheduled report too, also for a
    // row saved before it existed, and it holds this client's progress only.
    expect(pdfOpts[0]).toMatchObject({ sections: ['score', 'progress', 'rivals'], rangeDays: 7, agency: { name: 'Growth Atlas', logo: '' }, progress: { forBrand: 'brand_a' } });
  });

  it('the email names the agency and says how long the link works', () => {
    const m = scheduledEmail('Acme <b>', 'monthly', 'https://x.test/l?a=1&b=2', 'Growth Atlas', new Date('2026-12-22T00:00:00Z'));
    expect(m.subject).toBe('Acme <b> AI visibility report, Dec 22, 2026');
    expect(m.html).toContain('Acme &lt;b&gt;');
    expect(m.html).toContain('href="https://x.test/l?a=1&amp;b=2"');
    expect(m.text).toContain('from Growth Atlas');
    expect(m.text).toContain('30 days');
  });
});
