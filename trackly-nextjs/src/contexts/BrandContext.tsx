'use client';

import { createContext, useContext, useState, useEffect, useCallback, useRef, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useUiFlag } from '@/contexts/UiFlagContext';
import { refreshSession } from '@/lib/fetch-client';
import { useClientAccess } from '@/contexts/AuthContext';

/**
 * Which brand a tab shows, in priority order:
 *   1. `?brand=<id>` in the URL - shareable, bookmarkable, survives refresh.
 *   2. sessionStorage - this tab's own choice (a link without the param).
 *   3. localStorage - the last brand picked in any tab (new tabs).
 * Before this, only localStorage was used, so every tab snapped to the same
 * brand on refresh and two brands could not be open side by side.
 *
 * One of the owner's own websites (a rank tracking website with no client)
 * can be picked instead of a client (v3 only). It is carried the same way:
 *   1. `?site=<website id>` in the URL, which replaces `?brand=`.
 *   2. sessionStorage - this tab's pick, re-added to the URL after each
 *      in-app navigation.
 * It is never written to localStorage, so a new tab opens on the last client.
 * While a website is picked `selectedBrand` is null: no client's data shows.
 */
const BRAND_PARAM = 'brand';
const SITE_PARAM = 'site';
const SITE_KEY = 'livesov_site';
const BRAND_KEY = 'livesov_brand';
/** Name of the last client shown, so the switcher can show it at once on
 * the next load instead of "Loading" while /api/brands is in flight. */
const HINT_KEY = 'livesov_brand_hint';
const ID_RE = /^[a-z0-9_-]{1,64}$/i;

export interface BrandHint { id: string; name: string; city?: string; count?: number }

/** The saved client, if it is the one this tab will show. */
export function readBrandHint(): BrandHint | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = JSON.parse(localStorage.getItem(HINT_KEY) || 'null') as Partial<BrandHint> | null;
    if (!raw || typeof raw.id !== 'string' || !ID_RE.test(raw.id) || typeof raw.name !== 'string' || !raw.name) return null;
    // A link to another client (?brand=) or this tab's own pick wins.
    if ((readPreferredBrandId() ?? raw.id) !== raw.id) return null;
    return {
      id: raw.id, name: raw.name.slice(0, 120),
      city: typeof raw.city === 'string' ? raw.city.slice(0, 80) : undefined,
      count: typeof raw.count === 'number' ? raw.count : undefined,
    };
  } catch { return null; }
}

function writeBrandHint(h: BrandHint) {
  try { localStorage.setItem(HINT_KEY, JSON.stringify(h)); } catch { /* ignore */ }
}

function readPreferredBrandId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const fromUrl = new URLSearchParams(window.location.search).get(BRAND_PARAM);
    if (fromUrl && ID_RE.test(fromUrl)) return fromUrl;
  } catch { /* ignore */ }
  try { const v = sessionStorage.getItem(BRAND_KEY); if (v) return v; } catch { /* ignore */ }
  try { return localStorage.getItem(BRAND_KEY); } catch { return null; }
}

/** Keep `?brand=<id>` (or `?site=<id>` for an own website) on the current URL without adding a history entry. */
function writeSelectionToUrl(param: typeof BRAND_PARAM | typeof SITE_PARAM, id: string) {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    const other = param === BRAND_PARAM ? SITE_PARAM : BRAND_PARAM;
    if (url.searchParams.get(param) === id && !url.searchParams.has(other)) return;
    url.searchParams.set(param, id);
    url.searchParams.delete(other);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  } catch { /* ignore */ }
}
const writeBrandToUrl = (id: string) => writeSelectionToUrl(BRAND_PARAM, id);

/** One of the owner's own websites: tracked in rank tracking, linked to no client. */
export interface OwnSite { id: string; domain: string; keywords: number }

/**
 * The own website this tab should show, if any: `?site=` first; a `?brand=`
 * link means a client; else this tab's saved pick (id and the domain to show
 * while the list loads).
 */
export function readPreferredSite(): { id: string; domain?: string; keywords?: number } | null {
  if (typeof window === 'undefined') return null;
  let saved: { id: string; domain?: string; keywords?: number } | null = null;
  try {
    const raw = JSON.parse(sessionStorage.getItem(SITE_KEY) || 'null') as Partial<OwnSite> | null;
    if (raw && typeof raw.id === 'string' && ID_RE.test(raw.id)) {
      saved = { id: raw.id, domain: typeof raw.domain === 'string' ? raw.domain.slice(0, 255) : undefined, keywords: typeof raw.keywords === 'number' ? raw.keywords : undefined };
    }
  } catch { /* ignore */ }
  try {
    const q = new URLSearchParams(window.location.search);
    const fromUrl = q.get(SITE_PARAM);
    if (fromUrl && ID_RE.test(fromUrl)) return saved?.id === fromUrl ? saved : { id: fromUrl };
    if (q.get(BRAND_PARAM)) return null;
  } catch { /* ignore */ }
  return saved;
}

