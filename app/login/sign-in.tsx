'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { AuthFrame, AuthMessage, PasswordField } from '@/components/house/auth';
import { useVisit } from '../frame/viewer';
import { TabTitle } from '../frame/tab-title';
import { ApiError, apiRequest, errorMessage } from '../lib/client-api';
import { passwordResetRequestPath } from '../lib/auth-paths';

// Only same-site paths are followed after sign-in, never another origin.
function nextPath() {
  const next = new URLSearchParams(window.location.search).get('next') ?? '/';
  return next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/';
}

export function SignIn({ changed, forgot }: { changed: boolean; forgot: boolean }) {
  const visit = useVisit(), [mode, setMode] = useState<'sign-in' | 'reset'>(forgot ? 'reset' : 'sign-in'), [email, setEmail] = useState('');
  const [said, setSaid] = useState<{ kind: 'error' | 'notice'; text: string } | null>(changed ? { kind: 'notice', text: 'Your new password is saved. Sign in with it.' } : null), [busy, setBusy] = useState(false);
  const inside = visit.status === 'ready' || visit.status === 'choose' || visit.status === 'no-company';
  useEffect(() => { if (inside) window.location.replace(nextPath()); }, [inside]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const password = String(new FormData(event.currentTarget).get('password') ?? '');
    setSaid(null); setBusy(true);
    try {
      if (mode === 'sign-in') { await apiRequest('/api/auth/sign-in/email', { method: 'POST', body: JSON.stringify({ email, password, callbackURL: '/' }) }); window.location.assign(nextPath()); return; }
      const { emailReady } = await apiRequest<{ emailReady?: boolean }>(passwordResetRequestPath, { method: 'POST', body: JSON.stringify({ email, redirectTo: '/reset-password' }) });
      setSaid(emailReady === false ? { kind: 'error', text: 'Email is not set up for this app, so no link can be sent. Ask an admin of your company.' } : { kind: 'notice', text: `If ${email} has an account here, an email with a link is on its way. Look in your spam folder too.` });
    } catch (failure) {
      setSaid({ kind: 'error', text: failure instanceof ApiError && failure.status === 401 ? 'This email and password do not match. Check them and try again.'
        : mode === 'reset' && failure instanceof ApiError && failure.status === 429 ? 'You asked for several links in a short time. Wait a minute, then try again.' : errorMessage(failure, 'This did not work. Try again.') });
    }
    setBusy(false);
  }
  const turn = (to: 'sign-in' | 'reset') => { setMode(to); setSaid(null); };
  const reset = mode === 'reset';
  return <AuthFrame title={reset ? 'Choose a new password' : 'Welcome back'} description={reset ? 'Enter your email address and we send you a link.' : 'Sign in with your email address and password.'}
    footer={reset ? <a href="/login" onClick={(event) => { event.preventDefault(); turn('sign-in'); }}>Back to sign in</a> : visit.status === 'signed-out' && visit.setupOpen ? <a href="/setup">First time here? Set up the app</a> : 'New here? Ask an admin of your company for an invitation.'}>
    <TabTitle page={reset ? 'Choose a new password' : 'Sign in'} />
    <form data-auth-form="" method="post" onSubmit={(event) => void submit(event)}>
      <div data-auth-field=""><label htmlFor="email">Email address</label><input id="email" name="email" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></div>
      {!reset && <PasswordField autoComplete="current-password"><button type="button" data-auth-link="" disabled={busy} onClick={() => turn('reset')}>Forgot password?</button></PasswordField>}
      {said && <AuthMessage kind={said.kind}>{said.text}</AuthMessage>}
      <button type="submit" data-action="primary" disabled={busy} aria-busy={busy}>{reset ? busy ? 'Sending…' : 'Send link' : busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  </AuthFrame>;
}
