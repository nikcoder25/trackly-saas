import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * OWNER RULE: the Reports page shows and touches only the client picked in
 * the sidebar switcher. The client comes from the API path, the caller's
 * access to it is checked, and every query is filtered by it. Client A
 * never sees, downloads, deletes or reschedules client B's reports.
 * These run the real route handlers on a fake two-client database.
 */

type Row = Record<string, unknown>;
const now = Date.now();
const iso = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString();

const runA = (id: string, daysAgo: number, named: number, of: number, failed = 0) => ({
  id, time: iso(daysAgo), date: iso(daysAgo),
  allResults: [
    ...Array.from({ length: named }, () => ({ platform: 'ChatGPT', query: 'best hvac billings', mentioned: true })),
    ...Array.from({ length: of - named }, () => ({ platform: 'Claude', query: 'best hvac billings', mentioned: false })),
    ...Array.from({ length: failed }, () => ({ platform: 'Grok', query: 'best hvac billings', mentioned: false, error: true, errorMessage: 'quota' })),
  ],
});
const BRANDS: Record<string, Row> = {
  brand_a: { id: 'brand_a', userId: 'owner_a', name: 'Platinum HVAC LLC', queries: ['best hvac billings', 'ac repair billings'], runs: [runA('a1', 200, 3, 10, 4), runA('a2', 1, 6, 13, 7)] },
  brand_b: { id: 'brand_b', userId: 'owner_b', name: 'Secret Plumbing B', queries: ['plumber boulder'], runs: [runA('b1', 2, 9, 10)] },
};
const HISTORY: Row[] = [
  { id: 'h_a1', brand_id: 'brand_a', kind: 'standard', title: 'Platinum HVAC LLC - AI Visibility Report', filename: 'a.pdf', size_bytes: 4, meta: { sov: 23 }, created_at: iso(199), pdf: Buffer.from('%PDF-A') },
  { id: 'h_b1', brand_id: 'brand_b', kind: 'standard', title: 'Secret Plumbing B \u2014 AI Visibility Report', filename: 'b.pdf', size_bytes: 4, meta: { sov: 90 }, created_at: iso(3), pdf: Buffer.from('%PDF-B') },
];
const SCHEDULES: Record<string, Row> = {
  brand_b: { brand_id: 'brand_b', frequency: 'weekly', last_run_at: null, recipients: ['owner-of-b@secret.dev'], sections: null },
};
const ITEMS: Row[] = [
  { id: 'q_a1', brand_id: 'brand_a', kind: 'mention', payload: { platform: 'ChatGPT', query: 'best hvac billings', quote: 'Platinum HVAC is a top pick.' }, created_at: new Date(now) },
  { id: 'q_b1', brand_id: 'brand_b', kind: 'mention', payload: { platform: 'Claude', query: 'plumber boulder', quote: 'SECRET QUOTE OF B' }, created_at: new Date(now) },
];
const RUNS: Row[] = [
  { brand_id: 'brand_a', k: 'best hvac billings', answered: 14, named: 9 },
  { brand_id: 'brand_b', k: 'plumber boulder', answered: 20, named: 20 },
];

const queries: { sql: string; params: unknown[] }[] = [];
const deleted: unknown[][] = [];
const saved: unknown[][] = [];
const BRAND_TABLES = /(report_history|report_schedules|report_items|report_drafts|prompt_runs|recommendations)/;

const query = vi.fn(async (sql: string, params: unknown[] = []) => {
  queries.push({ sql, params });
  const b = params[0];
  if (/^\s*(CREATE|ALTER)/i.test(sql)) return { rows: [] };
  if (/FROM users/.test(sql)) return { rows: [{ plan: 'agency', settings: { rankBranding: b === 'owner_a' ? { agencyName: 'Growth Atlas' } : { agencyName: 'B Agency' } } }] };
  if (/DELETE FROM report_history WHERE brand_id = \$1 AND id = \$2/.test(sql)) { deleted.push(params); return { rows: [] }; }
  if (/FROM report_history WHERE brand_id = \$1 AND id = \$2/.test(sql)) return { rows: HISTORY.filter(h => h.brand_id === b && h.id === params[1]) };
  if (/FROM report_history WHERE brand_id = \$1/.test(sql)) return { rows: HISTORY.filter(h => h.brand_id === b) };
  if (/FROM report_schedules WHERE brand_id = \$1/.test(sql)) return { rows: SCHEDULES[String(b)] ? [SCHEDULES[String(b)]] : [] };
  if (/INSERT INTO report_schedules/.test(sql)) { saved.push(params); return { rows: [] }; }
  if (/FROM report_items WHERE brand_id = \$1/.test(sql)) return { rows: ITEMS.filter(i => i.brand_id === b) };
  if (/FROM prompt_runs/.test(sql)) return { rows: RUNS.filter(r => r.brand_id === b) };
  if (/FROM recommendations/.test(sql)) return { rows: [] };
  if (/INSERT INTO report_history/.test(sql)) return { rows: [] };
  return { rows: [] };
});

