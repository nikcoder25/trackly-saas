'use client';
/**
 * Settings > Team access: share chosen clients with a person who already has
 * a Livesov account. View only. Reads /api/team, writes /api/team/invite
 * (add, or change the client list) and /api/team/:id (remove). No email is sent.
 */

import * as React from 'react';
import { useBrands } from '@/contexts/BrandContext';
import { useScopedJson, sendJson, Dialog, Confirm, ErrorCard, useNote } from '../pa/common';
import { SectionHead, SkeletonCards } from './ui';

interface Member { id: number; email: string; name: string | null; role: string; brand_ids: string[] | null }
interface Client { id: string; name: string }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function ShareDialog({ member, clients, onClose, onSave }: {
  member: Member | null; clients: Client[]; onClose: () => void; onSave: (email: string, role: string, brandIds: string[]) => Promise<string | null>;
}) {
  const [email, setEmail] = React.useState(member?.email ?? '');
  const [picked, setPicked] = React.useState<Set<string>>(() => new Set(member ? member.brand_ids ?? clients.map(c => c.id) : []));
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  // Only clients that still exist: a deleted one may still be in the saved list.
  const ids = clients.filter(c => picked.has(c.id)).map(c => c.id);
  const ok = EMAIL_RE.test(email.trim()) && ids.length > 0;
  const toggle = (id: string) => setPicked(p => { const n = new Set(p); if (!n.delete(id)) n.add(id); return n; });
  return (
    <Dialog title={member ? `Clients ${member.email} can see` : 'Share clients'} onClose={onClose}>
      <form onSubmit={async e => {
        e.preventDefault();
        if (!ok || busy) return;
        setBusy(true); setErr(null);
        const r = await onSave(email.trim(), member?.role ?? 'viewer', ids);
        setBusy(false);
        if (r) setErr(r);
      }}>
        <div className="pa-dialog-body">
          {!member && (
            <label className="st-field">Email of their Livesov account
              <input className="st-in" type="email" autoComplete="off" value={email} onChange={e => setEmail(e.target.value)} data-testid="tm-email" />
            </label>
          )}
          <fieldset style={{ border: 0, padding: 0, margin: 0, maxHeight: 300, overflowY: 'auto' }}>
            <legend className="st-help">{ids.length} of {clients.length} clients picked</legend>
            {clients.map(c => (
              <label key={c.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '7px 0' }}>
                <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} />{c.name}
              </label>
            ))}
          </fieldset>
        </div>
        {err && <p className="pa-err" role="alert">{err}</p>}
        <div className="pa-dialog-actions">
          <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="v3-btn v3-btn-primary pa-dialog-primary" disabled={!ok || busy} data-testid="tm-save">{busy ? 'Saving' : member ? 'Save' : 'Share'}</button>
        </div>
      </form>
    </Dialog>
  );
}

export default function TeamSection() {
  const q = useScopedJson<{ members: Member[] }>('/api/team');
  const { brands } = useBrands();
  const [editing, setEditing] = React.useState<Member | 'new' | null>(null);
  const [removing, setRemoving] = React.useState<Member | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const note = useNote();
  // Only your own clients can be shared, not ones shared with you.
  const clients: Client[] = brands.filter(b => !(b as unknown as Record<string, unknown>).shared).map(b => ({ id: b.id, name: b.name || 'Untitled client' }));

  const save = async (email: string, role: string, brandIds: string[]) => {
    try {
      await sendJson('/api/team/invite', 'POST', { email, role, brandIds });
      q.reload(); setEditing(null); note.show(`${email} can see ${brandIds.length} ${brandIds.length === 1 ? 'client' : 'clients'}.`);
      return null;
    } catch (e) { return (e as Error).message; }
  };
  const remove = async () => {
    if (!removing) return;
    setBusy(true); setErr(null);
    try { await sendJson(`/api/team/${removing.id}`, 'DELETE'); q.reload(); note.show(`${removing.email} can no longer see your clients.`); setRemoving(null); }
    catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  const seen = (m: Member) => (m.brand_ids ? clients.filter(c => m.brand_ids!.includes(c.id)).length : clients.length);

  return (
    <>
      <SectionHead title="Team access" lede="Share chosen clients with another Livesov account. View only, and scans are not run twice."
        right={<button type="button" className="v3-btn v3-btn-primary st-btn-sm" disabled={!clients.length} onClick={() => setEditing('new')} data-testid="tm-add">Share clients</button>} />
      {q.error ? <ErrorCard message={q.error} onRetry={q.reload} /> : !q.data ? <SkeletonCards label="Loading team access" n={1} /> : (
        <section className="st-card" aria-label="People with team access">
          {q.data.members.length === 0 ? <p className="st-help" style={{ margin: 0 }}>Nobody has team access.</p> : (
            <ul className="st-list" data-testid="tm-list">
              {q.data.members.map(m => (
                <li key={m.id} style={{ flexWrap: 'wrap' }}>
                  <div className="st-list-main">
                    <b style={{ overflowWrap: 'anywhere' }}>{m.email}</b>
                    <span className="st-list-sub">{m.role === 'editor' ? 'Can edit' : 'View only'} · {m.brand_ids ? `${seen(m)} of ${clients.length} clients` : 'All clients, including new ones'}</span>
                  </div>
                  <span className="st-row" style={{ gap: 8 }}>
                    <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" onClick={() => setEditing(m)} aria-label={`Change clients for ${m.email}`}>Change</button>
                    <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" onClick={() => { setErr(null); setRemoving(m); }} aria-label={`Remove access for ${m.email}`}>Remove</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {editing && <ShareDialog member={editing === 'new' ? null : editing} clients={clients} onClose={() => setEditing(null)} onSave={save} />}
      {removing && (
        <Confirm title={`Remove access for ${removing.email}?`} danger confirmLabel="Remove access" busy={busy} error={err}
          body={<p>They stop seeing your clients at once. Their own account stays.</p>} onConfirm={remove} onClose={() => setRemoving(null)} />
      )}
      {note.el}
    </>
  );
}
