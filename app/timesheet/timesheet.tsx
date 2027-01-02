'use client';
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Clock, FolderPlus, LockKeyhole } from 'lucide-react';
import { PageHeading } from '@/components/house/app-shell';
import { PendingLabel, SlideMark } from '@/components/house/motion';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { Badge, Empty, Fold, Notice, TableFrame } from '@/components/ui/display';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { tabMark } from '@/components/ui/page-tabs';
import { RowMenu } from '@/components/ui/row-menu';
import { Counted } from '../frame/list';
import { LoadFailed, PageLoader, StaleNote } from '../frame/load-state';
import { PageLink } from '../frame/page-link';
import { say } from '../frame/toast';
import { useViewer } from '../frame/viewer';
import { useAddress, Window } from '../frame/window';
import { ApiError, errorMessage, sendJson } from '../lib/client-api';
import { changed, useData, warm } from '../lib/data';
import { addDays, dayName, formatHours, noProject, shortDay, weekdayShort, weekLabel } from '../lib/display';
import { isSupportedWeekDate, weekDates, weekStartForDate } from '../lib/timesheet-calendar';
import { workingTimezone } from '../lib/validation';
import { partsIn } from '../lib/zone';
import { AddProjectForm, ProjectsFirst, projectsFirstTitle } from '../week/add-project';
import { EntryForm } from '../week/entry-form';
import { WeekHistory } from '../week/history';
import { useProjects } from '../week/project-fields';
import { stateWords, weekUrl, type Entry, type Week } from '../week/week';
import { AddTime } from './add-time';
import type { Timer } from './timer';

type News = { id: string; kind: 'returned' | 'reopened' | 'approved'; weekStartDate: string; by: string | null; reason: string | null };
const seenKey = 'tempo.seen-approvals';
const seen = (): string[] => { try { return JSON.parse(localStorage.getItem(seenKey) ?? '[]'); } catch { return []; } };
/** Today on this person's clock. It moves on at midnight, also on a page that stays open. */
function useToday(zone: string) {
  const [today, setToday] = useState(() => partsIn(new Date(), zone).date);
  useEffect(() => { const look = () => setToday(partsIn(new Date(), zone).date); look(); const handle = setInterval(look, 30_000); return () => clearInterval(handle); }, [zone]);
  return today;
}

