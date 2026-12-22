import { describe, expect, it } from 'vitest';
import {
  buildSourceContext, isMixupSite, mainNameWord, mergeHosts, siteOf, sourceType, tradeTerms,
} from '../src/lib/source-type';
import { answersFor, buildReport, type CiteRecord } from '../src/lib/sources-report';

// Platinum HVAC LLC as configured in production (Dec 22).
const PLATINUM = {
  id: 'b_plat', name: 'Platinum HVAC LLC', website: 'https://platinumhvacllc.com/', industry: 'HVAC',
  competitors: ['bryant.com/en/us', 'horizonservices.com', 'aireserv.com/billings', 'aireserv.com/', 'centralheatingandairmt.com'],
};
const ctx = buildSourceContext(PLATINUM);

describe('host merging', () => {
  it('merges split hosts of one site', () => {
    expect(siteOf('m.yelp.com')).toBe('yelp.com');
    expect(siteOf('request.angi.com')).toBe('angi.com');
    expect(siteOf('book.housecallpro.com')).toBe('housecallpro.com');
    expect(siteOf('pro.housecallpro.com')).toBe('housecallpro.com');
    expect(siteOf('www.bbb.org')).toBe('bbb.org');
    expect(siteOf('https://www.yelp.com/biz/x')).toBe('yelp.com');
  });
  it('keeps country code sites and multi tenant hosts apart', () => {
    expect(siteOf('shop.easypump.co.uk')).toBe('easypump.co.uk');
    expect(siteOf('joe.blogspot.com')).toBe('joe.blogspot.com');
    expect(siteOf('ann.blogspot.com')).not.toBe(siteOf('joe.blogspot.com'));
  });
  it('sums cites into one row and notes the merged hosts', () => {
    const rows = mergeHosts({ 'm.yelp.com': 16, 'yelp.com': 3, 'request.angi.com': 3, 'angi.com': 4, 'book.housecallpro.com': 15, 'pro.housecallpro.com': 3 });
    expect(rows).toEqual([
      { site: 'housecallpro.com', merged: ['book.housecallpro.com', 'pro.housecallpro.com'], cites: 18 },
      { site: 'yelp.com', merged: ['m.yelp.com'], cites: 19 },
      { site: 'angi.com', merged: ['request.angi.com'], cites: 7 },
    ].sort((a, b) => b.cites - a.cites));
  });
});

describe('type rule', () => {
  it('You is the client domain, any subdomain', () => {
    expect(sourceType('platinumhvacllc.com', ctx)).toBe('you');
    expect(sourceType('blog.platinumhvacllc.com', ctx)).toBe('you');
  });
  it('tracked rivals are Rivals, even a path entry', () => {
    expect(sourceType('aireserv.com', ctx)).toBe('rival');
    expect(sourceType('centralheatingandairmt.com', ctx)).toBe('rival');
    expect(sourceType('horizonservices.com', ctx)).toBe('rival');
  });
  it('local firms of the same trade AI names are Rivals', () => {
    for (const s of ['bighornheatingandcooling.com', 'billingshvacco.com', 'whitehvac.com', 'comfortheatingbillings.com', 'mt406hvac.com', 'platinumhvac.us']) {
      expect(sourceType(s, ctx), s).toBe('rival');
    }
  });
  it('listing and review sites are Directories', () => {
    for (const s of ['bbb.org', 'thumbtack.com', 'expertise.com', 'mapquest.com', 'm.yelp.com', 'request.angi.com', 'manta.com', 'homeadvisor.com']) {
      expect(sourceType(s, ctx), s).toBe('directory');
    }
  });
  it('news, brands, social and unrelated sites are Other', () => {
    for (const s of ['google.com', 'facebook.com', 'reddit.com', 'money.com', 'book.housecallpro.com', 'todayshomeowner.com', 'billingsmtpublicworks.gov', 'aircontrols.com']) {
      expect(sourceType(s, ctx), s).toBe('other');
    }
  });
  it('a trade word is only a rival signal for that trade', () => {
    const plumber = buildSourceContext({ name: 'Aspen Plumbing Co', website: 'aspenplumbing.com', industry: 'Plumbing', competitors: [] });
    expect(sourceType('denverplumbingpros.com', plumber)).toBe('rival');
    expect(sourceType('whitehvac.com', plumber)).toBe('other');
    expect(tradeTerms('HVAC', 'Platinum HVAC LLC')).toContain('heating');
    expect(tradeTerms('', 'Nestadu')).toEqual([]);
  });
});

