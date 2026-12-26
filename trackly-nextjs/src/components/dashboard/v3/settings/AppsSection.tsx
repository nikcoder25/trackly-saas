'use client';
/**
 * Settings > Connected apps. Account-wide.
 *
 * Everything the old Account page offered for AI apps and data, in one
 * place: apps signed in over OAuth (method 1) with Disconnect, personal API
 * keys (method 2) with Create key, setup snippets and Delete, and the data
 * export. Disconnect and Delete sit in a "..." menu and ask first.
 */

import { PlanLockNote } from '@/components/PlanLockNote';
import * as React from 'react';
import { useBrands } from '@/contexts/BrandContext';
import { sendJson, Confirm, Seg, useNote, useClient } from '../pa/common';
import { SectionHead, MoreMenu, SkeletonCards, fmtDay, copyText } from './ui';

interface App { clientId: string; name: string; connectedAt: string; lastUsedAt: string | null; redirectHost?: string | null; registeredAt?: string }
interface Key { id: string; name: string; hint: string; createdAt: string; lastUsedAt: string | null }
type Tool = 'claude-code' | 'cursor' | 'vscode' | 'other';

const PLACEHOLDER = 'YOUR_API_KEY';
function snippet(tool: Tool, url: string, key: string): string {
  switch (tool) {
    case 'claude-code': return `claude mcp add --transport http livesov ${url} \\\n  --header "Authorization: Bearer ${key}"`;
    case 'cursor': return JSON.stringify({ mcpServers: { livesov: { url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);
    case 'vscode': return JSON.stringify({ servers: { livesov: { type: 'http', url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);
    default: return `Server URL:  ${url}\nTransport:   Streamable HTTP\nHeader:      Authorization: Bearer ${key}`;
  }
}
const WHERE: Record<Tool, string> = {
  'claude-code': 'Run this in your terminal.',
  cursor: 'In Cursor open Settings, MCP, Add new server, or paste into ~/.cursor/mcp.json.',
  vscode: 'Paste into .vscode/mcp.json in your project (VS Code with Copilot agent mode).',
  other: 'Use these details in any app that supports remote MCP servers with a custom header.',
};

function download(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

export default function AppsSection() {
  const { brands } = useBrands();
  const client = useClient();
  const note = useNote();
  const [apps, setApps] = React.useState<App[] | null>(null);
  const [keys, setKeys] = React.useState<Key[] | null>(null);
  const [max, setMax] = React.useState(10);
  const [origin, setOrigin] = React.useState('');
  const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [fresh, setFresh] = React.useState<string | null>(null);
  const [tool, setTool] = React.useState<Tool>('claude-code');
  const [confirm, setConfirm] = React.useState<null | { kind: 'app'; app: App } | { kind: 'key'; key: Key }>(null);
  const [cBusy, setCBusy] = React.useState(false);
  const [cErr, setCErr] = React.useState<string | null>(null);

  React.useEffect(() => { setOrigin(window.location.origin); }, []);
  const [restLock, setRestLock] = React.useState('');
  const loadApps = React.useCallback(() => {
    fetch('/api/oauth/connections', { credentials: 'include', cache: 'no-store' }).then(r => (r.ok ? r.json() : null))
      .then(d => setApps(d?.apps || [])).catch(() => setApps([]));
  }, []);
  const loadKeys = React.useCallback(() => {
    fetch('/api/api-keys', { credentials: 'include', cache: 'no-store' }).then(r => (r.ok ? r.json() : null))
      .then(d => { setKeys(d?.keys || []); if (d?.max) setMax(d.max); setRestLock(d?.restLock || ''); }).catch(() => setKeys([]));
  }, []);
  React.useEffect(() => { loadApps(); loadKeys(); }, [loadApps, loadKeys]);

  const url = `${origin || 'https://livesov.com'}/api/mcp`;
  const code = snippet(tool, url, fresh || PLACEHOLDER);
  const copy = async (t: string, what: string) => note.show((await copyText(t)) ? `${what} copied.` : 'Copy failed. Select the text and copy it by hand.', false);

  const create = async () => {
    setBusy(true);
    try { const d = await sendJson<{ key: string }>('/api/api-keys', 'POST', { name }); setFresh(d.key); setName(''); loadKeys(); }
    catch (e) { note.show((e as Error).message, true); }
    setBusy(false);
  };
  const doConfirm = async () => {
    if (!confirm) return;
    setCBusy(true); setCErr(null);
    try {
      if (confirm.kind === 'app') { await sendJson(`/api/oauth/connections/${encodeURIComponent(confirm.app.clientId)}`, 'DELETE'); loadApps(); note.show('App disconnected.'); }
      else { await sendJson(`/api/api-keys/${encodeURIComponent(confirm.key.id)}`, 'DELETE'); loadKeys(); note.show('Key deleted. Apps using it stop working right away.'); }
      setConfirm(null);
    } catch (e) { setCErr((e as Error).message); }
    setCBusy(false);
  };

  const exportClient = async (format: 'json' | 'csv') => {
    if (!client.id) { note.show('Pick a client first.', true); return; }
    try {
      const d = await sendJson<{ brand: Record<string, unknown> }>(`/api/export/brand/${encodeURIComponent(client.id)}`, 'GET');
      const b = d.brand || {};
      if (format === 'json') download(`client-${client.id}.json`, JSON.stringify(b, null, 2), 'application/json');
      else {
        const rows = [['Field', 'Value'], ['Name', String(b.name || '')], ['Industry', String(b.industry || '')], ['City', String(b.city || '')]];
        download(`client-${client.id}.csv`, rows.map(r => r.map(c => `"${c.replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
      }
      note.show(`Exported as ${format.toUpperCase()}.`);
    } catch (e) { note.show((e as Error).message, true); }
  };
  const exportAll = async () => {
    const res = await Promise.allSettled(brands.map(b => sendJson<{ brand: unknown }>(`/api/export/brand/${encodeURIComponent(b.id)}`, 'GET')));
    const ok = res.filter((r): r is PromiseFulfilledResult<{ brand: unknown }> => r.status === 'fulfilled' && !!r.value?.brand).map(r => r.value.brand);
    if (!ok.length) { note.show('No clients could be exported.', true); return; }
    download('all-clients.json', JSON.stringify(ok, null, 2), 'application/json');
    const failed = res.length - ok.length;
    note.show(failed ? `Exported ${ok.length} clients (${failed} failed).` : `Exported ${ok.length} clients.`);
  };

  // Same name twice (two Claude sign-ins): say where each signs in from.
  const dupNames = new Set((apps || []).map(a => a.name).filter((n, i, all) => all.indexOf(n) !== i));
  // Same name and same sign-in host too: add when each registered and the end
  // of its stored client id, so the rows still differ.
  const sameKey = (a: App) => `${a.name}\u0000${a.redirectHost || ''}`;
  const dupKeys = new Set((apps || []).map(sameKey).filter((k, i, all) => all.indexOf(k) !== i));
  const subLine = (a: App) => {
    const parts: string[] = [];
    if (a.redirectHost) parts.push(`Signs in through ${a.redirectHost}`);
    if (dupKeys.has(sameKey(a))) {
      if (a.registeredAt) parts.push(`registered ${fmtDay(a.registeredAt)}`);
      parts.push(`ID ending ${a.clientId.slice(-4)}`);
    }
    const line = parts.join(', ');
    return line.charAt(0).toUpperCase() + line.slice(1);
  };

  return (
    <>
      <SectionHead title="Connected apps" lede="Apps linked to your Livesov account. For your whole account, all clients." />

      <section className="st-card" aria-label="Apps">
        <h3>Apps</h3>
        <p className="st-help">Claude, ChatGPT and other AI apps signed in to Livesov. They can read and change your data for every client.</p>
        {apps == null ? <SkeletonCards label="Loading apps" n={1} /> : apps.length === 0 ? <p className="st-help">No apps connected yet.</p> : (
          <div className="st-table-wrap">
            <table className="st-table" data-testid="st-apps-table">
              <thead><tr><th>App</th><th>Connected</th><th>Last used</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {apps.map(a => (
                  <tr key={a.clientId}>
                    <td>
                      <div className="st-list-main"><b>{a.name}</b>
                        {dupNames.has(a.name) && subLine(a) && <span className="st-list-sub" data-testid="st-app-sub">{subLine(a)}</span>}
                      </div>
                    </td>
                    <td>{fmtDay(a.connectedAt)}</td>
                    <td>{a.lastUsedAt ? fmtDay(a.lastUsedAt) : 'Not used yet'}</td>
                    <td className="act"><MoreMenu label={`More for ${a.name}, connected ${fmtDay(a.connectedAt)}`} items={[{ label: 'Disconnect', danger: true, onSelect: () => { setCErr(null); setConfirm({ kind: 'app', app: a }); } }]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <details className="st-details">
          <summary>Connect an app by signing in (claude.ai, Claude Desktop, ChatGPT)</summary>
          <ol className="st-steps">
            <li>Add a custom connector with this address:
              <div className="st-keybox" style={{ marginTop: 6 }}><code>{url}</code><button type="button" className="v3-btn v3-btn-secondary st-btn-sm" onClick={() => copy(url, 'Address')}>Copy address</button></div>
            </li>
            <li>Claude: Settings, Connectors, Add custom connector. ChatGPT: Settings, Apps and Connectors, Create (developer mode).</li>
            <li>Sign in to Livesov when the app asks. It then shows up in the list above.</li>
          </ol>
        </details>
      </section>

      <section className="st-card" aria-label="API keys">
        <div className="st-card-head"><h3>API keys</h3><span className="st-help st-right">{keys ? `${keys.length} of ${max}` : ''}</span></div>
        <p className="st-help">For Claude Code, Cursor, VS Code and scripts. A key works like a password for your account, so keep it private.</p>
        {restLock && <PlanLockNote text={`Keys connect AI apps on your plan. Calling the REST API from scripts is locked: ${restLock}`} />}
        <div className="st-row">
          <input className="st-in" style={{ flex: '1 1 220px', width: 'auto' }} aria-label="Key name" placeholder="Key name, for example Claude on my laptop" value={name} maxLength={60}
            onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !busy) create(); }} />
          <button type="button" className="v3-btn v3-btn-primary" onClick={create} disabled={busy || (keys != null && keys.length >= max)}>{busy ? 'Creating' : 'Create key'}</button>
        </div>
        {keys != null && keys.length >= max && <p className="st-help">You have {max} keys, the most allowed. Delete one to create another.</p>}
        {fresh && (
          <div className="st-fresh" role="status">
            <b>Copy your key now. You will not see it again.</b>
            <div className="st-keybox"><code>{fresh}</code><button type="button" className="v3-btn v3-btn-secondary st-btn-sm" onClick={() => copy(fresh, 'Key')}>Copy key</button></div>
            <button type="button" className="st-linkbtn" style={{ alignSelf: 'flex-start' }} onClick={() => setFresh(null)}>I saved it, hide the key</button>
          </div>
        )}
        {keys == null ? <SkeletonCards label="Loading keys" n={1} /> : keys.length === 0 ? <p className="st-help">No keys yet.</p> : (
          <div className="st-table-wrap">
            <table className="st-table" data-testid="st-keys-table">
              <thead><tr><th>Key</th><th>Created</th><th>Last used</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {keys.map(k => (
                  <tr key={k.id}>
                    <td><div className="st-list-main"><b>{k.name}</b><span className="st-list-sub"><code>{k.hint}</code></span></div></td>
                    <td>{fmtDay(k.createdAt)}</td>
                    <td>{k.lastUsedAt ? fmtDay(k.lastUsedAt) : 'Never used'}</td>
                    <td className="act"><MoreMenu label={`More for key ${k.name}`} items={[{ label: 'Delete', danger: true, onSelect: () => { setCErr(null); setConfirm({ kind: 'key', key: k }); } }]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <details className="st-details">
          <summary>Set up an app with a key</summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
            <div style={{ maxWidth: '100%', overflowX: 'auto' }}>
              <Seg label="App" value={tool} onChange={setTool} options={[
                { value: 'claude-code', label: 'Claude Code' }, { value: 'cursor', label: 'Cursor' }, { value: 'vscode', label: 'VS Code' }, { value: 'other', label: 'Other' },
              ]} />
            </div>
            <p className="st-help">{WHERE[tool]}{!fresh && ` Replace ${PLACEHOLDER} with your key.`}</p>
            <div className="st-code"><pre><code>{code}</code></pre></div>
            <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => copy(code, 'Setup')}>Copy</button>
          </div>
        </details>
      </section>

      <section className="st-card" aria-label="Your data">
        <h3>Your data</h3>
        <p className="st-help">Download what Livesov stores for a client, or for every client at once.</p>
        <div className="st-row">
          <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" onClick={() => exportClient('json')} disabled={!client.id}>Export {client.name || 'client'} (JSON)</button>
          <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" onClick={() => exportClient('csv')} disabled={!client.id}>Export {client.name || 'client'} (CSV)</button>
          <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" onClick={exportAll} disabled={!brands.length}>Export all clients</button>
        </div>
        <p className="st-help">Importing a client is not available yet.</p>
      </section>

      {confirm?.kind === 'app' && (
        <Confirm title={`Disconnect ${confirm.app.name}?`} danger confirmLabel="Disconnect" busy={cBusy} error={cErr}
          body={<p>{confirm.app.name}, connected {fmtDay(confirm.app.connectedAt)}, loses access right away. You can connect it again later.</p>}
          onConfirm={doConfirm} onClose={() => setConfirm(null)} />
      )}
      {confirm?.kind === 'key' && (
        <Confirm title={`Delete the key "${confirm.key.name}"?`} danger confirmLabel="Delete key" busy={cBusy} error={cErr}
          body={<p>Apps using it stop working right away. This cannot be undone.</p>}
          onConfirm={doConfirm} onClose={() => setConfirm(null)} />
      )}
      {note.el}
    </>
  );
}
