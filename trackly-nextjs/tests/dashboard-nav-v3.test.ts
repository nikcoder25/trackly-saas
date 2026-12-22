import { describe, it, expect } from 'vitest';
import { allNavItems } from '@/lib/dashboard-nav';
import {
  V3_SECTIONS, V3_ALL_HREFS, V3_BOTTOM_TABS, V3_PAGE_BLURBS, v3TabForPath, v3SectionForPath, v3VisibleTabs, v3PageMeta,
} from '@/lib/dashboard-nav-v3';
import { PA_LEGACY_REDIRECTS } from '@/lib/prompts-answers';

describe('v3 dashboard nav', () => {
  it('covers every visible classic sidebar page exactly once (merged tabs redirect)', () => {
    const classic = allNavItems.filter(i => !i.hidden).map(i => i.href);
    // Query Tracker and Results were merged into Prompts and Answers; their
    // old URLs redirect, so they have no tab of their own.
    const merged = ['/dashboard/query-tracker', '/dashboard/results'];
    for (const m of merged) expect(PA_LEGACY_REDIRECTS[m]).toBeTruthy();
    for (const m of merged) expect(classic).toContain(m);
    expect([...V3_ALL_HREFS].sort()).toEqual(classic.filter(h => !merged.includes(h)).sort());
    expect(new Set(V3_ALL_HREFS).size).toBe(V3_ALL_HREFS.length);
    expect(V3_ALL_HREFS.length).toBe(26);
  });

  it('shows Prompts & answers as 4 tabs in order', () => {
    const s = V3_SECTIONS.find(x => x.id === 'prompts')!;
    expect(s.tabs.map(t => t.label)).toEqual(['Prompts', 'Answers', 'Proof', 'Hidden searches']);
    expect(s.tabs.map(t => t.href)).toEqual(['/dashboard/prompts', '/dashboard/mentions', '/dashboard/proof', '/dashboard/fanout']);
  });

  it('maps routes to their section and tab', () => {
    expect(v3SectionForPath('/dashboard')?.id).toBe('overview');
    expect(v3SectionForPath('/dashboard/mentions')?.id).toBe('prompts');
    expect(v3SectionForPath('/dashboard/geo-audits/abc')?.id).toBe('audits');
    expect(v3TabForPath('/dashboard/geo-audits/abc')?.tab.href).toBe('/dashboard/geo-audits');
    expect(v3TabForPath('/dashboard/geo-audit')?.tab.href).toBe('/dashboard/geo-audit');
    expect(v3TabForPath('/dashboard/prompt-details')?.tab.href).toBe('/dashboard/prompts');
    expect(v3TabForPath('/dashboard/billing/ledger')?.tab.href).toBe('/dashboard/billing');
    expect(v3TabForPath('/dashboard/admin/runs')?.section.id).toBe('settings');
    expect(v3TabForPath('/login')).toBeNull();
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
    expect(v3PageMeta('/dashboard/geo-audits/abc').eyebrow).toBe('Audits · Regional Audits');
    expect(v3PageMeta('/dashboard/admin/runs').blurb).toBeTruthy();
    expect(v3PageMeta('/dashboard/activity').eyebrow).toBe('Activity');
    for (const href of [...V3_ALL_HREFS, '/dashboard/connect', '/dashboard/fixes', '/dashboard/billing/ledger', '/dashboard/prompt-details']) {
      expect(v3PageMeta(href).blurb, href).toBeTruthy();
    }
  });
});
