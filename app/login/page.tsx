'use client';

import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';

export default function LoginPage() {
  const [mode, setMode] = useState<'sign-in' | 'reset'>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const router = useRouter();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage('');
    const endpoint = mode === 'sign-in' ? '/api/auth/sign-in/email' : '/api/auth/forget-password';
    const body = mode === 'sign-in' ? { email, password, callbackURL: '/' } : { email, redirectTo: '/login' };
    const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json().catch(() => ({}));
    setMessage(response.ok ? (mode === 'sign-in' ? 'Signed in. Taking you to Tempo…' : 'If the address exists, a reset link is on its way.') : result.message ?? 'That request could not be completed.');
    if (response.ok && mode === 'sign-in') router.push('/');
  }

  return <main className="auth-shell"><section className="auth-card"><div className="brand"><span className="brand-mark">T</span><span>Tempo</span></div><p className="eyebrow">Your team&apos;s time, in rhythm</p><h1>{mode === 'sign-in' ? 'Welcome back' : 'Reset your password'}</h1><p className="muted">{mode === 'sign-in' ? 'Sign in to continue to your workspace.' : 'Enter your email and we’ll send a secure reset link.'}</p><form onSubmit={submit}><label>Email<input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>{mode === 'sign-in' && <label>Password<input required type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>}<button className="start-button" type="submit">{mode === 'sign-in' ? 'Sign in' : 'Send reset link'}</button></form>{message && <p className="auth-message" role="status">{message}</p>}<button className="text-button" onClick={() => setMode(mode === 'sign-in' ? 'reset' : 'sign-in')}>{mode === 'sign-in' ? 'Forgot your password?' : 'Back to sign in'}</button></section></main>;
}