vi.mock('../src/lib/db', () => ({ pool: { query: (sql: string, params?: unknown[]) => query(sql, params) } }));
vi.mock('../src/lib/auth', () => ({ requireVerifiedAuth: vi.fn(async () => ({ id: 'owner_a', email: 'a@test.dev' })) }));
vi.mock('../src/lib/rate-limit', () => ({
  checkUserIpRateLimit: vi.fn(async () => ({ allowed: true })), getClientIp: () => '127.0.0.1', rateLimitResponse: () => new Response(null, { status: 429 }),
}));
vi.mock('../src/lib/safe-fetch', () => ({ safeFetch: vi.fn(async () => { throw new Error('no network in tests'); }) }));
// owner_a can open brand_a only.
vi.mock('../src/lib/helpers', () => ({
  uid: () => 'uid1',
  getBrandWithAccess: vi.fn(async (brandId: string, userId: string) => (brandId === 'brand_a' && userId === 'owner_a'
    ? { role: 'owner', brand: structuredClone(BRANDS.brand_a) }
    : null)),
}));
const pdfCalls: Array<{ brand: Row; opts: Row }> = [];
vi.mock('../src/lib/pdf-report', () => ({
  generateReport: vi.fn(async (brand: Row, opts: Row) => { pdfCalls.push({ brand, opts }); return Buffer.from('%PDF-1.7 test'); }),
  reportFilename: () => 'x.pdf',
}));

import { GET as pageGET } from '../src/app/api/brands/[id]/report/page/route';
import { GET as pdfGET, POST as pdfPOST } from '../src/app/api/brands/[id]/report/pdf/route';
import { GET as histGET, DELETE as histDELETE } from '../src/app/api/brands/[id]/report/history/route';
import { GET as fileGET } from '../src/app/api/brands/[id]/report/history/[hid]/route';
import { GET as schedGET, PUT as schedPUT } from '../src/app/api/brands/[id]/report/schedule/route';
import { signHistoryLink } from '../src/lib/report-link';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret';
const p = (id: string) => ({ params: Promise.resolve({ id }) });
const ph = (id: string, hid: string) => ({ params: Promise.resolve({ id, hid }) });
const scoped = () => queries.filter(q => BRAND_TABLES.test(q.sql) && !/^\s*(CREATE|ALTER)/i.test(q.sql) && !/INSERT INTO report_history/.test(q.sql));

beforeEach(() => { queries.length = 0; deleted.length = 0; saved.length = 0; pdfCalls.length = 0; });

