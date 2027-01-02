'use client';
import { createContext, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { Dialog, DropdownMenu, Tooltip } from 'radix-ui';
import { Ellipsis, Folder, FolderPlus, LoaderCircle, Play, Square, Timer as TimerIcon, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Notice } from '@/components/ui/display';
import { Field, FieldRow } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SearchList } from '@/components/ui/search-select';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Menu } from '@/components/ui/row-menu';
import { Select } from '@/components/ui/select';
import { PageLink } from '../frame/page-link';
import { say } from '../frame/toast';
import { useViewer } from '../frame/viewer';
import { Window, WindowForm } from '../frame/window';
import { ApiError, apiRequest, errorMessage, sendJson } from '../lib/client-api';
import { changed, onOtherWindow, put, readAgain, useData } from '../lib/data';
import { addDays, clockName, elapsedClock, formatHours, noProject, shortDay, shortLength } from '../lib/display';
import { workingTimezone } from '../lib/validation';
import { momentIn, partsIn, readClock } from '../lib/zone';
import { AddProjectForm, NoProjects, type Loose } from '../week/add-project';
import { ProjectFields, useProjects, type Task } from '../week/project-fields';

export type Timer = { id: string; /** Empty while time is only recorded. */ projectId: string | null; taskId: string | null; startedAt: string; notes: string; project: string | null; client: string | null; task: string | null };
const dayLong = 86_400_000;
const ageOf = (startedAt: string) => Date.now() - Date.parse(startedAt);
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
function Hint({ words, side = 'bottom', show = true, children }: { words: string; side?: 'top' | 'right' | 'bottom'; show?: boolean; children: ReactElement }) {
  return <Tooltip.Root><Tooltip.Trigger asChild>{children}</Tooltip.Trigger>{show && <Tooltip.Portal><Tooltip.Content data-side-hint="" side={side} sideOffset={8} collisionPadding={12} className="max-w-80 [overflow-wrap:anywhere]">{words}</Tooltip.Content></Tooltip.Portal>}</Tooltip.Root>;
}

type Saved = { id: string; version: number; workDate: string; seconds: number; notes: string; projectId: string | null };
type Control = {
  /** Undefined until it is known whether something runs. */ timer: Timer | null | undefined; /** Since when, while the start is on its way. */ starting: string | null; busy: boolean; long: boolean; zone: string
  start: () => void; stop: () => void; earlier: () => void; discard: () => void; choose: () => void; /** Hands the keyboard a place before the timer goes. */ onLeave: (leave: () => void) => () => void
};
const Timing = createContext<Control | null>(null);
const useTiming = () => useContext(Timing)!;
const what = (timer: Timer) => `${timer.project ?? noProject}${timer.task ? ` · ${timer.task}` : ''}`;
const timerUrl = '/api/timer';

