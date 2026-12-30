'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { AppShell, Company, ErrorNote, Role, Viewer } from './app-shell';
import { ZonePicker } from './zone-picker';
import { isValidTimezone } from '../lib/validation';
import { ApiError, apiRequest, errorMessage, sendJson } from '../lib/client-api';

export type Person = { id: string; userId: string; role: Role; managerId: string | null; teamId: string | null; timezone: string | null; active: boolean; name: string | null; email: string | null };
type Client = { id: string; name: string; archivedAt: string | null };
type Project = { id: string; name: string; code: string; clientId: string; billableDefault: boolean; archivedAt?: string | null; memberIds?: string[] };
type Team = { id: string; name: string; managerId: string | null };

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const personName = (person?: Person | null) => person ? person.name ?? person.email ?? 'Unnamed person' : 'Nobody';

export async function loadPeople() {
  const people: Person[] = [];
  for (let page = 1; ; page += 1) {
    const result = await apiRequest<{ items: Person[]; total: number }>(`/api/members?page=${page}&pageSize=100`);
    people.push(...result.items);
    if (!result.items.length || people.length >= result.total) return people;
  }
}

export default function SettingsView() {
  return <AppShell page="settings" title="Settings">{(viewer) => <Settings viewer={viewer} />}</AppShell>;
}

// Each section keeps its own draft and message; a refused save leaves the draft on screen.
function useAction(onConflict?: () => Promise<unknown>) {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<unknown>, success: string, fallback: string) {
    setBusy(true); setError(''); setNotice('');
    try { await action(); setNotice(success); return true; }
    catch (caught) {
      setError(errorMessage(caught, fallback));
      // A conflict means the data changed elsewhere: show the current data, leaving the draft as typed.
      if (caught instanceof ApiError && caught.status === 409) await onConflict?.();
      return false;
    }
    finally { setBusy(false); }
  }
  return { error, notice, busy, run, setError };
}

function Messages({ error, notice }: { error: string; notice: string }) {
  return <><ErrorNote message={error} />{notice && <p className="auth-message" role="status">{notice}</p>}</>;
}

