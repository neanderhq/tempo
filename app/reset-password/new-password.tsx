'use client';
import { useState, type FormEvent } from 'react';
import { AuthFrame, AuthMessage, PasswordField } from '@/components/house/auth';
import { apiRequest, errorMessage } from '../lib/client-api';
import { isValidPassword, passwordMin, passwordRequirement } from '../lib/password-policy';

export function NewPassword({ token }: { token: string | null }) {
  const [ended, setEnded] = useState(!token), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget), password = String(values.get('password')); setError('');
    if (!isValidPassword(password)) return setError(passwordRequirement);
    if (password !== values.get('again')) return setError('The two passwords are not the same.');
    setBusy(true);
    try { await apiRequest('/api/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, newPassword: password }) }); window.location.replace('/login?reset=complete'); return; }
    catch (failure) { const words = errorMessage(failure, 'Your password could not be saved. Try again.'); if (/expired|invalid|not found|used/i.test(words)) setEnded(true); else setError(words); }
    setBusy(false);
  }
  const back = <a href="/login">Back to sign in</a>;
  if (ended) return <AuthFrame title="This link no longer works" description="A link for a new password works once, and only for a short time." footer={back}><a data-action="primary" href="/login?forgot">Send me a new link</a></AuthFrame>;
  return <AuthFrame title="Choose a new password" description="Then sign in with it. You are signed out everywhere else." footer={back}>
    <form data-auth-form="" method="post" onSubmit={(event) => void submit(event)}>
      <PasswordField label="New password" autoComplete="new-password" aria-describedby="password-hint"><p id="password-hint" data-auth-hint="">At least {passwordMin} characters.</p></PasswordField>
      <PasswordField label="New password again" id="again" autoComplete="new-password" />
      {error && <AuthMessage>{error}</AuthMessage>}
      <button type="submit" data-action="primary" disabled={busy} aria-busy={busy}>{busy ? 'Saving…' : 'Save password'}</button>
    </form>
  </AuthFrame>;
}