function saveSite(site: OwnSite | null) {
  try {
    if (site) sessionStorage.setItem(SITE_KEY, JSON.stringify({ id: site.id, domain: site.domain, keywords: site.keywords }));
    else sessionStorage.removeItem(SITE_KEY);
  } catch { /* ignore */ }
}

interface Brand {
  id: string;
  name: string;
  lockedByPlan?: boolean;
  [key: string]: unknown;
}

interface BrandContextType {
  brands: Brand[];
  /** Clients another account shared with this one (Settings > Team access). They do not count toward the plan. */
  sharedBrands: Brand[];
  selectedBrand: Brand | null;
  setSelectedBrand: (brand: Brand | null) => void;
  selectBrandById: (id: string) => void;
  /** The owner's own websites (rank tracking websites with no client). */
  ownSites: OwnSite[];
  /** The own website picked in the switcher; `selectedBrand` is null while it is set. */
  selectedSite: OwnSite | null;
  selectSiteById: (id: string) => void;
  /** Pick an own website that may not be in the loaded list yet (just set as own in its settings). */
  selectSite: (site: OwnSite) => void;
  /** While loading: the own website this tab will show, when known. */
  siteHint: { id: string; domain?: string; keywords?: number } | null;
  loading: boolean;
  /** While loading: the saved client (name, city) to show at once. */
  brandHint: BrandHint | null;
  error: string | null;
  refreshBrands: () => Promise<void>;
  // Plan limit info
  plan: string;
  brandLimit: number;
  overLimit: boolean;
  selectedBrandLocked: boolean;
}

const BrandContext = createContext<BrandContextType>({
  brands: [],
  sharedBrands: [],
  selectedBrand: null,
  setSelectedBrand: () => {},
  selectBrandById: () => {},
  ownSites: [],
  selectedSite: null,
  selectSiteById: () => {},
  selectSite: () => {},
  siteHint: null,
  loading: true,
  brandHint: null,
  error: null,
  refreshBrands: async () => {},
  plan: 'free',
  brandLimit: 1,
  overLimit: false,
  selectedBrandLocked: false,
});

