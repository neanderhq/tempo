'use client';
import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { InitialsAvatar } from '@/components/house/initials-avatar';
import { InlineText } from '@/components/house/inline-text';
import { PendingLabel } from '@/components/house/motion';
import { SettingRow } from '@/components/house/setting-row';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { SectionHeading } from '@/components/ui/display';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { RowMenu } from '@/components/ui/row-menu';
import { SearchSelect } from '@/components/ui/search-select';
import { SavingChoice, SavingSwitch } from '../frame/saving';
import { say } from '../frame/toast';
import { useViewer } from '../frame/viewer';
import { Window, WindowForm } from '../frame/window';
import { errorMessage, sendJson } from '../lib/client-api';
import { changed, useData } from '../lib/data';
import { personName, type PersonRow } from '../settings/parts/person';
import type { Task } from '../week/project-fields';

export type ProjectRow = { id: string; name: string; code: string; clientId: string; billableDefault: boolean; archivedAt: string | null; memberIds: string[]; taskCount: number };
export type Client = { id: string; name: string; archivedAt: string | null };

export function ProjectRecord({ project, clients, archive }: { project: ProjectRow; clients: Client[]; archive: () => void }) {
  const save = async (values: Partial<ProjectRow>) => { await sendJson('/api/projects', 'PATCH', { id: project.id, ...values }); await changed(); }, open = !project.archivedAt;
  return <div data-saves-itself="" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
    <div data-setting-rows="">
      <InlineText id="project-name" label="Name" help="Changes the name everywhere, also for time that is already tracked." value={project.name} maxLength={120} onSave={(name) => save({ name })} />
      <InlineText id="project-code" label="Short code" help="Stands for this project in exports and imports." value={project.code} maxLength={40} onSave={(code) => save({ code })} />
      <SavingChoice id="project-client" label="Client" value={project.clientId} options={clients.filter((client) => !client.archivedAt || client.id === project.clientId).toSorted((a, b) => a.name.localeCompare(b.name)).map((client) => ({ value: client.id, label: client.name }))} save={(clientId) => save({ clientId })} />
      <SavingSwitch id="project-billable" label="Billable" help="For new time. Time already tracked stays as it is." value={project.billableDefault} save={(billableDefault) => save({ billableDefault })} />
      <SettingRow id="project-open" label={open ? 'Archive' : 'Open again'} help={open ? 'Nobody can track new time on it. All time stays.' : 'People can track time on it again.'}><Button type="button" variant="secondary" onClick={archive}>{open ? 'Archive' : 'Open again'}</Button></SettingRow>
    </div>
    <Tasks project={project} /><People project={project} save={(memberIds) => save({ memberIds })} />
  </div>;
}

