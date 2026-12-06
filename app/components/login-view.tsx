'use client';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AuthCard, ErrorNote } from './app-shell';
import { ApiError, apiRequest, errorMessage } from '../lib/client-api';
import { passwordResetRequestPath } from '../lib/auth-paths';

// Only same-site paths are followed after sign-in, never another origin.
function nextPath() {
  const next = new URLSearchParams(window.location.search).get('next') ?? '/';
  return next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/';
}

export default function LoginView() {
  const [mode, setMode] = useState<'sign-in' | 'reset'>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const router = useRouter();

  useEffect(() => { apiRequest<{ setupOpen: boolean }>('/api/setup/status').then((status) => setSetupOpen(status.setupOpen), () => setSetupOpen(false)); }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage(''); setError(''); setBusy(true);
    try {
      if (mode === 'sign-in') {
        await apiRequest('/api/auth/sign-in/email', { method: 'POST', body: JSON.stringify({ email, password, callbackURL: '/' }) });
        setMessage('Signed in. Taking you to Tempo…');
        router.push(nextPath());
      } else {
        await apiRequest(passwordResetRequestPath, { method: 'POST', body: JSON.stringify({ email, redirectTo: '/reset-password' }) });
        setMessage('If the address exists, a reset link is on its way.');
      }
    } catch (caught) {
      setError(caught instanceof ApiError && caught.status === 401 ? 'That email and password do not match an account. Check them and try again.'
        : mode === 'reset' && caught instanceof ApiError && caught.status === 429 ? 'Too many password reset requests. Wait a minute, then try again.'
          : errorMessage(caught, 'That request could not be completed.'));
    }
    finally { setBusy(false); }
  }

  return <AuthCard><p className="eyebrow">Your team&apos;s time, in rhythm</p><h1>{mode === 'sign-in' ? 'Welcome back' : 'Reset your password'}</h1><p className="muted">{mode === 'sign-in' ? 'Sign in to continue to your workspace.' : 'Enter your email and we’ll send a secure reset link.'}</p>
    <form onSubmit={submit}><label>Email<Input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>{mode === 'sign-in' && <label>Password<Input required type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>}<Button className="start-button" type="submit" disabled={busy}>{mode === 'sign-in' ? 'Sign in' : 'Send reset link'}</Button></form>
    <ErrorNote message={error} />{message && <p className="auth-message" role="status">{message}</p>}
    <button className="text-button" onClick={() => { setMode(mode === 'sign-in' ? 'reset' : 'sign-in'); setError(''); setMessage(''); }}>{mode === 'sign-in' ? 'Forgot your password?' : 'Back to sign in'}</button>
    {mode === 'sign-in' && setupOpen && <a className="text-button setup-link" href="/setup">First time here? Set up Tempo</a>}</AuthCard>;
}