export function BrandProvider({ children }: { children: ReactNode }) {
  const [brands, setBrands] = useState<Brand[]>([]);
  const [sharedBrands, setSharedBrands] = useState<Brand[]>([]);
  const [selectedBrandState, setSelectedBrandState] = useState<Brand | null>(null);
  const { isV3 } = useUiFlag();
  const clientLogin = !!useClientAccess();
  const [ownSites, setOwnSites] = useState<OwnSite[]>([]);
  const [selectedSite, setSelectedSiteState] = useState<OwnSite | null>(null);
  // The own website to show while the lists load (read once on mount).
  const [siteHint] = useState(() => (isV3 ? readPreferredSite() : null));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState('free');
  const [brandLimit, setBrandLimit] = useState(1);
  const [overLimit, setOverLimit] = useState(false);

  const pathname = usePathname();
  // Read once on mount. The shell renders only on the client (after the auth
  // check), so there is no server markup for this to disagree with.
  const [brandHint] = useState<BrandHint | null>(() => readBrandHint());

  // Persist the choice for this tab (sessionStorage + URL) and as the default
  // for new tabs (localStorage).
  const setSelectedBrand = useCallback((brand: Brand | null) => {
    setSelectedBrandState(brand);
    if (brand?.id) {
      // Picking a client leaves the own website's view.
      setSelectedSiteState(null);
      saveSite(null);
      try { sessionStorage.setItem(BRAND_KEY, brand.id); } catch {}
      try { localStorage.setItem(BRAND_KEY, brand.id); } catch {}
      writeBrandToUrl(brand.id);
    }
  }, []);

  // In-app links don't carry the param, so re-add it after each navigation.
  // Also pins this tab to its brand in sessionStorage on first load.
  const selectedBrand = selectedSite ? null : selectedBrandState;
  const selectedId = selectedBrand?.id;
  const selectedSiteId = selectedSite?.id;
  // A website is being restored from the URL or this tab's pick: leave the
  // URL alone until the lists arrive, or `?site=` would be lost on reload.
  const restoringSite = loading && !!siteHint;
  useEffect(() => {
    if (selectedSiteId) { writeSelectionToUrl(SITE_PARAM, selectedSiteId); return; }
    if (!selectedId || restoringSite) return;
    try { sessionStorage.setItem(BRAND_KEY, selectedId); } catch {}
    writeBrandToUrl(selectedId);
  }, [selectedId, selectedSiteId, restoringSite, pathname]);

  const selectedName = selectedBrand?.name;
  const selectedCity = typeof selectedBrand?.city === 'string' ? selectedBrand.city : undefined;
  useEffect(() => {
    if (!selectedId || !selectedName) return;
    writeBrandHint({ id: selectedId, name: selectedName, city: selectedCity, count: brands.length + sharedBrands.length });
  }, [selectedId, selectedName, selectedCity, brands.length, sharedBrands.length]);

  const refreshBrands = useCallback(async () => {
    // Fetch brands, transparently refreshing the access token on 401.
    // A bare fetch can return 401 when a session is rotated on another
    // device or after a cold start; without this retry, the selector would
    // render blank and look like the user's brands vanished.
    const fetchBrands = () => fetch('/api/brands', { credentials: 'include' });
    // Own websites load next to the clients. A failure here (no rank
    // tracking yet, a burst limit) only means the group is not shown.
    const fetchOwnSites = async (): Promise<OwnSite[] | null> => {
      // A client login sees one client: there are no own websites to list.
      if (!isV3 || clientLogin) return [];
      try {
        const get = () => fetch('/api/rank-tracking/own-sites', { credentials: 'include', cache: 'no-store' });
        let r = await get();
        // A burst limit must not drop a picked website back to a client: wait as asked, once.
        if (r.status === 429 && readPreferredSite()) {
          await new Promise(done => setTimeout(done, Math.min(Math.max(Number(r.headers.get('Retry-After')) || 2, 1), 20) * 1000));
          r = await get();
        }
        if (!r.ok) return null;
        const d = await r.json();
        return Array.isArray(d?.sites) ? (d.sites as OwnSite[]).filter(s => s && typeof s.id === 'string' && typeof s.domain === 'string') : [];
      } catch { return null; }
    };
    try {
      let res = await fetchBrands();
      if (res.status === 401) {
        // The shared refresh (lib/fetch-client): never two at once. Ask again
        // either way, since another caller may have renewed the cookie.
        await refreshSession();
        res = await fetchBrands();
      }
      // A 429 is a short burst limit, not "no brands": wait as asked and try
      // again, instead of showing an empty switcher and the add-brand flow.
      for (let i = 0; res.status === 429 && i < 3; i++) {
        const wait = Math.min(Math.max(Number(res.headers.get('Retry-After')) || 2, 1), 20);
        await new Promise(r => setTimeout(r, wait * 1000));
        res = await fetchBrands();
      }
      if (!res.ok) {
        setError(res.status === 401 ? 'Your session expired. Please log in again.' : 'Unable to load brands. Please retry.');
        setLoading(false);
        return;
      }
      const data = await res.json();
      const sites = await fetchOwnSites();
      if (sites) {
        setOwnSites(sites);
        setSelectedSiteState((prev) => {
          // Keep the picked website (with its fresh keyword count); on first
          // load restore it from the URL or this tab's pick. A website that
          // now belongs to a client, or is gone, falls back to the client.
          const want = prev?.id || (siteRestored.current ? null : readPreferredSite()?.id);
          siteRestored.current = true;
          const found = want ? sites.find(s => s.id === want) || null : null;
          if (want && !found) saveSite(null);
          return found;
        });
      }
      const b = data.brands || [];
      const sb = data.sharedBrands || [];
      setBrands(b);
      setSharedBrands(sb);
      setPlan(data.plan || 'free');
      setBrandLimit(data.brandLimit || 1);
      setOverLimit(data.overLimit || false);
      setError(null);
      setSelectedBrandState((prev) => {
        // Keep the current selection; on first load restore from the URL,
        // then this tab's choice, then the last brand used in any tab.
        const savedId = prev?.id || readPreferredBrandId();
        if (savedId) {
          const found = [...b, ...sb].find((brand: Brand) => brand.id === savedId);
          if (found) return found;
        }
        // Default to first brand only if nothing else works
        return b[0] || sb[0] || null;
      });
    } catch (e) {
      console.error('[BrandProvider]', (e as Error).message);
      setError('Network error loading brands.');
    }
    setLoading(false);
  }, [isV3]);

  const siteRestored = useRef(false);
  const selectSite = useCallback((site: OwnSite) => {
    setOwnSites(list => (list.some(s => s.id === site.id) ? list : [...list, site]));
    setSelectedSiteState(site);
    saveSite(site);
    writeSelectionToUrl(SITE_PARAM, site.id);
  }, []);
  const selectSiteById = useCallback((id: string) => {
    const found = ownSites.find(s => s.id === id);
    if (found) selectSite(found);
  }, [ownSites, selectSite]);

  // Keep this tab's saved pick current (the keyword count shows while loading).
  useEffect(() => { if (selectedSite) saveSite(selectedSite); }, [selectedSite]);

  const selectBrandById = useCallback((id: string) => {
    const found = brands.find(b => b.id === id) || sharedBrands.find(b => b.id === id);
    if (found) {
      setSelectedBrand(found);
    }
  }, [brands, sharedBrands, setSelectedBrand]);

  useEffect(() => { refreshBrands(); }, [refreshBrands]);

  const selectedBrandLocked = selectedBrand?.lockedByPlan === true;

  return (
    <BrandContext.Provider value={{
      brands, sharedBrands, selectedBrand, setSelectedBrand, selectBrandById,
      ownSites, selectedSite, selectSiteById, selectSite, siteHint: loading ? siteHint : null,
      loading, brandHint: loading && !siteHint ? brandHint : null, error, refreshBrands,
      plan, brandLimit, overLimit, selectedBrandLocked,
    }}>
      {children}
    </BrandContext.Provider>
  );
}

export function useBrands() {
  return useContext(BrandContext);
}
