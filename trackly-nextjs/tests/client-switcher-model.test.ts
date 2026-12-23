import { describe, it, expect } from 'vitest';
import {
  SEARCH_MIN_CLIENTS, clientLocation, latestClientScore, scoreLabel, sortClients, filterClients, clientCountLabel,
  listCaption, moveActive, sortSites, filterSites, keywordCountLabel, siteMeta, searchLabel,
} from '@/components/dashboard/v3/client-switcher-model';

const c = (id: string, name: string, city?: string, runs?: unknown[]) => ({ id, name, city, runs });
const ok = (mentioned: boolean) => ({ mentioned });
const failed = () => ({ mentioned: false, error: true, errorMessage: 'HTTP 401' });

describe('client switcher: filter', () => {
  const list = [c('1', 'Legend OZ Transportation Services Detroit'), c('2', 'Gerald Griffin Heating and Air', 'Tulsa'), c('3', 'Aspen Plumbing Co', 'Boulder')];

  it('matches the name, case-insensitive', () => {
    expect(filterClients(list, 'GRIFFIN').map(x => x.id)).toEqual(['2']);
    expect(filterClients(list, 'oz trans').map(x => x.id)).toEqual(['1']);
  });
  it('matches the location', () => {
    expect(filterClients(list, 'boul').map(x => x.id)).toEqual(['3']);
    expect(filterClients(list, 'TULSA').map(x => x.id)).toEqual(['2']);
  });
  it('an empty or blank query keeps every client', () => {
    expect(filterClients(list, '')).toHaveLength(3);
    expect(filterClients(list, '   ')).toHaveLength(3);
  });
  it('no match gives an empty list', () => {
    expect(filterClients(list, 'zzz')).toEqual([]);
  });
  it('a client with no location is still found by name and never by a missing city', () => {
    expect(filterClients([c('1', 'Solo')], 'undefined')).toEqual([]);
    expect(clientLocation({ city: 42 })).toBe('');
    expect(clientLocation({ city: '  Denver ' })).toBe('Denver');
  });
});

describe('client switcher: sort', () => {
  const list = [c('a', 'zeta Roofing'), c('b', 'Alpha HVAC'), c('c', 'beta Plumbing'), c('d', 'Client 10'), c('e', 'Client 2')];

  it('pins the current client first, the rest A to Z ignoring case', () => {
    expect(sortClients(list, 'c').map(x => x.name)).toEqual(['beta Plumbing', 'Alpha HVAC', 'Client 2', 'Client 10', 'zeta Roofing']);
  });
  it('with no current client it is plain A to Z', () => {
    expect(sortClients(list, null).map(x => x.name)).toEqual(['Alpha HVAC', 'beta Plumbing', 'Client 2', 'Client 10', 'zeta Roofing']);
  });
  it('does not change the list it was given', () => {
    const before = list.map(x => x.id);
    sortClients(list, 'c');
    expect(list.map(x => x.id)).toEqual(before);
  });
});

describe('client switcher: score label', () => {
  it('no scan yet reads "No scan", never 0%', () => {
    expect(scoreLabel(latestClientScore(c('1', 'New')))).toBe('No scan');
    expect(scoreLabel(latestClientScore(c('1', 'New', undefined, [])))).toBe('No scan');
    expect(latestClientScore(null)).toEqual({ kind: 'no-scan' });
  });
  it('failed answers are not counted (2 named of 4 that came back, 4 failed = 50%)', () => {
    const run = { time: '2026-12-01T10:00:00Z', allResults: [ok(true), ok(true), ok(false), ok(false), failed(), failed(), failed(), failed()] };
    expect(latestClientScore(c('1', 'A', undefined, [run]))).toEqual({ kind: 'score', sov: 50 });
  });
  it('reads the latest scan by time, whatever the stored order', () => {
    const old = { time: '2026-11-01T10:00:00Z', totalQ: 10, totalM: 9 };
    const latest = { time: '2026-12-01T10:00:00Z', totalQ: 10, totalM: 2, errorCount: 2 };
    expect(scoreLabel(latestClientScore(c('1', 'A', undefined, [latest, old])))).toBe('25%');
  });
  it('a scan where every answer failed has no score', () => {
    const run = { time: '2026-12-01T10:00:00Z', allResults: [failed(), failed()] };
    const s = latestClientScore(c('1', 'A', undefined, [run]));
    expect(s).toEqual({ kind: 'no-answers' });
    expect(scoreLabel(s)).toBe('No answers');
  });
  it('a real 0% (answers came back, none named the client) stays 0%', () => {
    const run = { time: '2026-12-01T10:00:00Z', allResults: [ok(false), ok(false)] };
    expect(scoreLabel(latestClientScore(c('1', 'A', undefined, [run])))).toBe('0%');
  });
});

describe('client switcher: labels and keys', () => {
  it('counts clients, not brands', () => {
    expect(clientCountLabel(1)).toBe('1 client');
    expect(clientCountLabel(19)).toBe('19 clients');
  });
  it('caption: total at rest, "X of N clients" while searching', () => {
    expect(listCaption(19, 19, '')).toBe('Your clients · 19');
    expect(listCaption(3, 19, 'hvac')).toBe('3 of 19 clients');
    expect(listCaption(0, 19, 'zzz')).toBe('0 of 19 clients');
  });
  it('the search box needs 5 clients', () => {
    expect(SEARCH_MIN_CLIENTS).toBe(5);
  });
  it('arrow keys move inside the list and stop at the ends', () => {
    expect(moveActive(0, 'ArrowDown', 3)).toBe(1);
    expect(moveActive(2, 'ArrowDown', 3)).toBe(2);
    expect(moveActive(0, 'ArrowUp', 3)).toBe(0);
    expect(moveActive(2, 'ArrowUp', 3)).toBe(1);
    expect(moveActive(5, 'ArrowDown', 0)).toBe(0);
  });
});

describe('client switcher: my own websites', () => {
  const sites = [{ id: 'w2', domain: 'zeta-tools.com', keywords: 1 }, { id: 'w1', domain: 'igmetallrechner.de', keywords: 35 }, { id: 'w3', domain: 'Alpha.io', keywords: 0 }];

  it('lists own websites A to Z by domain', () => {
    expect(sortSites(sites).map(s => s.domain)).toEqual(['Alpha.io', 'igmetallrechner.de', 'zeta-tools.com']);
    expect(sites[0].id).toBe('w2'); // the input is not reordered
  });
  it('search finds an own website by any part of its domain', () => {
    expect(filterSites(sites, 'METALL').map(s => s.id)).toEqual(['w1']);
    expect(filterSites(sites, '.com').map(s => s.id)).toEqual(['w2']);
    expect(filterSites(sites, '  ')).toHaveLength(3);
    expect(filterSites(sites, 'nothing')).toEqual([]);
  });
  it('labels keyword counts and the trigger line', () => {
    expect(keywordCountLabel(1)).toBe('1 keyword');
    expect(keywordCountLabel(35)).toBe('35 keywords');
    expect(siteMeta(35)).toBe('Your own website · 35 keywords');
    expect(siteMeta(undefined)).toBe('Your own website');
  });
  it('the search box names websites only when there are some', () => {
    expect(searchLabel(19, 0)).toBe('Search 19 clients');
    expect(searchLabel(19, 1)).toBe('Search 19 clients and 1 website');
    expect(searchLabel(1, 2)).toBe('Search 1 client and 2 websites');
  });
});
