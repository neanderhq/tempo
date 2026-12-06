'use client';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AuthCard, ErrorNote } from './app-shell';
import { ApiError, apiRequest, errorMessage } from '../lib/client-api';

type SetupStatus = { setupOpen: boolean };
type SetupValues = { name: string; email: string; companyName: string; timezone: string; weekStart: string; setupKey: string };

function initialTimezone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

export default function SetupView() {
  const [open, setOpen] = useState<boolean | null>(null);
  const [values, setValues] = useState<SetupValues>({ name: '', email: '', companyName: '', timezone: initialTimezone(), weekStart: '1', setupKey: '' });
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  useEffect(() => {
    let active = true;
    apiRequest<SetupStatus>('/api/setup/status').then((status) => { if (active) setOpen(status.setupOpen); }, () => { if (active) setError('Tempo could not check whether first-time setup is available. Refresh and try again.'); });
    return () => { active = false; };
  }, []);

  function change(field: keyof SetupValues, value: string) { setValues((current) => ({ ...current, [field]: value })); }

  async function submit(event: FormEvent) {
    event.preventDefault(); setError('');
    if (password.length < 12) { setError('Choose a password with at least 12 characters.'); return; }
    if (password !== confirmPassword) { setError('The passwords do not match.'); return; }
    setBusy(true);
    try {
      await apiRequest('/api/setup', {
        method: 'POST',
        body: JSON.stringify({
          name: values.companyName, timezone: values.timezone, weekStart: Number(values.weekStart), setupKey: values.setupKey,
          account: { name: values.name, email: values.email, password },
        }),
      });
      router.push('/');
    } catch (caught) {
      if (caught instanceof ApiError) {
        if (caught.status === 400) setError(`Please check the details and try again. ${caught.message}`);
        else if (caught.status === 401) setError('Tempo could not confirm those account details. Check the email and password and try again.');
        else if (caught.status === 403) setError('That company setup key is not correct. Check the key and try again.');
        else if (caught.status === 409) setError('Tempo is already set up. Sign in to continue.');
        else if (caught.status === 503) setError('First-time setup is temporarily unavailable. Ask your Tempo administrator to configure the company setup key.');
        else setError(caught.message);
      } else setError(errorMessage(caught, 'Tempo could not complete setup. Check your details and try again.'));
      setPassword(''); setConfirmPassword('');
    } finally { setBusy(false); }
  }

  if (open === false) return <AuthCard><h1>Tempo is already set up - sign in</h1><p className="muted">This Tempo workspace already has a company.</p><a className="start-button" href="/login">Sign in</a></AuthCard>;
  if (open === null) return <AuthCard><p className="muted">Checking first-time setup…</p><ErrorNote message={error} /></AuthCard>;

  return <AuthCard><p className="eyebrow">Your team&apos;s time, in rhythm</p><h1>Set up Tempo</h1><p className="muted">Create your account and your company workspace.</p>
    <form onSubmit={submit}>
      <Label>Full name<Input required autoComplete="name" value={values.name} onChange={(e) => change('name', e.target.value)} /></Label>
      <Label>Email<Input required type="email" autoComplete="email" value={values.email} onChange={(e) => change('email', e.target.value)} /></Label>
      <Label>Password<Input required type="password" autoComplete="new-password" minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} /><small className="muted">At least 12 characters.</small></Label>
      <Label>Confirm password<Input required type="password" autoComplete="new-password" minLength={12} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} /></Label>
      <Label>Company name<Input required maxLength={120} autoComplete="organization" value={values.companyName} onChange={(e) => change('companyName', e.target.value)} /></Label>
      <Label>Timezone (IANA)<Input required value={values.timezone} onChange={(e) => change('timezone', e.target.value)} /></Label>
      <Label>Week starts on<select value={values.weekStart} onChange={(e) => change('weekStart', e.target.value)}><option value="1">Monday</option><option value="0">Sunday</option><option value="6">Saturday</option></select></Label>
      <Label>Company setup key<Input required type="password" autoComplete="off" value={values.setupKey} onChange={(e) => change('setupKey', e.target.value)} /></Label>
      <ErrorNote message={error} />
      <Button className="start-button" type="submit" disabled={busy}>{busy ? 'Setting up…' : 'Create company'}</Button>
    </form>
    <a className="text-button setup-sign-in" href="/login">Already have an account? Sign in</a>
  </AuthCard>;
}