function Tasks({ project }: { project: ProjectRow }) {
  const { data, error } = useData<Task[]>(`/api/tasks?projectId=${project.id}`), [name, setName] = useState(''), [problem, setProblem] = useState(''), [busy, setBusy] = useState(false), [editing, setEditing] = useState<Task | null>(null), [asked, setAsked] = useState<Task | null>(null);
  const tasks = data?.toSorted((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) || a.name.localeCompare(b.name)) ?? [];
  async function add(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setProblem('');
    try { await sendJson('/api/tasks', 'POST', { projectId: project.id, name }); setName(''); await changed(); } catch (failure) { setProblem(errorMessage(failure, 'The task could not be added. Try again.')); } finally { setBusy(false); }
  }
  async function archive(task: Task, archived: boolean) { setAsked(null); try { await sendJson('/api/tasks', 'PATCH', { id: task.id, archived }); await changed(); say(archived ? `${task.name} is archived` : `${task.name} is open again`); } catch (failure) { say(errorMessage(failure, 'This did not work. Try again.'), { problem: true }); } }
  return <section aria-labelledby="project-tasks" className="border-t border-edge px-6 py-5"><SectionHeading id="project-tasks" title="Tasks" /><p className="mb-3 text-muted-foreground">Optional. People can say on which part they worked.</p>
    {error && !data && <p role="alert" className="text-destructive">{errorMessage(error, 'The tasks could not be loaded.')}</p>}
    {tasks.length > 0 && <ul className="mb-3 divide-y divide-edge">{tasks.map((task) => <li key={task.id} className="flex min-h-11 items-center gap-2 py-1"><span className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${task.archivedAt ? 'text-muted-foreground' : ''}`}>{task.name}{task.archivedAt && ' (archived)'}</span>
      <RowMenu label={`Actions for ${task.name}`}><DropdownMenuItem onSelect={() => setEditing(task)}>Rename</DropdownMenuItem><DropdownMenuItem onSelect={() => task.archivedAt ? void archive(task, false) : setAsked(task)}>{task.archivedAt ? 'Open again' : 'Archive'}</DropdownMenuItem></RowMenu></li>)}</ul>}
    {!project.archivedAt && <form data-asks="" onSubmit={(event) => void add(event)} aria-busy={busy} className="flex gap-2"><Input aria-label="New task" value={name} maxLength={120} placeholder="New task" autoComplete="off" onChange={(event) => { setName(event.target.value); setProblem(''); }} /><Button type="submit" variant="secondary" aria-disabled={busy}><PendingLabel busy={busy} label="Add task" pending="Adding…" /></Button></form>}
    {problem && <p role="alert" className="mt-2 text-sm text-destructive">{problem}</p>}
    <Window open={Boolean(editing)} onClose={() => setEditing(null)} title="Rename task">{editing && <TaskForm task={editing} done={() => setEditing(null)} />}</Window>
    <Confirm open={Boolean(asked)} onOpenChange={(open) => { if (!open) setAsked(null); }} title={`Archive ${asked?.name ?? ''}?`} action="Archive task" onConfirm={() => { if (asked) void archive(asked, true); }}>It is no longer offered for new time. Time already tracked on it stays, and you can open it again.</Confirm>
  </section>;
}
function TaskForm({ task, done }: { task: Task; done: () => void }) {
  const [name, setName] = useState(task.name);
  return <WindowForm action="Save" save={async () => { await sendJson('/api/tasks', 'PATCH', { id: task.id, name }); done(); await changed(); say('Saved'); }}><Field label="Name"><Input value={name} maxLength={120} autoComplete="off" onChange={(event) => setName(event.target.value)} /></Field></WindowForm>;
}

function People({ project, save }: { project: ProjectRow; save: (memberIds: string[]) => Promise<void> }) {
  const viewer = useViewer(), admin = viewer.member.role === 'admin', data = useData<{ items: PersonRow[] }>('/api/members?pageSize=1000').data, [busy, setBusy] = useState(false), [problem, setProblem] = useState('');
  // A manager sees their own people. They can put themselves on a project too.
  const me: PersonRow = { id: viewer.member.id, name: viewer.user.name, email: viewer.user.email, role: viewer.member.role, managerId: null, teamId: null, timezone: null, active: true };
  const people = [...(data?.items ?? []), ...(data?.items.some((person) => person.id === me.id) ? [] : [me])], on = people.filter((person) => project.memberIds.includes(person.id)).sort((a, b) => personName(a).localeCompare(personName(b))), off = people.filter((person) => person.active && !project.memberIds.includes(person.id)), others = project.memberIds.length - on.length;
  async function set(memberIds: string[]) { if (busy) return; setBusy(true); setProblem(''); try { await save(memberIds); } catch (failure) { setProblem(errorMessage(failure, 'This could not be saved. Try again.')); } finally { setBusy(false); } }
  return <section aria-labelledby="project-people" aria-busy={busy} className="border-t border-edge px-6 py-5"><SectionHeading id="project-people" title="People">{on.length > 0 && <span data-count-badge="">{project.memberIds.length}</span>}</SectionHeading><p className="mb-3 text-muted-foreground">Only they can track time on this project.</p>
    <div className="mb-3 flex gap-2"><SearchSelect label="Add a person" value="" onPick={(id) => { if (id) void set([...project.memberIds, id]); }} disabled={!data || !off.length} placeholder={off.length || !data ? 'Add a person' : 'Everybody is on it'} hint="Search people" options={off.map((person) => ({ value: person.id, label: personName(person), detail: person.email ?? undefined, person: true }))} />
      {admin && off.length > 1 && <Button type="button" variant="secondary" aria-disabled={busy} onClick={() => void set([...project.memberIds, ...off.map((person) => person.id)])}>Add everybody</Button>}</div>
    {problem && <p role="alert" className="mb-2 text-sm text-destructive">{problem}</p>}
    <ul className="divide-y divide-edge">{on.map((person) => <li key={person.id} className="flex min-h-12 items-center gap-3 py-1.5"><InitialsAvatar id={person.id} name={personName(person)} size="small" /><div className="min-w-0 flex-1"><p className="truncate">{personName(person)}{person.id === viewer.member.id && ' (you)'}{!person.active && ' (deactivated)'}</p><p className="truncate text-xs text-muted-foreground">{person.email}</p></div>
      <Button type="button" variant="ghost" size="icon" aria-label={`Take ${personName(person)} off this project`} aria-disabled={busy} onClick={() => void set(project.memberIds.filter((id) => id !== person.id))}><X aria-hidden="true" /></Button></li>)}</ul>
    {others > 0 && <p className="mt-2 text-xs text-muted-foreground">And {others} more from other managers.</p>}
  </section>;
}
