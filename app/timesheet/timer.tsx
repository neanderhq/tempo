'use client';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { DropdownMenu, Tooltip } from 'radix-ui';
import { Ellipsis, LoaderCircle, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Notice } from '@/components/ui/display';
import { Field, FieldRow } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Menu } from '@/components/ui/row-menu';
import { Select } from '@/components/ui/select';
import { PageLink } from '../frame/page-link';
import { say } from '../frame/toast';
import { useViewer } from '../frame/viewer';
import { Window, WindowForm } from '../frame/window';
import { ApiError, apiRequest, errorMessage, sendJson } from '../lib/client-api';
import { changed, onOtherWindow, readAgain, useData } from '../lib/data';
import { addDays, clockName, elapsedClock, formatHours, shortDay } from '../lib/display';
import { workingTimezone } from '../lib/validation';
import { momentIn, partsIn, readClock } from '../lib/zone';

export type Timer = { id: string; projectId: string; taskId: string | null; startedAt: string; notes: string; project: string; client: string; task: string | null };
const dayLong = 86_400_000;
/** The server asks before time is added to a week that was already handed in. */
export const asksFirst = (failure: unknown) => failure instanceof ApiError && failure.status === 409 && (failure.body as { code?: string } | undefined)?.code === 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED';

/** The time so far. Only this redraws every second, and it follows the clock, so sleep or a hidden tab never make it wrong. */
function Clock({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now()), handle = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(handle); document.removeEventListener('visibilitychange', tick); };
  }, []);
  return <span role="timer" aria-live="off" className="font-semibold tabular-nums">{elapsedClock(since, now)}</span>;
}
function Hint({ words, children }: { words: string; children: ReactElement }) {
  return <Tooltip.Root><Tooltip.Trigger asChild>{children}</Tooltip.Trigger><Tooltip.Portal><Tooltip.Content data-side-hint="" side="bottom" sideOffset={8} collisionPadding={12} className="max-w-80 [overflow-wrap:anywhere]">{words}</Tooltip.Content></Tooltip.Portal></Tooltip.Root>;
}

