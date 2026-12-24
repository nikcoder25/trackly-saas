'use client';
/**
 * Rank tracking, Websites tab (v3): the picked client's website, its wins,
 * and its keyword list. Everything here is that client's data only.
 *
 * A tracked website that belongs to no client is one of the owner's own
 * websites: it has its own view (picked under "My own websites" in the
 * switcher) and is never listed on a client's page. The one exception is a
 * website with this client's own domain, which can be linked here.
 * "Website settings" (the more menu) sets whose site a website is.
 */
import React from 'react';
import Link from 'next/link';
import type { KeywordDto, RankSiteRow, WebsiteDetail } from '@/lib/rank-tracking/types';
import { V3Icon } from '@/components/dashboard/v3/icons';
import { useBrands } from '@/contexts/BrandContext';
import AddCityInput, { type CityValue } from '@/components/rank-tracking/AddCityInput';
import { urlPath } from '@/components/rank-tracking/WebsiteKeywordPanel';
import { keywordTags } from './tags';
import {
  useRankBrand, useScopedLoad, rtFetch, RankHeader, NoClient, ErrorCard, Skeleton, RankBadge, ChangePill, Spark, Dialog, useDismiss,
  GlobeIcon, LinkIcon, DotsIcon, fmtDay, fmtWhen, plural, type RankBrand,
} from './common';

const TITLE = 'Rank tracking';
const LEDE = "Google rankings checked from each client's city, next to their AI share of voice.";
const OWN_LEDE = 'Google rankings for one of your own websites, checked from the city you picked.';

type Chip = 'all' | 'top3' | 'top10' | 'moved' | 'none' | 'stale';
const PAGE = 10;

interface Unlinked { id: string; domain: string; keywords: number }

