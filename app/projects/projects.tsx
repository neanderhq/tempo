'use client';
import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Building2, Folder, LockKeyhole, Plus } from 'lucide-react';
import { PageHeading } from '@/components/house/app-shell';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { Badge, Empty, TableFrame } from '@/components/ui/display';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Field } from '@/components/ui/field';
import { Checkbox, Input } from '@/components/ui/input';
import { PageTabs, useKept } from '@/components/ui/page-tabs';
import { RowMenu } from '@/components/ui/row-menu';
import { SearchSelect } from '@/components/ui/search-select';
import { Select } from '@/components/ui/select';
import { Counted, ListTools, matches, NothingFound, Pager, usePages } from '../frame/list';
import { ListSkeleton, LoadFailed, StaleNote } from '../frame/load-state';
import { say } from '../frame/toast';
import { useViewer } from '../frame/viewer';
import { useAddress, Window, WindowForm } from '../frame/window';
import { errorMessage, sendJson } from '../lib/client-api';
import { changed, useData } from '../lib/data';
import { pluralCount } from '../lib/display';
import { ProjectRecord, type Client, type ProjectRow } from './project-record';

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
const statuses = [{ value: 'open', label: 'Open' }, { value: 'archived', label: 'Archived' }, { value: '', label: 'All statuses' }];
const right = (status: string, archivedAt: string | null) => !status || (status === 'archived') === Boolean(archivedAt);

export function Projects() {
  const { member } = useViewer(), allowed = member.role !== 'member', tab = useSearchParams().get('tab');
  const projects = useData<ProjectRow[]>(allowed ? '/api/projects?archived=true' : null), clients = useData<Client[]>(allowed ? '/api/clients?archived=true' : null), record = useAddress('project');
  const [adding, setAdding] = useState<'project' | 'client' | null>(null), [asked, setAsked] = useState<ProjectRow | null>(null);
  if (!allowed) return <div data-panel=""><Empty icon={LockKeyhole} title="Projects are for managers and admins">You track time on your projects on the Timesheet page. Ask your manager if one is missing.</Empty></div>;
  const opened = projects.data?.find((project) => project.id === record.value), names = clients.data ?? [], error = projects.error ?? clients.error, retry = () => Promise.all([projects.reload(), clients.reload()]), loading = !projects.data || !clients.data;
  const archive = async (project: ProjectRow, archived: boolean) => {
    setAsked(null);
    try { await sendJson('/api/projects', 'PATCH', { id: project.id, archived }); await changed(); say(archived ? `${project.name} is archived` : `${project.name} is open again`); } catch (failure) { say(errorMessage(failure, 'This did not work. Try again.'), { problem: true }); }
  };
  const wait = (content: React.ReactNode) => loading ? error ? <LoadFailed what="Projects" error={error} retry={retry} /> : <ListSkeleton /> : <><StaleNote error={error} retry={retry} />{content}</>;
  return <>
    <PageHeading title="Projects" description="What people can track time on, for which client, and who is on it.">
      <Button type="button" variant="secondary" onClick={() => setAdding('client')}>Add client</Button><Button type="button" onClick={() => setAdding('project')}><Plus aria-hidden="true" />Add project</Button></PageHeading>
    <PageTabs label="Projects and clients" oneRow={[45, 33]} initial={tab ?? undefined} tabs={[
      { value: 'projects', label: 'Projects', content: wait(<ProjectList projects={projects.data ?? []} clients={names} open={record.open} add={() => setAdding('project')} archive={(project) => project.archivedAt ? void archive(project, false) : setAsked(project)} />) },
      { value: 'clients', label: 'Clients', content: wait(<ClientList clients={names} projects={projects.data ?? []} add={() => setAdding('client')} />) }]} />
    <Window open={adding === 'client'} onClose={() => setAdding(null)} title="Add client"><ClientForm done={() => setAdding(null)} /></Window>
    <Window open={adding === 'project'} onClose={() => setAdding(null)} title="Add project" description="You add tasks and people right after."><ProjectForm clients={names} done={(id) => { setAdding(null); if (id) record.open(id); }} /></Window>
    <Window drawer open={Boolean(opened)} onClose={record.close} title={opened?.name ?? ''} description={names.find((client) => client.id === opened?.clientId)?.name} status={opened?.archivedAt ? <Badge>Archived</Badge> : undefined}>{opened && <ProjectRecord key={opened.id} project={opened} clients={names} archive={() => opened.archivedAt ? void archive(opened, false) : setAsked(opened)} />}</Window>
    <Confirm open={Boolean(asked)} onOpenChange={(open) => { if (!open) setAsked(null); }} title={`Archive ${asked?.name ?? ''}?`} action="Archive project" onConfirm={() => { if (asked) void archive(asked, true); }}>Nobody can track new time on it. All time stays in timesheets and reports, a running timer can still be stopped and saved, and you can open the project again.</Confirm>
  </>;
}

