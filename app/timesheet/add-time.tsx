'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { Play, Plus } from 'lucide-react';
import { PendingLabel } from '@/components/house/motion';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { apiRequest, errorMessage, sendJson } from '../lib/client-api';
import { changed } from '../lib/data';
import { formatHours, shortDay } from '../lib/display';
import { parseDuration } from '../lib/time';
import type { DayChoice } from '../week/entry-form';
import { ProjectFields, useProjects } from '../week/project-fields';
import { asksFirst, TakeBack } from './timer';

type Draft = { projectId: string; taskId: string; notes: string; time: string };
// What somebody typed stays when they look at another page or week and come back.
let kept: Draft = { projectId: '', taskId: '', notes: '', time: '' };

export function AddTime({ days, day, setDay, closed, running }: { days: DayChoice[]; day: string; setDay: (day: string) => void; /** Why no time can be added to this week. */ closed: string; running: boolean }) {
  const [draft, setDraft] = useState(kept), [busy, setBusy] = useState<'add' | 'start' | ''>(''), [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null), [asked, setAsked] = useState(false), { data: projects, options } = useProjects();
  // Only one project: nothing to choose. One that was archived since is no longer offered.
  const projectId = options.length === 1 ? options[0].value : !projects || options.some((option) => option.value === draft.projectId) ? draft.projectId : '', taskId = projectId === draft.projectId || !draft.projectId ? draft.taskId : '';
  const change = (values: Partial<Draft>) => { kept = { ...draft, projectId, taskId, ...values }; setDraft(kept); setSaid(null); };
  const typed = Boolean(draft.time.trim() || draft.notes.trim());
  useEffect(() => { if (!typed) return; const ask = (event: BeforeUnloadEvent) => event.preventDefault(); window.addEventListener('beforeunload', ask); return () => window.removeEventListener('beforeunload', ask); }, [typed]);
  /** Pressed before the projects are here: wait for them, somebody with a single project has nothing to choose. */
  async function chosen(missing: string) {
    if (projectId) return projectId;
    const only = projects ? [] : await apiRequest<{ id: string }[]>('/api/projects');
    if (only.length !== 1) throw new Error(missing);
    return only[0].id;
  }
  async function run(what: 'add' | 'start', action: () => Promise<string>) {
    if (busy) return;
    setBusy(what); setSaid(null);
    try { const text = await action(); kept = { projectId, taskId, notes: '', time: '' }; setDraft(kept); setSaid({ bad: false, text }); void changed(); }
    catch (failure) { if (asksFirst(failure)) setAsked(true); else setSaid({ bad: true, text: errorMessage(failure, what === 'add' ? 'The time could not be added. Try again.' : 'The timer could not be started. Try again.') }); }
    finally { setBusy(''); }
  }
  function add(event: FormEvent) {
    event.preventDefault();
    void run('add', async () => {
      if (closed) throw new Error(closed);
      const project = await chosen('Choose a project first.');
      if (!draft.time.trim()) throw new Error('Enter how long it took, for example 1:30, 1.5 or 45m.');
      if (!day) throw new Error('Choose a day first.');
      const seconds = parseDuration(draft.time);
      await sendJson('/api/time-entries', 'POST', { projectId: project, taskId: taskId || null, workDate: day, duration: draft.time.trim(), notes: draft.notes.trim() });
      return `${formatHours(seconds)} added on ${shortDay(day)}`;
    });
  }
  const start = (confirmed = false) => void run('start', async () => {
    const project = await chosen('Choose a project before you start the timer.');
    await sendJson('/api/timer', 'POST', { projectId: project, taskId: taskId || null, notes: draft.notes.trim(), clientRequestId: crypto.randomUUID(), ...(confirmed ? { confirmWithdrawSubmitted: true } : {}) });
    return 'The timer is running';
  });
  return <form data-panel="" aria-label="Add time" aria-busy={Boolean(busy)} noValidate onSubmit={add} className="mb-6 grid min-w-0 grid-cols-1 gap-4 px-6 py-5 max-sm:px-4 sm:grid-cols-2 lg:grid-cols-6">
    <div className="grid gap-4 sm:col-span-2 sm:grid-cols-2 lg:col-span-4"><ProjectFields id="add" projectId={projectId} taskId={taskId} invalid={said?.bad && !projectId} onChange={(nextProject, nextTask) => change({ projectId: nextProject, taskId: nextTask })} /></div>
    <Field label="Day" htmlFor="add-day"><Select className="pointer-coarse:[&>button]:text-base" id="add-day" aria-label="Day" value={day} onValueChange={(next) => { setDay(next); setSaid(null); }} options={day ? days : [{ value: '', label: 'No open day' }, ...days]} disabled={Boolean(closed)} /></Field>
    <Field label="Time"><Input className="pointer-coarse:text-base" value={draft.time} placeholder="1:30" autoComplete="off" aria-invalid={said?.bad && Boolean(projectId) || undefined} onChange={(event) => change({ time: event.target.value })} /></Field>
    <div className="flex flex-wrap items-end gap-4 sm:col-span-2 lg:col-span-6"><Field label="Notes" className="flex-1 basis-60 max-sm:basis-full"><Input className="pointer-coarse:text-base" value={draft.notes} maxLength={2000} placeholder="What did you do?" autoComplete="off" onChange={(event) => change({ notes: event.target.value })} /></Field>
    <div className="ms-auto flex flex-none gap-2 max-sm:w-full max-sm:flex-col-reverse">
      {!running && <Button type="button" variant="secondary" aria-disabled={Boolean(busy)} onClick={() => start()}><Play aria-hidden="true" /><PendingLabel busy={busy === 'start'} label="Start timer" pending="Starting…" /></Button>}
      <Button type="submit" disabled={Boolean(closed)} aria-disabled={Boolean(busy)}><Plus aria-hidden="true" /><PendingLabel busy={busy === 'add'} label="Add time" pending="Adding…" /></Button>
    </div></div>
    <p role={said?.bad ? 'alert' : 'status'} className={`text-sm sm:col-span-2 lg:col-span-6 lg:text-end ${said?.bad ? 'text-destructive' : 'text-muted-foreground'} ${said || closed ? '' : 'hidden'}`}>{said?.text || closed}</p>
    <TakeBack open={asked} close={() => setAsked(false)} go={() => { setAsked(false); start(true); }} />
  </form>;
}
