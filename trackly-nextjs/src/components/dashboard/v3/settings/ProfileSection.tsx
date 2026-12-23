'use client';
/**
 * Settings > Profile and security. Account-wide: the same for all clients.
 * Keeps everything the old Account page had here: email and verification,
 * username, member since, two-step sign-in (set up, backup codes, turn
 * off), change password and delete account.
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { useAuth } from '@/contexts/AuthContext';
import { sanitizeUsernameInput } from '@/lib/username';
import { sendJson, Dialog, useNote } from '../pa/common';
import { SectionHead, fmtDay, copyText } from './ui';

function TwoStepSetup({ onClose, onDone }: { onClose: () => void; onDone: (codes: string[]) => void }) {
  const [setup, setSetup] = React.useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = React.useState('');
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    sendJson<{ secret: string; otpauthUrl: string }>('/api/auth/2fa/setup', 'POST')
      .then(d => setSetup({ secret: d.secret, otpauthUrl: d.otpauthUrl }))
      .catch(e => setErr((e as Error).message));
  }, []);
  return (
    <Dialog title="Turn on two-step sign-in" onClose={onClose}>
      <div className="pa-dialog-body">
        {!setup && !err && <p role="status">Getting your code…</p>}
        {setup && (
          <>
            <p>1. Scan this with your authenticator app.</p>
            <div style={{ alignSelf: 'center', padding: 8, background: '#fff', borderRadius: 8 }}>
              <QRCodeSVG value={setup.otpauthUrl} size={168} level="M" includeMargin />
            </div>
            <p className="pa-dim">Or type this key: <code style={{ userSelect: 'all', overflowWrap: 'anywhere' }}>{setup.secret}</code></p>
            <label className="st-field">2. Enter the 6-digit code
              <input className="st-in" inputMode="numeric" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} aria-label="6-digit code" />
            </label>
          </>
        )}
      </div>
      {err && <p className="pa-err" role="alert">{err}</p>}
      <div className="pa-dialog-actions">
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="v3-btn v3-btn-primary pa-dialog-primary" disabled={!setup || code.length !== 6 || busy}
          onClick={async () => {
            setBusy(true); setErr(null);
            try { const d = await sendJson<{ backupCodes?: string[] }>('/api/auth/2fa/verify', 'POST', { code }); onDone(d.backupCodes || []); }
            catch (e) { setErr((e as Error).message); }
            setBusy(false);
          }}>{busy ? 'Checking' : 'Turn on'}</button>
      </div>
    </Dialog>
  );
}

function PasswordDialog({ title, label, confirmLabel, danger, body, onClose, onSubmit }: {
  title: string; label: string; confirmLabel: string; danger?: boolean; body?: React.ReactNode; onClose: () => void; onSubmit: (pw: string) => Promise<string | null>;
}) {
  const [pw, setPw] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="pa-dialog-body">
        {body}
        <label className="st-field">{label}
          <input className="st-in" type="password" value={pw} onChange={e => setPw(e.target.value)} autoComplete="current-password" />
        </label>
      </div>
      {err && <p className="pa-err" role="alert">{err}</p>}
      <div className="pa-dialog-actions">
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className={'v3-btn pa-dialog-primary ' + (danger ? 'pa-btn-danger' : 'v3-btn-primary')} disabled={!pw || busy}
          onClick={async () => { setBusy(true); setErr(null); const e = await onSubmit(pw); setBusy(false); if (e) setErr(e); }}>
          {busy ? 'Working' : confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}

function ChangePassword({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [cur, setCur] = React.useState('');
  const [next, setNext] = React.useState('');
  const [again, setAgain] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const submit = async () => {
    if (next.length < 8) { setErr('Use at least 8 characters.'); return; }
    if (next !== again) { setErr('The new passwords do not match.'); return; }
    setBusy(true); setErr(null);
    try { await sendJson('/api/auth/change-password', 'POST', { currentPassword: cur, newPassword: next }); onDone(); }
    catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  return (
    <Dialog title="Change password" onClose={onClose}>
      <div className="pa-dialog-body">
        <label className="st-field">Current password<input className="st-in" type="password" autoComplete="current-password" value={cur} onChange={e => setCur(e.target.value)} /></label>
        <label className="st-field">New password<input className="st-in" type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} /></label>
        <label className="st-field">New password again<input className="st-in" type="password" autoComplete="new-password" value={again} onChange={e => setAgain(e.target.value)} /></label>
      </div>
      {err && <p className="pa-err" role="alert">{err}</p>}
      <div className="pa-dialog-actions">
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="v3-btn v3-btn-primary pa-dialog-primary" disabled={!cur || !next || !again || busy} onClick={submit}>{busy ? 'Saving' : 'Change password'}</button>
      </div>
    </Dialog>
  );
}

export default function ProfileSection() {
  const router = useRouter();
  const { user, refreshUser } = useAuth();
  const note = useNote();
  const [twoStep, setTwoStep] = React.useState<boolean | null>(null);
  const [dialog, setDialog] = React.useState<null | 'setup' | 'off' | 'password' | 'delete'>(null);
  const [codes, setCodes] = React.useState<string[]>([]);
  const [uname, setUname] = React.useState<string | null>(null);

  React.useEffect(() => {
    fetch('/api/auth/2fa/status', { credentials: 'include' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => setTwoStep(d ? !!d.enabled : null))
      .catch(() => setTwoStep(null));
  }, []);

  const username = uname ?? user?.username ?? '';
  const saveUsername = async () => {
    try { await sendJson('/api/auth/username', 'PUT', { username }); await refreshUser(); setUname(null); note.show('Username saved.'); }
    catch (e) { note.show((e as Error).message, true); }
  };
  const resend = async () => {
    try { await sendJson('/api/auth/resend-verification', 'POST'); note.show('Verification email sent.'); }
    catch (e) { note.show((e as Error).message, true); }
  };

  return (
    <>
      <SectionHead title="Profile and security" lede="For your whole account, all clients." />

      {twoStep === false && (
        <section className="st-card" aria-label="Two-step sign-in nudge" data-testid="st-2fa-nudge" style={{ borderColor: '#F3D27A', background: '#FFFBEB' }}>
          <div className="st-danger-row">
            <div className="st-danger-t"><b>Two-step sign-in is off.</b><span>Turn it on to protect client data.</span></div>
            <button type="button" className="v3-btn v3-btn-primary" onClick={() => setDialog('setup')}>Turn on two-step sign-in</button>
          </div>
        </section>
      )}

      <section className="st-card" aria-label="Profile">
        <h3>Profile</h3>
        <div className="st-grid2">
          <div className="st-field">Name<span style={{ fontWeight: 500, color: 'var(--v3-ink)', fontSize: 14 }}>{user?.name || 'Not set'}</span></div>
          <div className="st-field">Email
            <span className="st-row" style={{ fontWeight: 500, color: 'var(--v3-ink)', fontSize: 14 }}>
              <span style={{ overflowWrap: 'anywhere' }}>{user?.email}</span>
              {user?.emailVerified ? <span className="st-badge good">Verified</span> : <span className="st-badge warn">Not verified</span>}
            </span>
            {user && !user.emailVerified && <button type="button" className="st-linkbtn" style={{ alignSelf: 'flex-start' }} onClick={resend}>Send the verification email again</button>}
          </div>
          <label className="st-field">Username
            <span className="st-row">
              <input className="st-in" style={{ flex: '1 1 160px', width: 'auto' }} value={username} maxLength={40} placeholder="Pick a username"
                onChange={e => setUname(sanitizeUsernameInput(e.target.value))} onKeyDown={e => { if (e.key === 'Enter') saveUsername(); }} />
              {uname != null && uname !== (user?.username || '') && <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" onClick={saveUsername}>Save</button>}
            </span>
          </label>
          <div className="st-field">Member since<span style={{ fontWeight: 500, color: 'var(--v3-ink)', fontSize: 14 }}>{fmtDay(user?.createdAt)}</span></div>
        </div>
      </section>

      <section className="st-card" aria-label="Password">
        <div className="st-danger-row">
          <div className="st-danger-t"><b>Password</b><span>{user?.hasGoogle ? 'You also sign in with Google.' : 'Used to sign in with your email.'}</span></div>
          <button type="button" className="v3-btn v3-btn-secondary" onClick={() => setDialog('password')}>Change password</button>
        </div>
      </section>

      <section className="st-card" aria-label="Two-step sign-in">
        <div className="st-danger-row">
          <div className="st-danger-t">
            <b>Two-step sign-in</b>
            <span>{twoStep == null ? 'Checking…' : twoStep ? 'On. You enter a code from your authenticator app when you sign in.' : 'Off.'}</span>
          </div>
          {twoStep && <button type="button" className="v3-btn v3-btn-secondary" onClick={() => setDialog('off')}>Turn off</button>}
        </div>
        {codes.length > 0 && (
          <div className="st-fresh" role="status">
            <b>Backup codes. Save them somewhere safe: each works once if you lose your phone.</b>
            <div className="st-chips">{codes.map(c => <code key={c} className="st-badge">{c}</code>)}</div>
            <button type="button" className="st-linkbtn" style={{ alignSelf: 'flex-start' }}
              onClick={async () => note.show((await copyText(codes.join('\n'))) ? 'Codes copied.' : 'Copy failed. Select them by hand.', false)}>Copy all codes</button>
          </div>
        )}
      </section>

      <section className="st-card st-danger" aria-label="Danger zone">
        <h3>Danger zone</h3>
        <div className="st-danger-row">
          <div className="st-danger-t"><b>Delete my account</b><span>Deletes your account and every client on it.</span></div>
          <button type="button" className="v3-btn st-btn-danger" onClick={() => setDialog('delete')}>Delete my account</button>
        </div>
      </section>

      {dialog === 'setup' && <TwoStepSetup onClose={() => setDialog(null)} onDone={c => { setCodes(c); setTwoStep(true); setDialog(null); refreshUser(); note.show('Two-step sign-in is on.'); }} />}
      {dialog === 'off' && (
        <PasswordDialog title="Turn off two-step sign-in?" label="Your password" confirmLabel="Turn off" danger onClose={() => setDialog(null)}
          onSubmit={async pw => {
            try { await sendJson('/api/auth/2fa/disable', 'POST', { password: pw }); setTwoStep(false); setCodes([]); setDialog(null); refreshUser(); note.show('Two-step sign-in is off.'); return null; }
            catch (e) { return (e as Error).message; }
          }} />
      )}
      {dialog === 'password' && <ChangePassword onClose={() => setDialog(null)} onDone={() => { setDialog(null); note.show('Password changed.'); }} />}
      {dialog === 'delete' && (
        <PasswordDialog title="Delete your account?" danger confirmLabel="Delete my account"
          label={user?.hasGoogle ? 'Your password, or your account email if you only sign in with Google' : 'Your password'}
          body={<p>This cannot be undone. Any subscription is cancelled and every client on this account is deleted.</p>}
          onClose={() => setDialog(null)}
          onSubmit={async pw => {
            try { await sendJson('/api/auth/account', 'DELETE', { password: pw }); router.push('/'); return null; }
            catch (e) { return (e as Error).message; }
          }} />
      )}
      {note.el}
    </>
  );
}
