'use client';
import { useState } from 'react';
import { Plus, UsersRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { Empty, Person, TableFrame } from '@/components/ui/display';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { RowMenu } from '@/components/ui/row-menu';
import { SearchSelect } from '@/components/ui/search-select';
import { SettingsSection } from '@/components/ui/settings';
import { Counted } from '../../frame/list';
import { ListSkeleton, LoadFailed } from '../../frame/load-state';
import { say } from '../../frame/toast';
import { Window, WindowForm } from '../../frame/window';
import { errorMessage, sendJson } from '../../lib/client-api';
import { changed, useData } from '../../lib/data';
import { pluralCount } from '../../lib/display';
import { personName, type PersonRow } from './person';

type Team = { id: string; name: string; managerId: string | null };
export function Teams() {
  const teams = useData<Team[]>('/api/teams'), people = useData<{ items: PersonRow[] }>('/api/members?pageSize=1000').data?.items ?? [];
  const [editing, setEditing] = useState<Team | 'new' | null>(null), [asked, setAsked] = useState<Team | null>(null), byId = new Map(people.map((person) => [person.id, person]));
  const size = (id: string) => people.filter((person) => person.active && person.teamId === id).length, rows = teams.data?.toSorted((a, b) => a.name.localeCompare(b.name)) ?? [];
  async function remove(team: Team) { setAsked(null); try { await sendJson('/api/teams', 'DELETE', { id: team.id }); await changed(); say(`${team.name} is deleted`); } catch (failure) { say(errorMessage(failure, 'This did not work. Try again.'), { problem: true }); } }
  const add = <Button type="button" onClick={() => setEditing('new')}><Plus aria-hidden="true" />Add team</Button>;
  return <SettingsSection title="Teams" description="Groups of people, to filter approvals by. Put somebody in a team under People." action={add}>
    {!teams.data ? teams.error ? <LoadFailed what="Teams" error={teams.error} retry={teams.reload} /> : <ListSkeleton rows={3} /> : <TableFrame label="Teams" after={!rows.length && <Empty icon={UsersRound} title="No teams yet">Teams are optional. They help once a company has more people than fit on one page.</Empty>}>
      <thead><tr><th><Counted count={rows.length}>Team</Counted></th><th>Lead</th><th className="text-end max-sm:hidden">People</th><th className="w-12"><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{rows.map((team) => <tr key={team.id}><td className="font-medium [overflow-wrap:anywhere]">{team.name}</td><td>{team.managerId && byId.has(team.managerId) ? <Person id={team.managerId} name={personName(byId.get(team.managerId))} /> : <span className="text-muted-foreground">Nobody</span>}</td>
        <td className="text-end tabular-nums max-sm:hidden">{size(team.id)}</td><td><RowMenu label={`Actions for ${team.name}`}><DropdownMenuItem onSelect={() => setEditing(team)}>Edit</DropdownMenuItem><DropdownMenuItem onSelect={() => setAsked(team)}>Delete</DropdownMenuItem></RowMenu></td></tr>)}</tbody></TableFrame>}
    <Window open={Boolean(editing)} onClose={() => setEditing(null)} title={editing === 'new' ? 'Add team' : 'Edit team'}>{editing && <TeamForm team={editing === 'new' ? null : editing} people={people} done={() => setEditing(null)} />}</Window>
    <Confirm open={Boolean(asked)} onOpenChange={(open) => { if (!open) setAsked(null); }} title={`Delete ${asked?.name ?? ''}?`} action="Delete team" onConfirm={() => { if (asked) void remove(asked); }}>{asked && size(asked.id) ? `${pluralCount(size(asked.id), 'person is', 'people are')} in it. They stay in the company without a team, and all their time stays.` : 'Nobody is in it. No time is lost.'}</Confirm>
  </SettingsSection>;
}
function TeamForm({ team, people, done }: { team: Team | null; people: PersonRow[]; done: () => void }) {
  const [name, setName] = useState(team?.name ?? ''), [managerId, setLead] = useState(team?.managerId ?? '');
  return <WindowForm action={team ? 'Save' : 'Add team'} pending={team ? 'Saving…' : 'Adding…'} save={async () => {
    await sendJson('/api/teams', team ? 'PATCH' : 'POST', { id: team?.id, name, managerId: managerId || null }); done(); await changed(); say(team ? 'Saved' : `${name.trim()} is added`);
  }}>
    <Field label="Name" htmlFor="team-name"><Input id="team-name" value={name} maxLength={120} autoComplete="off" onChange={(event) => setName(event.target.value)} /></Field>
    <Field label="Lead" htmlFor="team-lead" hint="For information. Who approves weeks is each person’s manager."><SearchSelect id="team-lead" label="Lead" value={managerId} onPick={setLead} options={[{ value: '', label: 'Nobody' }, ...people.filter((person) => person.active).map((person) => ({ value: person.id, label: personName(person), detail: person.email ?? undefined, person: true }))]} /></Field>
  </WindowForm>;
}
