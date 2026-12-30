'use client';
import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Copy, MailPlus, Plus, Users } from 'lucide-react';
import { InitialsAvatar } from '@/components/house/initials-avatar';
import { SettingRow } from '@/components/house/setting-row';
import { Button } from '@/components/ui/button';
import { Confirm, WindowBody } from '@/components/ui/dialog';
import { Badge, Empty, Notice, TableFrame, type Tone } from '@/components/ui/display';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PageTabs, useKept } from '@/components/ui/page-tabs';
import { RowMenu } from '@/components/ui/row-menu';
import { SearchSelect } from '@/components/ui/search-select';
import { Select } from '@/components/ui/select';
import { SettingsSection } from '@/components/ui/settings';
import { Counted, ListTools, matches, NothingFound, Pager, usePages } from '../../frame/list';
import { ListSkeleton, LoadFailed, StaleNote } from '../../frame/load-state';
import { SavingChoice } from '../../frame/saving';
import { say } from '../../frame/toast';
import { useUpdateViewer, useViewer } from '../../frame/viewer';
import { useAddress, Window, WindowForm } from '../../frame/window';
import { errorMessage, sendJson } from '../../lib/client-api';
import { changed, useData } from '../../lib/data';
import { dayName } from '../../lib/display';
import { roleLabel, type Role } from '../../lib/viewer-types';
import { workingTimezone } from '../../lib/validation';
import { partsIn } from '../../lib/zone';
import { personName, type PersonRow } from './person';
import { zoneChoices, zoneName } from './zones';

type Team = { id: string; name: string; managerId: string | null };
type Invitation = { id: string; email: string; role: Role; status: 'pending' | 'accepted' | 'revoked'; expiresAt: string; createdAt: string; canReplace: boolean; delivery: 'sent' | 'waiting' | 'link' | 'failed' };
type Created = { invitation: { id: string; email: string }; emailReady: boolean };
type Link = { link: string; expiresAt: string; email: string };
const roles = (['member', 'manager', 'admin'] as const).map((role) => ({ value: role, label: roleLabel[role] }));
const roleHelp: Record<Role, string> = { member: 'Tracks their own time.', manager: 'Also approves the weeks of their people and looks after projects.', admin: 'Can do everything, settings included.' };

const over = (item: Invitation) => item.status === 'pending' && new Date(item.expiresAt) < new Date();
function standing(item: Invitation): [Tone, string] {
  if (item.status === 'accepted') return ['success', 'Joined'];
  if (item.status === 'revoked') return ['neutral', 'Cancelled'];
  if (over(item)) return ['neutral', 'Expired'];
  return { sent: ['info', 'Email sent'], waiting: ['info', 'Email on its way'], link: ['info', 'Private link made'], failed: ['critical', 'Email not sent'] }[item.delivery] as [Tone, string];
}

