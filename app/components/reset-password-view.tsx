'use client';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AuthCard, ErrorNote } from './app-shell';
import { apiRequest, errorMessage } from '../lib/client-api';
import { isValidPassword, passwordMin, passwordRequirement } from '../lib/password-policy';

export default function ResetPasswordView({ token, invalidLink = false }: { token: string | null; invalidLink?: boolean }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const linkError = invalidLink || !token;
  async function submit(event: FormEvent) {
    event.preventDefault(); setError('');
    if (!isValidPassword(password)) { setError(passwordRequirement); return; }
    if (password !== confirm) { setError('The passwords do not match.'); return; }
    if (!token) { setError('This password reset link has expired or was already used. Request a new one.'); return; }
    setBusy(true);
    try {
      await apiRequest('/api/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, newPassword: password }) });
      router.replace('/login?reset=complete');
    } catch (caught) {
      const message = errorMessage(caught, 'This reset link could not be used.');
      setError(/expired|invalid|not found|used/i.test(message) ? 'This password reset link has expired or was already used. Request a new one.' : message);
    } finally { setBusy(false); }
  }
  return <AuthCard>
    <h1>Choose a new password</h1>
    <p className="muted">This link can only be used once.</p>
    {linkError ? <ErrorNote message="This password reset link has expired or was already used. Request a new one." /> : <form onSubmit={submit}>
      <label>New password<Input required type="password" autoComplete="new-password" minLength={passwordMin} aria-describedby="reset-password-requirement" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
      <small id="reset-password-requirement" className="muted">{passwordRequirement}</small>
      <label>Confirm new password<Input required type="password" autoComplete="new-password" minLength={passwordMin} value={confirm} onChange={(event) => setConfirm(event.target.value)} /></label>
      <Button className="start-button" disabled={busy}>{busy ? 'Saving…' : 'Save new password'}</Button>
    </form>}
    <ErrorNote message={error} />
    <div className="auth-alt"><a className="auth-secondary" href="/login">Back to sign in</a></div>
  </AuthCard>;
}
