'use client';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AuthCard, ErrorNote } from './app-shell';
import { ApiError, apiRequest, companyStorageKey, errorMessage, sendJson } from '../lib/client-api';
import { isValidPassword, passwordMin, passwordRequirement } from '../lib/password-policy';

export default function InviteAccept({ token }: { token: string }) {
  const [status, setStatus] = useState<'checking' | 'signed-in' | 'signed-out' | 'done'>('checking');
  const [proof, setProof] = useState<string | null>(null);
  const [account, setAccount] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setProof(new URLSearchParams(window.location.hash.slice(1)).get('proof'));
      fetch('/api/auth/get-session').then((response) => response.ok ? response.json() : null).then((session) => setStatus(session?.user ? 'signed-in' : 'signed-out')).catch(() => setStatus('signed-out'));
    }, 0);
    return () => window.clearTimeout(handle);
  }, []);

  async function accept() {
    const result = await sendJson<{ member: { companyId: string } | null }>('/api/invitations', 'POST', { action: 'accept', token });
    if (result.member?.companyId) localStorage.setItem(companyStorageKey, result.member.companyId);
    setStatus('done');
    router.push('/');
  }

  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); }
    catch (caught) { setError(caught instanceof ApiError && caught.status === 401 ? 'Sign in with the invited email address first.' : errorMessage(caught, 'The invitation could not be accepted.')); }
    finally { setBusy(false); }
  }

  async function createAccount(event: FormEvent) {
    event.preventDefault();
    if (!isValidPassword(account.password)) { setError(passwordRequirement); return; }
    await run(async () => {
      await apiRequest('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ ...account, token, proof }) });
      setStatus('signed-in');
      await accept();
    });
  }

  const signIn = `/login?next=${encodeURIComponent(`/invite/${token}`)}`;
  if (status === 'checking') return <AuthCard><p className="muted">Checking your invitation…</p></AuthCard>;
  if (status === 'done') return <AuthCard><h1>Welcome to Neander Time Tracking</h1><p className="muted">Opening your workspace…</p></AuthCard>;
  if (status === 'signed-in') return <AuthCard><h1>Join this Neander Time Tracking company</h1><p className="muted">Accept the invitation with the account you are signed in to. It must use the invited email address.</p><ErrorNote message={error} /><Button className="start-button" disabled={busy} onClick={() => void run(accept)}>{busy ? 'Joining…' : 'Accept invitation'}</Button><div className="auth-alt"><a className="auth-secondary" href={signIn}>Use a different account</a></div></AuthCard>;
  if (!proof) return <AuthCard><h1>You&apos;re invited</h1><p className="muted">Open the link sent to your invited email address to create an account.</p><div className="auth-alt"><a className="auth-secondary" href={signIn}>I already have an account</a></div></AuthCard>;
  return <AuthCard><h1>You&apos;re invited</h1><p className="muted">Create your Neander Time Tracking account with the email address the invitation was sent to.</p>
    <form onSubmit={createAccount}>
      <label>Your name<Input required autoComplete="name" value={account.name} onChange={(event) => setAccount({ ...account, name: event.target.value })} /></label>
      <label>Email<Input required type="email" autoComplete="email" value={account.email} onChange={(event) => setAccount({ ...account, email: event.target.value })} /></label>
      <label>Password<Input required type="password" minLength={passwordMin} aria-describedby="invite-password-requirement" autoComplete="new-password" value={account.password} onChange={(event) => setAccount({ ...account, password: event.target.value })} /></label>
      <small id="invite-password-requirement" className="muted">{passwordRequirement}</small>
      <Button className="start-button" disabled={busy}>{busy ? 'Creating account…' : 'Create account and join'}</Button>
    </form>
    <ErrorNote message={error} />
    <div className="auth-alt"><a className="auth-secondary" href={signIn}>I already have an account</a></div>
  </AuthCard>;
}
