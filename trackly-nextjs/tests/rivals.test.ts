import { describe, it, expect } from 'vitest';
import { buildBrandMatcher, detectCompetitors, rivalHost } from '@/lib/parser';
import {
  buildBoard, isWebAddress, needsName, cleanRivalValue, sanitizeRivalNames, sanitizeHostOverrides,
  notRivalReason, splitDiscovered, sortBoard, NOT_RIVALS_RULE,
} from '@/lib/rivals';

const find = (text: string, competitors: string[], competitorNames?: Record<string, string>) =>
  detectCompetitors(text, buildBrandMatcher({ name: 'Cool Breeze HVAC', competitors, competitorNames }));

describe('rival matcher (URL, domain, name, case, www)', () => {
  it('reads the host out of any saved web address', () => {
    expect(rivalHost('https://www.bryant.com/en/us')).toBe('bryant.com');
    expect(rivalHost('aireserv.com/billings')).toBe('aireserv.com');
    expect(rivalHost('aireserv.com/')).toBe('aireserv.com');
    expect(rivalHost('WWW.Lennox.COM')).toBe('lennox.com');
    expect(rivalHost('http://acme.co.uk:8080/x?y=1#z')).toBe('acme.co.uk');
    expect(rivalHost('Polar Air Pros')).toBe('');
  });

  it('matches a rival saved as a URL with a path (the bug: it never matched)', () => {
    expect(find('Call Bryant for a new furnace.', ['bryant.com/en/us'])).toEqual(['bryant.com/en/us']);
    expect(find('See https://www.bryant.com/en/us/products', ['https://www.bryant.com/en/us'])).toEqual(['https://www.bryant.com/en/us']);
    expect(find('Aire Serv of Billings is a good pick.', ['aireserv.com/billings'])).toEqual(['aireserv.com/billings']);
    expect(find('Try aireserv.com today', ['aireserv.com/'])).toEqual(['aireserv.com/']);
  });

  it('matches by domain, in any case, with or without www', () => {
    expect(find('Visit WWW.POLARAIR.COM', ['polarair.com'])).toEqual(['polarair.com']);
    expect(find('visit polarair.com', ['www.PolarAir.com'])).toEqual(['www.PolarAir.com']);
  });

  it('matches by the business name the owner gave', () => {
    const names = { 'aireserv.com/billings': 'Aire Serv of Billings' };
    expect(find('AIRE SERV OF BILLINGS answers fast.', ['aireserv.com/billings'], names)).toEqual(['aireserv.com/billings']);
    const n2 = { 'xyzheat.com': 'Summit Heating & Air' };
    expect(find('Summit Heating and Air is rated well.', ['xyzheat.com'], n2)).toEqual(['xyzheat.com']);
    expect(find('summit-heating & air', ['xyzheat.com'], n2)).toEqual(['xyzheat.com']);
  });

  it('keeps word bounds and does not match inside other words', () => {
    expect(find('Summit Heatingworks', ['xyzheat.com'], { 'xyzheat.com': 'Summit Heating' })).toEqual([]);
    expect(find('nothing about it here', ['bryant.com/en/us'])).toEqual([]);
  });

  it('still matches plain-name rivals as before', () => {
    expect(find('Polar Air Pros and BlueFlame HVAC were named.', ['Polar Air Pros', 'BlueFlame HVAC', 'Summit Heating']))
      .toEqual(['Polar Air Pros', 'BlueFlame HVAC']);
  });
});

describe('rival names', () => {
  it('flags rivals saved as web addresses until a name is given', () => {
    expect(isWebAddress('bryant.com/en/us')).toBe(true);
    expect(isWebAddress('aireserv.com/')).toBe(true);
    expect(isWebAddress('Polar Air Pros')).toBe(false);
    expect(needsName('aireserv.com/billings', {})).toBe(true);
    expect(needsName('aireserv.com/billings', { 'aireserv.com/billings': 'Aire Serv' })).toBe(false);
    expect(needsName('aireserv.com/billings', { 'aireserv.com/billings': '  ' })).toBe(true);
    expect(cleanRivalValue('https://www.Bryant.com/en/us/')).toBe('bryant.com/en/us');
  });

  it('only keeps names for tracked rivals and validates input', () => {
    expect(sanitizeRivalNames({ 'a.com/': ' Acme  Heat ', 'other.com': 'X', 'b.com': '' }, ['a.com/', 'b.com'])).toEqual({ 'a.com/': 'Acme Heat' });
    expect(sanitizeRivalNames({ 'a.com': 'x'.repeat(200) }, ['a.com'])).toEqual({ 'a.com': 'x'.repeat(80) });
    expect(sanitizeRivalNames([], ['a.com'])).toHaveProperty('error');
    expect(sanitizeRivalNames({ 'a.com': 5 }, ['a.com'])).toHaveProperty('error');
    expect(sanitizeRivalNames(null, ['a.com'])).toEqual({});
  });
});

