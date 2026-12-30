'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { AuthFrame, AuthMessage, PasswordField } from '@/components/house/auth';
import { SearchSelect } from '@/components/ui/search-select';
import { Select } from '@/components/ui/select';
import { ApiError, apiRequest, errorMessage } from '../lib/client-api';
import { isValidPassword, passwordMin, passwordRequirement } from '../lib/password-policy';
import { zoneChoices } from '../settings/parts/zones';

const here = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
export function Setup() {
  const [open, setOpen] = useState<boolean | null>(null), [code, setCode] = useState(''), [zone, setZone] = useState(''), [weekStart, setWeekStart] = useState('1');
  const [said, setSaid] = useState<{ kind: 'error' | 'notice'; text: string } | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    // The code leaves the address at once, so it is not kept in the browser's history.
    const url = new URL(window.location.href), held = url.searchParams.get('oobCode');
    if (held) window.history.replaceState(null, '', url.pathname);
    let active = true;
    const handle = setTimeout(() => { if (held) setCode(held); setZone(here()); }, 0);
    apiRequest<{ setupOpen: boolean }>('/api/setup/status').then((status) => { if (active) setOpen(status.setupOpen); }, () => { if (active) setSaid({ kind: 'error', text: 'The server could not be reached. Load the page again.' }); });
    return () => { active = false; clearTimeout(handle); };
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget), text = (name: string) => String(values.get(name) ?? '');
    setSaid(null);
    if (code && !isValidPassword(text('password'))) return setSaid({ kind: 'error', text: passwordRequirement });
    if (code && text('password') !== text('again')) return setSaid({ kind: 'error', text: 'The two passwords are not the same.' });
    setBusy(true);
    try {
      await apiRequest('/api/setup', { method: 'POST', body: JSON.stringify(code ? { name: text('company'), timezone: zone, weekStart: Number(weekStart), code, account: { name: text('name'), email: text('email'), password: text('password') } } : { action: 'send-link', email: text('email') }) });
      if (code) { window.location.assign('/'); return; }
      setSaid({ kind: 'notice', text: 'If this is the address the app was published with, an email with a link is on its way.' });
    } catch (failure) { setSaid({ kind: 'error', text: (failure instanceof ApiError && failure.detail) || errorMessage(failure, 'Setup could not be finished. Check what you entered and try again.') }); }
    setBusy(false);
  }
  const signIn = <a href="/login">Back to sign in</a>;
  if (open === false) return <AuthFrame title="The app is already set up" description="Sign in, or ask an admin of your company for an invitation." footer=""><a data-action="primary" href="/login">Go to sign in</a></AuthFrame>;
  return <AuthFrame title={code ? 'Set up your company' : 'Set up the app'} description={code ? 'You become its first admin and can invite others afterwards.' : 'Enter the email address the app was published with in Neander. We send you a link.'} footer={signIn}
    options={code ? <button type="button" data-action="secondary" disabled={busy} onClick={() => { setCode(''); setSaid(null); }}>Send me a new link</button> : undefined}>
    <form data-auth-form="" method="post" onSubmit={(event) => void submit(event)}>
      <div data-auth-field=""><label htmlFor="email">Email address</label><input id="email" name="email" type="email" autoComplete="username" required />{code && <p data-auth-hint="">The address that got the link.</p>}</div>
      {code && <>
        <div data-auth-field=""><label htmlFor="name">Your name</label><input id="name" name="name" autoComplete="name" maxLength={120} required /></div>
        <PasswordField autoComplete="new-password" aria-describedby="password-hint"><p id="password-hint" data-auth-hint="">At least {passwordMin} characters.</p></PasswordField>
        <PasswordField label="Password again" id="again" autoComplete="new-password" />
        <div data-auth-field=""><label htmlFor="company">Company name</label><input id="company" name="company" autoComplete="organization" maxLength={120} required /></div>
        <div data-auth-field=""><label htmlFor="zone">Time zone</label><SearchSelect id="zone" label="Time zone" value={zone} onPick={setZone} options={zoneChoices(zone || null)} /></div>
        <div data-auth-field=""><label htmlFor="week">First day of the week</label><Select id="week" aria-label="First day of the week" value={weekStart} onValueChange={setWeekStart} options={[{ value: '1', label: 'Monday' }, { value: '0', label: 'Sunday' }, { value: '6', label: 'Saturday' }]} /></div></>}
      {said && <AuthMessage kind={said.kind}>{said.text}</AuthMessage>}
      <button type="submit" data-action="primary" disabled={busy || !open} aria-busy={busy}>{code ? busy ? 'Setting up…' : 'Create company' : busy ? 'Sending…' : 'Send link'}</button>
    </form>
  </AuthFrame>;
}
