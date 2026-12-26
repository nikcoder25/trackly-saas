'use client';
// The client switcher (top-left of the sidebar): the one place to change
// client. Picking a client goes through BrandContext, so the whole dashboard
// turns to it and the page stays where it is.
//
// Under the clients sits a quiet second group, "My own websites": rank
// tracking websites that belong to no client. It only shows when there is
// one. Picking a row opens that website alone; it is not a client and does
// not count toward the plan's clients.
//
// The panel renders in a portal so no parent can clip it: fixed under the
// trigger on desktop, a full-width sheet inside the nav drawer on phones.

import * as React from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useBrands } from '@/contexts/BrandContext';
import { V3Icon } from './icons';
import { initials } from './hooks';
import {
  SEARCH_MIN_CLIENTS, clientLocation, latestClientScore, scoreLabel, sortClients, filterClients, clientCountLabel,
  listCaption, moveActive, sortSites, filterSites, keywordCountLabel, siteMeta, searchLabel, type SwitcherClient,
} from './client-switcher-model';
import './client-switcher.css';

const PANEL_WIDTH = 360;
const EDGE = 16;
const GAP = 6;
/** Below this width the panel is a sheet inside the nav drawer. */
const SHEET_BELOW = 768;

interface Props {
  onAddClient: () => void;
  /** Called after a client is picked (the drawer closes itself with it). */
  onPicked?: () => void;
  /** Phone top bar: a one-line trigger that opens the drawer's sheet. */
  compact?: boolean;
  onOpenSheet?: () => void;
  sheetOpen?: boolean;
  /** Open as soon as it mounts (the drawer, opened from the phone trigger). */
  autoOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

type Place = { host: HTMLElement; sheet: boolean; style: React.CSSProperties };

export default function ClientSwitcher({ onAddClient, onPicked, compact = false, onOpenSheet, sheetOpen = false, autoOpen = false, onOpenChange }: Props) {
  const { brands, sharedBrands, selectedBrand, selectBrandById, brandLimit, loading, brandHint, ownSites, selectedSite, selectSiteById, siteHint } = useBrands();
  const [open, setOpenState] = React.useState(autoOpen && !compact);
  const [query, setQuery] = React.useState('');
  const [active, setActive] = React.useState(0);
  const [kbd, setKbd] = React.useState(false);
  const [place, setPlace] = React.useState<Place | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const uid = React.useId();
  const listId = `${uid}-list`;
  const capId = `${uid}-cap`;

  const setOpen = React.useCallback((next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  }, [onOpenChange]);

  // While clients load, show the saved client at once; never a "Loading" name.
  // An own website (picked, or being restored on load) shows its domain.
  const site = selectedSite || (loading && siteHint?.domain ? siteHint : null);
  const awaitingSite = loading && !!siteHint && !site;
  const shown = site || awaitingSite ? null : selectedBrand?.name ? selectedBrand : (loading ? brandHint : null);
  const name = site?.domain || shown?.name || (loading ? '' : 'Add your first client');
  const city = clientLocation(shown as SwitcherClient | null);
  const count = loading ? brandHint?.count : brands.length + sharedBrands.length;
  const meta = site ? siteMeta(site.keywords) : awaitingSite ? '' : [city, count == null ? '' : clientCountLabel(count)].filter(Boolean).join(' · ');

  // Only the account's own clients count toward the plan; shared ones are listed under them.
  const total = brands.length;
  const allClients = total + sharedBrands.length;
  const showSearch = allClients + ownSites.length >= SEARCH_MIN_CLIENTS;
  const currentId = selectedBrand?.id;
  const currentSiteId = selectedSite?.id;
  const sorted = React.useMemo(() => sortClients(brands as SwitcherClient[], currentId), [brands, currentId]);
  const clientRows = React.useMemo(() => filterClients(sorted, showSearch ? query : ''), [sorted, query, showSearch]);
  const sharedRows = React.useMemo(() => filterClients(sortClients(sharedBrands as SwitcherClient[], currentId), showSearch ? query : ''), [sharedBrands, currentId, query, showSearch]);
  const siteRows = React.useMemo(() => filterSites(sortSites(ownSites), showSearch ? query : ''), [ownSites, query, showSearch]);
  // One list for the keyboard: clients, clients shared with this account, own websites.
  type Row = { kind: 'client'; id: string } | { kind: 'site'; id: string };
  const rows = React.useMemo<Row[]>(() => [
    ...clientRows.map(c => ({ kind: 'client' as const, id: c.id })), ...sharedRows.map(c => ({ kind: 'client' as const, id: c.id })), ...siteRows.map(s => ({ kind: 'site' as const, id: s.id })),
  ], [clientRows, sharedRows, siteRows]);
  // One pass over the scans the list already holds; nothing is fetched here.
  const scores = React.useMemo(() => new Map([...sorted, ...(sharedBrands as SwitcherClient[])].map(c => [c.id, latestClientScore(c)])), [sorted, sharedBrands]);
  const atLimit = total >= brandLimit;
  const activeIdx = Math.min(active, Math.max(0, rows.length - 1));
  const optionId = (i: number) => `${uid}-opt-${i}`;

  const close = React.useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  }, [setOpen]);

  const pick = React.useCallback((row: Row) => {
    if (row.kind === 'site') { if (row.id !== currentSiteId) selectSiteById(row.id); }
    else if (row.id !== currentId) selectBrandById(row.id);
    close();
    onPicked?.();
  }, [currentId, currentSiteId, selectBrandById, selectSiteById, close, onPicked]);

  // Opening with an own website picked starts on its row.
  const startIdx = Math.max(0, rows.findIndex(r => (currentSiteId ? r.kind === 'site' && r.id === currentSiteId : r.id === currentId)));

  // Each opening starts clean: empty search, current client active.
  React.useEffect(() => {
    if (open) { setQuery(''); setActive(startIdx); setKbd(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, [open]);

  // Where the panel goes. It never passes the window bottom: the height left
  // under the trigger is its cap, and the list inside scrolls.
  const measure = React.useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const drawer = trigger.closest<HTMLElement>('.v3-drawer');
    const root = trigger.closest<HTMLElement>('.v3');
    const r = trigger.getBoundingClientRect();
    if (drawer && window.innerWidth < SHEET_BELOW) {
      const top = Math.max(0, Math.round(r.bottom - drawer.getBoundingClientRect().top + GAP));
      setPlace({ host: drawer, sheet: true, style: { top } });
      return;
    }
    if (!root) return;
    const top = Math.round(r.bottom + GAP);
    const left = Math.max(EDGE / 2, Math.min(Math.round(r.left), window.innerWidth - PANEL_WIDTH - EDGE));
    setPlace({
      host: root, sheet: false,
      style: { top, left, width: Math.min(PANEL_WIDTH, window.innerWidth - left - EDGE / 2), maxHeight: Math.max(160, window.innerHeight - top - EDGE) },
    });
  }, []);

  React.useLayoutEffect(() => {
    if (!open) { setPlace(null); return; }
    measure();
    window.addEventListener('resize', measure);
    const side = triggerRef.current?.closest('.v3-sidebar');
    side?.addEventListener('scroll', measure, { passive: true });
    return () => { window.removeEventListener('resize', measure); side?.removeEventListener('scroll', measure); };
  }, [open, measure]);

  const placed = open && place != null;

  // Typing always goes to the search box; with no box the list takes focus.
  React.useEffect(() => {
    if (!placed) return;
    (showSearch ? searchRef.current : listRef.current)?.focus({ preventScroll: true });
  }, [placed, showSearch]);

  React.useEffect(() => {
    if (!placed) return;
    const inside = (t: EventTarget | null) => t instanceof Node && (panelRef.current?.contains(t) || triggerRef.current?.contains(t));
    const onDown = (e: MouseEvent) => { if (!inside(e.target)) close(false); };
    // The page behind stays put: only the list scrolls, and only while it has
    // somewhere to go.
    const onWheel = (e: WheelEvent) => {
      const list = listRef.current;
      if (!list || !(e.target instanceof Node) || !list.contains(e.target)) { e.preventDefault(); return; }
      const room = e.deltaY < 0 ? list.scrollTop > 0 : list.scrollTop + list.clientHeight < list.scrollHeight - 1;
      if (!room) e.preventDefault();
    };
    const onTouch = (e: TouchEvent) => {
      const list = listRef.current;
      if (!list || !(e.target instanceof Node) || !list.contains(e.target) || list.scrollHeight <= list.clientHeight) e.preventDefault();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('wheel', onWheel, { passive: false });
    document.addEventListener('touchmove', onTouch, { passive: false });
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('wheel', onWheel);
      document.removeEventListener('touchmove', onTouch);
    };
  }, [placed, close]);

  // Keep the active row in view when the keyboard moves it.
  React.useEffect(() => {
    if (!placed || !kbd) return;
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [placed, kbd, activeIdx]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      // This panel only: the drawer behind it listens for Escape on window.
      e.preventDefault(); e.stopPropagation();
      close();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setKbd(true);
      setActive(moveActive(activeIdx, e.key, rows.length));
      return;
    }
    const target = e.target as HTMLElement;
    const onControl = target.closest('.v3-cs-foot') != null;
    if (e.key === 'Enter' && !onControl) {
      e.preventDefault();
      if (rows[activeIdx]) pick(rows[activeIdx]);
      return;
    }
    if (e.key === 'Tab') {
      // Two stops (the search box or list, then the footer action); focus
      // stays in the panel until it closes.
      const stops = [showSearch ? searchRef.current : listRef.current, panelRef.current?.querySelector<HTMLElement>('.v3-cs-add')].filter(Boolean) as HTMLElement[];
      if (stops.length < 2) { e.preventDefault(); return; }
      e.preventDefault();
      stops[(stops.indexOf(document.activeElement as HTMLElement) + (e.shiftKey ? stops.length - 1 : 1)) % stops.length]?.focus();
      return;
    }
    // A letter typed anywhere in the panel lands in the search box.
    if (showSearch && target !== searchRef.current && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      searchRef.current?.focus();
    }
  };

  const trigger = (
    <button type="button" ref={triggerRef} className="v3-brand-btn" data-testid="v3-client-trigger"
      aria-haspopup="listbox" aria-expanded={compact ? sheetOpen : open} aria-controls={!compact && placed ? listId : undefined}
      onClick={() => (compact ? onOpenSheet?.() : setOpen(!open))}>
      <span className={'v3-brand-tile' + (site ? ' site' : '')} data-testid={site ? 'v3-own-site-tile' : undefined}>
        {site ? <V3Icon name="globe" size={16} /> : name ? initials(name) : null}
      </span>
      <span className="v3-brand-txt">
        {name ? <span className="v3-brand-name" title={compact ? name : undefined} data-testid="v3-brand-name">{name}</span>
          : <span className="v3-brand-name v3-skel" aria-label="Loading clients" style={{ width: 110, height: 14, borderRadius: 6, display: 'block' }} />}
        {!compact && meta && <span className="v3-brand-meta" data-testid="v3-client-meta">{meta}</span>}
      </span>
      <V3Icon name="chevron-down" size={16} className={'v3-brand-caret' + ((compact ? sheetOpen : open) ? ' open' : '')} />
    </button>
  );

  const clientRow = (c: SwitcherClient, i: number) => {
    const on = c.id === currentId;
    const score = scores.get(c.id) || { kind: 'no-scan' as const };
    const where = clientLocation(c);
    return (
      <div key={c.id} id={optionId(i)} role="option" aria-selected={on} data-idx={i} data-client-id={c.id}
        className={'v3-cs-row' + (on ? ' on' : '') + (i === activeIdx ? ' active' : '')}
        onMouseMove={() => { if (kbd) setKbd(false); if (i !== activeIdx) setActive(i); }}
        onClick={() => pick({ kind: 'client', id: c.id })}>
        <span className="v3-brand-tile md" aria-hidden="true">{initials(c.name)}</span>
        <span className="v3-cs-txt">
          <span className="v3-cs-name">{c.name}</span>
          {where && <span className="v3-cs-loc">{where}</span>}
        </span>
        <span className={'v3-cs-score' + (score.kind === 'score' ? '' : ' none')} data-testid="v3-client-score"
          aria-label={score.kind === 'score' ? `AI visibility ${score.sov}%` : scoreLabel(score)}>{scoreLabel(score)}</span>
        <span className="v3-cs-tick" aria-hidden="true">{on && <V3Icon name="check" size={18} />}</span>
      </div>
    );
  };

  // Each section's heading sticks to the top of the list while its own rows scroll.
  const caption = (
    <div className="v3-cs-caps">
      <span id={capId} data-testid="v3-client-caption" aria-live="polite">{listCaption(clientRows.length, total, showSearch ? query : '')}</span>
      <span aria-hidden="true">AI visibility</span>
    </div>
  );

  const panel = placed && place ? (
    <div ref={panelRef} className={'v3-brand-menu v3-cs' + (place.sheet ? ' sheet' : '') + (kbd ? ' kbd' : '')} style={place.style}
      data-testid="v3-client-panel" onKeyDown={onKeyDown}>
      <div className="v3-cs-head">
        {showSearch && (
          <label className="v3-cs-search">
            <V3Icon name="search" size={18} />
            <input ref={searchRef} type="text" role="combobox" inputMode="search" autoComplete="off" autoCorrect="off" spellCheck={false}
              aria-label={searchLabel(allClients, ownSites.length)} aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
              aria-activedescendant={rows.length ? optionId(activeIdx) : undefined}
              placeholder={searchLabel(allClients, ownSites.length)} value={query}
              onChange={e => { setQuery(e.target.value); setActive(0); }} />
          </label>
        )}
        {rows.length === 0 && caption}
      </div>
      <div ref={listRef} id={listId} className="v3-cs-list" role="listbox" aria-labelledby={capId} hidden={rows.length === 0}
        tabIndex={showSearch ? -1 : 0} aria-activedescendant={!showSearch && rows.length ? optionId(activeIdx) : undefined}>
        <div role="presentation">
          {caption}
          {clientRows.map(clientRow)}
        </div>
        {sharedRows.length > 0 && (
          <div role="group" aria-labelledby={`${uid}-shared`} className="v3-cs-own" data-testid="v3-shared-clients">
            <div className="v3-cs-caps v3-cs-own-cap">
              <span id={`${uid}-shared`}>Shared with you · {sharedBrands.length}</span>
              <span aria-hidden="true">AI visibility</span>
            </div>
            {sharedRows.map((c, j) => clientRow(c, clientRows.length + j))}
          </div>
        )}
        {siteRows.length > 0 && (
          <div role="group" aria-labelledby={`${uid}-own`} className="v3-cs-own" data-testid="v3-own-sites">
            <div className="v3-cs-caps v3-cs-own-cap">
              <span id={`${uid}-own`}>My own websites</span>
              <span aria-hidden="true">Keywords</span>
            </div>
            {siteRows.map((s, j) => {
              const i = clientRows.length + sharedRows.length + j;
              const on = s.id === currentSiteId;
              return (
                <div key={s.id} id={optionId(i)} role="option" aria-selected={on} data-idx={i} data-site-id={s.id}
                  className={'v3-cs-row v3-cs-site' + (on ? ' on' : '') + (i === activeIdx ? ' active' : '')}
                  onMouseMove={() => { if (kbd) setKbd(false); if (i !== activeIdx) setActive(i); }}
                  onClick={() => pick({ kind: 'site', id: s.id })}>
                  <span className="v3-cs-globe" aria-hidden="true"><V3Icon name="globe" size={16} /></span>
                  <span className="v3-cs-txt"><span className="v3-cs-name">{s.domain}</span></span>
                  <span className="v3-cs-score none" data-testid="v3-site-keywords" aria-label={keywordCountLabel(s.keywords)}>{s.keywords.toLocaleString('en-US')}</span>
                  <span className="v3-cs-tick" aria-hidden="true">{on && <V3Icon name="check" size={18} />}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {rows.length === 0 && (
        <div className="v3-cs-empty" role="status" data-testid="v3-client-empty">
          {allClients === 0 && !query.trim() ? <b>No clients yet</b> : <>
            <b>{ownSites.length ? 'No client or website matches' : 'No client matches'} &ldquo;{query.trim()}&rdquo;</b>
            <span>Check the spelling, or add it as a new client below.</span>
          </>}
        </div>
      )}
      <div className="v3-cs-foot">
        {atLimit ? (
          <Link href="/dashboard/settings/plan" className="v3-cs-add" onClick={() => close(false)}>
            <V3Icon name="plus" size={18} /><span>Upgrade to add clients</span>
            <span className="v3-mono v3-cs-limit">{total}/{brandLimit >= 9999 ? '∞' : brandLimit}</span>
          </Link>
        ) : (
          <button type="button" className="v3-cs-add" onClick={() => { close(false); onAddClient(); }}>
            <V3Icon name="plus" size={18} /><span>Add client</span>
          </button>
        )}
        <span className="v3-cs-hint" aria-hidden="true">↑↓ move · Enter pick · Esc close</span>
      </div>
    </div>
  ) : null;

  return (
    <div className={'v3-brand' + (compact ? ' compact' : '')}>
      {trigger}
      {panel && place && createPortal(panel, place.host)}
    </div>
  );
}