export function Timesheet() {
  const { member, company } = useViewer(), zone = workingTimezone(member.timezone, company.timezone), today = useToday(zone), address = useAddress('week');
  const thisWeek = weekStartForDate(today, company.weekStart), week = isSupportedWeekDate(address.value) ? weekStartForDate(address.value, company.weekStart) : thisWeek;
  const sheet = useData<Week>(weekUrl(week)), timer = useData<Timer | null>('/api/timer'), news = useData<News[]>('/api/timesheets/notices'), projects = useProjects();
  // Figures of another week never stand under this week's name.
  const data = sheet.data?.timesheet.weekStartDate === week ? sheet.data : undefined, state = data?.timesheet.state, lock = company.cutoffLockDate;
  const [only, setOnly] = useState<string | null>(null), [wanted, setWanted] = useState(''), [editing, setEditing] = useState<Entry | null>(null), [asked, setAsked] = useState<{ kind: 'delete'; entry: Entry } | { kind: 'withdraw' | 'empty' } | null>(null), [adding, setAdding] = useState<Entry | null>(null), [first, setFirst] = useState(false), [busy, setBusy] = useState(false);
  useEffect(() => { warm(weekUrl(addDays(week, -7))); }, [week]);

  const dates = weekDates(week), open = dates.filter((date) => date <= addDays(today, 1) && !(lock && date <= lock)), shown = only && dates.includes(only) ? only : null;
  const day = open.includes(wanted) ? wanted : shown ? open.includes(shown) ? shown : '' : open.includes(today) ? today : open.at(-1) ?? '';
  const days = dates.map((date) => ({ value: date, label: `${shortDay(date)}${lock && date <= lock ? ' (locked)' : ''}`, disabled: !open.includes(date) }));
  const fixed = state === 'submitted' || state === 'approved';
  const closed = state === 'submitted' ? 'This week is submitted. Take it back to change something.' : state === 'approved' ? 'This week is approved. Ask an admin to open it again if something has to change.' : open.length ? '' : lock && dates[6] <= lock ? 'All days of this week are locked.' : 'This week is still to come.';
  const total = (date: string) => data?.entries.reduce((sum, entry) => sum + (entry.workDate === date ? entry.seconds : 0), 0) ?? 0, loose = data?.entries.filter((entry) => !entry.projectId) ?? [], rows = data?.entries.filter((entry) => !shown || entry.workDate === shown) ?? [];
  const go = (next: string) => { address.set(next === thisWeek ? null : next); setOnly(null); setWanted(''); };
  const show = (date: string | null) => { setOnly(date); setWanted(date ?? ''); };

  async function run(action: () => Promise<string>) {
    if (busy) return;
    setBusy(true);
    try { const words = await action(); await changed(); say(words); }
    catch (failure) { if (failure instanceof ApiError && failure.status === 409) void changed(); say(errorMessage(failure, 'This did not work. Try again.'), { problem: true }); }
    finally { setBusy(false); }
  }
  const step = (action: 'submit' | 'resubmit' | 'withdraw', words: string) => run(async () => { await sendJson('/api/timesheets', 'POST', { action, weekStartDate: week, expectedVersion: data!.timesheet.version }); return words; });
  // From the window that asks for the missing projects. What goes wrong is said there.
  const submitNow = async () => { try { await sendJson('/api/timesheets', 'POST', { action: state === 'changes_requested' ? 'resubmit' : 'submit', weekStartDate: week, expectedVersion: data!.timesheet.version }); } finally { await changed(); } say('Your week is submitted'); };
  const submit = () => step(state === 'changes_requested' ? 'resubmit' : 'submit', 'Your week is submitted');
  const submitted = data?.history[0], heading = data && stateWords[data.timesheet.state];

  return <>
    <PageHeading title="Timesheet" status={heading && <Badge tone={heading[0]}>{heading[1]}</Badge>} description="Your time, day by day. Submit the week when it is complete.">
      {state === 'submitted' && <Button type="button" variant="secondary" aria-disabled={busy} onClick={() => setAsked({ kind: 'withdraw' })}>Take back</Button>}
      {!fixed && <Button type="button" variant="secondary" className="week-submit" disabled={!data} aria-disabled={busy || undefined} onClick={() => loose.length ? setFirst(true) : data?.entries.length ? void submit() : setAsked({ kind: 'empty' })}><PendingLabel busy={busy && !asked} label={state === 'changes_requested' ? 'Submit again' : 'Submit week'} pending="Submitting…" /></Button>}
    </PageHeading>
    <Messages news={news.data ?? []} week={week} go={go} />
    {state === 'changes_requested' && <Notice tone="warning" className="mb-4" role="status">{submitted?.actorName ?? 'Your reviewer'} sent this week back{data?.returnComment ? <>: “{data.returnComment}”</> : '.'} Change what is needed and submit it again.</Notice>}
    {projects.data && !projects.data.length ? <div data-panel="" className="mb-6"><Empty icon={FolderPlus} title={member.role === 'member' ? 'You are not on a project yet' : 'Start with your first project'} action={member.role !== 'member' && <Button asChild><PageLink href="/projects">Open Projects</PageLink></Button>}>{member.role === 'member' ? 'Ask your manager or an admin to add you to one. Until then you can record time, and add the project later.' : 'Add a project, put yourself and others on it, and come back here. Until then you can record time, and add the project later.'}</Empty></div>
      : <AddTime key={week} days={days} day={closed ? '' : day} setDay={setWanted} closed={closed} running={Boolean(timer.data)} />}

    <section aria-label={`Week of ${weekLabel(week)}`}>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="icon" aria-label="Previous week" onClick={() => go(addDays(week, -7))}><ChevronLeft aria-hidden="true" /></Button>
        <Button type="button" variant="secondary" size="icon" aria-label="Next week" onClick={() => go(addDays(week, 7))} disabled={week > thisWeek}><ChevronRight aria-hidden="true" /></Button>
        <h2 className="ms-1 text-base font-semibold">{weekLabel(week)}</h2>
        {week !== thisWeek && <Button type="button" variant="ghost" size="sm" onClick={() => go(thisWeek)}>This week</Button>}
        <p className="ms-auto text-muted-foreground tabular-nums">{data && <><strong className="font-semibold text-foreground">{formatHours(data.totals.totalSeconds)}</strong> · {formatHours(data.totals.billableSeconds)} billable</>}</p>
      </div>
      <div className="mb-4 overflow-x-auto [scrollbar-width:none]"><div role="group" aria-label="Show one day" data-slide-track="" className="relative grid min-w-[560px] max-md:min-w-[640px] grid-cols-8 rounded-lg bg-muted p-0.5">
        <SlideMark className={tabMark} />
        {[null, ...dates].map((date) => <button key={date ?? 'week'} type="button" aria-pressed={shown === date} aria-label={date ? `${shortDay(date)}, ${formatHours(total(date))}${lock && date <= lock ? ', locked' : ''}` : 'Whole week'} onClick={() => show(date)}
          className="relative grid min-h-12 cursor-pointer content-center gap-0.5 rounded-md px-1 text-center text-sm font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors hover:text-foreground aria-pressed:text-foreground">
          <span className="flex items-center justify-center gap-1">{date ? <>{weekdayShort(date)} {Number(date.slice(8))}{lock && date <= lock && <LockKeyhole aria-hidden="true" className="size-3" />}{date === today && <span title="Today" className="size-1.5 rounded-full bg-primary" />}</> : <><span className="min-[1101px]:hidden">Week</span><span className="max-[1101px]:hidden">Whole week</span></>}</span>
          <span className="text-xs font-normal tabular-nums">{!data ? '–' : date ? total(date) ? formatHours(total(date)) : '–' : formatHours(data.totals.totalSeconds)}</span></button>)}
      </div></div>
      {!data ? sheet.error && !sheet.stale ? <LoadFailed what="This week" error={sheet.error} retry={sheet.reload} /> : <PageLoader label="Loading this week" /> : <>
        <StaleNote error={sheet.error} retry={sheet.reload} />
        {lock && dates.some((date) => date <= lock) && <p className="mb-3 flex items-center gap-1.5 text-muted-foreground"><LockKeyhole aria-hidden="true" className="size-4" />Days up to {dayName(lock)} are locked. Ask an admin if something in them has to change.</p>}
        <TableFrame label="Time entries" after={!rows.length && <Empty icon={Clock} title={shown ? `No time on ${shortDay(shown)}` : 'No time in this week yet'}>{fixed ? 'Nothing was tracked.' : 'Add time above, or start the timer when you begin.'}</Empty>}>
          <thead><tr><th><Counted count={rows.length}>Project</Counted></th><th className="max-md:hidden">Notes</th>{!shown && <th className="max-sm:hidden">Day</th>}<th className="text-end">Time</th><th className="w-12"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{rows.map((entry) => { const locked = Boolean(lock && entry.workDate <= lock); return <tr key={entry.id}>
            <td><p className="font-medium [overflow-wrap:anywhere]">{entry.project ?? <span className="font-normal text-muted-foreground">{noProject}</span>}{!entry.projectId && !fixed && !locked && <button type="button" data-text-link="" className="relative ms-2 whitespace-nowrap before:absolute before:-inset-x-2 before:-inset-y-3" aria-label={`Add project to ${formatHours(entry.seconds)} on ${shortDay(entry.workDate)}`} onClick={() => setAdding(entry)}>Add project</button>}{entry.projectArchivedAt && <span className="font-normal text-muted-foreground"> (archived)</span>}</p>
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{[entry.client, entry.task && `${entry.task}${entry.taskArchivedAt ? ' (archived)' : ''}`, !entry.billable && entry.projectId && 'Not billable'].filter(Boolean).join(' · ')}</p>
              {!shown && <p className="text-xs text-muted-foreground sm:hidden">{shortDay(entry.workDate)}</p>}{entry.notes && <p className="mt-1 text-xs [overflow-wrap:anywhere] md:hidden">{entry.notes}</p>}</td>
            <td className="[overflow-wrap:anywhere] max-md:hidden">{entry.notes || <span className="text-muted-foreground">–</span>}</td>{!shown && <td className="whitespace-nowrap max-sm:hidden">{shortDay(entry.workDate)}</td>}
            <td className="text-end whitespace-nowrap tabular-nums">{formatHours(entry.seconds)}</td>
            <td>{locked ? <span title="This day is locked" className="grid size-9 place-items-center text-muted-foreground"><LockKeyhole aria-label="Locked" className="size-4" /></span> : !fixed && <RowMenu label={`Actions for ${entry.project ?? noProject}, ${shortDay(entry.workDate)}, ${formatHours(entry.seconds)}`}><DropdownMenuItem onSelect={() => setEditing(entry)}>Edit</DropdownMenuItem><DropdownMenuItem onSelect={() => setAsked({ kind: 'delete', entry })}>Delete</DropdownMenuItem></RowMenu>}</td></tr>; })}</tbody>
        </TableFrame>
        {data.history.length > 0 && <div data-panel="" className="mt-4"><Fold title="History of this week"><WeekHistory steps={data.history} zone={zone} /></Fold></div>}</>}
    </section>
    <Window open={Boolean(editing)} onClose={() => setEditing(null)} title="Edit time">{editing && <EntryForm entry={editing} days={days} done={() => setEditing(null)} />}</Window>
    <Window open={Boolean(adding)} onClose={() => setAdding(null)} title="Add project" description={adding && `${formatHours(adding.seconds)} on ${shortDay(adding.workDate)}`}>{adding && <AddProjectForm entry={adding} done={() => setAdding(null)} />}</Window>
    <Window open={first} onClose={() => setFirst(false)} title={projectsFirstTitle(loose.length)} description="Every entry needs a project before the week can be submitted."><ProjectsFirst entries={loose} again={state === 'changes_requested'} submit={submitNow} done={() => setFirst(false)} /></Window>
    <Confirm open={asked?.kind === 'delete'} onOpenChange={(next) => { if (!next) setAsked(null); }} title="Delete this time?" action="Delete" onConfirm={() => { const entry = asked?.kind === 'delete' ? asked.entry : null; setAsked(null); if (entry) void run(async () => { await sendJson('/api/time-entries', 'PATCH', { id: entry.id, deleted: true, expectedVersion: entry.version }); return `${formatHours(entry.seconds)}${entry.project ? ` on ${entry.project}` : ''} is deleted`; }); }}>
      {asked?.kind === 'delete' && `${formatHours(asked.entry.seconds)}${asked.entry.project ? ` on ${asked.entry.project}` : ''}, ${shortDay(asked.entry.workDate)}. This cannot be undone.`}</Confirm>
    <Confirm open={asked?.kind === 'withdraw'} onOpenChange={(next) => { if (!next) setAsked(null); }} title="Take this week back?" cancel="Leave it submitted" action="Take back" onConfirm={() => { setAsked(null); void step('withdraw', 'Your week is open again'); }}>You can change it again. When you are done, you have to submit it once more.</Confirm>
    <Confirm open={asked?.kind === 'empty'} onOpenChange={(next) => { if (!next) setAsked(null); }} title="Submit a week without any time?" action="Submit empty week" onConfirm={() => { setAsked(null); void submit(); }}>There is no time in the week of {weekLabel(week)}. Submit it if you did not work.</Confirm>
  </>;
}