function Settings({ viewer }: { viewer: Viewer }) {
  const [company, setCompany] = useState<Company>(viewer.company);
  const [people, setPeople] = useState<Person[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [error, setError] = useState('');
  const staff = viewer.member.role !== 'member';

  const reload = useCallback(async () => {
    try {
      const [companyRow, peopleRows, teamRows] = await Promise.all([apiRequest<Company>('/api/company'), loadPeople(), apiRequest<Team[]>('/api/teams')]);
      setCompany(companyRow); setPeople(peopleRows); setTeams(teamRows);
      if (staff) { const [clientRows, projectRows] = await Promise.all([apiRequest<Client[]>('/api/clients?archived=true'), apiRequest<Project[]>('/api/projects?archived=true')]); setClients(clientRows); setProjects(projectRows); }
    } catch (caught) { setError(errorMessage(caught, 'Unable to load settings.')); }
  }, [staff]);

  useEffect(() => { const handle = window.setTimeout(() => { void reload(); }, 0); return () => window.clearTimeout(handle); }, [reload]);
  useEffect(() => { window.addEventListener('tempo:viewer-updated', reload); return () => window.removeEventListener('tempo:viewer-updated', reload); }, [reload]);

  return <>
    <ErrorNote message={error} />
    <div className="settings-grid">
      <Profile viewer={viewer} company={company} />
      <Sessions />
      <CompanySettings viewer={viewer} company={company} people={people} onSaved={setCompany} />
      {staff && <Projects viewer={viewer} clients={clients} projects={projects} people={people} reload={reload} />}
      {staff && <People viewer={viewer} people={people} teams={teams} reload={reload} />}
      {viewer.member.role === 'admin' && <Teams teams={teams} people={people} reload={reload} />}
    </div>
  </>;
}

function Profile({ viewer, company }: { viewer: Viewer; company: Company }) {
  const [timezone, setTimezone] = useState(viewer.member.timezone ?? '');
  const [name, setName] = useState(viewer.session.user.name);
  const action = useAction();
  const nameAction = useAction();
  async function save(event: FormEvent) {
    event.preventDefault();
    await action.run(() => sendJson('/api/members', 'PATCH', { id: viewer.member.id, timezone: timezone.trim() || null }), 'Your time zone is saved.', 'Could not save your time zone.');
    window.dispatchEvent(new Event('tempo:viewer-updated'));
  }
  async function saveName(event: FormEvent) {
    event.preventDefault();
    const trimmedName = name.trim();
    const saved = await nameAction.run(() => sendJson<{ name: string }>('/api/me', 'PATCH', { name: trimmedName }), 'Your name is saved.', 'Could not save your name.');
    if (saved) { setName(trimmedName); window.dispatchEvent(new Event('tempo:viewer-updated')); }
  }
  return <section className="panel"><p className="eyebrow">You</p><h2>{viewer.session.user.name}</h2><p className="muted">{viewer.session.user.email} · {viewer.member.role}</p>
    <form className="form-grid" onSubmit={saveName}><label>Your name<input required minLength={1} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label><button className="outline-button" disabled={nameAction.busy}>Save name</button><Messages error={nameAction.error} notice={nameAction.notice} /></form>
    <form className="form-grid" onSubmit={save}><div className="zone-field"><span>Your time zone</span><ZonePicker label="Your time zone" value={timezone} onChange={setTimezone} empty={`Same as the company (${company.timezone.replaceAll('_', ' ')})`} />{timezone && !isValidTimezone(timezone) && <small className="field-problem">“{timezone}” is not a time zone the app knows. Until you choose one, the company’s is used. Your earlier entries stay on their days.</small>}</div><button className="outline-button" disabled={action.busy}>Save timezone</button></form>
    <Messages error={action.error} notice={action.notice} /></section>;
}

function Sessions() {
  type SessionRow = { id: string; createdAt: string; expiresAt: string; userAgent: string | null };
  const [items, setItems] = useState<SessionRow[]>([]); const [currentId, setCurrentId] = useState<string | null>(null); const [error, setError] = useState(''); const [busy, setBusy] = useState('');
  const reload = useCallback(async () => { const data = await apiRequest<{ items: SessionRow[]; currentSessionId: string | null }>('/api/sessions'); setItems(data.items); setCurrentId(data.currentSessionId); }, []);
  useEffect(() => { const handle = window.setTimeout(() => { void reload().catch((caught) => setError(errorMessage(caught, 'Could not load your sessions.'))); }, 0); return () => window.clearTimeout(handle); }, [reload]);
  async function revoke(id: string) { setBusy(id); setError(''); try { await sendJson('/api/sessions', 'POST', { sessionId: id }); await reload(); } catch (caught) { setError(errorMessage(caught, 'Could not revoke this session.')); } finally { setBusy(''); } }
  return <section className="panel"><p className="eyebrow">You</p><h2>Your sessions</h2><ErrorNote message={error} /><div className="entry-list">{items.map((item) => <div className="entry-row wrap" key={item.id}><div className="entry-main"><strong>{item.userAgent || 'Unknown device'}{item.id === currentId ? ' · This device' : ''}</strong><small>Started {new Date(item.createdAt).toLocaleString()} · Expires {new Date(item.expiresAt).toLocaleString()}</small></div>{item.id !== currentId && <button className="quiet-button" disabled={Boolean(busy)} onClick={() => void revoke(item.id)}>{busy === item.id ? 'Revoking…' : 'Revoke'}</button>}</div>)}</div>{!items.length && <p className="muted">No active sessions.</p>}</section>;
}

function CompanySettings({ viewer, company, people, onSaved }: { viewer: Viewer; company: Company; people: Person[]; onSaved: (company: Company) => void }) {
  const admin = viewer.member.role === 'admin';
  const [draft, setDraft] = useState({ name: company.name, timezone: company.timezone, weekStart: company.weekStart, cutoffLockDate: company.cutoffLockDate ?? '', fallbackApproverId: company.fallbackApproverId ?? '', reminderSubmitWeekday: company.reminderSubmitWeekday, reminderSubmitTime: `${String(company.reminderSubmitHour).padStart(2, '0')}:${String(company.reminderSubmitMinute).padStart(2, '0')}`, reminderReviewWeekday: company.reminderReviewWeekday, reminderReviewTime: `${String(company.reminderReviewHour).padStart(2, '0')}:${String(company.reminderReviewMinute).padStart(2, '0')}` });
  const [loadedId, setLoadedId] = useState(company.id);
  if (loadedId !== company.id) { setLoadedId(company.id); setDraft({ name: company.name, timezone: company.timezone, weekStart: company.weekStart, cutoffLockDate: company.cutoffLockDate ?? '', fallbackApproverId: company.fallbackApproverId ?? '', reminderSubmitWeekday: company.reminderSubmitWeekday, reminderSubmitTime: `${String(company.reminderSubmitHour).padStart(2, '0')}:${String(company.reminderSubmitMinute).padStart(2, '0')}`, reminderReviewWeekday: company.reminderReviewWeekday, reminderReviewTime: `${String(company.reminderReviewHour).padStart(2, '0')}:${String(company.reminderReviewMinute).padStart(2, '0')}` }); }
  const action = useAction();
  async function save(event: FormEvent) {
    event.preventDefault();
    const [submitHour, submitMinute] = draft.reminderSubmitTime.split(':').map(Number); const [reviewHour, reviewMinute] = draft.reminderReviewTime.split(':').map(Number);
    await action.run(async () => onSaved(await sendJson<Company>('/api/company', 'PATCH', { name: draft.name, timezone: draft.timezone, weekStart: draft.weekStart, cutoffLockDate: draft.cutoffLockDate || null, fallbackApproverId: draft.fallbackApproverId || null, reminderSubmitWeekday: draft.reminderSubmitWeekday, reminderSubmitHour: submitHour, reminderSubmitMinute: submitMinute, reminderReviewWeekday: draft.reminderReviewWeekday, reminderReviewHour: reviewHour, reminderReviewMinute: reviewMinute })), 'Company settings saved.', 'Could not save company settings.');
  }
  if (!admin) return <section className="panel"><p className="eyebrow">Company</p><h2>{company.name}</h2><dl className="facts"><dt>Timezone</dt><dd>{company.timezone}</dd><dt>Week starts</dt><dd>{weekdays[company.weekStart]}</dd><dt>Locked through</dt><dd>{company.cutoffLockDate ?? 'Not locked'}</dd></dl></section>;
  return <section className="panel"><p className="eyebrow">Company</p><h2>Company settings</h2>
    <form className="form-grid" onSubmit={save}>
      <label>Name<input required value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
      <div className="zone-field"><span>Time zone</span><ZonePicker label="Company time zone" value={draft.timezone} onChange={(zone) => setDraft({ ...draft, timezone: zone })} /></div>
      <label>Week starts on<select value={draft.weekStart} onChange={(event) => setDraft({ ...draft, weekStart: Number(event.target.value) })}>{weekdays.map((day, index) => <option key={day} value={index}>{day}</option>)}</select></label>
      <label>Lock time on or before<input type="date" value={draft.cutoffLockDate} onChange={(event) => setDraft({ ...draft, cutoffLockDate: event.target.value })} /></label>
      <label>Fallback approver<select value={draft.fallbackApproverId} onChange={(event) => setDraft({ ...draft, fallbackApproverId: event.target.value })}><option value="">None (an admin reviews)</option>{people.filter((person) => person.active).map((person) => <option key={person.id} value={person.id}>{personName(person)}</option>)}</select></label>
      <label>Timesheet due reminder day<select value={draft.reminderSubmitWeekday} onChange={(event) => setDraft({ ...draft, reminderSubmitWeekday: Number(event.target.value) })}>{weekdays.map((day, index) => <option key={day} value={index}>{day}</option>)}</select></label>
      <label>Timesheet due reminder time<input type="time" required value={draft.reminderSubmitTime} onChange={(event) => setDraft({ ...draft, reminderSubmitTime: event.target.value })} /></label>
      <label>Review reminder day<select value={draft.reminderReviewWeekday} onChange={(event) => setDraft({ ...draft, reminderReviewWeekday: Number(event.target.value) })}>{weekdays.map((day, index) => <option key={day} value={index}>{day}</option>)}</select></label>
      <label>Review reminder time<input type="time" required value={draft.reminderReviewTime} onChange={(event) => setDraft({ ...draft, reminderReviewTime: event.target.value })} /></label>
      <button className="outline-button" disabled={action.busy}>Save company settings</button>
    </form>
    <Messages error={action.error} notice={action.notice} /></section>;
}

function Projects({ viewer, clients, projects, people, reload }: { viewer: Viewer; clients: Client[]; projects: Project[]; people: Person[]; reload: () => Promise<void> }) {
  const [clientName, setClientName] = useState('');
  const [draft, setDraft] = useState({ name: '', code: '', clientId: '', billableDefault: true, memberIds: [] as string[] });
  const [editing, setEditing] = useState<{ id: string; memberIds: string[] } | null>(null);
  const action = useAction(reload);
  const clientById = useMemo(() => new Map(clients.map((client) => [client.id, client.name])), [clients]);
  const assignable = useMemo(() => {
    const self = people.some((person) => person.id === viewer.member.id) ? [] : [{ id: viewer.member.id, name: viewer.session.user.name, email: viewer.session.user.email } as Person];
    return [...self, ...people.filter((person) => person.active)];
  }, [people, viewer]);
  const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id];

  async function addClient(event: FormEvent) {
    event.preventDefault();
    if (await action.run(() => sendJson('/api/clients', 'POST', { name: clientName }), 'Client added.', 'Could not add the client.')) { setClientName(''); await reload(); }
  }
  async function addProject(event: FormEvent) {
    event.preventDefault();
    if (await action.run(() => sendJson('/api/projects', 'POST', { ...draft, clientId: draft.clientId || clients[0]?.id }), 'Project added.', 'Could not add the project.')) { setDraft({ name: '', code: '', clientId: draft.clientId, billableDefault: true, memberIds: [] }); await reload(); }
  }
  async function savePeople(project: Project) {
    if (!editing) return;
    // People this viewer cannot see stay on the project; only visible people are added or removed here.
    const visible = new Set(assignable.map((person) => person.id));
    const memberIds = [...(project.memberIds ?? []).filter((id) => !visible.has(id)), ...editing.memberIds];
    if (await action.run(() => sendJson('/api/projects', 'PATCH', { id: project.id, memberIds }), `People on ${project.name} saved.`, 'Could not save project people.')) { setEditing(null); await reload(); }
  }
  async function archive(project: Project) {
    if (!window.confirm(`Archive ${project.name}? People can no longer log time to it.`)) return;
    if (await action.run(() => sendJson('/api/projects', 'PATCH', { id: project.id, archived: true }), `${project.name} archived.`, 'Could not archive the project.')) await reload();
  }

  return <section id="clients-projects" className="panel wide"><p className="eyebrow">Work</p><h2>Clients and projects</h2>
    <Messages error={action.error} notice={action.notice} />
    <div className="entry-list">{projects.map((project) => <div className="entry-row wrap" key={project.id}>
      <div className="entry-main"><strong>{project.name} <small className="muted">({project.code})</small></strong><small>{clientById.get(project.clientId) ?? 'Client'} · {project.billableDefault ? 'billable' : 'non-billable'} · {project.memberIds?.length ?? 0} people</small></div>
      <div className="button-row">{project.archivedAt ? <button className="quiet-button" disabled={action.busy} onClick={() => void action.run(() => sendJson('/api/projects', 'PATCH', { id: project.id, restore: true }), `${project.name} restored.`, 'Could not restore the project.').then(reload)}>Restore</button> : <><button className="quiet-button" onClick={() => setEditing(editing?.id === project.id ? null : { id: project.id, memberIds: (project.memberIds ?? []).filter((id) => assignable.some((person) => person.id === id)) })}>People</button><button className="quiet-button" disabled={action.busy} onClick={() => void archive(project)}>Archive</button></>}</div>
      <ProjectTasks project={project} />
      {editing?.id === project.id && <fieldset className="people-picker"><legend>People who can log time</legend>{assignable.map((person) => <label key={person.id}><input type="checkbox" checked={editing.memberIds.includes(person.id)} onChange={() => setEditing({ ...editing, memberIds: toggle(editing.memberIds, person.id) })} />{personName(person)}</label>)}<button className="outline-button" disabled={action.busy} onClick={() => void savePeople(project)}>Save people</button></fieldset>}
    </div>)}</div>
    {!projects.length && <p className="muted">No projects yet.</p>}
    <div className="entry-list">{clients.filter((client) => client.archivedAt).map((client) => <div className="entry-row" key={client.id}><div className="entry-main"><strong>{client.name}</strong><small>Archived client</small></div><button className="quiet-button" disabled={action.busy} onClick={() => void action.run(() => sendJson('/api/clients', 'PATCH', { id: client.id, archived: false }), `${client.name} restored.`, 'Could not restore the client.').then(reload)}>Restore</button></div>)}</div>
    <form className="form-grid" onSubmit={addClient}><label>New client<input value={clientName} onChange={(event) => setClientName(event.target.value)} placeholder="Client name" /></label><button className="outline-button" disabled={action.busy || !clientName.trim()}>Add client</button></form>
    <form className="form-grid" onSubmit={addProject} aria-label="New project">
      <label>Project name<input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>Code<input value={draft.code} onChange={(event) => setDraft({ ...draft, code: event.target.value })} /></label>
      <label>Client<select value={draft.clientId || clients[0]?.id || ''} onChange={(event) => setDraft({ ...draft, clientId: event.target.value })}>{clients.length ? clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>) : <option value="">Add a client first</option>}</select></label>
      <label className="check"><input type="checkbox" checked={draft.billableDefault} onChange={(event) => setDraft({ ...draft, billableDefault: event.target.checked })} />Billable by default</label>
      <fieldset className="people-picker"><legend>People who can log time</legend>{assignable.map((person) => <label key={person.id}><input type="checkbox" checked={draft.memberIds.includes(person.id)} onChange={() => setDraft({ ...draft, memberIds: toggle(draft.memberIds, person.id) })} />{personName(person)}</label>)}</fieldset>
      <button className="outline-button" disabled={action.busy || !clients.length}>Add project</button>
    </form>
  </section>;
}

