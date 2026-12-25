import { describe, it, expect } from 'vitest';
import { allNavItems } from '@/lib/dashboard-nav';
import {
  V3_SECTIONS, V3_ALL_HREFS, V3_BOTTOM_TABS, V3_PAGE_BLURBS, V3_REDIRECTS, v3TabForPath, v3SectionForPath, v3VisibleTabs, v3PageMeta,
  v3RedirectFor, CLASSIC_SETTINGS_FALLBACK,
} from '@/lib/dashboard-nav-v3';
import { PA_LEGACY_REDIRECTS } from '@/lib/prompts-answers';

describe('v3 dashboard nav', () => {
  it('covers every visible classic sidebar page exactly once', () => {
    // A classic page is either a v3 tab or redirects to one: Competitors
    // folds (V3_REDIRECTS) and Prompts & answers merges (PA_LEGACY_REDIRECTS).
    const classic = allNavItems.filter(i => !i.hidden).map(i => i.href);
    for (const href of classic) {
      const target = V3_REDIRECTS[href] ?? PA_LEGACY_REDIRECTS[href] ?? href;
      expect(V3_ALL_HREFS, href).toContain(target);
    }
    for (const m of ['/dashboard/query-tracker', '/dashboard/results']) {
      expect(classic).toContain(m);
      expect(V3_ALL_HREFS).not.toContain(m);
    }
    const v3Only = V3_ALL_HREFS.filter(h => !classic.includes(h)).sort();
    // Settings sections and the Audits tabs are v3 only: their classic
    // pages redirect here in v3.
    expect(v3Only).toEqual([
      '/dashboard/audits', '/dashboard/audits/city', '/dashboard/audits/listings', '/dashboard/audits/page',
      '/dashboard/competitors/engines', '/dashboard/competitors/trend',
      '/dashboard/settings/access', '/dashboard/settings/alerts', '/dashboard/settings/apps', '/dashboard/settings/client',
      '/dashboard/settings/plan', '/dashboard/settings/profile', '/dashboard/settings/prompts', '/dashboard/settings/team',
    ]);
    expect(new Set(V3_ALL_HREFS).size).toBe(V3_ALL_HREFS.length);
    expect(V3_ALL_HREFS.length).toBe(29);
  });

  it('shows Prompts & answers as 4 tabs in order', () => {
    const s = V3_SECTIONS.find(x => x.id === 'prompts')!;
    expect(s.tabs.map(t => t.label)).toEqual(['Prompts', 'Answers', 'Proof', 'Hidden searches']);
    expect(s.tabs.map(t => t.href)).toEqual(['/dashboard/prompts', '/dashboard/mentions', '/dashboard/proof', '/dashboard/fanout']);
  });

  it('folds Competitors into three tabs and redirects the old URLs with their query', () => {
    const comp = V3_SECTIONS.find(s => s.id === 'competitors')!;
    expect(comp.tabs.map(t => t.label)).toEqual(['Rivals', 'Trend', 'Engine health']);
    expect(v3RedirectFor('/dashboard/trends', '?brand=b1')).toBe('/dashboard/competitors/trend?brand=b1');
    expect(v3RedirectFor('/dashboard/volatility', 'brand=b2&x=1')).toBe('/dashboard/competitors/trend?brand=b2&x=1');
    expect(v3RedirectFor('/dashboard/platforms/', '')).toBe('/dashboard/competitors/engines');
    expect(v3RedirectFor('/dashboard/competitors', '?brand=b1')).toBeNull();
    expect(v3TabForPath('/dashboard/competitors/trend')?.tab.label).toBe('Trend');
    expect(v3TabForPath('/dashboard/competitors/engines')?.tab.label).toBe('Engine health');
    expect(v3TabForPath('/dashboard/competitors')?.tab.label).toBe('Rivals');
  });

  it('folds the three audit pages into one Audits area and redirects the old URLs with their query', () => {
    const audits = V3_SECTIONS.find(s => s.id === 'audits')!;
    expect(audits.label).toBe('Audits');
    expect(audits.tabs.map(t => t.label)).toEqual(['Site audit', 'Page check', 'By city', 'Listings']);
    expect(audits.tabs.map(t => t.href)).toEqual(['/dashboard/audits', '/dashboard/audits/page', '/dashboard/audits/city', '/dashboard/audits/listings']);
    expect(v3RedirectFor('/dashboard/geo-audit', '?brand=b1')).toBe('/dashboard/audits/page?brand=b1');
    expect(v3RedirectFor('/dashboard/geo-audits', 'brand=b2')).toBe('/dashboard/audits/city?brand=b2');
    expect(v3RedirectFor('/dashboard/nap-audits/', '')).toBe('/dashboard/audits/listings');
    // Detail pages keep their own URL.
    expect(v3RedirectFor('/dashboard/geo-audits/abc', '')).toBeNull();
    expect(v3RedirectFor('/dashboard/nap-audits/abc', '')).toBeNull();
  });

  it('maps routes to their section and tab', () => {
    expect(v3SectionForPath('/dashboard')?.id).toBe('overview');
    expect(v3SectionForPath('/dashboard/mentions')?.id).toBe('prompts');
    expect(v3SectionForPath('/dashboard/geo-audits/abc')?.id).toBe('audits');
    expect(v3TabForPath('/dashboard/geo-audits/abc')?.tab.href).toBe('/dashboard/audits/city');
    expect(v3TabForPath('/dashboard/nap-audits/abc')?.tab.href).toBe('/dashboard/audits/listings');
    expect(v3TabForPath('/dashboard/audits/page/abc')?.tab.label).toBe('Page check');
    expect(v3TabForPath('/dashboard/audits/page')?.tab.label).toBe('Page check');
    expect(v3TabForPath('/dashboard/audits')?.tab.label).toBe('Site audit');
    expect(v3TabForPath('/dashboard/audits/site/a1')?.tab.label).toBe('Site audit');
    expect(v3TabForPath('/dashboard/audits/site/a1/7')?.tab.label).toBe('Site audit');
    expect(v3TabForPath('/dashboard/audits/city')?.tab.label).toBe('By city');
    expect(v3TabForPath('/dashboard/prompt-details')?.tab.href).toBe('/dashboard/prompts');
    expect(v3TabForPath('/dashboard/billing/ledger')?.tab.href).toBe('/dashboard/settings/plan');
    expect(v3TabForPath('/dashboard/admin/runs')?.section.id).toBe('settings');
    expect(v3TabForPath('/login')).toBeNull();
  });

  it('splits Settings into This client and Your account, plus the owner link', () => {
    const settings = V3_SECTIONS.find(s => s.id === 'settings')!;
    expect(settings.tabs.map(t => t.href)).toEqual([
      '/dashboard/settings/client', '/dashboard/settings/prompts', '/dashboard/settings/alerts', '/dashboard/settings/access',
      '/dashboard/settings/profile', '/dashboard/settings/plan', '/dashboard/settings/team', '/dashboard/settings/apps', '/dashboard/admin',
    ]);
    expect(settings.tabs.find(t => t.href === '/dashboard/admin')).toMatchObject({ label: 'Owner area', adminOnly: true });
  });

  it('redirects the old Settings URLs in v3 and keeps the query', () => {
    expect(v3RedirectFor('/dashboard/setup', '?brand=b1')).toBe('/dashboard/settings/client?brand=b1');
    expect(v3RedirectFor('/dashboard/account', '')).toBe('/dashboard/settings/profile');
    expect(v3RedirectFor('/dashboard/billing', '?plan=pro&billing=annual')).toBe('/dashboard/settings/plan?plan=pro&billing=annual');
    expect(v3RedirectFor('/dashboard/alerts', 'brand=b2')).toBe('/dashboard/settings/alerts?brand=b2');
    expect(v3RedirectFor('/dashboard/settings', '?brand=b3')).toBe('/dashboard/settings/client?brand=b3');
    // The ledger and the admin page keep their own URLs.
    expect(v3RedirectFor('/dashboard/billing/ledger', '')).toBeNull();
    expect(v3RedirectFor('/dashboard/admin', '')).toBeNull();
  });

  it('opens the classic page for a Settings section in classic', () => {
    expect(CLASSIC_SETTINGS_FALLBACK).toEqual({
      client: '/dashboard/setup', prompts: '/dashboard/setup', alerts: '/dashboard/alerts',
      profile: '/dashboard/account', plan: '/dashboard/billing', team: '/dashboard/account', apps: '/dashboard/account',
      access: '/dashboard/rank-tracking/clients',
    });
  });

  it('Client access lives in Settings; the old Rank tracking address lands there', () => {
    const rank = V3_SECTIONS.find(s => s.id === 'rankings')!;
    expect(rank.tabs.some(t => t.href === '/dashboard/rank-tracking/clients')).toBe(false);
    expect(v3RedirectFor('/dashboard/rank-tracking/clients', '?brand=b1')).toBe('/dashboard/settings/access?brand=b1');
    expect(v3TabForPath('/dashboard/rank-tracking/clients')?.tab.href).toBe('/dashboard/settings/access');
  });

  it('hides the admin tab from non-admins', () => {
    const settings = V3_SECTIONS.find(s => s.id === 'settings')!;
    expect(v3VisibleTabs(settings, false).some(t => t.adminOnly)).toBe(false);
    expect(v3VisibleTabs(settings, true).some(t => t.adminOnly)).toBe(true);
  });

  it('has a blurb for every page and valid bottom tabs', () => {
    for (const href of V3_ALL_HREFS) expect(V3_PAGE_BLURBS[href], href).toBeTruthy();
    for (const id of V3_BOTTOM_TABS) expect(V3_SECTIONS.some(s => s.id === id)).toBe(true);
  });

  it('gives every page header an eyebrow and a sentence', () => {
    expect(v3PageMeta('/dashboard/mentions')).toEqual({ eyebrow: 'Prompts & answers · Answers', blurb: V3_PAGE_BLURBS['/dashboard/mentions'] });
    expect(v3PageMeta('/dashboard/citations').eyebrow).toBe('Sources AI cites');
    expect(v3PageMeta('/dashboard/geo-audits/abc').eyebrow).toBe('Audits · By city');
    expect(v3PageMeta('/dashboard/nap-audits/abc').eyebrow).toBe('Audits · Listings');
    expect(v3PageMeta('/dashboard/audits/page/abc').eyebrow).toBe('Audits · Page check');
    expect(v3PageMeta('/dashboard/admin/runs').blurb).toBeTruthy();
    expect(v3PageMeta('/dashboard/activity').eyebrow).toBe('Activity');
    for (const href of [...V3_ALL_HREFS, '/dashboard/connect', '/dashboard/fixes', '/dashboard/billing/ledger', '/dashboard/prompt-details']) {
      expect(v3PageMeta(href).blurb, href).toBeTruthy();
    }
  });
});