/** One timer for the whole app. The button in the side menu and the clock in the header show it and end it together. */
export function TimerControl({ children }: { children: ReactNode }) {
  const { member, company } = useViewer(), zone = workingTimezone(member.timezone, company.timezone), { data: timer, error } = useData<Timer | null>(timerUrl), known = useRef('');
  const [starting, setStarting] = useState<string | null>(null), [busy, setBusy] = useState(false), [long, setLong] = useState(false), [asked, setAsked] = useState(false);
  const [ending, setEnding] = useState(false), [discarding, setDiscarding] = useState(false), [choosing, setChoosing] = useState(false), [again, setAgain] = useState<{ endedAt?: string } | null>(null), [saved, setSaved] = useState<{ entry: Loose; words: string } | null>(null);
  // A start or stop that is tried again keeps its number, so nothing starts or is saved twice.
  const startRequest = useRef(''), stopRequest = useRef({ timer: '', id: '' }), working = useRef(false), places = useRef(new Set<() => void>());
  const id = timer?.id, startedAt = timer?.startedAt, tooLong = () => Boolean(startedAt) && ageOf(startedAt!) > dayLong;
  useEffect(() => { known.current = JSON.stringify(timer ?? null); }, [timer]);
  useEffect(() => {
    // Started, changed or stopped on another device or in another window: this page follows. Typed text stays, only what was read is read again.
    let last = Date.now();
    const look = async () => {
      if (document.visibilityState === 'hidden' || working.current) return;
      last = Date.now();
      try { const now = await apiRequest<Timer | null>(timerUrl); if (JSON.stringify(now) !== known.current && !working.current) void readAgain(); } catch { /* It looks again soon. */ }
    };
    const back = () => { if (Date.now() - last > 5000) void look(); }, handle = setInterval(look, 20_000), away = onOtherWindow(() => void look());
    window.addEventListener('focus', back); window.addEventListener('online', look); document.addEventListener('visibilitychange', back);
    return () => { clearInterval(handle); away(); window.removeEventListener('focus', back); window.removeEventListener('online', look); document.removeEventListener('visibilitychange', back); };
  }, []);
  useEffect(() => { const look = () => setLong(Boolean(startedAt) && ageOf(startedAt!) > dayLong); look(); const handle = setInterval(look, 30_000); document.addEventListener('visibilitychange', look); return () => { clearInterval(handle); document.removeEventListener('visibilitychange', look); }; }, [startedAt]);

  async function start(confirmed = false) {
    if (working.current || timer) return;
    working.current = true; setStarting(new Date().toISOString());
    try {
      const send = () => sendJson<Timer & { stoppedAt: string | null }>(timerUrl, 'POST', { quick: true, clientRequestId: startRequest.current ||= crypto.randomUUID(), ...(confirmed ? { confirmWithdrawSubmitted: true } : {}) });
      let now = await send();
      // An earlier try had started it after all, and it was stopped since: this press is a new one.
      if (now.stoppedAt) { startRequest.current = ''; now = await send(); }
      startRequest.current = '';
      if (now.projectId) await changed(); else { put(timerUrl, { ...now, project: null, client: null, task: null }); void changed(); }
    } catch (failure) {
      if (asksFirst(failure)) setAsked(true);
      else say(errorMessage(failure, 'The recording could not be started. Try again.').replace(' What you entered is still here.', ''), { problem: true, again: () => void start(confirmed) });
    } finally { working.current = false; setStarting(null); }
  }
  const send = (values: Record<string, unknown>) => { if (stopRequest.current.timer !== id) stopRequest.current = { timer: id!, id: crypto.randomUUID() }; return sendJson<{ entries: Saved[]; offProject?: boolean }>(timerUrl, 'POST', { timerId: id, stopRequestId: stopRequest.current.id, ...values }); };
  const close = () => { setEnding(false); setAgain(null); setChoosing(false); setDiscarding(false); };
  function gone() { places.current.forEach((leave) => leave()); close(); put(timerUrl, null); void changed(); }
  /** Somebody ended it on another device or in another window: the page shows what is true now. */
  async function elsewhere(failure: unknown) {
    if (!(failure instanceof ApiError) || (failure.status !== 409 && failure.status !== 404)) return false;
    const now = await apiRequest<Timer | null>(timerUrl).catch(() => timer);
    if (now?.id === id) return false;
    gone(); say('This timer was already stopped somewhere else');
    return true;
  }
  async function stop(values: { endedAt?: string }, confirmed = false) {
    // A time shorter than a second cannot be saved, so a stop right after the start waits for it.
    const young = 1000 - (ageOf(startedAt!)); let entries: Saved[], offProject: boolean | undefined;
    if (!values.endedAt && young > 0) await new Promise((ready) => setTimeout(ready, Math.min(young, 1000) + 50));
    try { ({ entries, offProject } = await send({ action: 'stop', ...values, ...(confirmed ? { confirmWithdrawSubmitted: true } : {}) })); }
    catch (failure) {
      if (asksFirst(failure)) { setAgain(values); return; }
      if (failure instanceof ApiError && failure.status === 409 && (failure.body as { startedAt?: string } | undefined)?.startedAt) { setLong(true); setEnding(true); return; }
      if (await elsewhere(failure)) return;
      throw failure;
    }
    const words = shortLength(entries.reduce((sum, entry) => sum + entry.seconds, 0)), [first, ...rest] = [...entries].sort((a, b) => a.workDate.localeCompare(b.workDate));
    gone();
    if (first && !first.projectId) say(`${words} saved`, { next: { label: 'Add project', run: () => setSaved({ entry: { ...first, rest }, words: rest.length ? `${formatHours(first.seconds)} on ${shortDay(first.workDate)}` : `${words} on ${shortDay(first.workDate)}` }) } });
    else say(`${words} saved on ${timer?.project ?? 'your timesheet'}${offProject ? '. You are no longer on this project, so you cannot start new time on it.' : ''}`);
  }
  async function press(action: () => Promise<unknown>, problem = 'The timer could not be stopped.') {
    if (working.current || !timer) return;
    working.current = true; setBusy(true);
    try { await action(); } catch (failure) { say(`${errorMessage(failure, problem).replace(' What you entered is still here.', '')} The timer is still running.`, { problem: true, again: () => void press(action, problem) }); } finally { working.current = false; setBusy(false); }
  }
  const discard = async () => { try { await send({ action: 'discard' }); } catch (failure) { if (await elsewhere(failure)) return; throw failure; } gone(); say('The timer is discarded'); };
  const control: Control = {
    timer: timer === undefined && error ? null : timer, starting: timer ? null : starting, busy, long, zone, start: () => void start(), earlier: () => setEnding(true), discard: () => setDiscarding(true), choose: () => setChoosing(true),
    stop: () => { if (long || tooLong()) { setLong(true); setEnding(true); } else void press(() => stop({})); },
    onLeave: (leave) => { places.current.add(leave); return () => { places.current.delete(leave); }; },
  };
  const began = timer && partsIn(timer.startedAt, zone);
  return <Timing.Provider value={control}>{children}
    {timer && began && <>
      <Window open={ending} onClose={() => setEnding(false)} title="When did you stop?" description={`${what(timer)}. Started ${shortDay(began.date)} at ${began.time}.`}><EndTime startedAt={timer.startedAt} zone={zone} long={long} save={(end) => stop({ endedAt: end.toISOString() })} /></Window>
      <Window open={choosing} onClose={() => setChoosing(false)} title="Project and note" description="The time runs on meanwhile."><ChooseInWindow key={timer.id} timer={timer} done={() => setChoosing(false)} /></Window>
      <Confirm open={discarding} onOpenChange={setDiscarding} title="Discard this timer?" cancel="Keep it running" action="Discard timer" onConfirm={() => { setDiscarding(false); void press(discard, 'The timer could not be discarded.'); }}>The time since {shortDay(began.date)}, {began.time} is not saved. This cannot be undone.</Confirm></>}
    <Window open={Boolean(saved)} onClose={() => setSaved(null)} title="Add project" description={saved?.words}>{saved && <AddProjectForm entry={saved.entry} done={() => setSaved(null)} />}</Window>
    <TakeBack open={Boolean(again)} close={() => setAgain(null)} go={() => { const values = again!; setAgain(null); void press(() => stop(values, true)); }} />
    <TakeBack open={asked} close={() => setAsked(false)} go={() => { setAsked(false); void start(true); }} />
  </Timing.Provider>;
}

