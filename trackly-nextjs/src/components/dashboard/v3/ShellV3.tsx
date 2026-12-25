'use client';
// v3 dashboard chrome: grouped sidebar, 68px topbar, phone drawer and bottom
// tab bar. Wired to the same auth / brand / run contexts as the classic
// LvxShell; the routed pages render unchanged inside it.

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth, useClientAccess } from '@/contexts/AuthContext';
import { clientPageAllowed } from '@/lib/client-access/guard';
import { useBrands } from '@/contexts/BrandContext';
import { useRun, markPendingFirstRun } from '@/contexts/RunContext';
import AddBrandModal from '@/components/dashboard/AddBrandModal';
import CommandPalette from '@/components/dashboard/CommandPalette';
import {
  V3_SECTIONS, V3_BOTTOM_TABS, v3TabForPath, v3VisibleTabs, v3PageMeta, v3NeedsClient, v3SectionTitle, type V3Section, type V3SectionId,
} from '@/lib/dashboard-nav-v3';
import OwnSiteState, { ADD_CLIENT_EVENT } from './OwnSiteState';
import UnlinkedChecks from './audits/UnlinkedChecks';
import { keywordCountLabel } from './client-switcher-model';
import { V3Icon, type V3IconName } from './icons';
import { v3FontVars } from './fonts';
import AccountMenu from './AccountMenu';
import ClientSwitcher from './ClientSwitcher';
import { OpenRecsProvider, useOpenRecommendations, lastScanMs, agoLabel, nextScanMs, untilLabel } from './hooks';
import './v3.css';
// Page styles load with the shell: a CSS file imported by a page makes React
// hold that page's first paint until the sheet is in (about 300 ms here).
import './sources-v3.css';
import './reports-v3.css';
import './settings/settings.css';

const SECTION_ICON: Record<V3SectionId, V3IconName> = {
  overview: 'overview', rankings: 'rankings', prompts: 'prompts', competitors: 'competitors', sources: 'sources',
  fixes: 'fixes', reports: 'reports', audits: 'audits', settings: 'settings',
};

function useIsAdmin() {
  const { user } = useAuth();
  return user?.role === 'admin' || user?.plan === 'owner';
}

/**
 * The tabs of a section this login may open. A client login (read-only, one
 * client) gets the pages it can read: no Settings, no rank alerts or reports.
 */
function useTabs() {
  const isAdmin = useIsAdmin();
  const client = useClientAccess();
  return React.useCallback((s: V3Section) => {
    const tabs = v3VisibleTabs(s, isAdmin && !client);
    return client ? tabs.filter(t => clientPageAllowed(t.href)) : tabs;
  }, [isAdmin, client]);
}

/** Client login: the agency's logo, name and color in place of the Livesov mark. */
function AgencyMark({ onNavigate }: { onNavigate?: () => void }) {
  const client = useClientAccess();
  if (!client) return null;
  const name = client.agency.name || 'Your results';
  return (
    <Link href="/dashboard" className="v3-logo v3-agency" onClick={onNavigate} aria-label={`${name} home`} data-testid="v3-agency">
      {client.agency.logoSrc
        // eslint-disable-next-line @next/next/no-img-element -- the agency's own uploaded logo
        ? <img src={client.agency.logoSrc} alt="" className="v3-agency-logo" />
        : <span className="v3-logo-mark" aria-hidden="true" style={{ background: client.agency.color }}>{name.charAt(0).toUpperCase()}</span>}
      <span className="v3-agency-name">{name}</span>
    </Link>
  );
}

/** Client login: the one client it sees, as plain text. There is no switcher. */
function FixedClient({ compact = false }: { compact?: boolean }) {
  const client = useClientAccess();
  if (!client) return null;
  return (
    <div className={'v3-client-fixed' + (compact ? ' compact' : '')} data-testid="v3-client-fixed">
      {!compact && <span className="v3-client-fixed-k">Results for</span>}
      <b>{client.clientName}</b>
    </div>
  );
}