export function People() {
  const { member } = useViewer(), admin = member.role === 'admin', tab = useSearchParams().get('tab');
  const people = useData<{ items: PersonRow[] }>('/api/members?pageSize=1000'), teams = useData<Team[]>('/api/teams'), invitations = useData<Invitation[]>('/api/invitations');
  const [inviting, setInviting] = useState(false), [link, setLink] = useState<Link | null>(null);
  // One line for each address: its newest invitation. Older ones that were replaced only take up room.
  const newest = (invitations.data ?? []).toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).filter((item, index, all) => all.findIndex((other) => other.email.toLowerCase() === item.email.toLowerCase()) === index);
  const open = newest.filter((item) => item.status === 'pending');
  return <SettingsSection title="People" description={admin ? 'Everybody in the company, and what each of them may do.' : 'The people whose weeks you approve. An admin changes roles and managers.'}
    action={<Button type="button" onClick={() => setInviting(true)}><Plus aria-hidden="true" />Invite person</Button>}>
    <PageTabs label="People and invitations" oneRow={[50, 40]} initial={tab ?? undefined} tabs={[
      { value: 'people', label: admin ? 'People' : 'Your people', content: !people.data ? people.error ? <LoadFailed what="People" error={people.error} retry={people.reload} /> : <ListSkeleton /> : <><StaleNote error={people.error} retry={people.reload} /><PeopleList people={people.data.items} teams={teams.data ?? []} admin={admin} invite={() => setInviting(true)} /></> },
      { value: 'invitations', label: 'Invitations', count: open.length || undefined, content: !invitations.data ? invitations.error ? <LoadFailed what="Invitations" error={invitations.error} retry={invitations.reload} /> : <ListSkeleton /> : <Invitations items={newest} onLink={setLink} invite={() => setInviting(true)} /> },
    ]} />
    <Window open={inviting} onClose={() => setInviting(false)} title="Invite person" description="They get an email with a link that works once, for 7 days."><Invite people={people.data?.items ?? []} teams={teams.data ?? []} admin={admin} done={() => setInviting(false)} onLink={setLink} /></Window>
    <PrivateLink link={link} close={() => setLink(null)} />
  </SettingsSection>;
}

const makeLink = async (id: string, email: string): Promise<Link> => { const made = await sendJson<{ link: string; expiresAt: string }>('/api/invitations', 'POST', { action: 'link', invitationId: id }); void changed(); return { ...made, email }; };
/** The app only says what it knows: an email is on its way, or email is not set up and nothing was sent. */
async function told(result: Created, onLink: (link: Link) => void) {
  if (result.emailReady) return say(`The invitation for ${result.invitation.email} is on its way by email`);
  onLink(await makeLink(result.invitation.id, result.invitation.email));
}

function Invite({ people, teams, admin, done, onLink }: { people: PersonRow[]; teams: Team[]; admin: boolean; done: () => void; onLink: (link: Link) => void }) {
  const [email, setEmail] = useState(''), [role, setRole] = useState<Role>('member'), [managerId, setManager] = useState(''), [teamId, setTeam] = useState('');
  return <WindowForm action="Send invitation" pending="Sending…" save={async () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw new Error('Enter an email address like name@example.com.');
    if (people.some((person) => person.active && person.email?.toLowerCase() === email.trim().toLowerCase())) throw new Error('This person is already in the company.');
    const result = await sendJson<Created | { emailReady: boolean }>('/api/invitations', 'POST', { action: 'create', email: email.trim(), role: admin ? role : 'member', managerId: admin ? managerId || undefined : undefined, teamId: admin ? teamId || undefined : undefined });
    done(); void changed();
    if ('invitation' in result) await told(result, onLink).catch((failure) => say(errorMessage(failure, 'The private link could not be made. Try it from the list.'), { problem: true }));
    else say(result.emailReady ? 'If this address can still be invited, the email is on its way' : 'Email is not set up here, so nothing was sent. Ask an admin to pass on a private link.', { problem: !result.emailReady });
  }}>
    <Field label="Email" htmlFor="invite-email"><Input id="invite-email" type="email" autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" /></Field>
    {admin && <>
      <Field label="Role" htmlFor="invite-role" hint={roleHelp[role]}><Select id="invite-role" aria-label="Role" value={role} onValueChange={(next) => setRole(next as Role)} options={roles} /></Field>
      <Field label="Manager" htmlFor="invite-manager" hint="Approves their weeks. Without one, an admin does."><SearchSelect id="invite-manager" label="Manager" value={managerId} onPick={setManager} options={[{ value: '', label: 'Nobody' }, ...leads(people)]} /></Field>
      {teams.length > 0 && <Field label="Team" htmlFor="invite-team"><SearchSelect id="invite-team" label="Team" value={teamId} onPick={setTeam} options={[{ value: '', label: 'No team' }, ...teams.map((team) => ({ value: team.id, label: team.name }))]} /></Field>}
    </>}
  </WindowForm>;
}
const leads = (people: PersonRow[], except?: string) => people.filter((person) => person.active && person.role !== 'member' && person.id !== except).map((person) => ({ value: person.id, label: personName(person), detail: person.email ?? undefined, person: true }));