function ProjectList({ projects, clients, open, add, archive }: { projects: ProjectRow[]; clients: Client[]; open: (id: string) => void; add: () => void; archive: (project: ProjectRow) => void }) {
  const [text, setText] = useKept('project-text'), [status, setStatus] = useKept('project-status', 'open'), [clientId, setClient] = useKept('project-client'), names = new Map(clients.map((client) => [client.id, client.name]));
  const found = projects.filter((project) => right(status, project.archivedAt) && (!clientId || project.clientId === clientId) && matches(text, project.name, project.code, names.get(project.clientId))).sort(byName), { shown, ...pages } = usePages(found);
  if (!projects.length) return <div data-panel=""><Empty icon={Folder} title="Start with your first project" action={<Button type="button" onClick={add}>Add project</Button>}>Every project belongs to a client. For your own work, use your company as the client.</Empty></div>;
  return <>
    <ListTools search={{ label: 'Search projects', value: text, onChange: setText }}><Select aria-label="Status" value={status} onValueChange={setStatus} options={statuses} className="md:w-36" /><SearchSelect label="Client" value={clientId} onPick={setClient} className="md:w-48" options={[{ value: '', label: 'All clients' }, ...clients.toSorted(byName).map((client) => ({ value: client.id, label: client.name }))]} /></ListTools>
    <TableFrame label="Projects" after={!found.length && <NothingFound what="projects" clear={() => { setText(''); setStatus(''); setClient(''); }} />}>
      <thead><tr><th><Counted count={found.length}>Project</Counted></th><th className="max-md:hidden">Client</th><th className="text-end max-sm:hidden">People</th><th className="text-end max-lg:hidden">Tasks</th><th className="max-lg:hidden">Billable</th><th className="max-sm:hidden">Status</th><th className="w-12"><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{shown.map((project) => <tr key={project.id} data-row=""><td><button type="button" data-row-link="" onClick={() => open(project.id)} className="[overflow-wrap:anywhere]">{project.name}</button><p className="text-xs text-muted-foreground">{project.code}<span className="md:hidden"> · {names.get(project.clientId)}</span>{project.archivedAt && <span className="sm:hidden"> · Archived</span>}</p></td>
        <td className="[overflow-wrap:anywhere] max-md:hidden">{names.get(project.clientId)}</td><td className="text-end tabular-nums max-sm:hidden">{project.memberIds.length || <span className="text-muted-foreground">Nobody yet</span>}</td><td className="text-end tabular-nums max-lg:hidden">{project.taskCount || <span className="text-muted-foreground">None</span>}</td><td className="max-lg:hidden">{project.billableDefault ? 'Yes' : 'No'}</td>
        <td className="max-sm:hidden"><Badge tone={project.archivedAt ? 'neutral' : 'success'}>{project.archivedAt ? 'Archived' : 'Open'}</Badge></td><td><RowMenu label={`Actions for ${project.name}`}><DropdownMenuItem onSelect={() => open(project.id)}>Open</DropdownMenuItem><DropdownMenuItem onSelect={() => archive(project)}>{project.archivedAt ? 'Open again' : 'Archive'}</DropdownMenuItem></RowMenu></td></tr>)}</tbody></TableFrame>
    <Pager label="Pages of projects" {...pages} />
  </>;
}

