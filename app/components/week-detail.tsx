'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorNote, formatHours } from './app-shell';
import { apiRequest, errorMessage } from '../lib/client-api';
import { shortDay } from '../lib/display';

type WeekEntry = { id: string; workDate: string; project: string; client: string; task: string | null; billable: boolean; seconds: number; notes: string };
type Step = { id: string; state: string; comment: string | null; createdAt: string; actorName: string | null };
export type WeekData = { timesheet: { id: string | null; state: string; version: number; weekStartDate: string }; snapshot: { entries: WeekEntry[] }; totals: { totalSeconds: number; billableSeconds: number }; history: Step[]; ownApproval: boolean };

const fixedNotes: Record<string, string> = { submitted: 'Submitted', resubmitted: 'Submitted again', approved: 'Approved', withdrawn: 'Took it back to change it', 'invalidated by edit': 'Changed the time, so it has to be submitted again', 'approved own week, no other reviewer': 'Approved their own week, because nobody else can review it' };
/** What one step of the history says, and the reviewer's own words when there are any. */
export function stepText(step: Pick<Step, 'state' | 'comment'>) {
  const note = step.comment ?? '';
  if (fixedNotes[note]) return { title: fixedNotes[note], comment: null };
  return { title: step.state === 'changes_requested' ? 'Sent back' : step.state === 'draft' ? 'Opened again' : step.state === 'approved' ? 'Approved' : 'Submitted', comment: note || null };
}

/** One person's week as a reviewer needs it: every day with its projects and notes, then who did what. */
export function WeekDetail({ memberId, weekStartDate, onLoad }: { memberId: string; weekStartDate: string; onLoad?: (week: WeekData) => void }) {
  const [week, setWeek] = useState<WeekData | null>(null);
  const [error, setError] = useState('');
  const told = useRef(onLoad);
  useEffect(() => { told.current = onLoad; });
  const load = useCallback(() => {
    apiRequest<WeekData>(`/api/timesheets?memberId=${memberId}&weekStartDate=${weekStartDate}`).then((data) => { setWeek(data); setError(''); told.current?.(data); }, (caught) => setError(errorMessage(caught, 'This week could not be opened.')));
  }, [memberId, weekStartDate]);
  useEffect(load, [load]);
  if (error) return <><ErrorNote message={error} /><button type="button" className="outline-button" onClick={load}>Try again</button></>;
  if (!week) return <p className="muted" role="status">Opening the week…</p>;
  const days = [...new Set(week.snapshot.entries.map((entry) => entry.workDate))];
  return <div data-week-detail="">
    <dl data-week-totals=""><div><dt>Total</dt><dd>{formatHours(week.totals.totalSeconds)}</dd></div><div><dt>Billable</dt><dd>{formatHours(week.totals.billableSeconds)}</dd></div><div><dt>Days with time</dt><dd>{days.length}</dd></div></dl>
    {!days.length && <p className="muted">No time in this week.</p>}
    {days.map((day) => {
      const entries = week.snapshot.entries.filter((entry) => entry.workDate === day);
      return <section key={day} data-week-day="" aria-label={shortDay(day)}>
        <h3><span>{shortDay(day)}</span><span>{formatHours(entries.reduce((sum, entry) => sum + entry.seconds, 0))}</span></h3>
        <ul>{entries.map((entry) => <li key={entry.id}>
          <div><strong>{entry.project}</strong><small>{entry.client}{entry.task ? ` · ${entry.task}` : ''}{entry.billable ? '' : ' · Not billable'}</small>{entry.notes && <p>{entry.notes}</p>}</div>
          <span>{formatHours(entry.seconds)}</span>
        </li>)}</ul>
      </section>;
    })}
    {week.history.length > 0 && <section data-week-history=""><h3>History</h3><ol>{week.history.map((step) => {
      const { title, comment } = stepText(step);
      return <li key={step.id}><strong>{step.actorName ?? 'Somebody who left'}</strong><small>{title} · <time dateTime={step.createdAt}>{new Date(step.createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}</time></small>{comment && <p>{comment}</p>}</li>;
    })}</ol></section>}
  </div>;
}