/** The running timer in the header of every page. Without one there is nothing to see. */
export function HeaderTimer() {
  const { member, company } = useViewer(), { data } = useData<Timer | null>('/api/timer'), place = useRef<HTMLDivElement>(null), known = useRef<string | null>(null), id = data?.id ?? null;
  useEffect(() => { known.current = id; }, [id]);
  useEffect(() => {
    // Started or stopped on another device or in another window: this page follows. Typed text stays, only what was read is read again.
    let last = Date.now();
    const look = async () => {
      if (document.visibilityState === 'hidden') return;
      last = Date.now();
      try { const now = await apiRequest<Timer | null>('/api/timer'); if ((now?.id ?? null) !== known.current) void readAgain(); } catch { /* It looks again in a minute. */ }
    };
    const back = () => { if (Date.now() - last > 5000) void look(); }, handle = setInterval(look, 60_000), away = onOtherWindow(() => void look());
    window.addEventListener('focus', back); document.addEventListener('visibilitychange', back);
    return () => { clearInterval(handle); away(); window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, []);
  // The place stays when the timer goes, so the keyboard does not start at the top of the page again.
  return <div ref={place} tabIndex={-1} data-header-timer={id ? '' : undefined} className="flex-none outline-none empty:-ms-3">{data && <RunningTimer key={data.id} timer={data} zone={workingTimezone(member.timezone, company.timezone)} leave={() => { if (!document.activeElement || document.activeElement === document.body || place.current?.contains(document.activeElement)) place.current?.focus(); }} />}</div>;
}

/** What it counts, how long already, and every way to end it. */
function RunningTimer({ timer, zone, leave }: { timer: Timer; zone: string; leave: () => void }) {
  const path = usePathname(), tooLong = () => Date.now() - Date.parse(timer.startedAt) > dayLong;
  const [busy, setBusy] = useState(false), [ending, setEnding] = useState(false), [discarding, setDiscarding] = useState(false), [again, setAgain] = useState<{ endedAt?: string } | null>(null), [long, setLong] = useState(tooLong);
  // A stop that is tried again keeps its number, so the same time is never saved twice.
  const request = useRef(''), working = useRef(false);
  useEffect(() => { const look = () => setLong(Date.now() - Date.parse(timer.startedAt) > dayLong), handle = setInterval(look, 30_000); document.addEventListener('visibilitychange', look); return () => { clearInterval(handle); document.removeEventListener('visibilitychange', look); }; }, [timer.startedAt]);
  const send = (values: Record<string, unknown>) => sendJson('/api/timer', 'POST', { timerId: timer.id, stopRequestId: request.current ||= crypto.randomUUID(), ...values });
  const start = partsIn(timer.startedAt, zone), what = `${timer.project}${timer.task ? ` · ${timer.task}` : ''}`;
  async function gone(words: string) { leave(); await changed(); say(words); }
  /** Somebody ended it on another device or in another window: the page shows what is true now. */
  async function elsewhere(failure: unknown) {
    if (!(failure instanceof ApiError) || (failure.status !== 409 && failure.status !== 404)) return false;
    const now = await apiRequest<Timer | null>('/api/timer').catch(() => timer);
    if (now?.id === timer.id) return false;
    await gone('This timer was already stopped somewhere else');
    return true;
  }
  async function stop(values: { endedAt?: string }, confirmed = false) {
    // A time shorter than a second cannot be saved, so a stop right after the start waits for it.
    const young = 1000 - (Date.now() - Date.parse(timer.startedAt));
    if (!values.endedAt && young > 0) await new Promise((ready) => setTimeout(ready, Math.min(young, 1000) + 50));
    try { await send({ action: 'stop', ...values, ...(confirmed ? { confirmWithdrawSubmitted: true } : {}) }); }
    catch (failure) {
      if (asksFirst(failure)) { setAgain(values); return; }
      if (failure instanceof ApiError && failure.status === 409 && (failure.body as { startedAt?: string } | undefined)?.startedAt) { setLong(true); setEnding(true); return; }
      if (await elsewhere(failure)) return;
      throw failure;
    }
    setEnding(false); setAgain(null); await gone(`Time saved on ${timer.project}`);
  }
  async function press(action: () => Promise<unknown>, problem = 'The timer could not be stopped.') {
    if (working.current) return;
    working.current = true; setBusy(true);
    try { await action(); } catch (failure) { say(`${errorMessage(failure, problem).replace(' What you entered is still here.', '')} The timer is still running.`, { problem: true, again: () => void press(action, problem) }); } finally { working.current = false; setBusy(false); }
  }
  const discard = async () => { try { await send({ action: 'discard' }); } catch (failure) { if (await elsewhere(failure)) return; throw failure; } await gone('The timer is discarded'); };
  return <section aria-label="Running timer" className="flex items-center gap-2 max-md:gap-1.5">
    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${long ? 'bg-[#d97706]' : 'bg-[#16a34a]'}`} />
    <Hint words={`${what}${timer.notes ? `: ${timer.notes}` : ''}`}><span className="max-w-60 truncate max-md:hidden">{what}</span></Hint>
    <span className={long ? 'text-[#996106] dark:text-[#e2ad60]' : undefined}><Clock since={timer.startedAt} />{long && <span className="sr-only"> Running for more than a day</span>}</span>
    <div className="flex items-center">
      <Hint words="Stop timer"><Button type="button" variant="ghost" size="icon" className="size-8 text-foreground pointer-coarse:size-11 max-md:size-11" aria-label="Stop timer" aria-busy={busy} aria-disabled={busy} onClick={() => { if (long || tooLong()) { setLong(true); setEnding(true); } else void press(() => stop({})); }}>{busy ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : <Square aria-hidden="true" className="fill-current" />}</Button></Hint>
      <Menu trigger={<Button type="button" variant="ghost" size="icon" className="size-8 pointer-coarse:size-11 max-md:size-11" aria-label="More for this timer"><Ellipsis aria-hidden="true" /></Button>}>
        <DropdownMenu.Label className="max-w-72 px-2.5 pt-1.5 pb-2 text-sm [overflow-wrap:anywhere]"><span className="block font-medium">{timer.project}</span>{timer.task && <span className="block">{timer.task}</span>}{timer.notes && <span className="mt-1 line-clamp-6 text-muted-foreground">{timer.notes}</span>}<span className="mt-1 block text-xs text-muted-foreground">Running since {shortDay(start.date)}, {clockName(timer.startedAt, zone)}</span></DropdownMenu.Label>
        <DropdownMenu.Separator className="mx-1 mb-1.5 h-px bg-edge" />
        {path !== '/' && <DropdownMenuItem asChild><PageLink href="/">Open timesheet</PageLink></DropdownMenuItem>}
        <DropdownMenuItem onSelect={() => setEnding(true)}>I stopped earlier</DropdownMenuItem><DropdownMenuItem onSelect={() => setDiscarding(true)}>Discard timer</DropdownMenuItem></Menu>
    </div>
    <Window open={ending} onClose={() => setEnding(false)} title="When did you stop?" description={`${what}. Started ${shortDay(start.date)} at ${start.time}.`}><EndTime startedAt={timer.startedAt} zone={zone} long={long} save={(end) => stop({ endedAt: end.toISOString() })} /></Window>
    <Confirm open={discarding} onOpenChange={setDiscarding} title="Discard this timer?" cancel="Keep it running" action="Discard timer" onConfirm={() => { setDiscarding(false); void press(discard, 'The timer could not be discarded.'); }}>The time since {shortDay(start.date)}, {start.time} is not saved. This cannot be undone.</Confirm>
    <TakeBack open={Boolean(again)} close={() => setAgain(null)} go={() => { const values = again!; setAgain(null); void press(() => stop(values, true)); }} />
  </section>;
}
export function TakeBack({ open, close, go }: { open: boolean; close: () => void; go: () => void }) {
  return <Confirm open={open} onOpenChange={(next) => { if (!next) close(); }} title="Take the submitted week back?" cancel="Leave it submitted" action="Take back and save" onConfirm={go}>This time belongs to a week you have already submitted. Saving it takes the week back, and you have to submit it again.</Confirm>;
}
function EndTime({ startedAt, zone, long, save }: { startedAt: string; zone: string; long: boolean; save: (end: Date) => Promise<void> }) {
  const start = partsIn(startedAt, zone), [day, setDay] = useState(start.date), [clock, setClock] = useState(''), [opened] = useState(() => Date.now());
  const time = readClock(clock), end = time ? momentIn(day, time, zone) : null, seconds = end ? Math.round((end.getTime() - Date.parse(startedAt)) / 1000) : 0;
  const problem = !clock.trim() ? 'Enter the time you stopped, for example 17:30.' : !time ? 'Enter a time like 17:30 or 5:30 pm.' : !end ? 'The clocks changed and this time does not exist on that day.' : seconds < 1 ? 'You stopped after you started. Choose a later time, or the next day.'
    : seconds > dayLong / 1000 ? 'One entry can hold up to 24 hours. Choose an earlier time.' : end.getTime() > opened + 3_600_000 ? 'This time is still to come.' : '';
  return <WindowForm action={problem ? 'Save time' : `Save ${formatHours(seconds)}`} save={async () => { if (problem || !end) throw new Error(problem); await save(end); }}>
    {long && <Notice tone="warning">This timer has been running for more than a day. Enter when you really stopped, or close this and discard the timer. Nothing is saved until you do.</Notice>}
    <FieldRow><Field label="Time"><Input className="pointer-coarse:text-base" value={clock} placeholder="17:30" autoComplete="off" onChange={(event) => setClock(event.target.value)} /></Field>
      <Field label="Day" htmlFor="end-day"><Select className="pointer-coarse:[&>button]:text-base" id="end-day" aria-label="Day" value={day} onValueChange={setDay} options={[start.date, addDays(start.date, 1)].map((date) => ({ value: date, label: shortDay(date) }))} /></Field></FieldRow>
  </WindowForm>;
}