function ClientList({ clients, projects, add }: { clients: Client[]; projects: ProjectRow[]; add: () => void }) {
  const [text, setText] = useKept('client-text'), [status, setStatus] = useKept('client-status', 'open'), [editing, setEditing] = useState<Client | null>(null), [asked, setAsked] = useState<Client | null>(null);
  const open = (id: string) => projects.filter((project) => project.clientId === id && !project.archivedAt).length, found = clients.filter((client) => right(status, client.archivedAt) && matches(text, client.name)).sort(byName), { shown, ...pages } = usePages(found);
  async function archive(client: Client, archived: boolean) { setAsked(null); try { await sendJson('/api/clients', 'PATCH', { id: client.id, archived }); await changed(); say(archived ? `${client.name} is archived` : `${client.name} is open again`); } catch (failure) { say(errorMessage(failure, 'This did not work. Try again.'), { problem: true }); } }
  if (!clients.length) return <div data-panel=""><Empty icon={Building2} title="No clients yet" action={<Button type="button" onClick={add}>Add client</Button>}>Projects are grouped by client. For your own work, use your company as the client.</Empty></div>;
  return <>
    <ListTools search={{ label: 'Search clients', value: text, onChange: setText }}><Select aria-label="Status" value={status} onValueChange={setStatus} options={statuses} className="md:w-36" /></ListTools>
    <TableFrame label="Clients" after={!found.length && <NothingFound what="clients" clear={() => { setText(''); setStatus(''); }} />}>
      <thead><tr><th><Counted count={found.length}>Client</Counted></th><th className="text-end">Open projects</th><th className="max-sm:hidden">Status</th><th className="w-12"><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{shown.map((client) => <tr key={client.id}><td className="font-medium [overflow-wrap:anywhere]">{client.name}</td><td className="text-end tabular-nums">{open(client.id) || <span className="text-muted-foreground">None</span>}</td><td className="max-sm:hidden"><Badge tone={client.archivedAt ? 'neutral' : 'success'}>{client.archivedAt ? 'Archived' : 'Open'}</Badge></td>
        <td><RowMenu label={`Actions for ${client.name}`}><DropdownMenuItem onSelect={() => setEditing(client)}>Rename</DropdownMenuItem><DropdownMenuItem onSelect={() => client.archivedAt ? void archive(client, false) : setAsked(client)}>{client.archivedAt ? 'Open again' : 'Archive'}</DropdownMenuItem></RowMenu></td></tr>)}</tbody></TableFrame>
    <Pager label="Pages of clients" {...pages} />
    <Window open={Boolean(editing)} onClose={() => setEditing(null)} title="Rename client">{editing && <ClientForm client={editing} done={() => setEditing(null)} />}</Window>
    {asked && open(asked.id) > 0 ? <Confirm open onOpenChange={() => setAsked(null)} title={`${asked.name} still has open projects`} cancel="Close" action="Archive them too" onConfirm={() => { const client = asked; setAsked(null); void (async () => { try { for (const project of projects) if (project.clientId === client.id && !project.archivedAt) await sendJson('/api/projects', 'PATCH', { id: project.id, archived: true }); await archive(client, true); } catch (failure) { await changed(); say(errorMessage(failure, 'This did not work. Try again.'), { problem: true }); } })(); }}>{pluralCount(open(asked.id), 'project')} would be archived with this client. Nobody could track new time on them. All time stays, and each project can be opened again.</Confirm>
      : <Confirm open={Boolean(asked)} onOpenChange={() => setAsked(null)} title={`Archive ${asked?.name ?? ''}?`} action="Archive client" onConfirm={() => { if (asked) void archive(asked, true); }}>It is no longer offered for new projects. All time stays, and you can open it again.</Confirm>}
  </>;
}
function ClientForm({ client, done }: { client?: Client; done: () => void }) {
  const [name, setName] = useState(client?.name ?? '');
  return <WindowForm action={client ? 'Save' : 'Add client'} pending={client ? 'Saving…' : 'Adding…'} save={async () => { await sendJson('/api/clients', client ? 'PATCH' : 'POST', { id: client?.id, name }); done(); await changed(); say(client ? 'Saved' : `${name.trim()} is added`); }}>
    <Field label="Name" hint={client ? 'Changes the name everywhere, also for time that is already tracked.' : undefined}><Input value={name} maxLength={120} autoComplete="off" onChange={(event) => setName(event.target.value)} /></Field></WindowForm>;
}
const fresh = 'new';
function ProjectForm({ clients, done }: { clients: Client[]; done: (id?: string) => void }) {
  const { member } = useViewer(), open = clients.filter((client) => !client.archivedAt).sort(byName), [name, setName] = useState(''), [clientId, setClient] = useState(open.length ? open.length === 1 ? open[0].id : '' : fresh), [client, setNew] = useState(''), [billable, setBillable] = useState(true), [me, setMe] = useState(true), [made, setMade] = useState('');
  return <WindowForm action="Add project" pending="Adding…" save={async () => {
    if (!name.trim()) throw new Error('Enter a name for the project.');
    if (!clientId || (clientId === fresh && !client.trim())) throw new Error(clientId ? 'Enter a name for the client.' : 'Choose a client.');
    // A client made a moment ago is used again when only the project was refused.
    let id = clientId === fresh ? made : clientId;
    if (!id) { id = (await sendJson<{ id: string }>('/api/clients', 'POST', { name: client })).id; setMade(id); }
    const project = await sendJson<{ id: string }>('/api/projects', 'POST', { name, clientId: id, billableDefault: billable, memberIds: me ? [member.id] : [] });
    await changed(); done(project.id); say(`${name.trim()} is added`);
  }}>
    <Field label="Project name"><Input value={name} maxLength={120} autoComplete="off" onChange={(event) => setName(event.target.value)} /></Field>
    {open.length > 0 && <Field label="Client" htmlFor="project-client"><SearchSelect id="project-client" label="Client" value={clientId} onPick={setClient} placeholder="Choose a client" options={[...open.map((one) => ({ value: one.id, label: one.name })), { value: fresh, label: 'New client…' }]} /></Field>}
    {clientId === fresh && <Field label="Client name" hint={open.length ? undefined : 'For your own work, use your company.'}><Input value={client} maxLength={120} autoComplete="off" onChange={(event) => { setNew(event.target.value); setMade(''); }} /></Field>}
    <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm"><Checkbox checked={billable} onChange={(event) => setBillable(event.target.checked)} />Time on it is billable</label>
    <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm"><Checkbox checked={me} onChange={(event) => setMe(event.target.checked)} />Add me to this project</label>
  </WindowForm>;
}
