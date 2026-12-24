'use client';
// Shown on the AI visibility pages while one of the owner's own websites is
// picked in the switcher. Such a website has Google rank tracking only: it is
// not a client, so there is no AI visibility data to show, and no client's
// data is shown in its place.
//
// "Track AI visibility for this site" opens the normal Add client flow with
// the domain filled in. Nothing is created and nothing is spent until the
// user finishes that flow themselves.

import * as React from 'react';
import Link from 'next/link';
import { useBrands, type OwnSite } from '@/contexts/BrandContext';
import { V3Icon } from './icons';

/** ShellV3 listens for this and opens the Add client flow with `detail.website` filled in. */
export const ADD_CLIENT_EVENT = 'livesov:add-client';

export function askAddClient(website: string) {
  window.dispatchEvent(new CustomEvent(ADD_CLIENT_EVENT, { detail: { website } }));
}

export const OWN_SITE_LINE = 'This is one of your own websites. It has Google rank tracking only.';

/** The note itself. `title` adds the page heading (full pages); Settings passes none. */
export default function OwnSiteState({ site, title, children }: { site: OwnSite; title?: string; children?: React.ReactNode }) {
  const { brands, brandLimit } = useBrands();
  const atLimit = brands.length >= brandLimit;
  return (
    <div className={title ? 'v3-page v3-ov' : undefined} data-testid="v3-own-site-state">
      {title && <h1 className="v3-large-title">{title}</h1>}
      <section className="v3-empty-state" aria-label={`${site.domain} is one of your own websites`}>
        <span className="v3-own-mark" aria-hidden="true"><V3Icon name="globe" size={20} /></span>
        <div>
          <h2 className="v3-card-title" data-testid="v3-own-site-domain">{site.domain}</h2>
          <p className="v3-own-line">{OWN_SITE_LINE}</p>
        </div>
        <div className="v3-own-acts">
          <Link href="/dashboard/rank-tracking" className="v3-btn v3-btn-primary">Open rank tracking</Link>
          {atLimit ? (
            <Link href="/dashboard/settings/plan" className="v3-btn v3-btn-secondary">Track AI visibility for this site</Link>
          ) : (
            <button type="button" className="v3-btn v3-btn-secondary" onClick={() => askAddClient(site.domain)}>Track AI visibility for this site</button>
          )}
        </div>
        <p className="v3-own-foot">
          {atLimit
            ? 'Tracking AI visibility adds this site as a client, and your plan has no client slot left. The button opens your plan.'
            : 'Tracking AI visibility adds this site as a client. You review every step first; nothing is created or scanned until you finish.'}
        </p>
      </section>
      {children}
    </div>
  );
}
