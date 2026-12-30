'use client';
import { useState, type FormEvent } from 'react';
import { Laptop, Smartphone } from 'lucide-react';
import { InlineText } from '@/components/house/inline-text';
import { PendingLabel } from '@/components/house/motion';
import { SecretInput } from '@/components/house/secret-input';
import { SettingRow, SettingRows } from '@/components/house/setting-row';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { Badge, Notice } from '@/components/ui/display';
import { SettingsSection } from '@/components/ui/settings';
import { ListSkeleton, LoadFailed } from '../../frame/load-state';
import { SavingChoice, SavingSwitch } from '../../frame/saving';
import { ThemeChoice } from '../../frame/theme-choice';
import { say } from '../../frame/toast';
import { useUpdateViewer, useViewer } from '../../frame/viewer';
import { errorMessage, sendJson } from '../../lib/client-api';
import { changed, useData } from '../../lib/data';
import { momentName } from '../../lib/display';
import { isValidPassword, passwordMin, passwordRequirement } from '../../lib/password-policy';
import { isValidTimezone, workingTimezone } from '../../lib/validation';
import { reviews, roleLabel } from '../../lib/viewer-types';
import { zoneChoices, zoneName } from './zones';

export function Profile() {
  const { user, member, company } = useViewer(), update = useUpdateViewer();
  const broken = member.timezone && !isValidTimezone(member.timezone);
  return <SettingsSection title="Profile" description="How others see you, and the clock your days are counted on.">
    <SettingRows>
      <InlineText id="name" label="Name" value={user.name} maxLength={120} autoComplete="name" onSave={async (name) => {
        await sendJson('/api/me', 'PATCH', { name }); update((now) => ({ ...now, user: { ...now.user, name } })); void changed();
      }} />
      <SettingRow id="email" label="Email" help="You sign in with this address, so it cannot be changed here.">{user.email}</SettingRow>
      <SettingRow id="role" label="Role" help={member.role === 'admin' ? undefined : 'An admin can change this.'}>{roleLabel[member.role]}</SettingRow>
      <SavingChoice id="zone" label="Time zone" help="Decides on which day your time counts. Time you already saved stays on its day." value={member.timezone ?? ''}
        warning={broken ? `“${member.timezone}” is not a time zone the app knows. Until you choose one, the company’s is used.` : undefined}
        options={[{ value: '', label: `Same as the company (${zoneName(company.timezone)})` }, ...zoneChoices(member.timezone)]}
        save={async (zone) => { await sendJson('/api/members', 'PATCH', { id: member.id, timezone: zone || null }); update((now) => ({ ...now, member: { ...now.member, timezone: zone || null } })); void changed(); }} />
    </SettingRows>
  </SettingsSection>;
}

export function Password() {
  const { user } = useViewer();
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<{ at: 'now' | 'next' | 'again' | 'form'; text: string } | null>(null);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget, field = (name: string) => String(new FormData(form).get(name) ?? '');
    const now = field('now'), next = field('next');
    const wrong = !now ? { at: 'now' as const, text: 'Enter the password you use now.' } : !isValidPassword(next) ? { at: 'next' as const, text: passwordRequirement } : next !== field('again') ? { at: 'again' as const, text: 'The two new passwords are not the same.' } : null;
    setProblem(wrong);
    if (wrong) { form.querySelector<HTMLInputElement>(`#password-${wrong.at}`)?.focus(); return; }
    setBusy(true);
    try { await sendJson('/api/auth/change-password', 'POST', { password: now, newPassword: next }); form.reset(); say('Your password is changed. Other devices were signed out.'); void changed(); }
    catch (failure) { const text = errorMessage(failure, 'Your password could not be changed. Try again.'); setProblem({ at: /use now/.test(text) && !/different/.test(text) ? 'now' : 'form', text }); }
    finally { setBusy(false); }
  }
  const error = (at: string) => problem?.at === at ? problem.text : undefined;
  return <SettingsSection title="Password" description="Changing it signs you out on every other device.">
    <SettingRows onSubmit={(event) => void save(event)} foot={<><Button type="submit" aria-disabled={busy}><PendingLabel busy={busy} label="Change password" pending="Changing…" /></Button>{error('form') && <span role="alert" className="text-destructive">{error('form')}</span>}</>}>
      <input type="email" autoComplete="username" value={user.email} readOnly hidden />
      <SettingRow id="password-now" label="Password you use now" control="field" error={error('now')}><SecretInput id="password-now" name="now" autoComplete="current-password" aria-invalid={Boolean(error('now'))} /></SettingRow>
      <SettingRow id="password-next" label="New password" help={`At least ${passwordMin} characters.`} control="field" error={error('next')}><SecretInput id="password-next" name="next" autoComplete="new-password" aria-describedby="password-next-help" aria-invalid={Boolean(error('next'))} /></SettingRow>
      <SettingRow id="password-again" label="New password again" control="field" error={error('again')}><SecretInput id="password-again" name="again" autoComplete="new-password" aria-invalid={Boolean(error('again'))} /></SettingRow>
    </SettingRows>
  </SettingsSection>;
}