/** What happened to other weeks since: sent back, opened again, approved. */
function Messages({ news, week, go }: { news: News[]; week: string; go: (week: string) => void }) {
  const [gone, setGone] = useState<string[] | null>(null);
  useEffect(() => { const handle = setTimeout(() => setGone(seen()), 0); return () => clearTimeout(handle); }, []);
  if (!gone) return null;
  const items = news.filter((item) => item.kind === 'approved' ? !gone.includes(item.id) : item.weekStartDate !== week || item.kind === 'reopened').slice(0, 3);
  return items.map((item) => <div key={item.id} role="status" data-panel="" className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-3 max-sm:px-4"><p className="min-w-0 flex-1 basis-64">{item.kind === 'returned' ? `${item.by ?? 'Your reviewer'} sent back your week of ${weekLabel(item.weekStartDate)}` : item.kind === 'reopened' ? `${item.by ?? 'An admin'} opened your approved week of ${weekLabel(item.weekStartDate)} again` : `Your week of ${weekLabel(item.weekStartDate)} is approved`}{item.reason ? `: “${item.reason}”` : '.'}</p>
    {item.kind === 'approved' ? <Button type="button" variant="ghost" size="sm" onClick={() => { const next = [...gone, item.id].slice(-100); setGone(next); try { localStorage.setItem(seenKey, JSON.stringify(next)); } catch { /* It only comes back after a reload. */ } }}>Got it</Button>
      : item.weekStartDate !== week && <Button type="button" variant="secondary" size="sm" onClick={() => go(item.weekStartDate)}>Open this week</Button>}</div>);
}
