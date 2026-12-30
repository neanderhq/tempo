'use client';
import { useState } from 'react';
import { Mail } from 'lucide-react';
import { Badge, Empty, Fold, TableFrame, type Tone } from '@/components/ui/display';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { RowMenu } from '@/components/ui/row-menu';
import { Select } from '@/components/ui/select';
import { SettingsSection } from '@/components/ui/settings';
import { Counted, ListTools, NothingFound, Pager } from '../../frame/list';
import { ListSkeleton, LoadFailed, StaleNote } from '../../frame/load-state';
import { say } from '../../frame/toast';
import { useViewer } from '../../frame/viewer';
import { errorMessage, sendJson } from '../../lib/client-api';
import { changed, useData } from '../../lib/data';
import { momentName, pluralCount } from '../../lib/display';
import { workingTimezone } from '../../lib/validation';

type Attempt = { id: string; status: string; createdAt: string };
type Delivery = { id: string; kind: string; to: string | null; status: string; createdAt: string; retryable: boolean; reissuable: boolean; history: Attempt[] };
const kinds: Record<string, string> = { invitation: 'Invitation', password_reset: 'New password', submission_due: 'Reminder: week is due', review_due: 'Reminder: week waits for approval', week_returned: 'Week sent back', week_reopened: 'Week opened again' };
const states: Record<string, [Tone, string, string?]> = {
  pending: ['info', 'Waiting to be sent'], processing: ['info', 'Being sent'], retry: ['info', 'Will be tried again'], queued: ['info', 'Being delivered'], provider_accepted: ['success', 'Sent'],
  failed: ['critical', 'Not sent', 'Something went wrong while sending.'], rejected: ['critical', 'Refused', 'The address was refused. Check that it is written correctly.'], expired: ['critical', 'Gave up', 'It could not be delivered in time.'],
  uncertain: ['warning', 'Not certain', 'The email service has not confirmed it yet. The app keeps asking.'], not_configured: ['critical', 'Email is not set up', 'Nothing was sent. Email has to be connected for this app first.'],
  qa_blocked: ['neutral', 'Test address', 'Addresses that end in .test never get an email.'], cancelled: ['neutral', 'No longer needed'], reissued: ['neutral', 'Sent again as a new email'],
};
export function EmailDelivery() {
  const { member, company } = useViewer(), zone = workingTimezone(member.timezone, company.timezone), [status, setStatus] = useState(''), [page, setPage] = useState(1);
  const { data, error, stale, reload } = useData<{ items: Delivery[]; total: number }>(`/api/jobs?page=${page}&pageSize=25${status ? `&status=${status}` : ''}`);
  async function again(item: Delivery) { try { await sendJson('/api/jobs', 'POST', { id: item.id, action: item.reissuable ? 'reissue' : 'retry' }); await changed(); say('The email is queued again'); } catch (failure) { say(errorMessage(failure, 'This did not work. Try again.'), { problem: true }); } }
  const choices = Object.entries(states).filter(([value]) => value !== 'reissued').map(([value, [, label]]) => ({ value, label }));
  return <SettingsSection title="Email delivery" description="Every email the app wanted to send, and what became of it.">
    {!data ? error ? <LoadFailed what="Emails" error={error} retry={reload} /> : <ListSkeleton tools /> : <><StaleNote error={error} retry={reload} />
      {(data.total > 0 || status) && <ListTools><Select aria-label="Status" value={status} onValueChange={(next) => { setStatus(next); setPage(1); }} className="md:w-56" options={[{ value: '', label: 'All statuses' }, ...choices]} /></ListTools>}
      <div data-refreshing={stale || undefined}><TableFrame label="Emails" after={!data.items.length && (status ? <NothingFound what="emails" clear={() => setStatus('')} /> : <Empty icon={Mail} title="No emails yet">Invitations, reminders and password emails appear here.</Empty>)}>
        <thead><tr><th><Counted count={data.total}>Email</Counted></th><th className="max-md:hidden">Queued</th><th>Status</th><th className="w-12"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{data.items.map((item) => { const [tone, words, why] = states[item.status] ?? ['neutral', item.status]; return <tr key={item.id}><td><p className="font-medium">{kinds[item.kind] ?? item.kind}</p><p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{item.to ?? 'Address no longer readable'}</p></td>
          <td className="whitespace-nowrap max-md:hidden">{momentName(item.createdAt, zone)}</td>
          <td><Badge tone={tone}>{words}</Badge>{why && <p className="mt-1.5 max-w-72 text-xs text-muted-foreground">{why}{item.kind === 'password_reset' && tone === 'critical' && ' The person can ask for a new one on the sign-in page.'}</p>}
            {item.history.length > 1 && <Fold inline title={<span className="text-xs">{pluralCount(item.history.length, 'step')}</span>}><ul className="grid gap-1 text-xs text-muted-foreground">{item.history.map((step) => <li key={step.id}>{momentName(step.createdAt, zone)}: {(states[step.status]?.[1] ?? step.status).toLowerCase()}</li>)}</ul></Fold>}</td>
          <td>{(item.retryable || item.reissuable) && <RowMenu label={`Actions for the email to ${item.to ?? 'this person'}`}><DropdownMenuItem onSelect={() => void again(item)}>Send again</DropdownMenuItem></RowMenu>}</td></tr>; })}</tbody></TableFrame></div>
      <Pager label="Pages of emails" page={page} pages={Math.ceil(data.total / 25)} go={setPage} /></>}
  </SettingsSection>;
}