function People({ viewer, people, teams, reload }: { viewer: Viewer; people: Person[]; teams: Team[]; reload: () => Promise<void> }) {
  const admin = viewer.member.role === 'admin';
  const [drafts, setDrafts] = useState<Record<string, Partial<Person>>>({});
  const action = useAction(reload);
  const managers = people.filter((person) => person.active && person.role !== 'member');
  async function save(person: Person) {
    const draft = drafts[person.id] ?? {};
    const saved = await action.run(() => sendJson('/api/members', 'PATCH', { id: person.id, ...draft }), `${personName(person)} updated.`, 'Could not update this person.');
    if (saved) { setDrafts((current) => { const next = { ...current }; delete next[person.id]; return next; }); await reload(); }
  }
  const edit = (person: Person, change: Partial<Person>) => setDrafts({ ...drafts, [person.id]: { ...drafts[person.id], ...change } });
  return <section className="panel wide"><p className="eyebrow">People</p><h2>{admin ? 'Everyone in the company' : 'People you manage'}</h2>
    <Messages error={action.error} notice={action.notice} />
    <div className="scroll-x" role="region" aria-label="People" tabIndex={0}><table className="data-table"><thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Manager</th><th scope="col">Team</th><th scope="col">Active</th><th scope="col"><span className="sr-only">Save</span></th></tr></thead>
      <tbody>{people.map((person) => { const value = { ...person, ...drafts[person.id] }; return <tr key={person.id}>
        <td><strong>{personName(person)}</strong><br /><small className="muted">{person.email}</small></td>
        <td><select aria-label={`Role for ${personName(person)}`} disabled={!admin} value={value.role} onChange={(event) => edit(person, { role: event.target.value as Role })}><option value="member">Member</option><option value="manager">Manager</option><option value="admin">Admin</option></select></td>
        <td><select aria-label={`Manager for ${personName(person)}`} disabled={!admin} value={value.managerId ?? ''} onChange={(event) => edit(person, { managerId: event.target.value || null })}><option value="">None</option>{managers.filter((manager) => manager.id !== person.id).map((manager) => <option key={manager.id} value={manager.id}>{personName(manager)}</option>)}</select></td>
        <td><select aria-label={`Team for ${personName(person)}`} disabled={!admin} value={value.teamId ?? ''} onChange={(event) => edit(person, { teamId: event.target.value || null })}><option value="">None</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}</select></td>
        <td><label className="cell-check"><input type="checkbox" aria-label={`${personName(person)} is active`} disabled={!admin} checked={value.active} onChange={(event) => edit(person, { active: event.target.checked })} /></label></td>
        <td>{!drafts[person.id] ? <span className="muted">—</span> : <button className="outline-button" disabled={action.busy} onClick={() => void save(person)}>Save</button>}</td>
      </tr>; })}</tbody></table></div>
    {!people.length && <p className="muted">Nobody to show yet. Invite people from the Invitations page.</p>}
  </section>;
}