type Choice = { projectId: string; taskId: string; notes: string };
const choiceOf = (timer: Timer): Choice => ({ projectId: timer.projectId ?? '', taskId: timer.taskId ?? '', notes: timer.notes });
async function saveChoice(timer: Timer, choice: Choice) {
  if (!choice.projectId) throw new Error('Choose a project first.');
  await sendJson(timerUrl, 'POST', { action: 'update', timerId: timer.id, projectId: choice.projectId, taskId: choice.taskId || null, notes: choice.notes });
  await changed();
}
function ChoiceFields({ id, timer, choice, change }: { id: string; timer: Timer; choice: Choice; change: (choice: Choice) => void }) {
  return <><NoProjects /><ProjectFields id={id} projectId={choice.projectId} taskId={choice.taskId} was={timer} onChange={(projectId, taskId) => change({ ...choice, projectId, taskId })} />
    <Field label="Notes"><Input value={choice.notes} maxLength={2000} placeholder="What are you doing?" autoComplete="off" onChange={(event) => change({ ...choice, notes: event.target.value })} /></Field></>;
}
/** From the timer in the header, with the note. */
function ChooseInWindow({ timer, done }: { timer: Timer; done: () => void }) {
  const [choice, setChoice] = useState(() => choiceOf(timer));
  return <WindowForm action="Save" save={async () => { await saveChoice(timer, choice); done(); }}><ChoiceFields id="running" timer={timer} choice={choice} change={setChoice} /></WindowForm>;
}
/** Project first, then its task when it has some. Each choice is saved at once, and the time runs on. */
function PickProject({ timer, done, focus }: { timer: Timer; done: () => void; focus: boolean }) {
  const { options, data } = useProjects(), { data: recent } = useData<string[]>('/api/projects?lastUsed=true');
  const [tasks, setTasks] = useState<{ project: string; name: string; options: { value: string; label: string }[] } | null>(null), [busy, setBusy] = useState(false), [problem, setProblem] = useState('');
  const place = (id: string) => { const at = recent?.indexOf(id) ?? -1; return at < 0 ? 99 : at; }, sorted = [...options].sort((a, b) => place(a.value) - place(b.value));
  const save = async (projectId: string, taskId: string | null) => { if (projectId !== timer.projectId || taskId !== timer.taskId) await sendJson(timerUrl, 'POST', { action: 'update', timerId: timer.id, projectId, taskId }); };
  async function run(action: () => Promise<boolean>) {
    if (busy) return;
    setBusy(true); setProblem('');
    try { if (await action()) done(); void changed(); } catch (failure) { setProblem(errorMessage(failure, 'This could not be saved. Try again.').replace(' What you entered is still here.', '')); } finally { setBusy(false); }
  }
  const pickProject = (id: string) => void run(async () => {
    const [found] = await Promise.all([apiRequest<Task[]>(`/api/tasks?projectId=${id}`), save(id, id === timer.projectId ? timer.taskId : null)]);
    const open = found.filter((task) => !task.archivedAt).map((task) => ({ value: task.id, label: task.name })).sort((a, b) => a.label.localeCompare(b.label));
    if (!open.length) return true;
    setTasks({ project: id, name: options.find((option) => option.value === id)?.label ?? '', options: [{ value: '', label: 'No task' }, ...open] });
    return false;
  });
  if (!data || !recent) return <p role="status" className="p-4 text-sm text-muted-foreground">Loading projects…</p>;
  if (!data.length) return <div className="p-3"><NoProjects /></div>;
  return <div aria-busy={busy} className="flex min-h-0 flex-1 flex-col">
    {tasks ? <><p className="flex-none truncate px-4 pt-3 text-xs text-muted-foreground">{tasks.name}</p><SearchList key={tasks.project} label="Task" hint="Search tasks" value={tasks.project === timer.projectId ? timer.taskId ?? '' : ''} options={tasks.options} focus={focus} onPick={(task) => void run(async () => { await save(tasks.project, task || null); return true; })} /></>
      : <SearchList label="Project" hint="Search projects" beside value={timer.projectId ?? ''} options={sorted} focus={focus} onPick={pickProject} />}
    {problem && <p role="alert" className="flex-none border-t border-edge px-4 py-2.5 text-sm text-destructive">{problem}</p>}
  </div>;
}
const projectWords = (timer: Timer) => timer.projectId ? 'Change project' : 'Add project';

