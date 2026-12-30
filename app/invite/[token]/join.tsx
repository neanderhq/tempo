'use client';
import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { AuthFrame, AuthMessage, PasswordField } from '@/components/house/auth';
import { AppLoader } from '@/components/house/motion';
import { loaderMark } from '../../frame/load-state';
import { useVisit } from '../../frame/viewer';
import { apiRequest, ApiError, errorMessage, forgetCompany, openCompany, sendJson } from '../../lib/client-api';
import { isValidPassword, passwordMin, passwordRequirement } from '../../lib/password-policy';

type Found = { email: string; company: string };
export function Join({ token }: { token: string }) {
  const visit = useVisit(), signedInAs = visit.status === 'ready' ? visit.viewer.user.email : visit.status === 'no-company' ? visit.email : visit.status === 'choose' ? '' : null;
  const [proof, setProof] = useState<string | null>(null), [found, setFound] = useState<Found | null>(null), [ended, setEnded] = useState(''), [account, setAccount] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false), [looking, setLooking] = useState(true);
  useEffect(() => {
    const handle = setTimeout(() => {
      const held = new URLSearchParams(window.location.hash.slice(1)).get('proof');
      setProof(held);
      if (!held) { setLooking(false); return setEnded(signedInAs === null ? 'This invitation link is not complete. Open it again from the email.' : ''); }
      sendJson<Found>('/api/invitations', 'POST', { action: 'look', token, proof: held }).then(setFound, (failure) => { if (failure instanceof ApiError && [400, 410].includes(failure.status)) setEnded(failure.message); else setError(errorMessage(failure, 'The invitation could not be read. Try again.')); }).finally(() => setLooking(false));
    }, 0);
    return () => clearTimeout(handle);
  }, [token, signedInAs]);

  // The link itself, with the part after #, so the invitation is still complete after signing in.
  const here = () => encodeURIComponent(`/invite/${token}${window.location.hash}`);
  async function accept() {
    const { member } = await sendJson<{ member: { companyId: string } | null }>('/api/invitations', 'POST', { action: 'accept', token });
    if (member?.companyId) openCompany(member.companyId); else window.location.assign('/');
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); return; } catch (failure) { setError(errorMessage(failure, 'You could not join yet. Try again.')); }
    setBusy(false);
  }
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget), password = String(values.get('password'));
    if (!isValidPassword(password)) return setError(passwordRequirement);
    void run(async () => {
      if (!account) await apiRequest('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ name: values.get('name'), email: values.get('email'), password, token, proof }) });
      setAccount(true); await accept();
    });
  }
  const other = async () => { await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); forgetCompany(); window.location.assign(`/login?next=${here()}`); };

  if (looking) return <main><AppLoader label="Opening the invitation" mark={loaderMark} /></main>;
  if (ended) return <AuthFrame title="This invitation no longer works" description={ended} footer="An admin of your company can send you a new one."><a data-action="primary" href={signedInAs === null ? '/login' : '/'}>{signedInAs === null ? 'Go to sign in' : 'Open the app'}</a></AuthFrame>;
  const title = found ? `Join ${found.company}` : 'Join your team';
  if (signedInAs !== null) {
    const wrong = found && signedInAs && found.email.toLowerCase() !== signedInAs.toLowerCase();
    return <AuthFrame title={title} description={wrong ? `This invitation is for ${found.email}. You are signed in as ${signedInAs}.` : `You are signed in${signedInAs ? ` as ${signedInAs}` : ''}.`} footer={wrong ? <Link href="/">Open the app as {signedInAs}</Link> : <a href="/login" onClick={(event) => { event.preventDefault(); void run(other); }}>Use another account</a>}>
      {error && <AuthMessage>{error}</AuthMessage>}
      {wrong ? <button type="button" data-action="primary" disabled={busy} onClick={() => void run(other)}>Sign in as {found.email}</button> : <button type="button" data-action="primary" disabled={busy} aria-busy={busy} onClick={() => void run(accept)}>{busy ? 'Joining…' : 'Join'}</button>}
    </AuthFrame>;
  }
  return <AuthFrame title={title} description="Choose a name and a password. You are signed in right after." footer={<>Already have an account? <a href="/login" onClick={(event) => { event.preventDefault(); window.location.assign(`/login?next=${here()}`); }}>Sign in</a></>}>
    <form data-auth-form="" method="post" onSubmit={create}>
      <div data-auth-field=""><label htmlFor="email">Email address</label><input id="email" name="email" type="email" autoComplete="username" required readOnly aria-describedby="email-hint" value={found?.email ?? ''} /><p id="email-hint" data-auth-hint="">The invitation belongs to this address.</p></div>
      <div data-auth-field=""><label htmlFor="name">Your name</label><input id="name" name="name" autoComplete="name" maxLength={120} required /></div>
      <PasswordField autoComplete="new-password" aria-describedby="password-hint"><p id="password-hint" data-auth-hint="">At least {passwordMin} characters.</p></PasswordField>
      {error && <AuthMessage>{error}</AuthMessage>}
      <button type="submit" data-action="primary" disabled={busy || !found} aria-busy={busy}>{busy ? 'Joining…' : 'Create account and join'}</button>
    </form>
  </AuthFrame>;
}
