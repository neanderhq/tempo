'use client';
import { useState } from 'react';
import { InlineText } from '@/components/house/inline-text';
import { PictureSetting } from '@/components/house/picture-setting';
import { SettingRow, SettingRows } from '@/components/house/setting-row';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { SettingsSection } from '@/components/ui/settings';
import { Confirm } from '@/components/ui/dialog';
import { SavingChoice, SavingSwitch } from '../../frame/saving';
import { say } from '../../frame/toast';
import { useUpdateViewer, useViewer } from '../../frame/viewer';
import { errorMessage, sendJson } from '../../lib/client-api';
import { changed, useData } from '../../lib/data';
import { dayName, reminderDay, weekdayLong, weekdays, weekLabel, addDays } from '../../lib/display';
import { isValidTimezone, workingTimezone } from '../../lib/validation';
import type { Company } from '../../lib/viewer-types';
import { partsIn } from '../../lib/zone';
import { weekStartForDate } from '../../lib/timesheet-calendar';
import { personName, type PersonRow } from './person';
import { zoneChoices } from './zones';

function useCompany() {
  const { company, logo } = useViewer(), update = useUpdateViewer();
  return { company, logo, update, save: async (values: Partial<Company>) => {
    const saved = await sendJson<Company>('/api/company', 'PATCH', values);
    update((now) => ({ ...now, company: { ...now.company, ...saved }, companies: now.companies.map((one) => one.id === saved.id ? { ...one, name: saved.name } : one) }));
    void changed();
  } };
}
const asText = (blob: Blob) => new Promise<string>((done, fail) => { const reader = new FileReader(); reader.onload = () => done(String(reader.result).split(',')[1]); reader.onerror = () => fail(new Error('This picture could not be read. Try again.')); reader.readAsDataURL(blob); });

export function General() {
  const { company, logo, save, update } = useCompany(), people = useData<{ items: PersonRow[] }>('/api/members?pageSize=1000').data?.items ?? [];
  const standIn = company.fallbackApproverId;
  return <SettingsSection title="General" description="The basics everybody in the company shares.">
    <SettingRows>
      <InlineText id="company-name" label="Company name" value={company.name} maxLength={120} onSave={(name) => save({ name })} />
      <PictureSetting id="company-logo" label="Logo" help="Shown in the side panel, on the sign-in page and in emails." picture={logo} empty={company.name.trim()[0]?.toUpperCase()} onSave={async (picture) => {
        const saved = await sendJson<{ logo: string | null }>('/api/company', 'PATCH', { logo: picture && await asText(picture) });
        update((now) => ({ ...now, logo: saved.logo }));
      }} />
      <SavingChoice id="company-zone" label="Time zone" help="For everybody who has not chosen their own. Saved time stays on its day." value={company.timezone} options={zoneChoices(company.timezone)} save={(timezone) => save({ timezone })}
        warning={isValidTimezone(company.timezone) ? undefined : `“${company.timezone}” is not a time zone the app knows. Choose one from the list.`} />
      <SavingChoice id="week-start" label="First day of the week" help="Can only change while no week has been submitted yet." value={String(company.weekStart)} options={weekdays.map((label, day) => ({ value: String(day), label }))} save={(day) => save({ weekStart: Number(day) })} />
      <SavingChoice id="stand-in" label="Stand-in for approvals" help="Gets the weeks of people without a manager, or whose manager left." value={standIn ?? ''} save={(id) => save({ fallbackApproverId: id || null })}
        options={[{ value: '', label: 'Nobody, an admin does it' }, ...people.filter((person) => person.active || person.id === standIn).map((person) => ({ value: person.id, label: personName(person), detail: person.email ?? undefined, person: true }))]} />
    </SettingRows>
  </SettingsSection>;
}

const times = Array.from({ length: 48 }, (_, half) => `${String(Math.floor(half / 2)).padStart(2, '0')}:${half % 2 ? '30' : '00'}`);
const clock = (hour: number, minute: number) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