describe('GET /report/page', () => {
  it('returns only the selected client: reports, quotes, prompts, schedule', async () => {
    const res = await pageGET(new Request('http://x/api/brands/brand_a/report/page?days=30'), p('brand_a'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.brandId).toBe('brand_a');
    expect(body.history.map((h: Row) => h.id)).toEqual(['h_a1']);
    expect(body.history[0].title).toBe('Platinum HVAC LLC AI visibility report');
    expect(body.history[0].storedSov).toBe(23);
    expect(body.quotes.map((q: Row) => q.quote)).toEqual(['Platinum HVAC is a top pick.']);
    expect(body.prompts).toEqual([
      { prompt: 'best hvac billings', answered: 14, named: 9, rate: 64 },
      { prompt: 'ac repair billings', answered: 0, named: 0, rate: null },
    ]);
    expect(body.schedule.frequency).toBe('off');
    expect(body.branding.agencyName).toBe('Growth Atlas');
    expect(JSON.stringify(body)).not.toMatch(/Secret Plumbing|SECRET QUOTE|owner-of-b|plumber boulder|h_b1|B Agency/);
    expect(scoped().length).toBeGreaterThan(0);
    for (const q of scoped()) expect(q.params[0]).toBe('brand_a');
  });

  it('the hero numbers are scoreAnswers of stored answers, failed left out', async () => {
    const body = await (await pageGET(new Request('http://x/api/brands/brand_a/report/page'), p('brand_a'))).json();
    expect(body.comparison.now.sov).toBe(46); // 6 of 13, 7 failed not counted
    expect(body.comparison.now.failed).toBe(7);
    expect(body.comparison.then.sov).toBe(30); // 3 of 10, 4 failed not counted
  });

  it('another client\'s id is refused, and nothing of it is read', async () => {
    const res = await pageGET(new Request('http://x/api/brands/brand_b/report/page'), p('brand_b'));
    expect(res.status).toBe(404);
    expect(scoped()).toHaveLength(0);
  });
});

describe('Past reports', () => {
  it('lists, downloads and deletes the selected client\'s reports only', async () => {
    const list = await (await histGET(new Request('http://x/api/brands/brand_a/report/history'), p('brand_a'))).json();
    expect(list.history.map((h: Row) => h.id)).toEqual(['h_a1']);
    const file = await fileGET(new Request('http://x/api/brands/brand_a/report/history/h_a1'), ph('brand_a', 'h_a1'));
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).toString()).toBe('%PDF-A');
    await histDELETE(new Request('http://x/api/brands/brand_a/report/history?id=h_a1', { method: 'DELETE' }), p('brand_a'));
    expect(deleted).toEqual([['brand_a', 'h_a1']]);
  });

  it('client B\'s report cannot be reached through client A, or directly', async () => {
    const viaA = await fileGET(new Request('http://x/api/brands/brand_a/report/history/h_b1'), ph('brand_a', 'h_b1'));
    expect(viaA.status).toBe(404);
    const direct = await fileGET(new Request('http://x/api/brands/brand_b/report/history/h_b1'), ph('brand_b', 'h_b1'));
    expect(direct.status).toBe(404);
    expect((await histDELETE(new Request('http://x/api/brands/brand_b/report/history?id=h_b1', { method: 'DELETE' }), p('brand_b'))).status).toBe(404);
    // A delete through A names A in the WHERE, so B's row is never matched.
    await histDELETE(new Request('http://x/api/brands/brand_a/report/history?id=h_b1', { method: 'DELETE' }), p('brand_a'));
    expect(deleted).toEqual([['brand_a', 'h_b1']]);
    expect(HISTORY.find(h => h.id === 'h_b1')!.brand_id).toBe('brand_b');
  });

  it('a signed email link opens that one report, and only for its own client', async () => {
    const link = signHistoryLink('brand_b', 'h_b1');
    const ok = await fileGET(new Request('http://x' + link), ph('brand_b', 'h_b1'));
    expect(ok.status).toBe(200);
    const qs = link.slice(link.indexOf('?'));
    const swapped = await fileGET(new Request(`http://x/api/brands/brand_a/report/history/h_b1${qs}`), ph('brand_a', 'h_b1'));
    expect(swapped.status).toBe(404); // falls back to login: owner_a gets A only, and B's row is not A's
    const tampered = await fileGET(new Request('http://x' + link.replace(/sig=[^&]+/, 'sig=abc')), ph('brand_b', 'h_b1'));
    expect(tampered.status).toBe(404);
  });
});

