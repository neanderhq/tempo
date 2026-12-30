'use client';
import { useEffect, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import { PendingLabel } from '@/components/house/motion';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Field, FieldRow } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { RowMenu } from '@/components/ui/row-menu';
import { Select } from '@/components/ui/select';
import { say } from '../frame/toast';
import { Window, WindowForm } from '../frame/window';
import { ApiError, errorMessage, sendJson } from '../lib/client-api';
import { changed } from '../lib/data';
import { addDays, clockName, elapsedClock, formatHours, shortDay } from '../lib/display';
import { momentIn, partsIn, readClock } from '../lib/zone';

export type Timer = { id: string; projectId: string; taskId: string | null; startedAt: string; notes: string; project: string; client: string; task: string | null };
const dayLong = 86_400_000;
/** The server asks before time is added to a week that was already handed in. */
export const asksFirst = (failure: unknown) => failure instanceof ApiError && failure.status === 409 && (failure.body as { code?: string } | undefined)?.code === 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED';

function Clock({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const handle = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(handle); }, []);
  // The server and the browser look at different moments, so the first second may differ.
  return <span suppressHydrationWarning className="text-xl leading-7 font-semibold tabular-nums">{elapsedClock(since, now)}</span>;
}

/** The running timer: what it counts, how long already, and every way to end it. */
export function RunningTimer({ timer, zone }: { timer: Timer; zone: string }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [ending, setEnding] = useState(false), [discarding, setDiscarding] = useState(false), [again, setAgain] = useState<{ endedAt?: string } | null>(null), [long, setLong] = useState(false);
  // A stop that is tried again keeps its number, so the same time is never saved twice.
  const request = useRef('');
  useEffect(() => { const look = () => setLong(Date.now() - Date.parse(timer.startedAt) > dayLong); look(); const handle = setInterval(look, 30_000); return () => clearInterval(handle); }, [timer.startedAt]);
  const send = (values: Record<string, unknown>) => sendJson('/api/timer', 'POST', { timerId: timer.id, stopRequestId: request.current ||= crypto.randomUUID(), ...values });
  const start = partsIn(timer.startedAt, zone), what = `${timer.project}${timer.task ? ` · ${timer.task}` : ''}`;
  async function stop(values: { endedAt?: string }, confirmed = false) {
    try { await send({ action: 'stop', ...values, ...(confirmed ? { confirmWithdrawSubmitted: true } : {}) }); }
    catch (failure) {
      if (asksFirst(failure)) { setAgain(values); return; }
      if (failure instanceof ApiError && failure.status === 409 && (failure.body as { startedAt?: string } | undefined)?.startedAt) { setLong(true); setEnding(true); return; }
      // Somebody stopped it on another device: the page shows what is true now.
      if (failure instanceof ApiError && failure.status === 409) void changed();
      throw failure;
    }
    setEnding(false); setAgain(null); await changed(); say(`Time saved on ${timer.project}`);
  }
  async function press(action: () => Promise<unknown>) { if (busy) return; setBusy(true); setError(''); try { await action(); } catch (failure) { setError(errorMessage(failure, 'The timer could not be stopped. Try again.')); } finally { setBusy(false); } }
  return <section aria-label="Running timer" data-panel="" className="mb-4 px-6 py-4 max-sm:px-4">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
      <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-[#16a34a]" />
      <div className="min-w-0 flex-1 basis-48"><p className="font-medium [overflow-wrap:anywhere]">{what}</p><p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">Running since {shortDay(start.date)}, {clockName(timer.startedAt, zone)}{timer.notes && ` · ${timer.notes}`}</p></div>
      <Clock since={timer.startedAt} />
      <div className="flex items-center gap-1">{long ? <Button type="button" variant="secondary" onClick={() => setEnding(true)}>Enter the end time</Button>
        : <Button type="button" variant="secondary" aria-disabled={busy} onClick={() => void press(() => stop({}))}><Square aria-hidden="true" className="fill-current" /><PendingLabel busy={busy} label="Stop timer" pending="Stopping…" /></Button>}
      <RowMenu label="More for this timer"><DropdownMenuItem onSelect={() => setEnding(true)}>I stopped earlier</DropdownMenuItem><DropdownMenuItem onSelect={() => setDiscarding(true)}>Discard timer</DropdownMenuItem></RowMenu></div>
    </div>
    {long && <p className="mt-3 text-sm">This timer has been running for more than a day. Enter when you really stopped, or discard it. Nothing is saved until you do.</p>}
    {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
    <Window open={ending} onClose={() => setEnding(false)} title="When did you stop?" description={`${what}. Started ${shortDay(start.date)} at ${start.time}.`}><EndTime startedAt={timer.startedAt} zone={zone} save={(end) => stop({ endedAt: end.toISOString() })} /></Window>
    <Confirm open={discarding} onOpenChange={setDiscarding} title="Discard this timer?" cancel="Keep it running" action="Discard timer" onConfirm={() => { setDiscarding(false); void press(async () => { await send({ action: 'discard' }); await changed(); say('The timer is discarded'); }); }}>The time since {shortDay(start.date)}, {start.time} is not saved. This cannot be undone.</Confirm>
    <TakeBack open={Boolean(again)} close={() => setAgain(null)} go={() => { const values = again!; setAgain(null); void press(() => stop(values, true)); }} />
  </section>;
}
export function TakeBack({ open, close, go }: { open: boolean; close: () => void; go: () => void }) {
  return <Confirm open={open} onOpenChange={(next) => { if (!next) close(); }} title="Take the submitted week back?" cancel="Leave it submitted" action="Take back and save" onConfirm={go}>This time belongs to a week you have already submitted. Saving it takes the week back, and you have to submit it again.</Confirm>;
}
function EndTime({ startedAt, zone, save }: { startedAt: string; zone: string; save: (end: Date) => Promise<void> }) {
  const start = partsIn(startedAt, zone), [day, setDay] = useState(start.date), [clock, setClock] = useState(''), [opened] = useState(() => Date.now());
  const time = readClock(clock), end = time ? momentIn(day, time, zone) : null, seconds = end ? Math.round((end.getTime() - Date.parse(startedAt)) / 1000) : 0;
  const problem = !clock.trim() ? 'Enter the time you stopped, for example 17:30.' : !time ? 'Enter a time like 17:30 or 5:30 pm.' : !end ? 'The clocks changed and this time does not exist on that day.' : seconds < 1 ? 'You stopped after you started. Choose a later time, or the next day.'
    : seconds > dayLong / 1000 ? 'One entry can hold up to 24 hours. Choose an earlier time.' : end.getTime() > opened + 3_600_000 ? 'This time is still to come.' : '';
  return <WindowForm action={problem ? 'Save time' : `Save ${formatHours(seconds)}`} save={async () => { if (problem || !end) throw new Error(problem); await save(end); }}>
    <FieldRow><Field label="Time"><Input value={clock} placeholder="17:30" autoComplete="off" onChange={(event) => setClock(event.target.value)} /></Field>
      <Field label="Day" htmlFor="end-day"><Select id="end-day" aria-label="Day" value={day} onValueChange={setDay} options={[start.date, addDays(start.date, 1)].map((date) => ({ value: date, label: shortDay(date) }))} /></Field></FieldRow>
  </WindowForm>;
}
