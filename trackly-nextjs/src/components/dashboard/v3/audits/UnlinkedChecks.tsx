'use client';
// Checks that match no client (for example the owner's own site, checked
// before checks were tied to a client). One client rule: a client's Audits
// page shows that client's checks only, so these rows are listed here, in
// the own websites view and when no client is picked. Every row is kept;
// nothing is deleted or re-linked.
import { useClientAccess } from '@/contexts/AuthContext';
import * as React from 'react';
import { useBrands } from '@/contexts/BrandContext';
import { linkByDomain, shortDate } from '@/lib/audits-model';
import './audits.css';

interface PageRow { id: string; url: string; score: number; createdAt: string }
interface NapRow { id: string; label: string; score: number | null; createdAt: string; lastRunAt?: string | null }
interface Legacy { url: string; score: number; date: string }

function pathOf(url: string) {
  try { const u = new URL(url); return u.hostname.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname); } catch { return url; }
}

function legacyRows(brands: { id: string; website?: unknown }[]): PageRow[] {
  if (typeof window === 'undefined') return [];
  let raw: unknown = [];
  try { raw = JSON.parse(localStorage.getItem('livesov_geo_audits') || '[]'); } catch { raw = []; }
  const linkable = brands.map(b => ({ id: b.id, website: typeof b.website === 'string' ? b.website : null }));
  return (Array.isArray(raw) ? raw : [])
    .filter((x): x is Legacy => !!x && typeof x.url === 'string' && Number.isFinite(Number(x.score)))
    .filter(c => !linkByDomain(c.url, linkable))
    .map(c => ({ id: `local-${new Date(c.date).getTime()}`, url: c.url, score: Math.round(Number(c.score)), createdAt: c.date }));
}

export default function UnlinkedChecks() {
  const { brands } = useBrands();
  // Checks linked to no client are the agency's: a client login never loads them.
  const clientLogin = !!useClientAccess();
  const [pages, setPages] = React.useState<PageRow[]>([]);
  const [naps, setNaps] = React.useState<NapRow[]>([]);
  React.useEffect(() => {
    if (clientLogin) return;
    const ac = new AbortController();
    const get = (url: string): Promise<{ unlinked?: unknown }> => fetch(url, { credentials: 'include', cache: 'no-store', signal: ac.signal }).then(r => (r.ok ? r.json() : {})).catch(() => ({}));
    get('/api/page-audits?unlinked=1').then(b => { if (!ac.signal.aborted && Array.isArray(b.unlinked)) setPages(b.unlinked as PageRow[]); });
    get('/api/nap-audits?unlinked=1').then(b => { if (!ac.signal.aborted && Array.isArray(b.unlinked)) setNaps(b.unlinked as NapRow[]); });
    return () => ac.abort();
  }, [clientLogin]);
  const local = React.useMemo(() => legacyRows(brands), [brands]);
  const pageRows = [...pages, ...local].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const when = (a: NapRow) => a.lastRunAt || a.createdAt;
  const napRows = [...naps].sort((a, b) => (when(a) < when(b) ? 1 : -1));
  if (pageRows.length + napRows.length === 0) return null;
  return (
    <section className="av3-note v3-rise" aria-label="Checks not linked to a client" data-testid="unlinked">
      <h2 className="av3-note-t">Checks not linked to a client</h2>
      <p className="av3-note-p">Saved before checks were tied to a client, and the site matches no single client. Kept here, nothing removed.</p>
      {pageRows.length > 0 && (
        <ul className="av3-rows" data-testid="page-unlinked">
          {pageRows.map(a => (
            <li key={a.id} className="av3-row">
              <span className="av3-row-date">{shortDate(a.createdAt)}</span>
              <span className="av3-row-main" title={a.url}>Page check: {pathOf(a.url)}</span>
              <span className="av3-row-score"><b>{a.score}</b> of 100</span>
            </li>
          ))}
        </ul>
      )}
      {napRows.length > 0 && (
        <ul className="av3-rows" data-testid="nap-unlinked">
          {napRows.map(a => (
            <li key={a.id} className="av3-row">
              <span className="av3-row-date">{shortDate(when(a))}</span>
              <span className="av3-row-main">Listings check: {a.label}</span>
              <span className="av3-row-score">{a.score != null ? <><b>{a.score}</b> of 100</> : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