function Reminder({ kind }: { kind: 'Submit' | 'Review' }) {
  const { company, save } = useCompany(), zone = workingTimezone(company.timezone);
  const on = company[`reminder${kind}Enabled`], day = company[`reminder${kind}Weekday`], time = clock(company[`reminder${kind}Hour`], company[`reminder${kind}Minute`]);
  // Said with the week that is running now, so nobody has to work out what "Monday" means.
  const week = weekStartForDate(partsIn(new Date(), zone).date, company.weekStart), due = reminderDay(week, company.weekStart, day);
  const inWeek = due <= addDays(week, 6), id = kind === 'Submit' ? 'due' : 'review';
  return <>
    <SavingSwitch id={`${id}-on`} label={kind === 'Submit' ? 'Remind people to submit their week' : 'Remind approvers of waiting weeks'} help={kind === 'Submit' ? 'One email to everybody whose week is still open at that time.' : 'One email for each submitted week that still waits. A week submitted late gets one more day.'} value={on} save={(next) => save({ [`reminder${kind}Enabled`]: next })} />
    {(on || kind === 'Submit') && <SavingChoice id={`${id}-day`} label={kind === 'Submit' ? 'Weeks are due on' : 'Reminder on'} help={`${inWeek ? `${weekdayLong(due)} of the same week` : `${weekdayLong(due)} after the week has ended`}. For the week of ${weekLabel(week)}: ${dayName(due)}.`} value={String(day)} options={weekdays.map((label, index) => ({ value: String(index), label }))} save={(next) => save({ [`reminder${kind}Weekday`]: Number(next) })} />}
    {(on || kind === 'Submit') && <SavingChoice id={`${id}-time`} label={kind === 'Submit' ? 'Due at' : 'Time of the reminder'} help="On the company’s clock." value={time} options={[...new Set([...times, time])].sort().map((value) => ({ value, label: value }))} save={(next) => save({ [`reminder${kind}Hour`]: Number(next.slice(0, 2)), [`reminder${kind}Minute`]: Number(next.slice(3)) })} />}
  </>;
}

export function Reminders() {
  const { company, save } = useCompany(), zone = workingTimezone(company.timezone), today = partsIn(new Date(), zone).date;
  const [day, setDay] = useState<string | null>(null), [error, setError] = useState(''), locked = company.cutoffLockDate;
  async function lock(next: string | null) {
    setDay(null); setError('');
    try { await save({ cutoffLockDate: next }); say(next ? `Days up to ${dayName(next)} are locked` : 'No days are locked'); } catch (failure) { setError(errorMessage(failure, 'This could not be saved. Try again.')); }
  }
  return <SettingsSection title="Reminders & lock" description="When weeks are due, and which days nobody can change any more.">
    <SettingRows><Reminder kind="Submit" /><Reminder kind="Review" />
      <SettingRow id="lock" label="Locked days" help={locked ? `Nobody can add, change or delete time up to ${dayName(locked)}.` : 'Lock past days, for example after payroll. Nobody can then add, change or delete time on them.'} error={error || undefined}>
        <div className="flex flex-wrap items-center gap-2 sm:justify-end"><DateField id="lock-day" label="Lock all days up to" value={locked ?? ''} empty="Nothing locked" today={today} max={today} weekStart={company.weekStart} onChange={(next) => { if (next && next !== locked) setDay(next); }} className="w-44" />
          {locked && <Button type="button" variant="secondary" onClick={() => setDay('')}>Unlock</Button>}</div></SettingRow>
    </SettingRows>
    <Confirm open={day !== null} onOpenChange={(open) => { if (!open) setDay(null); }} title={day ? `Lock all days up to ${dayName(day)}?` : 'Unlock all days?'} action={day ? 'Lock days' : 'Unlock'} onConfirm={() => void lock(day || null)}>
      {day ? 'Nobody can add, change or delete time on them, admins included. You can unlock them again here.' : 'People can change time on these days again, except in approved weeks.'}</Confirm>
  </SettingsSection>;
}
