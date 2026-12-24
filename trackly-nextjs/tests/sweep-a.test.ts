/**
 * Sweep A, seen live:
 *  A1 the Reports line counts the tracked rivals, as the Rivals page does;
 *  A2 a rival is called by its saved business name or its plain domain,
 *     never by a name guessed from the domain;
 *  A3 "a win" in the Reports heading needs a real gain;
 *  A4 no "pick a client" state while the client list is loading;
 *  A5 one shared session refresh, and one retry after a 401.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { rivalDisplay, savedRivalNames } from '@/lib/rivals';
import { rankLabel } from '@/components/dashboard/v3/overview-model';
import { buildRivalRows } from '@/lib/rival-standing';
import { HERO_NEUTRAL, HERO_WIN, heroHeading } from '@/lib/progress-report';
import { buildReportData, rivalLabeler, strongestPositive } from '@/lib/report/ai-visibility-data';
import { api, refreshSession } from '@/lib/fetch-client';

const src = (p: string) => readFileSync(join(process.cwd(), 'src', p), 'utf8');

describe('A1 the tracked rival count is the same everywhere', () => {
  const Q = ['ready mix concrete near me', 'concrete pump hire', 'best concrete supplier', 'volumetric concrete'];
  const tracked = ['easymixconcrete.com', 'mastermixconcrete.co.uk', 'firstcalljewel.com', 'a1heating.co.uk'];
  // Three rivals are named in the scan; the fourth is tracked and named 0 times.
  const rows = Q.flatMap(q => ['ChatGPT', 'Claude'].map(platform => ({ platform, query: q, mentioned: true, citations: [], competitorMentions: q === Q[0] ? tracked.slice(0, 3) : [] })));
  const run = (id: string, day: number) => ({ id, time: `2026-12-${day}T10:00:00Z`, date: `2026-12-${day}T10:00:00Z`, sov: 100, totalM: 8, totalQ: 8, platforms: {}, citations: {},
    competitors: { [tracked[0]]: 2, [tracked[1]]: 2, [tracked[2]]: 2 }, allResults: rows });
  const brand = { id: 'b_easy', name: 'Easypump', website: 'https://easypump.example', queries: Q, competitors: tracked, runs: [run('r1', 20), run('r2', 22)] };

  it('4 tracked, one at 0%: the line says 4', () => {
    const d = buildReportData(brand as never, {});
    expect(d.rivals).toBe(3);
    expect(d.trackedRivals).toBe(4);
    expect(strongestPositive(d)).toBe('Easypump is named more often than all 4 tracked rivals in the last scan.');
  });
  it('the count is the list the Rivals page counts', () => {
    const board = buildRivalRows({ brandName: 'Easypump', brandSov: 100, competitors: tracked, results: rows });
    expect(board.filter(r => !r.me)).toHaveLength(buildReportData(brand as never, {}).trackedRivals);
  });
});

describe('A2 a rival name is the saved one or the plain domain', () => {
  const names = { 'easymixconcrete.com': 'EasyMix Concrete UK Ltd', 'https://www.mastermixconcrete.co.uk/': 'Master Mix Concrete' };
  it('the saved name exactly as typed', () => {
    expect(rivalDisplay('easymixconcrete.com', names)).toBe('EasyMix Concrete UK Ltd');
    expect(rivalDisplay('https://www.mastermixconcrete.co.uk/', names)).toBe('Master Mix Concrete');
  });
  it('no saved name: the plain domain, never a guess', () => {
    expect(rivalDisplay('firstcalljewel.com', names)).toBe('firstcalljewel.com');
    expect(rivalDisplay('https://www.a1heating.co.uk/', {})).toBe('a1heating.co.uk');
    expect(rivalDisplay('mastermixconcrete.co.uk', null)).toBe('mastermixconcrete.co.uk');
    for (const v of ['firstcalljewel.com', 'a1heating.co.uk', 'mastermixconcrete.co.uk']) {
      expect(rivalDisplay(v, {})).not.toMatch(/Firstc|A1heating|Mastermixconcrete|Jewel/);
    }
    expect(rivalDisplay('Thompson Family Plumbing', {})).toBe('Thompson Family Plumbing');
  });
  it('saved names are read from the client, and bad shapes are ignored', () => {
    expect(savedRivalNames({ competitorNames: names })).toEqual(names);
    expect(savedRivalNames({ competitorNames: ['x'] })).toEqual({});
    expect(savedRivalNames(null)).toEqual({});
  });
  it('the "Your rank" card: the name it is given, the domain as a second line only under a saved name', () => {
    expect(rankLabel('easymixconcrete.com', 'EasyMix Concrete UK Ltd')).toEqual({ name: 'EasyMix Concrete UK Ltd', domain: 'easymixconcrete.com' });
    expect(rankLabel('firstcalljewel.com', 'firstcalljewel.com')).toEqual({ name: 'firstcalljewel.com', domain: '' });
    expect(rankLabel('Thompson Family Plumbing', 'Thompson Family Plumbing')).toEqual({ name: 'Thompson Family Plumbing', domain: '' });
  });
  it('the Overview rows are built with it, on the classic pages too', () => {
    const rows = buildRivalRows({ brandName: 'Easypump', brandSov: 50, competitors: ['easymixconcrete.com', 'firstcalljewel.com'], results: [], displayName: c => rivalDisplay(c, names) });
    expect(rows.filter(r => !r.me).map(r => r.name).sort()).toEqual(['EasyMix Concrete UK Ltd', 'firstcalljewel.com']);
    expect(src('app/dashboard-v2/pages/overview.tsx')).not.toContain('friendlyCompetitorName');
    expect(src('app/(dashboard)/dashboard/competitors/CompetitorsClassic.tsx')).not.toContain('friendlyCompetitorName');
    expect(src('components/dashboard/v3/OverviewV3.tsx')).not.toContain('rivalLabel(');
  });
  it('the PDF: the saved name, else the host', () => {
    const label = rivalLabeler({ competitorNames: names });
    expect(label('easymixconcrete.com')).toBe('EasyMix Concrete UK Ltd');
    expect(label('https://www.firstcalljewel.com/')).toBe('firstcalljewel.com');
  });
});

describe('A3 "a win" needs a real gain', () => {
  it('baseline set: only when up on it', () => {
    expect(heroHeading({ state: 'ready', delta: 12 })).toBe(HERO_WIN);
    expect(heroHeading({ state: 'ready', delta: 12 }, -5)).toBe(HERO_WIN);
    expect(heroHeading({ state: 'ready', delta: 0 }, 3)).toBe(HERO_NEUTRAL);
    expect(heroHeading({ state: 'ready', delta: -60 }, 3)).toBe(HERO_NEUTRAL);
  });
  it('baseline still being set: only when up since the scan before', () => {
    // Ridgeline: 4%, down 5 points since the last scan.
    expect(heroHeading({ state: 'baseline', delta: null } as never, -5)).toBe(HERO_NEUTRAL);
    expect(heroHeading({ state: 'baseline', delta: null } as never, 0)).toBe(HERO_NEUTRAL);
    expect(heroHeading({ state: 'baseline', delta: null } as never, null)).toBe(HERO_NEUTRAL);
    expect(heroHeading({ state: 'baseline', delta: null } as never, 4)).toBe(HERO_WIN);
    expect(heroHeading(null)).toBe(HERO_NEUTRAL);
    expect(HERO_NEUTRAL).toBe('Send your client this month\u2019s report');
  });
});

describe('A4 no "pick a client" state while the client list loads', () => {
  it('Audits and Rivals show a skeleton until the list is in', () => {
    const a = src('components/dashboard/v3/audits/AuditsV3.tsx');
    expect(a).toMatch(/function NoClient\(\) \{\s+const \{ loading \} = useBrands\(\);\s+if \(loading\) return <div data-testid="av3-client-loading"><Skeleton/);
    // The unlinked checks sit only in the loaded no-client state.
    expect(a.match(/<UnlinkedChecks \/>/g)).toHaveLength(1);
    expect(a.indexOf('<UnlinkedChecks />')).toBeGreaterThan(a.indexOf('function NoClientNote()'));
    expect(src('components/dashboard/v3/competitors/CompetitorsV3.tsx')).toContain('if (!selectedBrand && brandsLoading) return');
  });
});

describe('A5 a signed-in user never reads "Authentication required"', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('a 401 renews the session once and asks again', async () => {
    const calls: string[] = [];
    let fresh = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      if (url === '/api/auth/refresh') { fresh = true; return json(200, {}); }
      return fresh ? json(200, { sites: [1] }) : json(401, { error: 'Authentication required' });
    }));
    await expect(api('GET', '/api/rank/sites?brand=b1')).resolves.toEqual({ sites: [1] });
    expect(calls).toEqual(['/api/rank/sites?brand=b1', '/api/auth/refresh', '/api/rank/sites?brand=b1']);
  });
  it('signed out for real: the error after one retry, never a loop', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(url); return json(401, { error: 'Authentication required' }); }));
    await expect(api('GET', '/api/rank/sites')).rejects.toThrow('Authentication required');
    expect(calls).toHaveLength(3);
  });
  it('the auth routes are never retried', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(url); return json(401, { error: 'No token' }); }));
    await expect(api('GET', '/api/auth/me')).rejects.toThrow('No token');
    expect(calls).toEqual(['/api/auth/me']);
  });
  it('refreshes sent together become one request (the token is rotated on use)', async () => {
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => { n++; await new Promise(r => setTimeout(r, 5)); return json(200, {}); }));
    const all = await Promise.all([refreshSession(), refreshSession(), refreshSession()]);
    expect(all).toEqual([true, true, true]);
    expect(n).toBe(1);
    await refreshSession();
    expect(n).toBe(2);
  });
  it('the session check and the client list use that one refresh', () => {
    expect(src('contexts/BrandContext.tsx')).toContain('await refreshSession();');
    expect(src('contexts/AuthContext.tsx')).toContain('await refreshSession()');
    expect(src('contexts/BrandContext.tsx')).not.toContain("fetch('/api/auth/refresh'");
  });
});
