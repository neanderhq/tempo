'use client';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ZonePicker } from './zone-picker';
import { AuthCard, ErrorNote } from './app-shell';
import { ApiError, apiRequest, errorMessage } from '../lib/client-api';
import { isValidPassword, passwordMin, passwordRequirement } from '../lib/password-policy';

type SetupStatus = { setupOpen: boolean };
type SetupValues = { name: string; email: string; companyName: string; timezone: string; weekStart: string };

function initialTimezone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

export default function SetupView() {
  const [open, setOpen] = useState<boolean | null>(null);
  const [values, setValues] = useState<SetupValues>({ name: '', email: '', companyName: '', timezone: initialTimezone(), weekStart: '1' });
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);
  const rejection = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const url = new URL(location.href);
    const linkCode = url.searchParams.get('oobCode');
    if (linkCode) {
      history.replaceState(null, '', url.pathname);
      queueMicrotask(() => setCode(linkCode));
    }
    let active = true;
    apiRequest<SetupStatus>('/api/setup/status').then((status) => { if (active) setOpen(status.setupOpen); }, () => { if (active) setError('Neander Time Tracking could not check whether first-time setup is available. Refresh and try again.'); });
    return () => { active = false; };
  }, []);
  useEffect(() => { if (open !== null) heading.current?.focus(); }, [open, code]);
  useEffect(() => { if (error) rejection.current?.focus(); }, [error]);

  function change(field: keyof SetupValues, value: string) { setValues((current) => ({ ...current, [field]: value })); }

  async function submit(event: FormEvent) {
    event.preventDefault(); setError(''); setNotice('');
    if (code && !isValidPassword(password)) { setError(passwordRequirement); return; }
    if (code && password !== confirmPassword) { setError('The passwords do not match.'); return; }
    setBusy(true);
    try {
      await apiRequest('/api/setup', {
        method: 'POST',
        body: JSON.stringify(code ? {
          name: values.companyName, timezone: values.timezone, weekStart: Number(values.weekStart), code,
          account: { name: values.name, email: values.email, password },
        } : { action: 'send-link', email: values.email }),
      });
      if (code) {
        sessionStorage.setItem('tempo-focus-new-workspace', '1');
        router.push('/');
      } else setNotice('If this is the publisher’s address, check your email for a sign-in link.');
    } catch (caught) {
      const detail = caught instanceof ApiError ? caught.detail : '';
      setError(detail || errorMessage(caught, 'Neander Time Tracking could not complete setup. Check your details and try again.'));
      setPassword(''); setConfirmPassword('');
    } finally { setBusy(false); }
  }

  if (open === false) return <AuthCard><h1 ref={heading} tabIndex={-1}>Neander Time Tracking is already set up - sign in</h1><p className="muted">This Neander Time Tracking workspace already has a company.</p><a className="start-button" href="/login">Sign in</a></AuthCard>;
  if (open === null) return <AuthCard><p className="muted">Checking first-time setup…</p><ErrorNote message={error} /></AuthCard>;

  return <AuthCard><h1 ref={heading} tabIndex={-1}>Set up Neander Time Tracking</h1><p className="muted">{code ? 'Enter the email that received the link and create your admin password.' : 'Use the email address you published with in Neander.'}</p>
    <form onSubmit={submit}>
      <Label>Email<Input required type="email" autoComplete="email" value={values.email} onChange={(e) => change('email', e.target.value)} /></Label>
      {code && <>
      <Label>Full name<Input required autoComplete="name" value={values.name} onChange={(e) => change('name', e.target.value)} /></Label>
      <Label>Password<Input required type="password" autoComplete="new-password" minLength={passwordMin} aria-describedby="setup-password-requirement" value={password} onChange={(e) => setPassword(e.target.value)} /></Label>
      <small id="setup-password-requirement" className="muted">{passwordRequirement}</small>
      <Label>Confirm password<Input required type="password" autoComplete="new-password" minLength={passwordMin} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} /></Label>
      <Label>Company name<Input required maxLength={120} autoComplete="organization" value={values.companyName} onChange={(e) => change('companyName', e.target.value)} /></Label>
      <div className="zone-field"><span>Time zone</span><ZonePicker label="Company time zone" value={values.timezone} onChange={(zone) => change('timezone', zone)} /></div>
      <Label>Week starts on<select value={values.weekStart} onChange={(e) => change('weekStart', e.target.value)}><option value="1">Monday</option><option value="0">Sunday</option><option value="6">Saturday</option></select></Label>
      </>}
      {error && <div ref={rejection} tabIndex={-1}><ErrorNote message={error} /></div>}
      {notice && <p role="status">{notice}</p>}
      <Button className="start-button" type="submit" disabled={busy}>{busy ? 'Working…' : code ? 'Create company' : 'Send sign-in link'}</Button>
    </form>
    <div className="auth-alt"><a className="auth-secondary setup-sign-in" href="/login">Already have an account? Sign in</a>{code && <button className="auth-ghost" type="button" onClick={()=>{setCode('');setError('');}}>Request a new sign-in link</button>}</div>
  </AuthCard>;
}
