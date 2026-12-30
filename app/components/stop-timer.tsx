'use client';

import { FormEvent, useState } from 'react';
import { ErrorNote, addDays, formatHours } from './app-shell';
import { shortDay } from '../lib/display';
import { momentIn, partsIn, readClock, zoneCity } from '../lib/zone';

/** For a timer somebody forgot: they say when they really stopped. Nothing is saved before they press the button. */
export function StopTimer({ startedAt, zone, busy, refused, onSave, onDiscard, onCancel }: { refused: string; startedAt: string; zone: string; busy: boolean; onSave: (endedAt: Date) => void; onDiscard: () => void; onCancel?: () => void }) {
  const start = partsIn(startedAt, zone);
  const [day, setDay] = useState(start.date), [clock, setClock] = useState(''), [error, setError] = useState('');
  const time = readClock(clock), end = time ? momentIn(day, time, zone) : null;
  const seconds = end ? Math.round((end.getTime() - new Date(startedAt).getTime()) / 1000) : 0;
  // The first look at the clock is fine here: the server checks the time again when it is saved.
  const [opened] = useState(() => Date.now());
  const problem = !clock.trim() ? 'Enter the time you stopped, for example 17:30.' : !time ? 'Enter a time like 17:30 or 5:30 pm.' : !end ? 'The clocks changed and this time does not exist on that day.'
    : seconds < 1 ? 'You stopped after you started. Choose a later time, or the next day.' : seconds > 86_400 ? 'One entry can hold up to 24 hours. Choose an earlier time.' : end.getTime() > Math.max(opened, Date.parse(startedAt)) + 3_600_000 ? 'This time is still to come.' : '';
  function save(event: FormEvent) { event.preventDefault(); setError(problem); if (!problem && end) onSave(end); }
  return <form data-stop-timer="" onSubmit={save} noValidate>
    <p>Started {shortDay(start.date)} at {start.time}. When did you really stop? <span className="muted">{zoneCity(zone)} time</span></p>
    <div>
      <label>Day<select aria-label="Day you stopped" value={day} onChange={(event) => { setDay(event.target.value); setError(''); }}>{[start.date, addDays(start.date, 1)].map((date) => <option key={date} value={date}>{shortDay(date)}</option>)}</select></label>
      <label>Time<input aria-label="Time you stopped" value={clock} placeholder="17:30" autoComplete="off" aria-invalid={error ? true : undefined} onChange={(event) => { setClock(event.target.value); setError(''); }} /></label>
      <button className="start-button" disabled={busy}>{!problem ? `Save ${formatHours(seconds)}` : 'Save time'}</button>
      <button type="button" className="quiet-button" disabled={busy} onClick={onDiscard}>Discard timer</button>
      {onCancel && <button type="button" className="quiet-button" disabled={busy} onClick={onCancel}>Cancel</button>}
    </div>
    <ErrorNote message={error || refused} />
  </form>;
}
