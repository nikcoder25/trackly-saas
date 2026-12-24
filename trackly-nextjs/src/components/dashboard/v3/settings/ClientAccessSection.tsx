'use client';
/**
 * Settings > Client access, for the client picked top-left only.
 *
 * The owner invites the client's own people by email. Each person sets a
 * password from the invite link and signs in at the normal login. They see
 * this one client, read-only (lib/client-access/guard is the rule).
 *
 * Reads and writes /api/brands/:id/client-access. The invite email is sent
 * only when Invite or Resend is pressed here.
 *
 * Under it sit the older keyword-only links (Rank tracking logins and share
 * links) and the agency branding both kinds of access show.
 */

import * as React from 'react';
import { useBrands } from '@/contexts/BrandContext';
import ClientAccessV3 from '@/components/rank-tracking/v3/ClientAccessV3';
import { useScopedJson, useClient, sendJson, Dialog, Confirm, ErrorCard, useNote } from '../pa/common';
import { SectionHead, SkeletonCards, fmtDay } from './ui';

interface Person { id: string; email: string; name: string; status: 'invited' | 'active'; invitedAt: string; lastSignInAt: string | null; inviteExpired: boolean }
interface Resp { brandId: string; people: Person[]; seatLimit: number | null; inviteDays: number; branding: { agencyName: string; logoSrc: string; color: string } }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SEES = ['Overview', 'Rank tracking', 'Prompts and answers', 'Rivals', 'Sources', 'Fixes', 'Reports (with PDF download)', 'Audit results'];

function Invite({ clientName, days, onClose, onSend }: { clientName: string; days: number; onClose: () => void; onSend: (email: string, name: string) => Promise<string | null> }) {
  const [email, setEmail] = React.useState('');
  const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const ok = EMAIL_RE.test(email.trim());
  return (
    <Dialog title={`Invite someone to ${clientName}`} onClose={onClose}>
      <form onSubmit={async e => {
        e.preventDefault();
        if (!ok || busy) return;
        setBusy(true); setErr(null);
        const r = await onSend(email.trim(), name.trim());
        setBusy(false);
        if (r) setErr(r);
      }}>
        <div className="pa-dialog-body">
          <label className="st-field">Their email
            <input className="st-in" type="email" autoComplete="off" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@theirbusiness.com" data-testid="ca-email" />
          </label>
          <label className="st-field">Their name (optional)
            <input className="st-in" type="text" autoComplete="off" maxLength={120} value={name} onChange={e => setName(e.target.value)} data-testid="ca-name" />
          </label>
          <p className="pa-dim">We email them a link to set a password. The link works once and for {days} days. They then sign in with this email and see {clientName} only, read-only.</p>
        </div>
        {err && <p className="pa-err" role="alert">{err}</p>}
        <div className="pa-dialog-actions">
          <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="v3-btn v3-btn-primary pa-dialog-primary" disabled={!ok || busy} data-testid="ca-send">{busy ? 'Sending' : 'Send invite'}</button>
        </div>
      </form>
    </Dialog>
  );
}