const chipTest: Record<Chip, (k: KeywordDto) => boolean> = {
  all: () => true,
  top3: (k) => k.rank != null && k.rank <= 3,
  top10: (k) => k.rank != null && k.rank <= 10,
  moved: (k) => k.change !== 0,
  none: (k) => !!k.checkedAt && k.rank == null,
  stale: (k) => k.stale,
};

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadCsv(domain: string, kws: KeywordDto[]) {
  const head = ['Keyword', 'Location', 'Device', 'Rank', 'Change', 'Best', 'Ranking URL', 'AI answers', 'Checked'];
  const lines = kws.map((k) => [k.keyword, k.city || k.locationName, k.device, k.rank ?? '', k.change, k.best ?? '', k.url ?? '', k.ai ?? '', k.checkedAt ?? ''].map(csvCell).join(','));
  const blob = new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${domain}-rankings.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** The location most of the site's keywords are checked from, for the add dialog. */
function usualCity(kws: KeywordDto[]): CityValue | null {
  const m = new Map<string, { v: CityValue; n: number }>();
  for (const k of kws) {
    const key = `${k.locationCode}|${k.locationName}`;
    const e = m.get(key) || { v: { code: k.locationCode, name: k.locationName }, n: 0 };
    e.n++;
    m.set(key, e);
  }
  return [...m.values()].sort((a, b) => b.n - a.n)[0]?.v || null;
}

function AddKeywordsDialog({ brand, site, city, api, onClose, onAdded }: {
  brand: RankBrand; site: { id: string; domain: string }; city: CityValue | null; api: (p: string) => string; onClose: () => void; onAdded: (msg: string) => void;
}) {
  const [text, setText] = React.useState('');
  const [loc, setLoc] = React.useState<CityValue>(city || { code: 2840, name: 'United States' });
  const [device, setDevice] = React.useState<'desktop' | 'mobile'>('desktop');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const count = new Set(text.split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter(Boolean)).size;
  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    if (!count) { setError('Add at least one keyword, one per line.'); return; }
    if (!loc.code && !loc.name) { setError('Pick a location from the list.'); return; }
    setBusy(true);
    setError('');
    try {
      const r = await rtFetch<{ added: number; skipped: number }>(api('/api/rank-tracking/keywords'), 'POST', {
        websiteId: site.id, keywords: text, locationCode: loc.code ?? undefined, locationName: loc.name, device, frequency: 'weekly', depth: 30,
      });
      onAdded(`${plural(r.added, 'keyword')} added to ${site.domain}${r.skipped ? `, ${r.skipped} already tracked` : ''}. First positions show in a few minutes.`);
    } catch (err) {
      setError((err as Error).message || 'Could not add the keywords.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={`Add keywords for ${brand.name}`} labelId="rk-add-kw" onClose={onClose} busy={busy}
      footer={<>
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="v3-btn v3-btn-primary" onClick={() => submit()} disabled={busy}>{busy ? 'Adding...' : 'Add keywords'}</button>
      </>}>
      <form onSubmit={submit} style={{ display: 'contents' }}>
        <p className="rk-empty-line">Website: <b style={{ color: 'var(--v3-ink)' }}>{site.domain}</b></p>
        <label className="rk-field">
          <span>Keywords <small>{count ? plural(count, 'keyword') : 'One per line'}</small></span>
          <textarea className="rk-textarea" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={'concrete pump hire\nline pump hire london'} />
        </label>
        <AddCityInput label="Location" value={loc} onChange={setLoc} />
        <div className="rk-field">
          Device
          <div className="v3-seg" role="radiogroup" aria-label="Device">
            {(['desktop', 'mobile'] as const).map((d) => (
              <button key={d} type="button" role="radio" aria-checked={device === d} className={device === d ? 'on' : ''} onClick={() => setDevice(d)}>{d === 'desktop' ? 'Desktop' : 'Mobile'}</button>
            ))}
          </div>
        </div>
        {error && <p role="alert" className="rk-msg bad">{error}</p>}
      </form>
    </Dialog>
  );
}

function AddWebsiteDialog({ brand, api, onClose, onAdded }: { brand: RankBrand; api: (p: string) => string; onClose: () => void; onAdded: () => void }) {
  const [domain, setDomain] = React.useState(brand.website);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    if (!domain.trim()) { setError('Enter the website, like example.com.'); return; }
    setBusy(true);
    setError('');
    try {
      await rtFetch(api('/api/rank-tracking/websites'), 'POST', { domain: domain.trim() });
      onAdded();
    } catch (err) {
      setError((err as Error).message || 'Could not add the website.');
      setBusy(false);
    }
  }
  return (
    <Dialog title={`Add a website for ${brand.name}`} labelId="rk-add-site" onClose={onClose} busy={busy}
      footer={<>
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="v3-btn v3-btn-primary" onClick={() => submit()} disabled={busy}>{busy ? 'Adding...' : 'Add website'}</button>
      </>}>
      <form onSubmit={submit} style={{ display: 'contents' }}>
        <label className="rk-field">
          Website
          <input className="rk-input" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com" autoComplete="url" />
          <small>Rankings are tracked for this domain and its subdomains. Add keywords next.</small>
        </label>
        {error && <p role="alert" className="rk-msg bad">{error}</p>}
      </form>
    </Dialog>
  );
}

function ConfirmDialog({ title, body, confirm, onCancel, onConfirm, busy }: { title: string; body: string; confirm: string; onCancel: () => void; onConfirm: () => void; busy: boolean }) {
  return (
    <Dialog title={title} labelId="rk-confirm" onClose={onCancel} busy={busy}
      footer={<>
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="button" className="v3-btn v3-btn-dark" style={{ background: 'var(--v3-bad)' }} onClick={onConfirm} disabled={busy}>{busy ? 'Working...' : confirm}</button>
      </>}>
      <p style={{ margin: 0, fontSize: 14, color: 'var(--v3-text-2)' }}>{body}</p>
    </Dialog>
  );
}

function EmptyWebsite({ brand, unlinked, onAdd, onLink, busy }: { brand: RankBrand; unlinked: Unlinked[]; onAdd: () => void; onLink: (u: Unlinked) => void; busy: string | null }) {
  return (
    <section className="v3-card v3-rise" data-testid="rk-empty" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 12, padding: '44px 24px' }}>
      <span className="rk-globe" style={{ width: 52, height: 52, borderRadius: 16 }}><GlobeIcon /></span>
      <h2 className="v3-card-title" style={{ fontSize: 20 }}>No website tracked for this client yet</h2>
      <p className="v3-card-sub" style={{ margin: 0, fontSize: 14 }}>Add this client&apos;s website to start tracking Google rankings.</p>
      <button type="button" className="v3-btn v3-btn-primary" onClick={onAdd}><V3Icon name="plus" size={16} />Add website</button>
      {unlinked.length > 0 && (
        <div style={{ marginTop: 18, width: '100%', maxWidth: 560, textAlign: 'left' }}>
          <p className="rk-empty-line" style={{ marginBottom: 6 }}>You already track this client&apos;s website, with no client set. Link it to keep its keywords and rank history here.</p>
          <ul className="rk-list">
            {unlinked.map((u) => (
              <li key={u.id}>
                <span className="grow"><b>{u.domain}</b><small>{plural(u.keywords, 'keyword')}</small></span>
                <button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={() => onLink(u)} disabled={busy === u.id}>Link to {brand.name}</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/**
 * Website settings: "Whose site is this?". A client, or the owner's own
 * website. Only the link changes; keywords, history, alerts, reports and
 * check schedules stay on the website and keep running.
 */
function SiteSettingsDialog({ brand, site, api, onClose, onSaved }: {
  brand: RankBrand; site: { id: string; domain: string; keywords: number }; api: (p: string) => string; onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const { brands, selectBrandById, selectSite, refreshBrands } = useBrands();
  const clients = React.useMemo(() => [...brands].sort((a, b) => String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base', numeric: true })), [brands]);
  const startClient = brand.own ? '' : brand.id;
  const [kind, setKind] = React.useState<'client' | 'own'>(brand.own ? 'own' : 'client');
  const [clientId, setClientId] = React.useState(startClient || clients[0]?.id || '');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const unchanged = kind === 'own' ? !!brand.own : clientId === startClient;
  async function save(e?: React.FormEvent) {
    e?.preventDefault();
    if (unchanged) { onClose(); return; }
    if (kind === 'client' && !clientId) { setError('Pick a client, or add one first.'); return; }
    setBusy(true);
    setError('');
    try {
      await rtFetch(api(`/api/rank-tracking/websites/${encodeURIComponent(site.id)}`), 'PATCH', kind === 'own' ? { owner: 'own' } : { owner: 'client', brandId: clientId });
      if (kind === 'own') {
        selectSite({ id: site.id, domain: site.domain, keywords: site.keywords });
        onSaved(`${site.domain} is now one of your own websites. Its keywords and rank history are unchanged.`);
      } else {
        const name = String(clients.find((c) => c.id === clientId)?.name || 'that client');
        selectBrandById(clientId);
        onSaved(`${site.domain} now belongs to ${name}. Its keywords and rank history are unchanged.`);
      }
      void refreshBrands();
    } catch (err) {
      setError((err as Error).message || 'Could not save that.');
      setBusy(false);
    }
  }
  return (
    <Dialog title={`Settings for ${site.domain}`} labelId="rk-site-settings" onClose={onClose} busy={busy}
      footer={<>
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="v3-btn v3-btn-primary" onClick={() => save()} disabled={busy}>{busy ? 'Saving...' : 'Save'}</button>
      </>}>
      <form onSubmit={save} style={{ display: 'contents' }}>
        <fieldset className="rk-owner" data-testid="rk-owner">
          <legend>Whose site is this?</legend>
          <label className={'rk-owner-opt' + (kind === 'client' ? ' on' : '')}>
            <input type="radio" name="rk-owner" checked={kind === 'client'} onChange={() => setKind('client')} disabled={!clients.length} />
            <span>
              A client
              <small>{clients.length ? 'It shows on that client\'s Rank tracking pages.' : 'You have no clients yet. Add one from the switcher first.'}</small>
              {kind === 'client' && clients.length > 0 && (
                <select className="rk-select" aria-label="Pick the client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
                  {clients.map((c) => <option key={c.id} value={c.id}>{String(c.name)}</option>)}
                </select>
              )}
            </span>
          </label>
          <label className={'rk-owner-opt' + (kind === 'own' ? ' on' : '')}>
            <input type="radio" name="rk-owner" checked={kind === 'own'} onChange={() => setKind('own')} />
            <span>
              My own website
              <small>Kept apart from every client, under My own websites in the switcher. It does not count as a client on your plan.</small>
            </span>
          </label>
        </fieldset>
        <p className="rk-empty-line">Keywords, rank history, alerts, reports and check schedules stay exactly as they are.</p>
        {error && <p role="alert" className="rk-msg bad">{error}</p>}
      </form>
    </Dialog>
  );
}

function SiteCard({ site, onAdd, onShare, onDelete, onSettings, busy }: { site: RankSiteRow; onAdd: () => void; onShare: () => void; onDelete: () => void; onSettings: () => void; busy: boolean }) {
  const [menu, setMenu] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  const close = React.useCallback(() => setMenu(false), []);
  useDismiss(menu, close, ref);
  const total = Math.max(1, site.keywords);
  return (
    <section className={`v3-card rk-site v3-rise${menu ? ' menu-open' : ''}`} aria-label={`Website ${site.domain}`}>
      <div className="rk-site-name">
        <span className="rk-globe"><GlobeIcon /></span>
        <div>
          <b>{site.domain}</b>
          <small>{site.location || 'No location yet'} · {site.device === 'mobile' ? 'Mobile' : 'Desktop'}</small>
        </div>
      </div>
      <div className="rk-stat" data-testid="rk-site-change" title={site.compared ? `Average change per keyword, over the ${site.compared} ${site.compared === 1 ? 'keyword' : 'keywords'} with an earlier check` : 'Shows after the second check'}>
        <div className="rk-stat-k">Avg change</div>
        <div className="rk-stat-v">{site.compared ? <ChangePill v={site.change} avg /> : <span className="v3-dim">-</span>}</div>
      </div>
      <div className="rk-stat"><div className="rk-stat-k">High</div><div className="rk-stat-v">{site.high ?? '-'}</div></div>
      <div className="rk-stat"><div className="rk-stat-k">Low</div><div className="rk-stat-v">{site.low ?? '-'}</div></div>
      <div className="rk-stat"><div className="rk-stat-k">Keywords</div><div className="rk-stat-v">{site.keywords}</div></div>
      <div className="rk-move">
        <div className="rk-stat-k">Movement</div>
        <div className="rk-move-bar" aria-hidden="true">
          <i className="u" style={{ width: `${(site.improved / total) * 100}%` }} />
          <i className="s" style={{ width: `${(site.unchanged / total) * 100}%` }} />
          <i className="d" style={{ width: `${(site.dropped / total) * 100}%` }} />
        </div>
        <div className="rk-move-legend"><span>{site.improved} up</span><span>{site.unchanged} no change</span><span>{site.dropped} down</span></div>
      </div>
      <div className="rk-site-acts" ref={ref}>
        <button type="button" data-owner-only="" className="v3-icon-btn" onClick={onAdd} aria-label={`Add keywords to ${site.domain}`} title="Add keywords"><V3Icon name="plus" size={18} /></button>
        <button type="button" data-owner-only="" className="v3-icon-btn" onClick={onShare} disabled={busy} aria-label={`Copy share link for ${site.domain}`} title="Copy share link"><LinkIcon /></button>
        <button type="button" data-owner-only="" className="v3-icon-btn" onClick={() => setMenu((o) => !o)} aria-haspopup="menu" aria-expanded={menu} aria-label="More actions" title="More actions"><DotsIcon /></button>
        {menu && (
          <div className="v3-menu" role="menu" style={{ top: 'calc(100% + 6px)', right: 0, minWidth: 200 }}>
            <button type="button" role="menuitem" className="v3-menu-item" onClick={() => { setMenu(false); onSettings(); }}>Website settings</button>
            <div className="v3-menu-sep" />
            <button type="button" role="menuitem" className="v3-menu-item" style={{ color: 'var(--v3-bad)' }} onClick={() => { setMenu(false); onDelete(); }}>Delete website</button>
          </div>
        )}
      </div>
    </section>
  );
}

function KeywordRow({ k }: { k: KeywordDto }) {
  const tags = keywordTags(k);
  return (
    <tr className={tags.includes('Big jump') ? 'jump' : undefined}>
      <td className="rk-wide rk-kw" data-label="Keyword">
        <b>{k.keyword}{tags.length > 0 && <span className="rk-tags">{tags.map((t) => <span key={t} className={'rk-tag' + (t === 'Held #1' ? ' accent' : '')}>{t}</span>)}</span>}</b>
        <small>
          <span>{k.city || k.locationName || 'No location'}</span>
          {k.stale && k.checkedAt && <span className="rk-stale">Not checked since {fmtDay(k.checkedAt)}</span>}
          {!k.checkedAt && <span>First check pending</span>}
        </small>
      </td>
      <td data-label="Rank">{k.checkedAt ? <RankBadge rank={k.rank} depth={k.depth} /> : <span className="v3-dim">-</span>}</td>
      <td data-label="Change">{k.stale ? <span className="v3-dim" title="Not rechecked, so no change is shown">-</span> : k.hasPrev ? <ChangePill v={k.change} sm /> : <span className="v3-dim">-</span>}</td>
      <td data-label="Best">{k.best != null ? `#${k.best}` : '-'}</td>
      <td data-label="Trend"><Spark ranks={k.spark} depth={k.depth} label={`Trend for ${k.keyword}`} /></td>
      <td data-label="Ranking URL" className="rk-url">{k.url ? urlPath(k.url) : '-'}</td>
      <td data-label="AI answers">
        {k.ai == null ? <span className="v3-dim">Not tracked</span>
          : <span className={'rk-ai' + (k.ai !== 'not_mentioned' ? ' on' : '')}><i aria-hidden="true" />{k.ai === 'not_mentioned' ? 'Not mentioned' : k.ai === 'recommended' ? 'Recommended' : 'Mentioned'}</span>}
      </td>
      <td data-label="Checked">{k.checkedAt ? fmtDay(k.checkedAt) : '-'}</td>
    </tr>
  );
}

function KeywordSection({ detail, api, chip, setChip, onChanged, onNotice }: {
  detail: WebsiteDetail; api: (p: string) => string; chip: Chip; setChip: (c: Chip) => void; onChanged: () => void; onNotice: (t: string, bad?: boolean) => void;
}) {
  const [q, setQ] = React.useState('');
  const [all, setAll] = React.useState(false);
  const [menu, setMenu] = React.useState(false);
  const [confirm, setConfirm] = React.useState<'recheck' | 'delete' | null>(null);
  const [busy, setBusy] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  const close = React.useCallback(() => setMenu(false), []);
  useDismiss(menu, close, ref);
  const kws = detail.keywords;
  const count = (c: Chip) => kws.filter(chipTest[c]).length;
  const rows = kws.filter(chipTest[chip]).filter((k) => !q.trim() || k.keyword.includes(q.trim().toLowerCase()))
    .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.keyword.localeCompare(b.keyword));
  const shown = all ? rows : rows.slice(0, PAGE);
  const chips: [Chip, string][] = [['all', 'All'], ['top3', 'Top 3'], ['top10', 'Top 10'], ['moved', 'Moved'], ['none', 'Not ranking']];
  if (count('stale')) chips.push(['stale', 'Not checked']);

  async function run(kind: 'recheck' | 'delete') {
    const ids = rows.map((k) => k.id);
    setBusy(true);
    try {
      if (kind === 'recheck') {
        const r = await rtFetch<{ queued: number }>(api('/api/rank/keywords/recheck'), 'POST', { ids });
        onNotice(`${plural(r.queued, 'keyword')} queued for a fresh check.`);
      } else {
        const r = await rtFetch<{ deleted: number }>(api('/api/rank-tracking/keywords'), 'DELETE', { ids });
        onNotice(`${plural(r.deleted, 'keyword')} deleted.`);
      }
      onChanged();
    } catch (e) {
      onNotice((e as Error).message || 'That did not work.', true);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  return (
    <section className="v3-card v3-rise" aria-labelledby="rk-kw-title">
      <div className="rk-kw-head">
        <h2 id="rk-kw-title" className="v3-card-title">Keywords</h2>
        <div className="rk-tools" ref={ref}>
          <label className="rk-filter">
            <V3Icon name="search" size={15} />
            <span className="v3-sr">Filter keywords</span>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter keywords" />
          </label>
          <button type="button" data-owner-only="" className="v3-btn v3-btn-secondary v3-btn-sm" style={{ height: 36 }} onClick={() => setMenu((o) => !o)} aria-haspopup="menu" aria-expanded={menu} disabled={!rows.length}>
            Bulk actions<V3Icon name="chevron-down" size={14} />
          </button>
          {menu && (
            <div className="v3-menu" role="menu" style={{ top: 'calc(100% + 6px)', right: 0 }}>
              <div className="v3-menu-label">{plural(rows.length, 'keyword')} shown</div>
              <button type="button" role="menuitem" className="v3-menu-item" onClick={() => { setMenu(false); downloadCsv(detail.website.domain, rows); }}>Export as CSV</button>
              <button type="button" role="menuitem" className="v3-menu-item" onClick={() => { setMenu(false); setConfirm('recheck'); }}>Check again now</button>
              <div className="v3-menu-sep" />
              <button type="button" role="menuitem" className="v3-menu-item" style={{ color: 'var(--v3-bad)' }} onClick={() => { setMenu(false); setConfirm('delete'); }}>Delete keywords</button>
            </div>
          )}
        </div>
      </div>
      <div className="rk-chips" role="group" aria-label="Show keywords" style={{ marginBottom: 14 }}>
        {chips.map(([c, label]) => (
          <button key={c} type="button" className={'rk-fchip' + (chip === c ? ' on' : '')} aria-pressed={chip === c} onClick={() => { setChip(c); setAll(false); }}>
            {label} <em>{count(c)}</em>
          </button>
        ))}
      </div>
      {rows.length ? (
        <div className="rk-table-wrap">
          <table className="rk-table v3-table">
            <thead><tr><th>Keyword</th><th>Rank</th><th>Change</th><th>Best</th><th>Trend</th><th>Ranking URL</th><th>AI answers</th><th>Checked</th></tr></thead>
            <tbody>{shown.map((k) => <KeywordRow key={k.id} k={k} />)}</tbody>
          </table>
        </div>
      ) : (
        <p className="rk-empty-line">{kws.length ? 'No keywords match.' : 'No keywords yet. Add the searches this website should be found for.'}</p>
      )}
      {rows.length > 0 && (
        <div className="rk-foot">
          <span>Showing {shown.length} of {plural(rows.length, 'keyword')}</span>
          {rows.length > PAGE && <button type="button" className="v3-link-btn" onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
        </div>
      )}
      {confirm && (
        <ConfirmDialog busy={busy} onCancel={() => setConfirm(null)} onConfirm={() => run(confirm)}
          title={confirm === 'delete' ? `Delete ${plural(rows.length, 'keyword')}?` : `Check ${plural(rows.length, 'keyword')} again now?`}
          body={confirm === 'delete' ? 'Their rank history is deleted too. This cannot be undone.' : 'Each check uses rank tracking credits, the same as a scheduled check.'}
          confirm={confirm === 'delete' ? 'Delete keywords' : 'Check again'} />
      )}
    </section>
  );
}

function Wins({ d, onChip }: { d: WebsiteDetail; onChip: (c: Chip) => void }) {
  const s = d.stats;
  if (!s.total) return null;
  const next = s.notRanking > 0
    ? { text: `${plural(s.notRanking, 'keyword is', 'keywords are')} not ranking yet`, chip: 'none' as Chip }
    : s.stale > 0 ? { text: `${plural(s.stale, 'keyword has', 'keywords have')} not been rechecked`, chip: 'stale' as Chip }
      : s.down > 0 ? { text: `${plural(s.down, 'keyword')} moved down`, chip: 'moved' as Chip } : null;
  return (
    <div className="rk-wins v3-rise" data-testid="rk-wins">
      <div className="rk-win"><b>{s.top3}</b><span>{s.top3 === 1 ? 'keyword in the top 3' : 'keywords in the top 3'}</span></div>
      <div className="rk-win"><b>{s.top10} <small style={{ fontSize: 14, color: 'var(--v3-text-3)' }}>of {s.total}</small></b><span>on page 1</span>
        <div className="v3-bar" aria-hidden="true"><i style={{ width: `${(s.top10 / s.total) * 100}%` }} /></div></div>
      {s.avg != null && <div className="rk-win"><b>{s.avg}</b><span>Average position</span></div>}
      <div className="rk-win good"><b>▲ {s.up}</b><span>moved up</span></div>
      {next && (
        <div className="rk-win next">
          <span style={{ fontWeight: 600, color: 'var(--v3-accent)' }}>Next action</span>
          <b>{next.text}</b>
          <button type="button" className="v3-link-btn" style={{ alignSelf: 'flex-start' }} onClick={() => onChip(next.chip)}>See keywords</button>
        </div>
      )}
    </div>
  );
}

export default function WebsitesV3() {
  const { ready, brand, api } = useRankBrand();
  const { refreshBrands } = useBrands();
  const sitesQ = useScopedLoad<{ sites: RankSiteRow[] }>(ready && brand ? api('/api/rank/sites') : null, [brand?.id]);
  const linkQ = useScopedLoad<{ unlinked?: Unlinked[] }>(ready && brand ? api('/api/rank-tracking/websites') : null, [brand?.id]);
  const sites = sitesQ.data?.sites ?? null;
  const [siteId, setSiteId] = React.useState<string | null>(null);
  const site = sites?.find((s) => s.id === siteId) || sites?.[0] || null;
  const detailQ = useScopedLoad<WebsiteDetail>(site ? api(`/api/rank-tracking/websites/${encodeURIComponent(site.id)}?period=last`) : null, [site?.id]);
  const [chip, setChip] = React.useState<Chip>('all');
  const [notice, setNotice] = React.useState<{ text: string; url?: string; bad?: boolean } | null>(null);
  const [dialog, setDialog] = React.useState<'keywords' | 'website' | 'delete' | 'settings' | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const kwRef = React.useRef<HTMLDivElement>(null);

  // A notice written while the selection changes (website settings) outlives the change.
  const keepNotice = React.useRef(false);
  React.useEffect(() => {
    setSiteId(null); setChip('all'); setDialog(null);
    if (keepNotice.current) keepNotice.current = false; else setNotice(null);
  }, [brand?.id]);

  const own = !!brand?.own;
  const reloadAll = React.useCallback(() => {
    sitesQ.reload(); detailQ.reload(); linkQ.reload();
    // An own website's keyword count shows in the switcher.
    if (own) void refreshBrands();
  }, [sitesQ, detailQ, linkQ, own, refreshBrands]);

  if (ready && !brand) return <NoClient title={TITLE} lede={LEDE} />;
  if (sitesQ.error && /client not found/i.test(sitesQ.error)) return <NoClient title={TITLE} lede={LEDE} shared />;

  const detail = detailQ.data && site && detailQ.data.website.id === site.id ? detailQ.data : null;
  const last = detail?.keywords.reduce<string | null>((m, k) => (k.checkedAt && !k.stale && (!m || k.checkedAt > m) ? k.checkedAt : m), null) ?? null;

  async function share() {
    if (!site) return;
    setBusy(site.id);
    setNotice(null);
    try {
      const { url } = await rtFetch<{ url: string }>(api(`/api/rank-tracking/websites/${encodeURIComponent(site.id)}/share`), 'POST');
      let copied = false;
      try { await navigator.clipboard.writeText(url); copied = true; } catch { /* clipboard blocked: show the link */ }
      setNotice({ text: copied ? `Share link for ${site.domain} copied:` : `Share link for ${site.domain}:`, url });
    } catch (e) {
      setNotice({ text: (e as Error).message || 'Could not create the share link.', bad: true });
    } finally {
      setBusy(null);
    }
  }

  async function removeSite() {
    if (!site) return;
    setBusy(site.id);
    try {
      await rtFetch(api(`/api/rank-tracking/websites/${encodeURIComponent(site.id)}`), 'DELETE');
      // Deleting an own website ends its view: the switcher goes back to the last client.
      if (own) keepNotice.current = true;
      setNotice({ text: `${site.domain} deleted.` });
      setDialog(null);
      reloadAll();
    } catch (e) {
      setNotice({ text: (e as Error).message || 'Could not delete the website.', bad: true });
    } finally {
      setBusy(null);
    }
  }

  async function link(u: Unlinked) {
    setBusy(u.id);
    try {
      await rtFetch(api(`/api/rank-tracking/websites/${encodeURIComponent(u.id)}/link`), 'POST');
      setNotice({ text: `${u.domain} is now linked to ${brand?.name}.` });
      reloadAll();
    } catch (e) {
      setNotice({ text: (e as Error).message || 'Could not link the website.', bad: true });
    } finally {
      setBusy(null);
    }
  }

  const pickChip = (c: Chip) => { setChip(c); kwRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };

  return (
    <div className="v3-page v3-ov" data-testid="rk-websites">
      <RankHeader title={TITLE} brand={brand} lede={brand?.own ? OWN_LEDE : LEDE}
        actions={site ? <>
          {last && <span className="rk-when"><span className="v3-dot" aria-hidden="true" />Last check {fmtWhen(last)}</span>}
          <button type="button" className="v3-btn v3-btn-secondary" disabled={!detail?.keywords.length} onClick={() => detail && downloadCsv(detail.website.domain, detail.keywords)}>
            <V3Icon name="download" size={16} />Export
          </button>
          <button type="button" data-owner-only="" className="v3-btn v3-btn-primary" onClick={() => setDialog('keywords')}><V3Icon name="plus" size={16} />Add keywords</button>
        </> : undefined} />

      {notice && (
        <p role="status" className={'rk-msg ' + (notice.bad ? 'bad' : 'good')} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span>{notice.text}</span>
          {notice.url && <a href={notice.url} target="_blank" rel="noreferrer">{notice.url}</a>}
          <button type="button" className="v3-link-btn" style={{ marginLeft: 'auto' }} onClick={() => setNotice(null)}>Dismiss</button>
        </p>
      )}

      {sitesQ.error && !/client not found/i.test(sitesQ.error) && <ErrorCard text={sitesQ.error} onRetry={reloadAll} />}
      {!sites && !sitesQ.error && <Skeleton />}

      {sites && !sites.length && brand && !brand.own && (
        <EmptyWebsite brand={brand} unlinked={linkQ.data?.unlinked || []} onAdd={() => setDialog('website')} onLink={link} busy={busy} />
      )}

      {sites && sites.length > 1 && (
        <div className="rk-chips" role="group" aria-label={`${brand?.name} websites`}>
          {sites.map((s) => (
            <button key={s.id} type="button" className={'rk-fchip' + (site?.id === s.id ? ' on' : '')} aria-pressed={site?.id === s.id} onClick={() => { setSiteId(s.id); setChip('all'); }}>{s.domain}</button>
          ))}
        </div>
      )}

      {detail && <Wins d={detail} onChip={pickChip} />}
      {site && <SiteCard site={site} busy={busy === site.id} onAdd={() => setDialog('keywords')} onShare={share} onDelete={() => setDialog('delete')} onSettings={() => setDialog('settings')} />}
      {site && detailQ.error && <ErrorCard text={detailQ.error} onRetry={detailQ.reload} />}
      {site && !detail && !detailQ.error && <div className="v3-skel" style={{ height: 320 }} aria-busy="true" />}
      <div ref={kwRef} style={{ scrollMarginTop: 120 }}>
        {detail && <KeywordSection detail={detail} api={api} chip={chip} setChip={setChip} onChanged={reloadAll} onNotice={(text, bad) => setNotice({ text, bad })} />}
      </div>
      {site && detail && detail.comparison.comparedTo && (
        <p className="rk-empty-line">Changes compare each keyword with its previous check. Keywords that were not rechecked keep their last rank and show no change. <Link href="/dashboard/rank-tracking/overview" className="v3-link">Open the overview</Link></p>
      )}

      {dialog === 'keywords' && brand && site && (
        <AddKeywordsDialog brand={brand} site={site} api={api} city={usualCity(detail?.keywords || [])} onClose={() => setDialog(null)}
          onAdded={(msg) => { setDialog(null); setNotice({ text: msg }); reloadAll(); }} />
      )}
      {dialog === 'website' && brand && (
        <AddWebsiteDialog brand={brand} api={api} onClose={() => setDialog(null)} onAdded={() => { setDialog(null); setNotice({ text: 'Website added. Add its keywords next.' }); reloadAll(); }} />
      )}
      {dialog === 'settings' && brand && site && (
        <SiteSettingsDialog brand={brand} site={site} api={api} onClose={() => setDialog(null)}
          onSaved={(text) => { keepNotice.current = true; setDialog(null); setNotice({ text }); }} />
      )}
      {dialog === 'delete' && site && (
        <ConfirmDialog busy={busy === site.id} onCancel={() => setDialog(null)} onConfirm={removeSite}
          title={`Delete ${site.domain}?`} body="This stops tracking the website and deletes its keywords and rank history. This cannot be undone." confirm="Delete website" />
      )}
    </div>
  );
}