type Device = { id: string; createdAt: string; expiresAt: string; userAgent: string | null };
/** "Chrome on Mac" from what the browser says about itself. */
function deviceName(agent: string | null) {
  if (!agent) return 'Unknown device';
  const browser = /Edg\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : /Firefox\/|FxiOS/.test(agent) ? 'Firefox' : /Chrome\/|CriOS/.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'Browser';
  const system = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android' : /Mac OS X/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser === 'Browser' ? 'Unknown device' : browser;
}
export function Devices() {
  const viewer = useViewer(), zone = workingTimezone(viewer.member.timezone, viewer.company.timezone);
  const { data, error, reload } = useData<{ items: Device[]; currentSessionId: string | null }>('/api/sessions');
  const [asked, setAsked] = useState<Device | 'all' | null>(null);
  async function out(which: Device | 'all') {
    setAsked(null);
    try { await sendJson('/api/sessions', 'POST', which === 'all' ? { allOther: true } : { sessionId: which.id }); say(which === 'all' ? 'All other devices are signed out' : 'This device is signed out'); await reload(); }
    catch (failure) { say(errorMessage(failure, 'This did not work. Try again.'), { problem: true }); }
  }
  const here = data?.currentSessionId, items = [...data?.items ?? []].sort((a, b) => Number(b.id === here) - Number(a.id === here) || b.createdAt.localeCompare(a.createdAt)), others = items.filter((item) => item.id !== here);
  return <SettingsSection title="Devices" description="Where you are signed in. Sign out a device you no longer use." action={others.length > 1 && <Button type="button" variant="secondary" onClick={() => setAsked('all')}>Sign out all others</Button>}>
    {!data ? error ? <LoadFailed what="Your devices" error={error} retry={reload} /> : <ListSkeleton rows={2} /> : <div data-panel=""><ul className="divide-y divide-edge">{items.map((item) => {
      const Icon = /iPhone|Android/.test(item.userAgent ?? '') ? Smartphone : Laptop, name = deviceName(item.userAgent);
      return <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4"><Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1"><p className="flex flex-wrap items-center gap-2 font-medium">{name}{item.id === here && <Badge tone="success">This device</Badge>}</p><p className="text-xs text-muted-foreground">Signed in {momentName(item.createdAt, zone)}</p></div>
        {item.id !== here && <Button type="button" variant="secondary" aria-label={`Sign out ${name}, signed in ${momentName(item.createdAt, zone)}`} onClick={() => setAsked(item)}>Sign out</Button>}</li>;
    })}</ul></div>}
    <Confirm open={Boolean(asked)} onOpenChange={(open) => { if (!open) setAsked(null); }} title={asked === 'all' ? 'Sign out all other devices?' : `Sign out ${asked ? deviceName(asked.userAgent) : ''}?`} action="Sign out" onConfirm={() => { if (asked) void out(asked); }}>You will need your password to sign in there again. A running timer keeps running.</Confirm>
  </SettingsSection>;
}

export function Notifications() {
  const viewer = useViewer(), { member, company } = viewer, update = useUpdateViewer();
  const save = (key: 'notifyDue' | 'notifyReturned' | 'notifyReview') => async (on: boolean) => { await sendJson('/api/me', 'PATCH', { [key]: on }); update((now) => ({ ...now, member: { ...now.member, [key]: on } })); };
  return <SettingsSection title="Notifications" description={`Emails to ${viewer.user.email}. An email you turn off is not sent.`}>
    <SettingRows>
      <SavingSwitch id="notify-due" label="My week is due" help={company.reminderSubmitEnabled ? 'A reminder when you have not submitted your week in time.' : 'An admin has turned these reminders off for everybody.'} disabled={!company.reminderSubmitEnabled} value={member.notifyDue} save={save('notifyDue')} />
      <SavingSwitch id="notify-returned" label="My week was sent back or opened again" help="With the reason, so you know what to change. The timesheet shows it as well." value={member.notifyReturned} save={save('notifyReturned')} />
      {reviews(viewer) && <SavingSwitch id="notify-review" label="A week waits for my approval" help={company.reminderReviewEnabled ? 'A reminder when a submitted week is still waiting for you.' : 'An admin has turned these reminders off for everybody.'} disabled={!company.reminderReviewEnabled} value={member.notifyReview} save={save('notifyReview')} />}
    </SettingRows>
    <Notice className="mt-4">Invitations and password emails always arrive.</Notice>
  </SettingsSection>;
}

export function Appearance() { return <SettingsSection title="Appearance" description="How the app looks on this device."><ThemeChoice /></SettingsSection>; }