function People({ id, name }: { id: string; name: string }) {
  const enc = encodeURIComponent(id);
  const q = useScopedJson<Resp>(`/api/brands/${enc}/client-access`);
  const [inviting, setInviting] = React.useState(false);
  const [removing, setRemoving] = React.useState<Person | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const note = useNote();
  React.useEffect(() => { setInviting(false); setRemoving(null); }, [id]);

  if (q.error) return <ErrorCard message={q.error} onRetry={q.reload} />;
  if (!q.data) return <SkeletonCards label="Loading client access" n={1} />;
  const people = q.data.people;

  const invite = async (email: string, personName: string) => {
    try {
      await sendJson(`/api/brands/${enc}/client-access`, 'POST', { email, name: personName });
      q.reload(); setInviting(false); note.show(`Invite sent to ${email}.`);
      return null;
    } catch (e) { return (e as Error).message; }
  };
  const resend = async (p: Person) => {
    setBusy(p.id);
    try { await sendJson(`/api/brands/${enc}/client-access/${encodeURIComponent(p.id)}/resend`, 'POST'); q.reload(); note.show(`New link sent to ${p.email}. The old link no longer works.`); }
    catch (e) { note.show((e as Error).message, true); }
    setBusy(null);
  };
  const remove = async () => {
    if (!removing) return;
    setBusy(removing.id); setErr(null);
    try {
      await sendJson(`/api/brands/${enc}/client-access/${encodeURIComponent(removing.id)}`, 'DELETE');
      q.reload(); note.show(`${removing.email} can no longer sign in.`); setRemoving(null);
    } catch (e) { setErr((e as Error).message); }
    setBusy(null);
  };

  return (
    <>
      <section className="st-card" aria-label="People with access" data-testid="ca-people">
        <div className="st-card-head">
          <h3>People with access</h3>
          {people.length > 0 && <button type="button" className="v3-btn v3-btn-primary st-btn-sm st-right" onClick={() => setInviting(true)} data-testid="ca-invite">Invite</button>}
        </div>
        {people.length === 0 ? (
          <div className="st-empty" data-testid="ca-empty">
            <p className="st-empty-t">Nobody has access yet.</p>
            <p className="st-help">Invite {name}&apos;s own people by email. They sign in at the normal login and see this client only.</p>
            <button type="button" className="v3-btn v3-btn-primary" onClick={() => setInviting(true)} data-testid="ca-invite">Invite</button>
          </div>
        ) : (
          <ul className="st-list" data-testid="ca-list">
            {people.map(p => (
              <li key={p.id} data-person={p.email} style={{ flexWrap: 'wrap' }}>
                <div className="st-list-main">
                  <b style={{ overflowWrap: 'anywhere' }}>{p.email}</b>
                  <span className="st-list-sub">
                    {p.name ? `${p.name} · ` : ''}
                    {p.status === 'active'
                      ? (p.lastSignInAt ? `Last sign-in ${fmtDay(p.lastSignInAt)}` : 'Has not signed in yet')
                      : p.inviteExpired ? `Invite sent ${fmtDay(p.invitedAt)}, link expired` : `Invite sent ${fmtDay(p.invitedAt)}`}
                  </span>
                </div>
                <span className={'st-badge' + (p.status === 'active' ? ' good' : '')} data-testid="ca-status">{p.status === 'active' ? 'Active' : 'Invited'}</span>
                <span className="st-row" style={{ gap: 8 }}>
                  <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" disabled={busy === p.id} onClick={() => resend(p)} aria-label={`Resend the link to ${p.email}`}>Resend</button>
                  <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" disabled={busy === p.id} onClick={() => { setErr(null); setRemoving(p); }} aria-label={`Remove access for ${p.email}`}>Remove access</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="st-card" aria-label="What they see">
        <h3>What they see</h3>
        <p className="st-help" style={{ marginTop: 0 }}>{name} only, with your name, logo and color: {SEES.join(', ')}.</p>
        <p className="st-help">Read-only. They cannot scan, run audits or rank checks, add or remove anything, open Settings or billing, or see any other client. Nothing they do spends credits.</p>
        <p className="st-help" data-testid="ca-seats">Seats: {q.data.seatLimit == null ? 'no limit for now.' : `up to ${q.data.seatLimit} per client.`}</p>
      </section>

      {inviting && <Invite clientName={name} days={q.data.inviteDays} onClose={() => setInviting(false)} onSend={invite} />}
      {removing && (
        <Confirm title={`Remove access for ${removing.email}?`} danger confirmLabel="Remove access" busy={busy === removing.id} error={err}
          body={<p>They are signed out at once and can no longer sign in. You can invite them again later.</p>}
          onConfirm={remove} onClose={() => setRemoving(null)} />
      )}
      {note.el}
    </>
  );
}

export default function ClientAccessSection() {
  const client = useClient();
  const { selectedSite, selectedBrand } = useBrands();
  // An own website has no client to invite people to: only its keyword-only links.
  if (selectedSite) return <ClientAccessV3 embedded />;
  const shared = !!(selectedBrand as Record<string, unknown> | null)?.shared;
  return (
    <>
      <SectionHead title="Client access" lede="Let this client sign in and see their own results." client={client.name} />
      {shared
        ? <section className="st-card"><p className="st-help" style={{ margin: 0 }}>Only the account owner can give access to this client.</p></section>
        : client.id && client.name ? <People id={client.id} name={client.name} /> : <SkeletonCards label="Loading client access" n={1} />}
      {!shared && <ClientAccessV3 embedded />}
    </>
  );
}
