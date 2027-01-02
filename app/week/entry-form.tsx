'use client';
import { useState } from 'react';
import { Field, FieldRow } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { say } from '../frame/toast';
import { WindowForm } from '../frame/window';
import { sendJson } from '../lib/client-api';
import { changed } from '../lib/data';
import { shortDay } from '../lib/display';
import { parseDuration } from '../lib/time';
import { WholeRecording } from './add-project';
import { ProjectFields } from './project-fields';
import { durationText, type Entry } from './week';

export type DayChoice = { value: string; label: string; disabled?: boolean };
/** Everything about one entry can be corrected. Time from the timer stays on the day it was measured. */
export function EntryForm({ entry, days, done }: { entry: Entry; days: DayChoice[]; done: () => void }) {
  const [project, setProject] = useState(entry.projectId ?? ''), [task, setTask] = useState(entry.taskId ?? ''), [day, setDay] = useState(entry.workDate), [time, setTime] = useState(durationText(entry.seconds)), [notes, setNotes] = useState(entry.notes), [whole, setWhole] = useState(true);
  const measured = Boolean(entry.startedAt || entry.endedAt || entry.source !== 'manual');
  return <WindowForm action="Save" save={async () => {
    const seconds = parseDuration(time);
    await sendJson('/api/time-entries', 'PATCH', {
      id: entry.id, expectedVersion: entry.version, notes, ...(project !== (entry.projectId ?? '') || task !== (entry.taskId ?? '') ? { projectId: project, taskId: task || null, wholeRecording: whole && entry.rest.length > 0 } : {}),
      ...(day !== entry.workDate ? { workDate: day } : {}), ...(seconds !== entry.seconds ? { duration: time } : {}),
    });
    done(); await changed(); say('Saved');
  }}>
    <ProjectFields id="edit" projectId={project} taskId={task} was={entry} onChange={(nextProject, nextTask) => { setProject(nextProject); setTask(nextTask); }} />{project && <WholeRecording rest={entry.rest} checked={whole} onChange={setWhole} />}
    <FieldRow>
      <Field label="Day" htmlFor="edit-day" hint={measured ? 'Measured by the timer, so it stays on this day.' : undefined}><Select className="pointer-coarse:[&>button]:text-base" id="edit-day" aria-label="Day" value={day} onValueChange={setDay} options={measured ? [{ value: entry.workDate, label: shortDay(entry.workDate) }] : days} disabled={measured} /></Field>
      <Field label="Time" hint="For example 1:30, 1.5 or 45m."><Input className="pointer-coarse:text-base" value={time} autoComplete="off" onChange={(event) => setTime(event.target.value)} /></Field>
    </FieldRow>
    <Field label="Notes"><Textarea className="pointer-coarse:text-base" rows={3} maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
  </WindowForm>;
}