describe('not-rivals rule', () => {
  it('moves the reported non-rivals out of the rivals list', () => {
    expect(notRivalReason('book.housecallpro.com')).toBe('booking');
    expect(notRivalReason('markets.financialcontent.com')).toBe('news');
    expect(notRivalReason('todayshomeowner.com')).toBe('news');
    expect(notRivalReason('www.lennox.com')).toBe('maker');
    expect(notRivalReason('yelp.com')).toBe('directory');
    expect(notRivalReason('billingsgazette.com')).toBe('news');
    expect(notRivalReason('schedule.someco.com')).toBe('booking');
  });

  it('keeps local businesses as possible rivals', () => {
    expect(notRivalReason('polarairpros.com')).toBeNull();
    expect(notRivalReason('aireserv.com')).toBeNull();
  });

  it('lets the owner move one back', () => {
    expect(notRivalReason('lennox.com', '', { 'lennox.com': 'rival' })).toBeNull();
    expect(sanitizeHostOverrides({ 'WWW.Lennox.com': 'rival', 'bad host': 'rival', 'x.com': 'nope' })).toEqual({ 'lennox.com': 'rival' });
    expect(sanitizeHostOverrides('x')).toHaveProperty('error');
  });

  it('splits cited hosts, hides tracked and own hosts, and states the rule', () => {
    const out = splitDiscovered(
      { 'book.housecallpro.com': 9, 'markets.financialcontent.com': 4, 'todayshomeowner.com': 3, 'lennox.com': 5,
        'polarairpros.com': 7, 'www.aireserv.com': 2, 'aireserv.com': 1, 'coolbreeze.com': 50, 'tracked.com': 8 },
      { ownHost: 'coolbreeze.com', tracked: ['https://tracked.com/x'], overrides: { 'lennox.com': 'rival' } },
    );
    expect(out.rivals).toEqual([{ host: 'polarairpros.com', count: 7 }, { host: 'lennox.com', count: 5 }, { host: 'aireserv.com', count: 3 }]);
    expect(out.notRivals.map(n => n.host)).toEqual(['book.housecallpro.com', 'markets.financialcontent.com', 'todayshomeowner.com']);
    expect(out.notRivals.every(n => n.why.length > 0)).toBe(true);
    expect(NOT_RIVALS_RULE).not.toMatch(/\u2014/);
  });
});

describe('leaderboard', () => {
  const answers = [
    { platform: 'ChatGPT', mentioned: true, text: 'Cool Breeze HVAC and Bryant are both good.' },
    { platform: 'ChatGPT', mentioned: false, text: 'Aire Serv of Billings is the pick.' },
    { platform: 'Claude', mentioned: true, text: 'Cool Breeze HVAC.' },
    { platform: 'Perplexity', error: true, errorMessage: 'HTTP 402', text: null },
  ];

  it('scores Named in answers with failed answers out, and holds Share vs rivals until names are fixed', () => {
    const b = buildBoard({ brandName: 'Cool Breeze HVAC', competitors: ['bryant.com/en/us', 'aireserv.com/billings'], answers });
    expect(b.answered).toBe(3);
    expect(b.failed).toBe(1);
    const me = b.rows.find(r => r.me)!;
    expect(me.named).toEqual({ found: 2, answered: 3, pct: 67 });
    expect(b.rows.find(r => r.value === 'bryant.com/en/us')!.named.found).toBe(1);
    expect(b.rows.find(r => r.value === 'aireserv.com/billings')!.named.found).toBe(1);
    expect(b.needNames).toEqual(['bryant.com/en/us', 'aireserv.com/billings']);
    expect(b.shareReady).toBe(false);
    expect(b.rows.every(r => r.share === null)).toBe(true);
    expect(b.engines).toEqual(expect.arrayContaining(['ChatGPT', 'Claude', 'Perplexity']));
    expect(me.perEngine.Perplexity.pct).toBeNull();
    expect(me.perEngine.ChatGPT).toEqual({ found: 1, answered: 2, pct: 50 });
  });

  it('computes Share vs rivals once every rival has a name; the read changes without rewriting answers', () => {
    const names = { 'bryant.com/en/us': 'Bryant', 'aireserv.com/billings': 'Aire Serv of Billings' };
    const before = JSON.stringify(answers);
    const b = buildBoard({ brandName: 'Cool Breeze HVAC', competitors: ['bryant.com/en/us', 'aireserv.com/billings'], competitorNames: names, answers });
    expect(JSON.stringify(answers)).toBe(before);
    expect(b.shareReady).toBe(true);
    const shares = b.rows.map(r => r.share ?? 0);
    expect(shares.reduce((a, c) => a + c, 0)).toBe(100);
    expect(b.rows.find(r => r.me)!.share).toBe(50);
    expect(b.rows.find(r => r.value === 'bryant.com/en/us')!.label).toBe('Bryant');
  });

  it('sorts the brand first, then rivals by how often they are named', () => {
    const b = buildBoard({ brandName: 'Me', competitors: ['Zed Co', 'Alpha Co'], answers: [
      { platform: 'ChatGPT', mentioned: false, text: 'Alpha Co wins' },
    ] });
    expect(sortBoard(b.rows).map(r => r.label)).toEqual(['Me', 'Alpha Co', 'Zed Co']);
  });
});

describe('not-rivals rule shares the Sources site rule', () => {
  it('merges hosts by site and keeps the cited booking host visible; moving it back works by host', () => {
    const out = splitDiscovered({ 'book.housecallpro.com': 3, 'm.yelp.com': 2, 'yelp.com': 1, 'www.frosty.com': 2, 'frosty.com': 1 }, { tracked: [] });
    expect(out.rivals).toEqual([{ host: 'frosty.com', count: 3 }]);
    expect(out.notRivals.map(n => [n.host, n.count])).toEqual([['book.housecallpro.com', 3], ['yelp.com', 3]]);
    const back = splitDiscovered({ 'book.housecallpro.com': 3 }, { tracked: [], overrides: { 'book.housecallpro.com': 'rival' } });
    expect(back.rivals.map(r => r.host)).toEqual(['housecallpro.com']);
  });
});