/** The time, what it is for, the folder and the stop square. In the side menu, and beside it when the menu is closed. */
function RecordBar({ since }: { since: string }) {
  const { timer, busy, stop } = useTiming(), { options } = useProjects(), [open, setOpen] = useState(false), [times, setTimes] = useState(0), [quiet, setQuiet] = useState(false), words = timer ? projectWords(timer) : 'Add project';
  const wide = options.some((option) => option.label.length + (option.detail?.length ?? 0) > 24);
  return <Popover open={open && Boolean(timer)} onOpenChange={(next) => { setOpen(next); if (next) setTimes(times + 1); }}><PopoverAnchor asChild><div data-record-main="" data-running="" data-two={timer?.projectId ? '' : undefined}><span data-record-dot="" aria-hidden="true" />
    <span data-record-words=""><Clock since={since} />{timer?.projectId && <Hint words={what(timer)} side="bottom"><span data-record-project="">{timer.project}</span></Hint>}</span>
    <Hint words={words} side="top" show={!open && !quiet}><PopoverTrigger asChild><button type="button" data-record-tool="" aria-label={words} aria-disabled={!timer} onPointerEnter={() => setQuiet(false)} onBlur={() => setQuiet(false)} onClick={(event) => { if (!timer) event.preventDefault(); }}>{timer?.projectId ? <Folder aria-hidden="true" /> : <FolderPlus aria-hidden="true" />}</button></PopoverTrigger></Hint>
    <Hint words="Stop" side="top"><button type="button" data-record-tool="" data-record-stop="" aria-label="Stop" aria-busy={busy} aria-disabled={busy || !timer} onClick={() => { if (timer) stop(); }}>{busy ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : <Square aria-hidden="true" className="fill-current" />}</button></Hint></div></PopoverAnchor>
    {timer && <PopoverContent aria-label={words} className={`flex max-h-[min(24rem,var(--radix-popover-content-available-height))] max-w-[calc(100vw-1.5rem)] flex-col ${wide ? 'w-80' : 'w-(--radix-popover-trigger-width)'}`}><PickProject key={times} timer={timer} done={() => { setQuiet(true); setOpen(false); }} focus /></PopoverContent>}</Popover>;
}