describe('mix-up rule', () => {
  const word = mainNameWord(PLATINUM.name);
  it('takes the distinctive name word', () => {
    expect(word).toBe('platinum');
    expect(mainNameWord('Cool Breeze HVAC')).toBe('coolbreeze');
    expect(mainNameWord('Air Pro Solutions LLC')).toBe('');
  });
  it('flags cited sites that share the name word but are not the client', () => {
    for (const s of ['platinumhvac.us', 'platinumhvacflorida.com', 'platinumheatingcooling.com', 'platinumairtx.com']) {
      expect(isMixupSite(s, ctx, word), s).toBe(true);
    }
    expect(isMixupSite('platinumhvacllc.com', ctx, word)).toBe(false);
    expect(isMixupSite('www.platinumhvacllc.com', ctx, word)).toBe(false);
    expect(isMixupSite('bighornheatingandcooling.com', ctx, word)).toBe(false);
  });
  it('a common word in a rival name is not a mix-up for Cool Breeze', () => {
    const cb = buildSourceContext({ name: 'Cool Breeze HVAC', website: 'coolbreezehvac.com', industry: 'HVAC', competitors: [] });
    expect(isMixupSite('bighornheatingandcooling.com', cb, mainNameWord('Cool Breeze HVAC'))).toBe(false);
  });
});

describe('report', () => {
  const cite = (host: string, answerId: string, engine = 'ChatGPT', prompt = 'best hvac billings', at = '2026-12-22T10:00:00.000Z'): CiteRecord =>
    ({ host, answerId, engine, prompt, at, url: `https://${host}/x` });
  it('ranks the client site, shares, directories and mix-ups from real counts', () => {
    const cites = [
      ...Array.from({ length: 5 }, (_, i) => cite('bbb.org', `a${i}`)),
      ...Array.from({ length: 3 }, (_, i) => cite('platinumhvacllc.com', `b${i}`)),
      cite('m.yelp.com', 'c1'), cite('yelp.com', 'c2'),
      cite('platinumhvac.us', 'd1'),
    ];
    const r = buildReport(PLATINUM, cites, 30, new Map([['bbb.org', { state: 'matches' as const, text: 'Listing matches' }]]), new Set(['yelp.com']), true, Date.parse('2026-12-22T12:00:00Z'));
    expect(r.totalCites).toBe(11);
    expect(r.totalSources).toBe(4);
    expect(r.own).toEqual({ cites: 3, share: 27.3, rank: 2 });
    expect(r.sources.find(s => s.site === 'yelp.com')).toMatchObject({ merged: ['m.yelp.com'], cites: 2, type: 'directory' });
    expect(r.directories.map(d => [d.site, d.listing.state, d.inFixes])).toEqual([['bbb.org', 'matches', false], ['yelp.com', 'not_checked', true]]);
    expect(r.mixups).toEqual([{ site: 'platinumhvac.us', cites: 1 }]);
  });
  it('has no win when the client site is not cited', () => {
    const r = buildReport(PLATINUM, [cite('bbb.org', 'a')], 30, new Map(), new Set(), true);
    expect(r.own).toBeNull();
    expect(r.mixups).toEqual([]);
  });
  it('lists each answer once with every site it cited', () => {
    const a = answersFor([cite('bbb.org', 'x', 'Gemini', 'q1', '2026-12-20T00:00:00Z'), cite('m.yelp.com', 'x', 'Gemini', 'q1', '2026-12-20T00:00:00Z'), cite('bbb.org', 'y', 'Claude', 'q2', '2026-12-22T00:00:00Z')]);
    expect(a).toEqual([
      { id: 'y', engine: 'Claude', prompt: 'q2', at: '2026-12-22T00:00:00Z', sites: ['bbb.org'] },
      { id: 'x', engine: 'Gemini', prompt: 'q1', at: '2026-12-20T00:00:00Z', sites: ['bbb.org', 'yelp.com'] },
    ]);
  });
});
