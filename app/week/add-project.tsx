'use client';
import { useState } from 'react';
import { Notice } from '@/components/ui/display';
import { Field } from '@/components/ui/field';
import { Checkbox, Input } from '@/components/ui/input';
import { say } from '../frame/toast';
import { useViewer } from '../frame/viewer';
import { WindowForm } from '../frame/window';
import { sendJson } from '../lib/client-api';
import { changed } from '../lib/data';
import { formatHours, pluralCount, shortDay } from '../lib/display';
import { ProjectFields, useProjects } from './project-fields';
import type { Entry } from './week';

export type Part = { id: string; workDate: string; seconds: number };
export type Loose = Part & { version: number; notes: string; rest: Part[] };
const parts = (rest: Part[]) => rest.map((part) => `${formatHours(part.seconds)} on ${shortDay(part.workDate)}`).join(' and ');

/** Somebody without a project has nothing to choose, so they read what to do instead. */
export function NoProjects() {
  const { member } = useViewer(), { data } = useProjects();
  return data && !data.length ? <Notice tone="info">{member.role === 'member' ? 'You are not on a project yet. Ask your manager or an admin to add you to one. Your time is kept until then.' : 'There is no project yet. Add one under Projects. Your time is kept until then.'}</Notice> : null;
}
/** A recording past midnight is two entries: the other day can have the project as well. */
export function WholeRecording({ rest, checked, onChange }: { rest: Part[]; checked: boolean; onChange: (checked: boolean) => void }) {
  return rest.length ? <label className="flex cursor-pointer items-start gap-2.5 text-sm"><Checkbox className="mt-0.5" checked={checked} onChange={(event) => onChange(event.target.checked)} /><span>Also for {parts(rest)}, from the same recording</span></label> : null;
}
/** Project, task and note for time that was only recorded. */
export function AddProjectForm({ entry, done }: { entry: Loose; done: () => void }) {
  const [project, setProject] = useState(''), [task, setTask] = useState(''), [notes, setNotes] = useState(entry.notes), [whole, setWhole] = useState(true);
  return <WindowForm action="Save" save={async () => {
    if (!project) throw new Error('Choose a project first.');
    await sendJson('/api/time-entries', 'PATCH', { id: entry.id, expectedVersion: entry.version, projectId: project, taskId: task || null, notes: notes.trim(), wholeRecording: whole && entry.rest.length > 0 });
    done(); void changed(); say('Project added');
  }}>
    <NoProjects />
    <ProjectFields id="late" projectId={project} taskId={task} onChange={(nextProject, nextTask) => { setProject(nextProject); setTask(nextTask); }} />
    <Field label="Notes"><Input value={notes} maxLength={2000} placeholder="What did you do?" autoComplete="off" onChange={(event) => setNotes(event.target.value)} /></Field>
    <WholeRecording rest={entry.rest} checked={whole} onChange={setWhole} />
  </WindowForm>;
}

/** A week with time that has no project yet cannot be submitted. The projects are added right here, then it goes on. */
export function ProjectsFirst({ entries, again, submit, done }: { entries: Entry[]; again: boolean; submit: () => Promise<void>; done: () => void }) {
  // The list stays as it was opened. What is saved already is not sent a second time.
  const [open] = useState(entries), [chosen, setChosen] = useState<Record<string, [string, string]>>({});
  const pick = (entry: Entry, project: string, task: string) => setChosen((now) => {
    const next = { ...now, [entry.id]: [project, task] as [string, string] };
    // The other day of the same recording follows, as long as nobody chose something else for it.
    for (const part of entry.rest) if (open.some((other) => other.id === part.id) && (!now[part.id]?.[0] || now[part.id].join() === now[entry.id]?.join())) next[part.id] = [project, task];
    return next;
  });
  return <WindowForm action={again ? 'Save and submit again' : 'Save and submit'} save={async () => {
    const waiting = open.filter((entry) => entries.some((now) => now.id === entry.id)), missing = waiting.filter((entry) => !chosen[entry.id]?.[0]).length;
    if (missing) throw new Error(`Choose a project for ${missing === waiting.length ? 'each entry' : missing === 1 ? 'the last entry' : `the other ${missing} entries`} first.`);
    try {
      for (const entry of waiting) await sendJson('/api/time-entries', 'PATCH', { id: entry.id, expectedVersion: entries.find((now) => now.id === entry.id)!.version, projectId: chosen[entry.id][0], taskId: chosen[entry.id][1] || null });
    } catch (failure) { await changed(); throw failure; }
    await submit(); done();
  }}>
    <NoProjects />
    {open.map((entry) => { const [project, task] = chosen[entry.id] ?? ['', ''], saved = !entries.some((now) => now.id === entry.id); return <section key={entry.id} aria-label={`${shortDay(entry.workDate)}, ${formatHours(entry.seconds)}`} className="grid gap-3 border-t border-edge pt-4 first-of-type:border-0 first-of-type:pt-0">
      <p className="flex items-baseline justify-between gap-4"><span className="min-w-0 [overflow-wrap:anywhere]"><strong className="font-medium">{shortDay(entry.workDate)}</strong>{entry.notes && <span className="text-muted-foreground"> · {entry.notes}</span>}</span><span className="shrink-0 tabular-nums">{saved ? 'Saved' : formatHours(entry.seconds)}</span></p>
      {!saved && <div className="grid gap-3 sm:grid-cols-2"><ProjectFields id={`open-${entry.id}`} projectId={project} taskId={task} onChange={(nextProject, nextTask) => pick(entry, nextProject, nextTask)} /></div>}</section>; })}
  </WindowForm>;
}
export const projectsFirstTitle = (count: number) => `${pluralCount(count, 'entry', 'entries')} without a project`;