describe('schedule', () => {
  it('reads and saves the selected client only, Off by default', async () => {
    const g = await (await schedGET(new Request('http://x/api/brands/brand_a/report/schedule'), p('brand_a'))).json();
    expect(g).toMatchObject({ brandId: 'brand_a', frequency: 'off', recipients: [] });
    const res = await schedPUT(new Request('http://x/api/brands/brand_a/report/schedule', {
      method: 'PUT', body: JSON.stringify({ frequency: 'weekly', recipients: 'client@acme.com', sections: ['score', 'rivals'] }),
    }), p('brand_a'));
    expect(res.status).toBe(200);
    expect(saved).toHaveLength(1);
    expect(saved[0][0]).toBe('brand_a');
    expect(saved[0][1]).toBe('weekly');
    expect(saved[0][2]).toEqual(['client@acme.com']);
    // Progress was not picked: stored as turned off, so it stays off.
    expect(saved[0][3]).toEqual(['score', 'rivals', '-progress']);
  });
  it('refuses client B, and bad addresses', async () => {
    expect((await schedGET(new Request('http://x/api/brands/brand_b/report/schedule'), p('brand_b'))).status).toBe(404);
    const put = await schedPUT(new Request('http://x/api/brands/brand_b/report/schedule', { method: 'PUT', body: JSON.stringify({ frequency: 'off' }) }), p('brand_b'));
    expect(put.status).toBe(404);
    const bad = await schedPUT(new Request('http://x/api/brands/brand_a/report/schedule', { method: 'PUT', body: JSON.stringify({ frequency: 'weekly', recipients: 'nope' }) }), p('brand_a'));
    expect(bad.status).toBe(400);
    expect(saved).toHaveLength(0);
  });
  it('a frequency alone (MCP tool, classic page) keeps the saved recipients', async () => {
    await schedPUT(new Request('http://x/api/brands/brand_a/report/schedule', { method: 'PUT', body: JSON.stringify({ frequency: 'monthly' }) }), p('brand_a'));
    expect(saved[0][2]).toBeNull();
    expect(saved[0][4]).toBe(false);
  });
});

describe('PDF', () => {
  it('the toggles reach the PDF, with the selected client\'s data only', async () => {
    const res = await pdfGET(new Request('http://x/api/brands/brand_a/report/pdf?sections=score,quotes,rivals'), p('brand_a'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toMatch(/Platinum_HVAC_LLC_AI_Visibility_Report_\d{4}-\d{2}-\d{2}\.pdf/);
    const { brand, opts } = pdfCalls[0];
    expect(brand.id).toBe('brand_a');
    expect(opts.sections).toEqual(['score', 'quotes', 'rivals']);
    expect((opts.quotes as Row[]).map(q => q.quote)).toEqual(['Platinum HVAC is a top pick.']);
    expect(opts.agency).toEqual({ name: 'Growth Atlas', logo: '' });
    expect((opts.comparison as { now: { sov: number } }).now.sov).toBe(46);
    for (const q of scoped()) expect(q.params[0]).toBe('brand_a');
    const rec = queries.find(q => /INSERT INTO report_history/.test(q.sql))!;
    expect(rec.params[1]).toBe('brand_a');
    expect(rec.params[4]).toBe('Platinum HVAC LLC AI visibility report');
  });

  it('without sections: the default PDF, as before', async () => {
    await pdfGET(new Request('http://x/api/brands/brand_a/report/pdf'), p('brand_a'));
    expect(pdfCalls[0].opts.sections).toEqual(['score', 'engines', 'prompts', 'rivals']);
    expect(pdfCalls[0].opts.quotes).toBeUndefined();
  });

  it('custom report: picked prompts and quotes of this client only; B\'s quote id is ignored', async () => {
    const res = await pdfPOST(new Request('http://x/api/brands/brand_a/report/pdf', {
      method: 'POST', body: JSON.stringify({ sections: ['prompts', 'quotes'], prompts: ['best hvac billings', 'plumber boulder'], quotes: ['q_a1', 'q_b1'], days: 7 }),
    }), p('brand_a'));
    expect(res.status).toBe(200);
    const { opts } = pdfCalls[0];
    expect(opts.prompts).toEqual(['best hvac billings']);
    expect((opts.quotes as Row[]).map(q => q.quote)).toEqual(['Platinum HVAC is a top pick.']);
    expect(opts.rangeDays).toBe(7);
    expect(queries.find(q => /FROM prompt_runs/.test(q.sql))!.params).toEqual(['brand_a', 7]);
  });

  it('a broken POST body is a 400, not a PDF', async () => {
    const res = await pdfPOST(new Request('http://x/api/brands/brand_a/report/pdf', { method: 'POST', body: 'not json' }), p('brand_a'));
    expect(res.status).toBe(400);
    expect(pdfCalls).toHaveLength(0);
  });

  it('client B is refused and no PDF is made', async () => {
    expect((await pdfGET(new Request('http://x/api/brands/brand_b/report/pdf?sections=score'), p('brand_b'))).status).toBe(404);
    expect((await pdfPOST(new Request('http://x/api/brands/brand_b/report/pdf', { method: 'POST', body: '{}' }), p('brand_b'))).status).toBe(404);
    expect(pdfCalls).toHaveLength(0);
  });
});
