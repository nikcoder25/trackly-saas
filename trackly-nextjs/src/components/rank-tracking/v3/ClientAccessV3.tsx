'use client';
/**
 * Rank tracking, Client access tab (v3): the picked client's read-only
 * logins and share links, a preview of what they see, and the agency
 * branding those pages use.
 */
import { PlanLockNote } from '@/components/PlanLockNote';
import React from 'react';
import type { RankSiteRow, WebsiteDetail } from '@/lib/rank-tracking/types';
import { V3Icon } from '@/components/dashboard/v3/icons';
import { useRankBrand, useScopedLoad, rtFetch, RankHeader, NoClient, ErrorCard, Skeleton, Dialog, RankBadge, fmtDay, type RankBrand } from './common';

const TITLE = 'Client access';
const LEDE = 'Give each client their own read-only login with your branding, showing only their keywords.';

interface ClientDto { id: string; name: string; email: string | null; scope: 'websites' | 'groups' | 'starred'; status: string; lastLoginAt: string | null; createdAt: string; sees: string }
interface SitesResp { websites: { id: string; domain: string }[]; groups: { id: string; name: string; websiteId: string }[] }
interface BrandingResp { agencyName: string; logoUrl: string; logoSrc?: string; primaryColor: string; customDomain: string; slackConnected: boolean; planLock?: string }

function AddLoginDialog({ brand, sites, api, onClose, onCreated }: { brand: RankBrand; sites: SitesResp; api: (p: string) => string; onClose: () => void; onCreated: () => void }) {
  const [name, setName] = React.useState(brand.name);
  const [email, setEmail] = React.useState('');
  const [scope, setScope] = React.useState<'websites' | 'groups' | 'starred'>('websites');
  const [groups, setGroups] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [url, setUrl] = React.useState('');
  const [copied, setCopied] = React.useState(false);

  async function submit() {
    setError('');
    if (!name.trim()) { setError('Enter the client name.'); return; }
    if (scope === 'groups' && !groups.size) { setError('Pick at least one group.'); return; }
    setBusy(true);
    try {
      const r = await rtFetch<{ url: string }>(api('/api/rank-tracking/clients'), 'POST', {
        name: name.trim(), email: email.trim() || null, scope, websiteIds: scope === 'groups' ? [] : sites.websites.map((w) => w.id), groupIds: scope === 'groups' ? [...groups] : [],
      });
      setUrl(r.url);
      onCreated();
    } catch (err) {
      setError((err as Error).message || 'Could not add the login.');
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); }
  }

  if (url) {
    return (
      <Dialog title="Login added" labelId="rk-login-done" onClose={onClose}
        footer={<button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Done</button>}>
        <p style={{ margin: 0, fontSize: 14, color: 'var(--v3-text-2)' }}>This is their login link. It is shown only now, so copy it before you close this window.{email.trim() ? ' We also emailed it to them.' : ''}</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input className="rk-input" readOnly value={url} aria-label="Client link" onFocus={(e) => e.target.select()} style={{ flex: '1 1 240px' }} />
          <button type="button" className="v3-btn v3-btn-primary" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={`Add a login for ${brand.name}`} labelId="rk-login" onClose={onClose} busy={busy}
      footer={<>
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="v3-btn v3-btn-primary" onClick={submit} disabled={busy}>{busy ? 'Adding...' : 'Add login'}</button>
      </>}>
      <label className="rk-field">Client name<input className="rk-input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
      <label className="rk-field">Email <small>Optional. We send them the link.</small>
        <input className="rk-input" type="email" value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} placeholder="owner@client.com" />
      </label>
      <div className="rk-field">
        They can see
        <div className="v3-seg" role="radiogroup" aria-label="They can see" style={{ alignSelf: 'flex-start', flexWrap: 'wrap' }}>
          {([['websites', 'All keywords'], ['starred', 'Starred only'], ['groups', 'Some groups']] as const).map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={scope === v} className={scope === v ? 'on' : ''} onClick={() => setScope(v)} disabled={v === 'groups' && !sites.groups.length}>{l}</button>
          ))}
        </div>
        <small>{sites.websites.map((w) => w.domain).join(', ')}</small>
      </div>
      {scope === 'groups' && (
        <div className="rk-field">Groups
          {sites.groups.map((g) => (
            <label key={g.id} className="rk-check"><input type="checkbox" checked={groups.has(g.id)} onChange={(e) => setGroups((s) => { const n = new Set(s); if (e.target.checked) n.add(g.id); else n.delete(g.id); return n; })} />{g.name}</label>
          ))}
        </div>
      )}
      {error && <p role="alert" className="rk-msg bad">{error}</p>}
    </Dialog>
  );
}