/** Records with one press, from every page. While it runs, the same place shows the time and stops it. */
export function RecordTime({ rail }: { rail: boolean }) {
  const { timer, starting, start } = useTiming(), place = useRef<HTMLDivElement>(null), inside = useRef(false), since = timer?.startedAt ?? starting, on = Boolean(since);
  // The button and the running time take each other's place, so the keyboard stays where it was.
  useEffect(() => { if (inside.current && (!document.activeElement || document.activeElement === document.body)) place.current?.querySelector<HTMLElement>('[data-record-stop], button')?.focus(); }, [on]);
  return <div ref={place} data-record="" role="group" aria-label="Recording" onFocus={() => { inside.current = true; }} onBlur={(event) => { if (event.relatedTarget) inside.current = place.current?.contains(event.relatedTarget) ?? false; }}>
    {since && rail ? <Popover><Hint words="Recording" side="right"><PopoverTrigger asChild><button type="button" data-record-main="" aria-label="Show the recording"><TimerIcon aria-hidden="true" /><span data-record-dot="" aria-hidden="true" /></button></PopoverTrigger></Hint>
        <PopoverContent aria-label="Recording" side="right" sideOffset={20} tabIndex={-1} onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }} data-record="" className="w-60 p-2"><RecordBar since={since} /></PopoverContent></Popover>
      : since ? <RecordBar since={since} />
      : <Hint words="Record time" side="right" show={rail}><button type="button" data-record-main="" data-unknown={timer === undefined || undefined} aria-label="Record time" onClick={start}><Play aria-hidden="true" className="fill-current" /><span data-nav-label="">Record time</span></button></Hint>}
  </div>;
}

/** Without the side menu the choice comes up from below, where a thumb reaches it. */
function ProjectSheet({ timer }: { timer: Timer }) {
  const [open, setOpen] = useState(false), words = projectWords(timer);
  return <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Trigger asChild><Button type="button" variant="ghost" size="icon" className="size-11 text-foreground min-[901px]:hidden" aria-label={words}>{timer.projectId ? <Folder aria-hidden="true" /> : <FolderPlus aria-hidden="true" />}</Button></Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay data-motion="overlay" className="fixed inset-0 z-50 bg-black/50" />
      <Dialog.Content data-sheet="" aria-describedby={undefined} onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }} className="fixed inset-x-0 bottom-0 z-50 flex max-h-[80dvh] flex-col rounded-t-2xl border-t border-edge bg-popover pb-[env(safe-area-inset-bottom)] text-popover-foreground outline-none">
        <header className="flex flex-none items-center justify-between ps-4 pe-1.5 pt-1.5"><Dialog.Title className="text-base font-semibold">{words}</Dialog.Title><Dialog.Close asChild><Button type="button" variant="ghost" size="icon" className="size-11" aria-label="Close"><X aria-hidden="true" /></Button></Dialog.Close></header>
        <PickProject timer={timer} done={() => setOpen(false)} focus={false} /></Dialog.Content></Dialog.Portal></Dialog.Root>;
}