function Teams({ teams, people, reload }: { teams: Team[]; people: Person[]; reload: () => Promise<void> }) {
  const [draft, setDraft] = useState({ name: '', managerId: '' });
  const action = useAction(reload);
  const byId = new Map(people.map((person) => [person.id, person]));
  async function add(event: FormEvent) {
    event.preventDefault();
    if (await action.run(() => sendJson('/api/teams', 'POST', { name: draft.name, managerId: draft.managerId || null }), 'Team added.', 'Could not add the team.')) { setDraft({ name: '', managerId: '' }); await reload(); }
  }
  return <section className="panel"><p className="eyebrow">Teams</p><h2>Teams</h2>
    <Messages error={action.error} notice={action.notice} />
    <div className="entry-list">{teams.map((team) => <div className="entry-row" key={team.id}><div className="entry-main"><strong>{team.name}</strong><small>Manager: {personName(team.managerId ? byId.get(team.managerId) : null)}</small></div></div>)}</div>
    <form className="form-grid" onSubmit={add}><label>Team name<input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label><label>Manager<select value={draft.managerId} onChange={(event) => setDraft({ ...draft, managerId: event.target.value })}><option value="">None</option>{people.filter((person) => person.active && person.role !== 'member').map((person) => <option key={person.id} value={person.id}>{personName(person)}</option>)}</select></label><button className="outline-button" disabled={action.busy || !draft.name.trim()}>Add team</button></form>
  </section>;
}