function Preview({ b, site, detail }: { b: BrandingResp | null; site: RankSiteRow | null; detail: WebsiteDetail | null }) {
  const top = (detail?.keywords || []).filter((k) => k.rank != null).sort((x, y) => (x.rank as number) - (y.rank as number)).slice(0, 3);
  return (
    <section className="v3-card v3-rise" aria-labelledby="rk-preview">
      <div className="v3-card-head"><div><h2 id="rk-preview" className="v3-card-title">What your client sees</h2></div><span className="v3-pill">Read-only</span></div>
      <div className="rk-preview">
        <div className="rk-preview-top" style={{ borderTop: `4px solid ${b?.primaryColor || '#4f46e5'}` }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span className="rk-logo-slot">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {b?.logoUrl ? <img src={b.logoSrc || b.logoUrl} alt={b.agencyName || 'Agency logo'} /> : <V3Icon name="user" size={16} />}
            </span>
            <b style={{ fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b?.agencyName || 'Your agency'}</b>
          </span>
          <span className="v3-dim" style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{site?.domain || 'No website yet'}</span>
        </div>
        <div className="rk-preview-body">
          <div className="rk-mini-tiles">
            <div className="v3-tile"><div className="v3-tile-k">Top 10</div><div className="v3-tile-v">{detail ? detail.stats.top10 : '-'}</div></div>
            <div className="v3-tile"><div className="v3-tile-k">Moved up</div><div className="v3-tile-v">{detail ? detail.stats.up : '-'}</div></div>
            <div className="v3-tile"><div className="v3-tile-k">AI share</div><div className="v3-tile-v">{detail?.sov != null ? `${detail.sov}%` : '-'}</div></div>
          </div>
          {top.length ? (
            <ul className="rk-list">{top.map((k) => <li key={k.id}><span className="grow"><b>{k.keyword}</b></span><RankBadge rank={k.rank} /></li>)}</ul>
          ) : <p className="rk-empty-line">Their top keywords show here after the first check.</p>}
        </div>
      </div>
    </section>
  );
}

function Branding({ b, onSaved }: { b: BrandingResp | null; onSaved: () => void }) {
  const [agencyName, setAgencyName] = React.useState('');
  const [logoUrl, setLogoUrl] = React.useState('');
  const [color, setColor] = React.useState('#4f46e5');
  const [domain, setDomain] = React.useState('');
  const [slack, setSlack] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [msg, setMsg] = React.useState<{ text: string; bad?: boolean } | null>(null);
  React.useEffect(() => {
    if (!b) return;
    setAgencyName(b.agencyName || '');
    setLogoUrl(b.logoUrl || '');
    setColor(b.primaryColor || '#4f46e5');
    setDomain(b.customDomain || '');
  }, [b]);

  async function save(slackWebhook: string) {
    setMsg(null);
    if (logoUrl.trim() && !/^https:\/\/\S+$/.test(logoUrl.trim())) { setMsg({ text: 'The logo URL must start with https://', bad: true }); return; }
    if (slackWebhook && slackWebhook !== 'remove' && !/^https:\/\/hooks\.slack\.com\/\S+$/.test(slackWebhook)) { setMsg({ text: 'The Slack webhook must start with https://hooks.slack.com/', bad: true }); return; }
    const d = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (d && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) { setMsg({ text: 'Enter the domain like rankings.youragency.com', bad: true }); return; }
    setSaving(true);
    try {
      await rtFetch('/api/rank-tracking/branding', 'PUT', { agencyName: agencyName.trim(), logoUrl: logoUrl.trim(), primaryColor: color, customDomain: d, slackWebhook });
      setSlack('');
      setMsg({ text: slackWebhook === 'remove' ? 'Slack removed.' : 'Branding saved.' });
      onSaved();
    } catch (err) {
      setMsg({ text: (err as Error).message || 'Could not save.', bad: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="v3-card v3-rise" id="branding" aria-labelledby="rk-branding" onSubmit={(e) => { e.preventDefault(); save(slack.trim()); }} style={{ display: 'flex', flexDirection: 'column', gap: 14, scrollMarginTop: 120 }}>
      <div>
        <h2 id="rk-branding" className="v3-card-title">Branding</h2>
        <p className="v3-card-sub">Used on every client login, share link and report.</p>
      </div>
      <PlanLockNote text={b?.planLock} />
      <div className="rk-form-row">
        <label className="rk-field">Agency name<input className="rk-input" value={agencyName} maxLength={80} onChange={(e) => setAgencyName(e.target.value)} /></label>
        <label className="rk-field">Brand color
          <span style={{ display: 'flex', gap: 8 }}>
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Pick the brand color" style={{ width: 46, height: 42, border: 0, padding: 0, background: 'transparent' }} />
            <input className="rk-input" value={color} maxLength={7} onChange={(e) => setColor(e.target.value)} aria-label="Brand color hex" />
          </span>
        </label>
      </div>
      <label className="rk-field">Logo URL<input className="rk-input" type="url" value={logoUrl} maxLength={500} onChange={(e) => setLogoUrl(e.target.value)} placeholder="https://youragency.com/logo.png" /></label>
      <label className="rk-field">Custom domain
        <input className="rk-input" value={domain} maxLength={200} onChange={(e) => setDomain(e.target.value)} placeholder="rankings.youragency.com" />
        <small>Point a CNAME record at the app host, then add the domain in DigitalOcean.</small>
      </label>
      <label className="rk-field">
        <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>Slack webhook URL for alerts {b?.slackConnected && <span className="v3-pill good">Connected</span>}</span>
        <input className="rk-input" type="url" value={slack} maxLength={500} onChange={(e) => setSlack(e.target.value)} placeholder="https://hooks.slack.com/..." />
        <small>{b?.slackConnected ? 'Leave blank to keep the saved webhook.' : 'Paste an incoming webhook from your Slack app.'}</small>
      </label>
      {msg && <p role={msg.bad ? 'alert' : 'status'} className={'rk-msg ' + (msg.bad ? 'bad' : 'good')}>{msg.text}</p>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="submit" className="v3-btn v3-btn-secondary" disabled={saving || !b}>{saving ? 'Saving...' : 'Save branding'}</button>
        {b?.slackConnected && <button type="button" className="v3-btn v3-btn-secondary" onClick={() => save('remove')} disabled={saving}>Remove Slack</button>}
      </div>
    </form>
  );
}

/** `embedded`: drawn inside Settings > Client access, under the people with full access. */
const hasSiteNow = (d: SitesResp | null | undefined) => !!d?.websites.length;

export default function ClientAccessV3({ embedded = false }: { embedded?: boolean } = {}) {
  const { ready, brand, api } = useRankBrand();
  const q = useScopedLoad<{ clients: ClientDto[] }>(ready && brand ? api('/api/rank-tracking/clients') : null, [brand?.id]);
  const sq = useScopedLoad<SitesResp>(ready && brand ? api('/api/rank-tracking/websites') : null, [brand?.id]);
  const siteQ = useScopedLoad<{ sites: RankSiteRow[] }>(ready && brand ? api('/api/rank/sites') : null, [brand?.id]);
  const site = siteQ.data?.sites[0] || null;
  const detailQ = useScopedLoad<WebsiteDetail>(site ? api(`/api/rank-tracking/websites/${encodeURIComponent(site.id)}?period=last`) : null, [site?.id]);
  const bq = useScopedLoad<BrandingResp>(ready ? '/api/rank-tracking/branding' : null);
  const [adding, setAdding] = React.useState(false);
  const [revoking, setRevoking] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<ClientDto | null>(null);
  const [msg, setMsg] = React.useState<{ text: string; bad?: boolean } | null>(null);

  React.useEffect(() => { setAdding(false); setMsg(null); }, [brand?.id]);

  if (embedded && (!brand || (q.error && /client not found/i.test(q.error)))) return null;
  if (ready && !brand) return <NoClient title={TITLE} lede={LEDE} />;
  if (q.error && /client not found/i.test(q.error)) return <NoClient title={TITLE} lede={LEDE} shared />;
  const addBtn = <button type="button" className={embedded && !brand?.own ? 'v3-btn v3-btn-secondary' : 'v3-btn v3-btn-primary'} onClick={() => setAdding(true)} disabled={!hasSiteNow(sq.data)} title={hasSiteNow(sq.data) ? undefined : 'Add this client\'s website first'}><V3Icon name="plus" size={16} />Add login</button>;
  const hasSite = !!sq.data?.websites.length;

  async function revoke(c: ClientDto) {
    setRevoking(c.id);
    try {
      await rtFetch(api(`/api/rank-tracking/clients/${encodeURIComponent(c.id)}`), 'DELETE');
      setMsg({ text: `${c.name} can no longer sign in.` });
      setConfirm(null);
      q.reload();
    } catch (err) {
      setMsg({ text: (err as Error).message || 'Could not revoke access.', bad: true });
    } finally {
      setRevoking(null);
    }
  }

  return (
    <div className="v3-page v3-ov" data-testid="rk-clients">
      {embedded && !brand?.own ? (
        <header className="rk-head" data-testid="rk-clients-head">
          <div className="rk-head-copy">
            <h2 className="st-h2" style={{ margin: 0 }}>Keyword-only links</h2>
            <p className="rk-lede">The older kind of access: a private link, no password, that shows Google rank keywords only. Links you already sent keep working.</p>
          </div>
          <div className="rk-actions">{addBtn}</div>
        </header>
      ) : (
        <RankHeader title={TITLE} brand={brand} lede={brand?.own ? 'Give someone a read-only login with your branding, showing only this website\'s keywords.' : LEDE} actions={addBtn} />
      )}
      {msg && <p role={msg.bad ? 'alert' : 'status'} className={'rk-msg ' + (msg.bad ? 'bad' : 'good')}>{msg.text}</p>}
      {q.error && <ErrorCard text={q.error} onRetry={q.reload} />}
      {!q.data && !q.error && <Skeleton rows={1} />}
      {q.data && (
        <section className="v3-card v3-rise" aria-labelledby="rk-logins">
          <div className="v3-card-head"><div><h2 id="rk-logins" className="v3-card-title">Logins and share links</h2></div></div>
          <PlanLockNote text={(q.data as { planLock?: string }).planLock} />
          {!hasSite && sq.data && <p className="rk-empty-line">Add this client&apos;s website on the Websites tab first. Logins show its rankings.</p>}
          {q.data.clients.length ? (
            <div className="rk-table-wrap" style={embedded ? { overflowX: 'auto', maxWidth: '100%', position: 'relative' } : undefined}>
              <table className="rk-table rk-table-sm v3-table">
                <thead><tr><th>Client</th><th>Can see</th><th>Last login</th><th>Access</th><th><span className="v3-sr">Revoke</span></th></tr></thead>
                <tbody>
                  {q.data.clients.map((c) => (
                    <tr key={c.id}>
                      <td className="rk-wide rk-kw" data-label="Client"><b>{c.name}</b>{c.email && <small>{c.email}</small>}</td>
                      <td data-label="Can see">{c.sees || '-'}</td>
                      <td data-label="Last login">{c.lastLoginAt ? fmtDay(c.lastLoginAt) : 'Never'}</td>
                      <td data-label="Access"><span className={'v3-pill ' + (c.status === 'active' ? 'good' : '')}>● {c.status === 'active' ? 'Active' : 'Invited'}</span></td>
                      <td style={{ textAlign: 'right' }}><button type="button" className="v3-btn v3-btn-secondary v3-btn-sm" onClick={() => setConfirm(c)} disabled={revoking === c.id} aria-label={`Revoke access for ${c.name}`}>Revoke</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : hasSite ? <p className="rk-empty-line">No logins yet. Add one, or copy a share link from the Websites tab.</p> : null}
        </section>
      )}
      <div className="rk-cols">
        <Preview b={bq.data} site={site} detail={detailQ.data} />
        <Branding b={bq.data} onSaved={bq.reload} />
      </div>
      {bq.error && <ErrorCard text={bq.error} onRetry={bq.reload} />}
      {adding && brand && sq.data && <AddLoginDialog brand={brand} sites={sq.data} api={api} onClose={() => setAdding(false)} onCreated={q.reload} />}
      {confirm && (
        <Dialog title={`Revoke access for ${confirm.name}?`} labelId="rk-revoke" onClose={() => setConfirm(null)} busy={revoking === confirm.id}
          footer={<>
            <button type="button" className="v3-btn v3-btn-secondary" onClick={() => setConfirm(null)}>Cancel</button>
            <button type="button" className="v3-btn v3-btn-dark" style={{ background: 'var(--v3-bad)' }} onClick={() => revoke(confirm)} disabled={revoking === confirm.id}>Revoke</button>
          </>}>
          <p style={{ margin: 0, fontSize: 14, color: 'var(--v3-text-2)' }}>Their link stops working at once.</p>
        </Dialog>
      )}
    </div>
  );
}
