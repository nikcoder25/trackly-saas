'use client';
/**
 * Settings (v3): one page, two groups in a left nav.
 *
 *   This client   (follows the top-left client switcher, the only switcher)
 *     Client details, Prompts, Alerts
 *   Your account  (account-wide, all clients)
 *     Profile and security, Plan and usage, Team access, Connected apps
 *
 * Owners and admins also get an "Owner area" link to the admin page, which
 * is not a Settings section. The nav stays in view while a section scrolls.
 */

import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useBrands } from '@/contexts/BrandContext';
import OwnSiteState from '../OwnSiteState';
import { ClientChip, useClient } from '../pa/common';
import { V3Icon } from '../icons';
import ClientDetails from './ClientDetails';
import PromptsSection from './PromptsSection';
import AlertsSection from './AlertsSection';
import ProfileSection from './ProfileSection';
import PlanSection from './PlanSection';
import AppsSection from './AppsSection';
import TeamSection from './TeamSection';
import ClientAccessSection from './ClientAccessSection';

export type SettingsSectionId = 'client' | 'prompts' | 'alerts' | 'access' | 'profile' | 'plan' | 'team' | 'apps';

export const CLIENT_SECTIONS: Array<{ id: SettingsSectionId; label: string }> = [
  { id: 'client', label: 'Client details' },
  { id: 'prompts', label: 'Prompts' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'access', label: 'Client access' },
];
export const ACCOUNT_SECTIONS: Array<{ id: SettingsSectionId; label: string }> = [
  { id: 'profile', label: 'Profile and security' },
  { id: 'plan', label: 'Plan and usage' },
  { id: 'team', label: 'Team access' },
  { id: 'apps', label: 'Connected apps' },
];

function NavLink({ id, label, current, query }: { id: SettingsSectionId; label: string; current: SettingsSectionId; query: string }) {
  const on = id === current;
  return (
    <Link href={`/dashboard/settings/${id}${query}`} className={'st-nav-link' + (on ? ' on' : '')} aria-current={on ? 'page' : undefined}
      data-testid={`st-nav-${id}`}>
      {label}
    </Link>
  );
}

export default function SettingsV3({ section }: { section: SettingsSectionId }) {
  const { user } = useAuth();
  const client = useClient();
  const sp = useSearchParams();
  const isOwner = user?.role === 'admin' || user?.plan === 'owner';
  // Keep ?brand= when moving between sections.
  const brand = sp?.get('brand');
  // An own website is picked: there is no client, so "This client" has nothing to set.
  const { selectedSite } = useBrands();
  const query = selectedSite ? `?site=${encodeURIComponent(selectedSite.id)}` : brand ? `?brand=${encodeURIComponent(brand)}` : '';
  // Client access also serves an own website (its keyword-only links).
  const noClient = !!selectedSite && section !== 'access' && CLIENT_SECTIONS.some(s => s.id === section);

  return (
    <div className="st" data-testid="settings">
      <h1 className="st-h1">Settings</h1>
      <div className="st-layout">
        <nav className="st-nav" aria-label="Settings sections" data-testid="st-nav">
          <div className="st-nav-group">
            <span className="st-nav-label">This client</span>
            {!selectedSite && client.name && <ClientChip name={client.name} />}
          </div>
          {CLIENT_SECTIONS.map(s => <NavLink key={s.id} {...s} current={section} query={query} />)}
          <span className="st-nav-label gap">Your account</span>
          {ACCOUNT_SECTIONS.map(s => <NavLink key={s.id} {...s} current={section} query={query} />)}
          {isOwner && (
            <div className="st-owner">
              <Link href="/dashboard/admin" className="st-nav-link" data-testid="st-owner-area">
                <V3Icon name="settings" size={16} />Owner area<span className="st-tag">Owner only</span>
              </Link>
            </div>
          )}
        </nav>
        <div className="st-body" data-testid={`st-section-${section}`}>
          {noClient && selectedSite && <OwnSiteState site={selectedSite} />}
          {!noClient && section === 'client' && <ClientDetails />}
          {!noClient && section === 'prompts' && <PromptsSection />}
          {!noClient && section === 'alerts' && <AlertsSection />}
          {section === 'access' && <ClientAccessSection />}
          {section === 'profile' && <ProfileSection />}
          {section === 'plan' && <PlanSection />}
          {section === 'team' && <TeamSection />}
          {section === 'apps' && <AppsSection />}
        </div>
      </div>
    </div>
  );
}
