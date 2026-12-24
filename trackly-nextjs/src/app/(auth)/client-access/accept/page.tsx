'use client';
/**
 * /client-access/accept?token=... - a client sets their password from the
 * invite link. The link works once. After that they sign in at /login.
 */
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';

interface Invite { email: string; clientName: string; agencyName: string; hasPassword: boolean }

function Accept() {
  const token = useSearchParams()?.get('token') || '';
  const router = useRouter();
  const [invite, setInvite] = useState<Invite | null>(null);
  const [dead, setDead] = useState(false);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  useEffect(() => {
    if (!token) { setDead(true); return; }
    let off = false;
    fetch(`/api/client-access/invite?token=${encodeURIComponent(token)}`, { cache: 'no-store' })
      .then(async r => ({ ok: r.ok, body: await r.json().catch(() => ({})) }))
      .then(({ ok, body }) => { if (off) return; if (ok && body.invite) setInvite(body.invite); else setDead(true); })
      .catch(() => { if (!off) setDead(true); });
    return () => { off = true; };
  }, [token]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (password !== again) { setError('The two passwords do not match.'); return; }
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/client-access/accept', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, password }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(body.error || 'Could not save your password. Try again.'); return; }
      setDone(body.email || invite?.email || '');
    } catch {
      setError('Could not save your password. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  if (dead) {
    return (
      <div data-testid="ca-accept-dead">
        <h1 style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 8 }}>This link is no longer active</h1>
        <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 24, lineHeight: 1.6 }}>
          Invite links work once and for a few days. Ask whoever invited you to send a new one. If you already set a password, sign in.
        </p>
        <Link href="/login" className="btn-primary" style={{ display: 'block', textAlign: 'center', textDecoration: 'none' }}>Go to sign in</Link>
      </div>
    );
  }
  if (!invite) return <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)' }} role="status">Checking your link</div>;
  if (done) {
    return (
      <div data-testid="ca-accept-done">
        <h1 style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 8 }}>Password saved</h1>
        <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 24, lineHeight: 1.6 }}>
          Sign in with <b style={{ overflowWrap: 'anywhere' }}>{done}</b> and your new password to see {invite.clientName || 'your results'}.
        </p>
        <button type="button" className="btn-primary" onClick={() => router.push(`/login?email=${encodeURIComponent(done)}`)}>Sign in</button>
      </div>
    );
  }
  return (
    <div data-testid="ca-accept">
      <h1 style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 8 }}>
        {invite.hasPassword ? 'Set a new password' : 'Set your password'}
      </h1>
      <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 24, lineHeight: 1.6 }}>
        {invite.agencyName || 'Your agency'} invited <b style={{ overflowWrap: 'anywhere' }}>{invite.email}</b> to see the results for {invite.clientName || 'your business'}.
      </p>
      {error && <div className="auth-err" style={{ display: 'block' }} role="alert">{error}</div>}
      <form onSubmit={submit}>
        <label htmlFor="ca-pw" className="flbl">Password</label>
        <input id="ca-pw" type="password" className="finp" autoComplete="new-password" required minLength={8} value={password} onChange={e => setPassword(e.target.value)} />
        <label htmlFor="ca-pw2" className="flbl">Password again</label>
        <input id="ca-pw2" type="password" className="finp" autoComplete="new-password" required minLength={8} value={again} onChange={e => setAgain(e.target.value)} />
        <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '0 0 16px', lineHeight: 1.5 }}>At least 8 characters, with an upper and lower case letter, a number and a symbol.</p>
        <button type="submit" disabled={busy} className="btn-primary" style={busy ? { opacity: 0.5 } : undefined}>{busy ? 'Saving' : 'Save password'}</button>
      </form>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)' }}>Loading...</div>}>
      <Accept />
    </Suspense>
  );
}