/** The running timer in the header of every page. Without one a phone has the record button here; a wide window has it in the side menu. */
export function HeaderTimer() {
  const { timer, starting, start, onLeave } = useTiming(), place = useRef<HTMLDivElement>(null);
  // The place stays when the timer goes, so the keyboard does not start at the top of the page again.
  useEffect(() => onLeave(() => { if (place.current?.contains(document.activeElement)) place.current.focus(); }), [onLeave]);
  return <div ref={place} tabIndex={-1} data-header-timer={timer ? '' : undefined} className="flex-none outline-none">{timer ? <RunningTimer key={timer.id} timer={timer} />
    : timer === null && <button type="button" data-record-icon="" aria-label="Record time" aria-busy={Boolean(starting)} onClick={start}><span>{starting ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : <Play aria-hidden="true" className="fill-current" />}</span></button>}</div>;
}

/** What it counts, how long already, and every way to end it. */
function RunningTimer({ timer }: { timer: Timer }) {
  const path = usePathname(), { busy, long, zone, stop, earlier, discard, choose } = useTiming(), start = partsIn(timer.startedAt, zone);
  return <section aria-label="Running timer" className="flex items-center gap-2 max-md:gap-1.5">
    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${long ? 'bg-[#d97706]' : 'bg-[#16a34a]'}`} />
    <Hint words={`${what(timer)}${timer.notes ? `: ${timer.notes}` : ''}`}><span className={`max-w-60 truncate max-md:hidden ${timer.projectId ? '' : 'text-muted-foreground'}`}>{what(timer)}</span></Hint>
    <span className={long ? 'text-[#996106] dark:text-[#e2ad60]' : undefined}><Clock since={timer.startedAt} />{long && <span className="sr-only"> Running for more than a day</span>}</span>
    <div className="flex items-center">
      <ProjectSheet timer={timer} />
      <Hint words="Stop timer"><Button type="button" variant="ghost" size="icon" className="size-8 text-foreground pointer-coarse:size-11 max-md:size-11" aria-label="Stop timer" aria-busy={busy} aria-disabled={busy} onClick={stop}>{busy ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : <Square aria-hidden="true" className="fill-current" />}</Button></Hint>
      <Menu trigger={<Button type="button" variant="ghost" size="icon" className="size-8 pointer-coarse:size-11 max-md:size-11" aria-label="More for this timer"><Ellipsis aria-hidden="true" /></Button>}>
        <DropdownMenu.Label className="max-w-72 px-2.5 pt-1.5 pb-2 text-sm [overflow-wrap:anywhere]"><span className="block font-medium">{timer.project ?? noProject}</span>{timer.task && <span className="block">{timer.task}</span>}{timer.notes && <span className="mt-1 line-clamp-6 text-muted-foreground">{timer.notes}</span>}<span className="mt-1 block text-xs text-muted-foreground">Running since {shortDay(start.date)}, {clockName(timer.startedAt, zone)}</span></DropdownMenu.Label>
        <DropdownMenu.Separator className="mx-1 mb-1.5 h-px bg-edge" />
        <DropdownMenuItem onSelect={choose}>Edit project and note</DropdownMenuItem>
        {path !== '/' && <DropdownMenuItem asChild><PageLink href="/">Open timesheet</PageLink></DropdownMenuItem>}
        <DropdownMenuItem onSelect={earlier}>I stopped earlier</DropdownMenuItem><DropdownMenuItem onSelect={discard}>Discard timer</DropdownMenuItem></Menu>
    </div>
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