describe('own website picked: which pages need a client', () => {
  it('AI visibility pages need a client; rank tracking, settings and account pages do not', async () => {
    const { v3NeedsClient, v3SectionTitle } = await import('@/lib/dashboard-nav-v3');
    for (const p of ['/dashboard', '/dashboard/prompts', '/dashboard/mentions', '/dashboard/competitors/trend', '/dashboard/citations',
      '/dashboard/recommendations', '/dashboard/accuracy', '/dashboard/reports', '/dashboard/audits/page', '/dashboard/audits/page/abc', '/dashboard/audits/city', '/dashboard/audits/listings', '/dashboard/geo-audits/abc']) {
      expect(v3NeedsClient(p), p).toBe(true);
    }
    for (const p of ['/dashboard/rank-tracking', '/dashboard/rank-tracking/overview', '/dashboard/rank-tracking/clients', '/dashboard/settings/plan',
      '/dashboard/settings/client', '/dashboard/admin', '/dashboard/admin/runs', '/dashboard/billing/ledger', '/dashboard/activity',
      // The Site audit tab also audits one of the owner's own websites.
      '/dashboard/audits', '/dashboard/audits/', '/dashboard/audits/site/a1', '/dashboard/audits/site/a1/7']) {
      expect(v3NeedsClient(p), p).toBe(false);
    }
    expect(v3SectionTitle('/dashboard')).toBe('Overview');
    expect(v3SectionTitle('/dashboard/mentions')).toBe('Prompts & answers');
    expect(v3SectionTitle('/dashboard/audits/city')).toBe('Audits');
  });
});