function PrivateLink({ link, close }: { link: Link | null; close: () => void }) {
  const [copied, setCopied] = useState<Link | null>(null);
  async function copy() { if (!link) return; try { await navigator.clipboard.writeText(link.link); setCopied(link); } catch { document.querySelector<HTMLInputElement>('#private-link')?.select(); } }
  return <Window open={Boolean(link)} onClose={close} title={`Private link for ${link?.email ?? ''}`} description="Nothing was sent by email. Pass this link on yourself.">
    <WindowBody><div data-saves-itself="" className="flex gap-2"><Input id="private-link" readOnly value={link?.link ?? ''} aria-label="Private link" onFocus={(event) => event.target.select()} /><Button type="button" onClick={() => void copy()}><Copy aria-hidden="true" />{copied && copied === link ? 'Copied' : 'Copy link'}</Button></div>
      <Notice tone="warning">Give it only to {link?.email}: whoever opens it can join as this person. It works once, until {link ? dayName(link.expiresAt.slice(0, 10)) : ''}. Every earlier link has stopped working, and this one is not shown again.</Notice></WindowBody>
  </Window>;
}

function PeopleList({ people, teams, admin, invite }: { people: PersonRow[]; teams: Team[]; admin: boolean; invite: () => void }) {
  const { member, company } = useViewer(), zone = workingTimezone(company.timezone);
  const [text, setText] = useKept('people-text'), [role, setRole] = useKept('people-role'), [status, setStatus] = useKept('people-status', 'active'), [teamId, setTeam] = useKept('people-team');
  const record = useAddress('person'), opened = people.find((person) => person.id === record.value), byId = new Map(people.map((person) => [person.id, person])), team = new Map(teams.map((one) => [one.id, one.name]));
  const found = people.filter((person) => matches(text, person.name, person.email) && (!role || person.role === role) && (!teamId || person.teamId === teamId) && (!status || (status === 'active') === person.active)), { shown, ...pages } = usePages(found);
  if (!people.length) return <div data-panel=""><Empty icon={Users} title="Nobody here yet" action={<Button type="button" onClick={invite}>Invite person</Button>}>People whose manager you are appear here.</Empty></div>;
  return <>
    <ListTools search={{ label: 'Search people', value: text, onChange: setText }}>
      <Select aria-label="Status" value={status} onValueChange={setStatus} className="md:w-32" options={[{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Deactivated' }, { value: '', label: 'All statuses' }]} />
      <Select aria-label="Role" value={role} onValueChange={setRole} className="md:w-32" options={[{ value: '', label: 'All roles' }, ...roles]} />
      {teams.length > 0 && <SearchSelect label="Team" value={teamId} onPick={setTeam} className="md:w-36" options={[{ value: '', label: 'All teams' }, ...teams.map((one) => ({ value: one.id, label: one.name }))]} />}
    </ListTools>
    <TableFrame label="People" after={!found.length && <NothingFound what="people" clear={() => { setText(''); setRole(''); setStatus(''); setTeam(''); }} />}>
      <thead><tr><th><Counted count={found.length}>Person</Counted></th><th className="max-md:hidden">Role</th><th className="max-xl:hidden">Manager</th><th className="max-xl:hidden">Team</th><th className="max-sm:hidden">Status</th></tr></thead>
      <tbody>{shown.map((person) => <tr key={person.id} data-row="">
        <td><div className="flex min-w-0 items-center gap-3"><InitialsAvatar id={person.id} name={personName(person)} size="small" /><div className="min-w-0"><button type="button" data-row-link="" onClick={() => record.open(person.id)}>{personName(person)}{person.id === member.id && ' (you)'}</button>
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{person.email}<span className="md:hidden"> · {roleLabel[person.role]}{!person.active && ' · Deactivated'}</span></p></div></div></td>
        <td className="max-md:hidden">{roleLabel[person.role]}</td>
        <td className="max-xl:hidden">{person.managerId ? byId.has(person.managerId) ? personName(byId.get(person.managerId)) : person.managerId === member.id ? 'You' : 'Somebody else' : <span className="text-muted-foreground">Nobody</span>}</td>
        <td className="max-xl:hidden">{person.teamId ? team.get(person.teamId) : <span className="text-muted-foreground">None</span>}</td>
        <td className="max-sm:hidden"><Badge tone={person.active ? 'success' : 'neutral'}>{person.active ? 'Active' : 'Deactivated'}</Badge></td></tr>)}</tbody>
    </TableFrame>
    <Pager label="Pages of people" {...pages} />
    <Window drawer open={Boolean(opened)} onClose={record.close} title={personName(opened)} description={opened?.email} status={opened && !opened.active ? <Badge>Deactivated</Badge> : undefined}>{opened && <PersonRecord person={opened} people={people} teams={teams} admin={admin} today={partsIn(new Date(), zone).date} />}</Window>
  </>;
}

function PersonRecord({ person, people, teams, admin }: { person: PersonRow; people: PersonRow[]; teams: Team[]; admin: boolean; today: string }) {
  const { member, company } = useViewer(), update = useUpdateViewer(), [asked, setAsked] = useState(false), [error, setError] = useState(''), name = personName(person), self = person.id === member.id;
  const save = async (values: Partial<PersonRow>) => {
    await sendJson('/api/members', 'PATCH', { id: person.id, ...values });
    // Your own role decides what you may see, so the whole page is drawn again.
    if (self && values.role) { window.location.reload(); return; }
    if (self && 'timezone' in values) update((now) => ({ ...now, member: { ...now.member, timezone: values.timezone ?? null } }));
    await changed();
  };
  async function turn(active: boolean) { setAsked(false); setError(''); try { await save({ active }); say(active ? `${name} is active again` : `${name} is deactivated`); } catch (failure) { setError(errorMessage(failure, 'This could not be saved. Try again.')); } }
  const manager = person.managerId && !people.some((one) => one.id === person.managerId) ? [{ value: person.managerId, label: person.managerId === member.id ? 'You' : 'Somebody else' }] : [];
  const lead = people.find((one) => one.id === person.managerId);
  return <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
    <div data-setting-rows="">
      {admin ? <SavingChoice id="person-role" label="Role" help={roleHelp[person.role]} value={person.role} options={roles} save={(role) => save({ role: role as Role })} /> : <SettingRow id="person-role" label="Role">{roleLabel[person.role]}</SettingRow>}
      {admin && <SavingChoice id="person-manager" label="Manager" help="Approves their weeks. Without one, an admin does." value={person.managerId ?? ''} save={(id) => save({ managerId: id || null })}
        options={[{ value: '', label: 'Nobody' }, ...leads(people, person.id), ...manager, ...(lead && (!lead.active || lead.role === 'member') ? [{ value: lead.id, label: `${personName(lead)} (can no longer approve)` }] : [])]} />}
      {admin && <SavingChoice id="person-team" label="Team" value={person.teamId ?? ''} options={[{ value: '', label: 'No team' }, ...teams.map((team) => ({ value: team.id, label: team.name }))]} save={(id) => save({ teamId: id || null })} />}
      <SavingChoice id="person-zone" label="Time zone" help="Saved time stays on its day." value={person.timezone ?? ''} options={[{ value: '', label: `Same as the company (${zoneName(company.timezone)})` }, ...zoneChoices(person.timezone)]} save={(zone) => save({ timezone: zone || null })} />
      {admin && !self && <SettingRow id="person-active" label={person.active ? 'Deactivate' : 'Activate'} error={error || undefined} help={person.active ? 'They can no longer sign in here. Their time and weeks stay.' : 'They can sign in again, with the same time and weeks as before.'}>
        <Button type="button" variant="secondary" onClick={() => person.active ? setAsked(true) : void turn(true)}>{person.active ? 'Deactivate' : 'Activate'}</Button></SettingRow>}
    </div>
    <Confirm open={asked} onOpenChange={setAsked} title={`Deactivate ${name}?`} action="Deactivate" onConfirm={() => void turn(false)}><p>{name} can no longer open this company. All their time, weeks and approvals stay, and you can activate them again.</p>{people.some((one) => one.active && one.managerId === person.id) && <p>The weeks of their people go to {company.fallbackApproverId && company.fallbackApproverId !== person.id ? 'the stand-in' : 'an admin'} until you choose another manager.</p>}</Confirm>
  </div>;
}

function Invitations({ items, onLink, invite }: { items: Invitation[]; onLink: (link: Link) => void; invite: () => void }) {
  const [text, setText] = useKept('invitations-text'), [asked, setAsked] = useState<Invitation | null>(null), found = items.filter((item) => matches(text, item.email)), { shown, ...pages } = usePages(found);
  const run = (action: () => Promise<unknown>) => void action().catch((failure) => say(errorMessage(failure, 'This did not work. Try again.'), { problem: true }));
  if (!items.length) return <div data-panel=""><Empty icon={MailPlus} title="No invitations yet" action={<Button type="button" onClick={invite}>Invite person</Button>}>Invite people by email. You see here whether the email went out and who has joined.</Empty></div>;
  return <>
    <ListTools search={{ label: 'Search invitations', value: text, onChange: setText }} />
    <TableFrame label="Invitations" after={!found.length && <NothingFound what="invitations" clear={() => setText('')} />}>
      <thead><tr><th><Counted count={found.length}>Email</Counted></th><th className="max-md:hidden">Role</th><th className="max-lg:hidden">Works until</th><th className="max-sm:hidden">Status</th><th className="w-12"><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{shown.map((item) => { const [tone, words] = standing(item); return <tr key={item.id}>
        <td><p className="font-medium [overflow-wrap:anywhere]">{item.email}</p><p className="text-xs text-muted-foreground md:hidden">{roleLabel[item.role]}</p><div className="mt-2 sm:hidden"><Badge tone={tone}>{words}</Badge></div></td>
        <td className="max-md:hidden">{roleLabel[item.role]}</td><td className="whitespace-nowrap max-lg:hidden">{item.status === 'pending' ? dayName(item.expiresAt.slice(0, 10)) : <span className="text-muted-foreground">–</span>}</td>
        <td className="max-sm:hidden"><Badge tone={tone}>{words}</Badge></td>
        <td>{item.canReplace && <RowMenu label={`Actions for ${item.email}`}>
          <DropdownMenuItem onSelect={() => run(async () => { const result = await sendJson<Created>('/api/invitations', 'POST', { action: 'replace', invitationId: item.id }); void changed(); await told(result, onLink); })}>Send again</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => run(async () => onLink(await makeLink(item.id, item.email)))}>Make private link</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setAsked(item)}>Cancel invitation</DropdownMenuItem></RowMenu>}</td></tr>; })}</tbody>
    </TableFrame>
    <Pager label="Pages of invitations" {...pages} />
    <Confirm open={Boolean(asked)} onOpenChange={(open) => { if (!open) setAsked(null); }} title={`Cancel the invitation for ${asked?.email ?? ''}?`} cancel="Keep it" action="Cancel invitation" onConfirm={() => { const item = asked!; setAsked(null); run(async () => { await sendJson('/api/invitations', 'POST', { action: 'cancel', invitationId: item.id }); await changed(); say('The invitation is cancelled'); }); }}>Its link stops working at once. You can invite this address again later.</Confirm>
  </>;
}