function ProjectTasks({ project }: { project: Project }) {
  const [tasks, setTasks] = useState<{ id: string; name: string; archivedAt: string | null }[]>([]);
  const [name, setName] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const reload = useCallback(async () => setTasks(await apiRequest<{ id: string; name: string; archivedAt: string | null }[]>(`/api/tasks?projectId=${project.id}`)), [project.id]);
  useEffect(() => { const handle = window.setTimeout(() => { void reload().catch((caught) => setError(errorMessage(caught, 'Unable to load project tasks.'))); }, 0); return () => window.clearTimeout(handle); }, [reload]);
  async function add(event: FormEvent) { event.preventDefault(); setBusy(true); setError(''); try { await sendJson('/api/tasks', 'POST', { projectId: project.id, name }); setName(''); await reload(); } catch (caught) { setError(errorMessage(caught, 'Could not add the task.')); } finally { setBusy(false); } }
  async function archive(task: { id: string; name: string }) { setBusy(true); setError(''); try { await sendJson('/api/tasks', 'PATCH', { id: task.id, archived: true }); await reload(); } catch (caught) { setError(errorMessage(caught, 'Could not archive the task.')); } finally { setBusy(false); } }
  return <div className="task-list"><strong>Tasks</strong>{tasks.filter((task) => !task.archivedAt).map((task) => <div key={task.id} className="entry-row"><span>{task.name}</span><button className="quiet-button" disabled={busy} onClick={() => void archive(task)}>Archive</button></div>)}<form className="form-grid" onSubmit={add}><label>New task<input aria-label={`New task for ${project.name}`} value={name} onChange={(event) => setName(event.target.value)} /></label><button className="quiet-button" disabled={busy || !name.trim()}>Add task</button></form>{error && <ErrorNote message={error} />}</div>;
}
