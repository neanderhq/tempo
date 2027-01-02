'use client';
import { useMemo } from 'react';
import { Field } from '@/components/ui/field';
import { SearchSelect } from '@/components/ui/search-select';
import { useData } from '../lib/data';

export type Project = { id: string; name: string; code: string; clientId: string; billableDefault: boolean; archivedAt: string | null };
export type Task = { id: string; projectId: string; name: string; archivedAt: string | null };
type Client = { id: string; name: string };
const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);

/** The projects this person may track time on, with their client. */
export function useProjects() {
  const projects = useData<Project[]>('/api/projects'), clients = useData<Client[]>('/api/clients?archived=true').data;
  const options = useMemo(() => { const names = new Map(clients?.map((client) => [client.id, client.name])); return (projects.data ?? []).map((project) => ({ value: project.id, label: project.name, detail: names.get(project.clientId) })).sort(byLabel); }, [projects.data, clients]);
  return { ...projects, options };
}
/** Project and task belong together: another project starts without a task. `was` keeps an archived or left one in the list. */
export function ProjectFields({ id, projectId, taskId, onChange, was, invalid }: {
  id: string; projectId: string; taskId: string; onChange: (projectId: string, taskId: string) => void; invalid?: boolean
  was?: { projectId: string | null; project: string | null; client: string | null; taskId: string | null; task: string | null }
}) {
  const { options } = useProjects(), { data, stale } = useData<Task[]>(projectId && options.some((option) => option.value === projectId) ? `/api/tasks?projectId=${projectId}` : null);
  const projects = was?.projectId && !options.some((option) => option.value === was.projectId) ? [{ value: was.projectId, label: `${was.project} (no longer open)`, detail: was.client ?? undefined }, ...options] : options;
  const open = (stale ? [] : data ?? []).filter((task) => task.projectId === projectId && !task.archivedAt).map((task) => ({ value: task.id, label: task.name })).sort(byLabel);
  const tasks = was?.taskId && was.projectId === projectId && !open.some((task) => task.value === was.taskId) ? [{ value: was.taskId, label: was.task ?? 'Earlier task' }, ...open] : open;
  return <>
    <Field label="Project" htmlFor={`${id}-project`}><SearchSelect id={`${id}-project`} label="Project" value={projectId} onPick={(next) => { if (next !== projectId) onChange(next, ''); }} options={projects} placeholder="Choose a project" hint="Search projects and clients" invalid={invalid} /></Field>
    <Field label="Task" htmlFor={`${id}-task`}><SearchSelect id={`${id}-task`} label="Task" value={taskId} onPick={(next) => onChange(projectId, next)} options={[{ value: '', label: 'No task' }, ...tasks]} disabled={!projectId || !tasks.length} hint="Search tasks" placeholder="No task" /></Field>
  </>;
}