/** Re-render once a minute so "X ago" labels stay current. */
function useMinuteTick() {
  const [, set] = React.useState(0);
  React.useEffect(() => {
    const id = setInterval(() => set(n => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);
}

/* ─────────────────────────── sidebar ─────────────────────────── */

function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const tabsOf = useTabs();
  const { count, available } = useOpenRecommendations();
  const current = v3TabForPath(pathname)?.section.id;

  // Sub-pages live in the tab strip above the content, so the sidebar
  // stays one line per section.
  const row = (s: V3Section) => {
    const tabs = tabsOf(s);
    if (tabs.length === 0) return null;
    const on = current === s.id;
    return (
      <div key={s.id} className="v3-nav-group">
        <Link href={tabs[0].href} onClick={onNavigate} className={'v3-nav-item' + (on ? ' on' : '')}
          aria-current={on ? 'page' : undefined}>
          <V3Icon name={SECTION_ICON[s.id]} size={18} />
          <span className="v3-menu-grow">{s.label}</span>
          {s.id === 'fixes' && available && count > 0 && <span className="v3-nav-badge">{count}<span className="v3-sr"> open fixes</span></span>}
        </Link>
      </div>
    );
  };

  return (
    <nav className="v3-nav" aria-label="Dashboard">
      <div className="v3-nav-main">{V3_SECTIONS.filter(s => !s.bottom).map(row)}</div>
      <div className="v3-nav-bottom">{V3_SECTIONS.filter(s => s.bottom).map(row)}</div>
    </nav>
  );
}

function ScanCard({ onNavigate }: { onNavigate?: () => void }) {
  const { selectedBrand, selectedBrandLocked, plan, loading, selectedSite } = useBrands();
  const { live, startRun, pct } = useRun();
  useMinuteTick();
  // An own website has no AI scans: say what it does have, with no scan button.
  if (selectedSite) {
    return (
      <div className="v3-scan-card" data-testid="v3-scan-card-own">
        <div className="v3-scan-top">
          <span className="v3-scan-ico"><V3Icon name="globe" size={17} /></span>
          <span className="v3-scan-txt">
            <span className="v3-scan-k">Your own website</span>
            <span className="v3-scan-when">Google rank tracking · {keywordCountLabel(selectedSite.keywords)}</span>
          </span>
        </div>
      </div>
    );
  }
  // A client shared as view only: the owner's account scans it.
  if (selectedBrand?.teamRole === 'viewer') {
    return (
      <div className="v3-scan-card" data-testid="v3-scan-card-shared">
        <div className="v3-scan-top">
          <span className="v3-scan-ico"><V3Icon name="clock" size={17} /></span>
          <span className="v3-scan-txt">
            <span className="v3-scan-k">Shared with you</span>
            <span className="v3-scan-when">View only</span>
          </span>
        </div>
      </div>
    );
  }
  const disabled = live.running || selectedBrandLocked || !selectedBrand || loading;
  const next = nextScanMs(selectedBrand as Record<string, unknown> | null, plan);
  return (
    <div className="v3-scan-card">
      <div className="v3-scan-top">
        <span className="v3-scan-ico"><V3Icon name={live.running ? 'sparkle' : 'clock'} size={17} /></span>
        <span className="v3-scan-txt">
          <span className="v3-scan-k">{live.running ? 'Scanning all engines' : 'Next automatic scan'}</span>
          <span className="v3-scan-when">{live.running ? `${pct}% done` : selectedBrand ? untilLabel(next) : loading ? '\u00a0' : 'Add a brand to start'}</span>
        </span>
      </div>
      {live.running ? (
        <div className="v3-scan-prog" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Scan progress">
          <i style={{ width: `${Math.max(4, pct)}%` }} />
        </div>
      ) : (
        <button type="button" className="v3-btn v3-btn-dark v3-btn-block" onClick={() => { onNavigate?.(); startRun(false); }} disabled={disabled}
          title={selectedBrandLocked ? 'This brand is locked - upgrade to run' : undefined}>
          {selectedBrandLocked ? 'Brand locked' : <><V3Icon name="play" size={14} /> Scan now</>}
        </button>
      )}
    </div>
  );
}

function Sidebar({ onNavigate, onAddBrand, clientsOpen = false, onClientsOpenChange }: {
  onNavigate?: () => void; onAddBrand: () => void; clientsOpen?: boolean; onClientsOpenChange?: (open: boolean) => void;
}) {
  const client = useClientAccess();
  // A client login: agency branding, its one client, the pages it can read. No switcher, no Scan now.
  if (client) {
    return (
      <aside className="v3-sidebar" data-client-login="">
        <AgencyMark onNavigate={onNavigate} />
        <FixedClient />
        <SidebarNav onNavigate={onNavigate} />
      </aside>
    );
  }
  return (
    <aside className="v3-sidebar">
      <Link href="/dashboard" className="v3-logo" onClick={onNavigate} aria-label="Livesov home">
        <span className="v3-logo-mark" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M2 9h2l2-5 3 9 2-6 1 2h2" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </span>
        <span>livesov</span>
      </Link>
      <ClientSwitcher onAddClient={onAddBrand} onPicked={onNavigate} autoOpen={clientsOpen} onOpenChange={onClientsOpenChange} />
      <SidebarNav onNavigate={onNavigate} />
      <ScanCard onNavigate={onNavigate} />
    </aside>
  );
}

/* ─────────────────────────── topbar ─────────────────────────── */

function Topbar({ onMenu, menuOpen, onSearch, onAddBrand, onClients, clientsOpen, menuBtnRef }: {
  onMenu: () => void; menuOpen: boolean; onSearch: () => void; onAddBrand: () => void; onClients: () => void; clientsOpen: boolean;
  menuBtnRef?: React.Ref<HTMLButtonElement>;
}) {
  const { selectedBrand, loading: brandsLoading, selectedSite } = useBrands();
  const { live } = useRun();
  useMinuteTick();
  const last = lastScanMs(selectedBrand as Record<string, unknown> | null);
  const client = useClientAccess();
  const [scrolled, setScrolled] = React.useState(false);
  React.useEffect(() => {
    const main = document.querySelector<HTMLElement>('.v3-main');
    if (!main) return;
    const onScroll = () => setScrolled(main.scrollTop > 4);
    onScroll();
    main.addEventListener('scroll', onScroll, { passive: true });
    return () => main.removeEventListener('scroll', onScroll);
  }, []);
  return (
    <header className={'v3-topbar' + (scrolled ? ' scrolled' : '')}>
      <button type="button" ref={menuBtnRef} className="v3-icon-btn v3-only-drawer" onClick={onMenu} aria-label={menuOpen ? 'Close menu' : 'Open menu'}
        aria-expanded={menuOpen} aria-controls="v3-drawer">
        <V3Icon name="menu" size={20} />
      </button>
      <div className="v3-only-phone v3-top-brand">{client ? <FixedClient compact /> : <ClientSwitcher onAddClient={onAddBrand} compact onOpenSheet={onClients} sheetOpen={clientsOpen} />}</div>
      {client ? <span className="v3-top-grow" /> : (
      <button type="button" className="v3-search v3-hide-phone" onClick={onSearch} aria-label="Search prompts, mentions and sources"
        aria-keyshortcuts="Meta+K Control+K">
        <V3Icon name="search" size={18} />
        <span className="v3-search-ph">Search prompts, mentions, sources</span>
        <kbd>⌘K</kbd>
      </button>
      )}
      <div className="v3-top-right">
        {!selectedSite && (
          <span className="v3-last-scan v3-hide-phone" title={last ? new Date(last).toLocaleString() : undefined}>
            <span className={'v3-dot' + (live.running ? ' live' : last ? '' : ' off')} />
            {live.running ? 'Scanning now' : last ? `Last scan ${agoLabel(last)}` : brandsLoading ? '\u00a0' : 'No scans yet'}
          </span>
        )}
        {!client && <>
        <button type="button" className="v3-icon-btn v3-only-phone" onClick={onSearch} aria-label="Search">
          <V3Icon name="search" size={20} />
        </button>
        <Link href="/dashboard/settings/alerts" className="v3-icon-btn v3-hide-phone" aria-label="Alerts" title="Alerts">
          <V3Icon name="bell" size={20} />
        </Link>
        </>}
        <AccountMenu variant="v3" />
      </div>
    </header>
  );
}

/* ─────────────────────────── tabs + bottom bar ─────────────────────────── */

function SectionTabs() {
  const pathname = usePathname();
  const tabsOf = useTabs();
  const match = v3TabForPath(pathname);
  const wrapRef = React.useRef<HTMLDivElement>(null);
  // On narrow screens the strip scrolls; bring the current tab into view.
  React.useEffect(() => {
    const wrap = wrapRef.current;
    const on = wrap?.querySelector<HTMLElement>('.v3-tab.on');
    if (!wrap || !on) return;
    const left = on.offsetLeft - (wrap.clientWidth - on.offsetWidth) / 2;
    wrap.scrollLeft = Math.max(0, left);
  }, [pathname]);
  // Settings has its own left nav (SettingsV3), so no tab strip there.
  if (!match || match.section.id === 'settings') return null;
  const tabs = tabsOf(match.section);
  if (tabs.length < 2) return null;
  return (
    // Rank tracking, Prompts & answers, Competitors, Fixes to make and Audits
    // keep their tabs in view while long lists scroll (one shared
    // .v3-tabs-sticky rule).
    <div className={'v3-tabs-wrap' + (['rankings', 'prompts', 'competitors', 'fixes', 'audits'].includes(match.section.id) ? ' v3-tabs-sticky' : '')} ref={wrapRef}>
      <nav className="v3-tabs" aria-label={match.section.label}>
        {tabs.map(t => (
          <Link key={t.href} href={t.href} className={'v3-tab' + (t.href === match.tab.href ? ' on' : '')}
            aria-current={t.href === match.tab.href ? 'page' : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

function BottomBar() {
  const pathname = usePathname();
  const current = v3TabForPath(pathname)?.section.id;
  const { count, available } = useOpenRecommendations();
  return (
    <nav className="v3-bottombar" aria-label="Quick navigation">
      {V3_BOTTOM_TABS.map(id => {
        const s = V3_SECTIONS.find(x => x.id === id)!;
        const on = current === id;
        return (
          <Link key={id} href={s.tabs[0].href} className={'v3-bb-item' + (on ? ' on' : '')} aria-current={on ? 'page' : undefined}>
            <span className="v3-bb-icon">
              <V3Icon name={SECTION_ICON[id]} size={20} />
              {id === 'fixes' && available && count > 0 && <span className="v3-bb-badge">{count}<span className="v3-sr"> open fixes</span></span>}
            </span>
            <span>{s.short || s.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/* Pages that draw their own `.view-title` header instead of PageHead. The
   shell adds the v3 eyebrow above them so every page reads the same way. */
const LEGACY_HEADER = [/^\/dashboard\/prompt-details$/, /^\/dashboard\/activity$/, /^\/dashboard\/admin\/runs$/,
  /^\/dashboard\/billing\/ledger$/, /^\/dashboard\/geo-audits\/[^/]+$/, /^\/dashboard\/nap-audits\/[^/]+$/];

function LegacyEyebrow() {
  const pathname = usePathname() || '';
  if (!LEGACY_HEADER.some(r => r.test(pathname))) return null;
  return <div className="v3-page-eyebrow">{v3PageMeta(pathname).eyebrow}</div>;
}

/* ─────────────────────────── phone tables ─────────────────────────── */

/** Columns whose cell should span the whole card row on phones. */
const WIDE_COL = /query|prompt|question|domain|source|page|title|claim|answer|name|url|event|description/i;

/**
 * Data tables turn into stacked cards on phones (see `table[data-v3cards]` in
 * v3.css). CSS cannot read a column's header from a cell, so this copies
 * each header's text onto its cells as `data-label`. Runs on route changes
 * and whenever a page re-renders its rows. Data attributes, not classes:
 * React rewrites className on re-render but leaves unknown attributes alone.
 */
function usePhoneTables() {
  const pathname = usePathname();
  React.useEffect(() => {
    const root = document.querySelector<HTMLElement>('.v3-content');
    if (!root) return;
    let raf = 0;
    const label = () => {
      raf = 0;
      root.querySelectorAll<HTMLTableElement>('table:not(.v3-table)').forEach(table => {
        const heads = Array.from(table.querySelectorAll<HTMLTableCellElement>('thead tr:last-child th'))
          .map(th => {
            const t = (th.textContent || th.getAttribute('aria-label') || '').replace(/[ⓘ\u24D8]/g, '').trim();
            // Headers written in caps read as shouting once they sit above a value.
            return t && t === t.toUpperCase() && /[A-Z]{3}/.test(t) ? t.charAt(0) + t.slice(1).toLowerCase() : t;
          });
        if (heads.length < 3) return;
        table.dataset.v3cards = '';
        table.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach(tr => {
          const cells = Array.from(tr.children) as HTMLTableCellElement[];
          if (cells.length !== heads.length) { tr.dataset.v3full = ''; return; }
          cells.forEach((td, i) => {
            if (td.dataset.label !== heads[i]) td.dataset.label = heads[i];
            const wide = i > 0 && WIDE_COL.test(heads[i]);
            if (wide) td.dataset.v3wide = ''; else delete td.dataset.v3wide;
          });
        });
      });
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(label); };
    schedule();
    const mo = new MutationObserver(schedule);
    mo.observe(root, { childList: true, subtree: true });
    return () => { mo.disconnect(); if (raf) cancelAnimationFrame(raf); };
  }, [pathname]);
}

/* ─────────────────────────── shell ─────────────────────────── */

export default function ShellV3({ banners, children }: { banners?: React.ReactNode; children: React.ReactNode }) {
  const [drawer, setDrawer] = React.useState(false);
  // Phone: the top-bar client name opens the drawer with the client list up.
  const [clientSheet, setClientSheet] = React.useState(false);
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [showAddBrand, setShowAddBrand] = React.useState(false);
  // The website the Add client flow starts with ("Track AI visibility for this site").
  const [addWebsite, setAddWebsite] = React.useState('');
  const { setSelectedBrand, refreshBrands, selectedBrand, selectedSite, siteHint } = useBrands();
  const clientLogin = !!useClientAccess();
  const pathname = usePathname();
  const close = React.useCallback(() => setDrawer(false), []);
  const menuBtnRef = React.useRef<HTMLButtonElement>(null);
  const drawerCloseRef = React.useRef<HTMLButtonElement>(null);
  const wasOpen = React.useRef(false);
  // Whether the last interaction was a tap/click rather than a key press.
  const pointerInput = React.useRef(false);
  React.useEffect(() => {
    const onPointer = () => { pointerInput.current = true; };
    const onKey = () => { pointerInput.current = false; };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);

  React.useEffect(() => { setDrawer(false); }, [pathname]);

  // Move focus into the drawer when it opens and back to the menu button
  // when it closes, so keyboard and screen-reader users are not left behind
  // the backdrop.
  React.useEffect(() => {
    if (drawer) {
      // The client list takes focus itself (its search box) when it opens first.
      if (!clientSheet) drawerCloseRef.current?.focus();
      wasOpen.current = true;
    } else if (wasOpen.current) {
      wasOpen.current = false;
      setClientSheet(false);
      // After a tap, Safari paints the focus ring on the programmatically
      // focused menu button; keep focus there but skip the ring.
      menuBtnRef.current?.focus({ preventScroll: true, focusVisible: !pointerInput.current } as FocusOptions);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the drawer opens or closes, not when the list inside it does
  }, [drawer]);

  // Toasts and some modals render outside this root; give <body> the font
  // variables too so they pick up the v3 type.
  React.useEffect(() => {
    const cls = v3FontVars.split(' ').filter(Boolean);
    document.body.classList.add(...cls);
    return () => document.body.classList.remove(...cls);
  }, []);

  React.useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawer(false); };
    window.addEventListener('keydown', onKey);
    const main = document.querySelector<HTMLElement>('.v3-main');
    const prev = [document.body.style.overflow, main?.style.overflow ?? ''];
    document.body.style.overflow = 'hidden';
    if (main) main.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev[0];
      if (main) {
        main.style.overflow = prev[1];
        if (!main.getAttribute('style')) main.removeAttribute('style');
      }
    };
  }, [drawer]);

  usePhoneTables();

  const openAddBrand = React.useCallback(() => { setDrawer(false); setAddWebsite(''); setShowAddBrand(true); }, []);
  React.useEffect(() => {
    const onAsk = (e: Event) => {
      const website = (e as CustomEvent<{ website?: string }>).detail?.website;
      setDrawer(false);
      setAddWebsite(typeof website === 'string' ? website : '');
      setShowAddBrand(true);
    };
    window.addEventListener(ADD_CLIENT_EVENT, onAsk);
    return () => window.removeEventListener(ADD_CLIENT_EVENT, onAsk);
  }, []);
  // An own website is picked: AI visibility pages show a calm note, never a client's data.
  const ownNote = selectedSite && v3NeedsClient(pathname) ? selectedSite : null;
  // The same website is still being restored on load: hold the page, so the last client's data never flashes.
  const ownPending = !selectedSite && !!siteHint && v3NeedsClient(pathname);
  const openClientSheet = React.useCallback(() => { setClientSheet(true); setDrawer(true); }, []);

  return (
    <OpenRecsProvider brandId={selectedBrand?.id}>
    <div className={`v3 ${v3FontVars}`} data-ui="v3" data-client-login={clientLogin ? '' : undefined}>
      <div className="v3-shell">
        <div className="v3-side-col"><Sidebar onAddBrand={openAddBrand} /></div>
        <div className="v3-main-col">
          <Topbar onMenu={() => setDrawer(o => !o)} menuOpen={drawer} onSearch={() => setSearchOpen(true)} onAddBrand={openAddBrand}
            onClients={openClientSheet} clientsOpen={drawer && clientSheet} menuBtnRef={menuBtnRef} />
          <main className="v3-main">
            <div className="v3-content">
              <SectionTabs />
              {banners && <div className="v3-banners">{banners}</div>}
              {!ownNote && !ownPending && <LegacyEyebrow />}
              {ownNote ? <OwnSiteState site={ownNote} title={v3SectionTitle(pathname)}>{(pathname || '').startsWith('/dashboard/audits') ? <UnlinkedChecks /> : null}</OwnSiteState>
                : ownPending ? <div className="v3-skel" style={{ height: 220 }} aria-busy="true"><span className="v3-sr">Loading</span></div>
                  : children}
            </div>
          </main>
        </div>
      </div>
      <BottomBar />
      <div className={'v3-backdrop' + (drawer ? ' open' : '')} onClick={close} aria-hidden="true" />
      <div id="v3-drawer" className={'v3-drawer' + (drawer ? ' open' : '')} role="dialog" aria-modal={drawer}
        aria-label="Navigation" aria-hidden={!drawer} inert={!drawer}>
        <button type="button" ref={drawerCloseRef} className="v3-icon-btn v3-drawer-close" onClick={close} aria-label="Close menu">
          <V3Icon name="close" size={20} />
        </button>
        {/* Mount the second sidebar only while the drawer is open: on desktop
            it is display:none but would otherwise re-render on every context
            change and run its own minute timers. */}
        {drawer && <Sidebar onNavigate={close} onAddBrand={openAddBrand} clientsOpen={clientSheet} onClientsOpenChange={setClientSheet} />}
      </div>
      {!clientLogin && <CommandPalette open={searchOpen} onOpenChange={setSearchOpen} />}
      {showAddBrand && !clientLogin && (
        <AddBrandModal
          initialWebsite={addWebsite || undefined}
          onClose={() => setShowAddBrand(false)}
          onCreated={(brand) => {
            setShowAddBrand(false);
            setSelectedBrand(brand);
            markPendingFirstRun(brand.id);
            refreshBrands();
          }}
        />
      )}
    </div>
    </OpenRecsProvider>
  );
}
