'use client';

import Link from 'next/link';
import { CalendarDays, Clock3, ClipboardCheck, ChevronLeft, ChevronRight, Pencil, X } from 'lucide-react';
import { Input } from '../../components/ui/input';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppShell, ErrorNote, Viewer, addDays, dayLabel, formatHours, localDate } from './app-shell';
import { ApiError, apiRequest, errorMessage, sendJson } from '../lib/client-api';
import { elapsedClock, pluralCount, weekLabel } from '../lib/display';
import { workingTimezone } from '../lib/validation';
import { StopTimer } from './stop-timer';

type Project = { id: string; name: string; code: string; clientId: string; billableDefault: boolean };
type Task = { id: string; projectId: string; name: string; archivedAt: string | null };
type Entry = { id: string; projectId: string; taskId: string | null; workDate: string; seconds: number; notes: string; billable: boolean; version: number; source: string; startedAt: string | null; endedAt: string | null };
// A cleared task ('') needs a choice. Null is an explicit "No task".
type EntryEdit = { id: string; version: number; projectId: string; taskId: string | null; workDate: string; duration: string; notes: string };
type Timer = { id: string; projectId: string; taskId: string | null; startedAt: string; notes: string } | null;
type TimerConfirmation = { action: 'start'; timerId: null } | { action: 'stop'; timerId: string };
type Timesheet = { id: string | null; weekStartDate: string; state: 'draft' | 'submitted' | 'changes_requested' | 'approved'; revision: number; version: number };

const stateLabel: Record<Timesheet['state'], string> = { draft: 'Draft', submitted: 'Submitted', changes_requested: 'Returned for changes', approved: 'Approved' };
const feedback = {
  add: { pending: 'Adding entry…', done: 'Entry added.' },
  save: { pending: 'Saving changes…', done: 'Changes saved.' },
  submit: { pending: 'Submitting week…', done: 'Week submitted.' },
  resubmit: { pending: 'Resubmitting week…', done: 'Week resubmitted.' },
};
type Notice = { id: string; kind: 'returned' | 'reopened' | 'approved'; weekStartDate: string; by: string | null; reason: string | null };
type WeekAction = keyof typeof feedback;
type Pending = WeekAction | 'refresh' | 'timer' | 'other';

function editDuration(seconds: number) {
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
  const remainder = seconds % 60;
  const clock = `${Math.floor(seconds / 3600)}:${minutes}`;
  return remainder ? `${clock}:${String(remainder).padStart(2, '0')}` : clock;
}

export default function TimesheetView() {
  return <AppShell page="timesheet" title="Weekly timesheet">{(viewer) => <Week viewer={viewer} />}</AppShell>;
}

// Emails and messages lead straight to one week.
function weekInAddress() {
  const week = new URLSearchParams(window.location.search).get('week');
  return week && /^\d{4}-\d{2}-\d{2}$/.test(week) && Number.isFinite(Date.parse(week)) ? week : null;
}
const seenKey = 'tempo.seen-approvals';
function seen(): string[] { try { return JSON.parse(localStorage.getItem(seenKey) ?? '[]'); } catch { return []; } }

function Week({ viewer }: { viewer: Viewer }) {
  const zone = workingTimezone(viewer.member.timezone, viewer.company.timezone);
  const [anchor, setAnchor] = useState(() => weekInAddress() ?? localDate());
  const [notices, setNotices] = useState<Notice[]>([]);
  const [correcting, setCorrecting] = useState(false);
  const [timesheet, setTimesheet] = useState<Timesheet | null>(null);
  const [returnComment, setReturnComment] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [entries, setEntries] = useState<Entry[]>([]);
  const [timer, setTimer] = useState<Timer>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [success, setSuccess] = useState('');
  const [refreshNeeded, setRefreshNeeded] = useState<WeekAction | null>(null);
  const busy = pending !== null || refreshNeeded !== null;
  const busyRef = useRef(false);
  const [overdue, setOverdueTimer] = useState<{ id: string; startedAt: string } | null>(null);
  const overdueTimer = overdue?.id === timer?.id ? overdue : null;
  const [pendingConfirmation, setTimerConfirmation] = useState<TimerConfirmation | null>(null);
  const timerConfirmation = pendingConfirmation?.timerId === (timer?.id ?? null) ? pendingConfirmation : null;
  const confirmationRef = useRef<HTMLDivElement>(null);
  // Form values stay in state until a save succeeds, so a refused save never loses what was typed.
  const [timerProject, setTimerProject] = useState('');
  const [form, setForm] = useState({ projectId: '', taskId: '', workDate: localDate(), duration: '', notes: '' });
  const [editing, setEditing] = useState<EntryEdit | null>(null);
  // A retried stop reuses its request id so the server returns the original result instead of stopping twice.
  const stopRequest = useRef<{ timerId: string; requestId: string } | null>(null);

  function stopRequestId(timerId: string) {
    if (stopRequest.current?.timerId !== timerId) stopRequest.current = { timerId, requestId: crypto.randomUUID() };
    return stopRequest.current.requestId;
  }

  const load = useCallback(async (date: string) => {
    try {
      const sheet = await apiRequest<{ timesheet: Timesheet; returnComment?: string | null }>(`/api/timesheets?workDate=${date}`);
      const start = sheet.timesheet.weekStartDate;
      const [projectRows, entryRows, running] = await Promise.all([
        apiRequest<Project[]>('/api/projects'),
        apiRequest<Entry[]>(`/api/time-entries?from=${start}&to=${addDays(start, 6)}`),
        apiRequest<Timer>('/api/timer'),
      ]);
      apiRequest<Notice[]>('/api/timesheets/notices').then((rows) => setNotices(rows.filter((row) => row.kind !== 'approved' || !seen().includes(row.id))), () => undefined);
      const taskRows = await Promise.all(projectRows.map((project) => apiRequest<Task[]>(`/api/tasks?projectId=${project.id}`)));
      setTimesheet(sheet.timesheet); setReturnComment(sheet.returnComment ?? null);
      setProjects(projectRows); setTasks(taskRows.flat().filter((task) => !task.archivedAt));
      setEntries([...entryRows].sort((a, b) => a.workDate.localeCompare(b.workDate))); setTimer(running);
      setEditing((current) => current && (sheet.timesheet.state === 'draft' || sheet.timesheet.state === 'changes_requested') && entryRows.some((entry) => entry.id === current.id) ? current : null);
      setTimerProject((current) => current || projectRows[0]?.id || '');
      setForm((current) => ({ ...current, projectId: current.projectId || projectRows[0]?.id || '', workDate: current.workDate >= start && current.workDate <= addDays(start, 6) ? current.workDate : (localDate() >= start && localDate() <= addDays(start, 6) ? localDate() : start) }));
      return true;
    } catch (caught) {
      setError(errorMessage(caught, 'Unable to load this week.'));
      return false;
    }
  }, []);

  useEffect(() => { const handle = window.setTimeout(() => { void load(anchor); }, 0); return () => window.clearTimeout(handle); }, [anchor, load]);
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(id); }, []);
  useEffect(() => { if (!timerConfirmation) return; confirmationRef.current?.focus(); const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setTimerConfirmation(null); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [timerConfirmation]);

  const weekStart = timesheet?.weekStartDate ?? anchor;
  const today = localDate();
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)), [weekStart]);
  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const totalSeconds = entries.reduce((sum, entry) => sum + entry.seconds, 0);
  const daySeconds = (date: string) => entries.filter((entry) => entry.workDate === date).reduce((sum, entry) => sum + entry.seconds, 0);
  const canSubmit = timesheet?.state === 'draft' || timesheet?.state === 'changes_requested';
  const weekLocked = timesheet?.state === 'submitted' || timesheet?.state === 'approved';
  const editOpen = Boolean(canSubmit && editing);
  const editTasks = tasks.filter((task) => task.projectId === editing?.projectId);

  async function run(action: () => Promise<unknown>, fallback: string, kind: Pending = 'other') {
    if (busyRef.current || (refreshNeeded && kind !== 'refresh')) return false;
    busyRef.current = true; setPending(kind); setSuccess(''); setError('');
    try { await action(); return true; }
    catch (caught) {
      if (caught instanceof ApiError && caught.status === 409 && (caught.body as { code?: string } | undefined)?.code === 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED') {
        setTimerConfirmation(timer ? { action: 'stop', timerId: timer.id } : { action: 'start', timerId: null });
        return false;
      }
      setError(errorMessage(caught, fallback));
      // Refresh the current week after a conflict and discard any confirmation tied to stale data.
      if (caught instanceof ApiError && caught.status === 409) {
        setTimerConfirmation(null);
        await load(anchor);
      }
      return false;
    }
    finally { busyRef.current = false; setPending(null); }
  }

  // The write has already succeeded. A failed read must never offer to repeat the write.
  async function refreshAfterWrite(kind: WeekAction) {
    if (!await load(anchor)) {
      setRefreshNeeded(kind);
      setError(`${feedback[kind].done} The week could not be refreshed. Refresh to see the latest totals and status.`);
      return;
    }
    setRefreshNeeded(null);
    if (kind === 'add') setForm((current) => ({ ...current, duration: '', notes: '' }));
    if (kind === 'save') setEditing(null);
    setSuccess(feedback[kind].done);
  }

  const [selectedTimerTask, setSelectedTimerTask] = useState('');
  const timerTasks = tasks.filter((task) => task.projectId === timerProject);
  const timerTaskId = timerTasks.some((task) => task.id === selectedTimerTask) ? selectedTimerTask : '';
  const formTasks = tasks.filter((task) => task.projectId === form.projectId);

  async function toggleTimer(confirmWithdrawSubmitted = false) {
    const saved = await run(async () => {
      if (timer) {
        try { await sendJson('/api/timer', 'POST', { action: 'stop', timerId: timer.id, stopRequestId: stopRequestId(timer.id), ...(confirmWithdrawSubmitted ? { confirmWithdrawSubmitted: true } : {}) }); }
        catch (caught) {
          const body = caught instanceof ApiError ? caught.body as { startedAt?: string } | undefined : undefined;
          if (caught instanceof ApiError && caught.status === 409 && body?.startedAt) { setOverdueTimer({ id: timer.id, startedAt: body.startedAt }); return; }
          throw caught;
        }
        stopRequest.current = null;
      } else {
        if (!timerProject) throw new Error('Choose a project before starting the timer.');
        await sendJson('/api/timer', 'POST', { projectId: timerProject, taskId: timerTaskId || null, clientRequestId: crypto.randomUUID(), ...(confirmWithdrawSubmitted ? { confirmWithdrawSubmitted: true } : {}) });
      }
      await load(anchor);
    }, 'The timer request failed.', 'timer');
    if (saved && confirmWithdrawSubmitted) setTimerConfirmation(null);
  }

  // The person says when they really stopped. The app never fills in an end by itself.
  const chosenEnd = useRef<Date | null>(null);
  const forgotten = timer && now - new Date(timer.startedAt).getTime() > 86_400_000 ? { id: timer.id, startedAt: timer.startedAt } : overdueTimer;
  const asked = forgotten ?? (correcting && timer ? { id: timer.id, startedAt: timer.startedAt } : null);
  async function resolveOverdueTimer(choice: 'stop' | 'discard', confirmWithdrawSubmitted = false) {
    if (!asked || (choice === 'stop' && !chosenEnd.current)) return;
    await run(async () => {
      const timerId = asked.id;
      const request = { timerId, stopRequestId: stopRequestId(timerId) };
      const endedAt = chosenEnd.current?.toISOString();
      await sendJson('/api/timer', 'POST', choice === 'stop' ? {
        ...request, action: 'stop', endedAt, ...(confirmWithdrawSubmitted ? { confirmWithdrawSubmitted: true } : {}),
      } : { ...request, action: 'discard' });
      stopRequest.current = null; setOverdueTimer(null); setCorrecting(false); chosenEnd.current = null; setTimerConfirmation(null); await load(anchor);
    }, 'The timer request failed.');
  }

  async function discardRunningTimer(timerId: string) {
    await run(async () => {
      await sendJson('/api/timer', 'POST', { action: 'discard', timerId, stopRequestId: stopRequestId(timerId) });
      stopRequest.current = null; setTimerConfirmation(null); await load(anchor);
    }, 'The timer request failed.');
  }

  async function addEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    await run(async () => {
      if (!form.projectId) throw new Error('Choose a project for this entry.');
      if (!form.duration.trim()) throw new Error('Enter a duration, for example 1:30 or 1.5h.');
      await sendJson('/api/time-entries', 'POST', { projectId: form.projectId, workDate: form.workDate, duration: form.duration.trim(), taskId: form.taskId || null, notes: form.notes });
      await refreshAfterWrite('add');
    }, 'Could not save the time entry.', 'add');
  }

  function openEntry(entry: Entry) {
    setSuccess('');
    setError('');
    setEditing({ id: entry.id, version: entry.version, projectId: entry.projectId, taskId: entry.taskId, workDate: entry.workDate, duration: editDuration(entry.seconds), notes: entry.notes });
  }

  function goToWeek(date: string) {
    setSuccess('');
    setError('');
    setEditing(null);
    window.history.replaceState(null, '', date === localDate() ? '/' : `/?week=${date}`);
    setAnchor(date);
  }

  async function saveEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !canSubmit || editing.taskId === '') return;
    const { id, version, projectId, taskId, workDate, duration, notes } = editing;
    await run(async () => {
      await sendJson('/api/time-entries', 'PATCH', { id, expectedVersion: version, projectId, taskId, workDate, duration, notes });
      await refreshAfterWrite('save');
    }, 'Could not save the correction.', 'save');
  }

  async function deleteEntry(entry: Entry) {
    if (!window.confirm(`Delete ${formatHours(entry.seconds)} on ${dayLabel(entry.workDate)}?`)) return;
    if (await run(() => sendJson('/api/time-entries', 'PATCH', { id: entry.id, deleted: true, expectedVersion: entry.version }), 'Could not delete the time entry.')) await load(anchor);
  }

  async function withdrawWeek() {
    if (!timesheet || timesheet.state !== 'submitted' || !window.confirm('This withdraws your submission; you will need to submit again')) return;
    if (await run(() => sendJson('/api/timesheets', 'POST', { action: 'withdraw', weekStartDate: timesheet.weekStartDate, expectedVersion: timesheet.version }), 'Could not withdraw the timesheet.')) await load(anchor);
  }

  async function submitWeek() {
    if (!timesheet || !canSubmit) return;
    const action = timesheet.state === 'changes_requested' ? 'resubmit' : 'submit';
    await run(async () => {
      await sendJson('/api/timesheets', 'POST', { action, weekStartDate: timesheet.weekStartDate, expectedVersion: timesheet.version });
      await refreshAfterWrite(action);
    }, 'Could not submit the timesheet.', action);
  }

  const status = pending === 'refresh' ? 'Refreshing week…'
    : pending && pending !== 'timer' && pending !== 'other' ? feedback[pending].pending : success;
  const submitLabel = pending === 'submit' || pending === 'resubmit'
    ? feedback[pending].pending
    : timesheet?.state === 'changes_requested' ? 'Resubmit week' : 'Submit week';
  const projectOptions = projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>);
  return <>
    {timesheet && !projects.length && viewer.member.role === 'admin' && <section className="panel setup-next">
      <h2>Set up your first project</h2>
      <p>Add a client and project in Settings. Then invite teammates and assign them to the project so they can track time.</p>
      <div className="button-row">
        <Link className="start-button" href="/settings#clients-projects">Add a client and project</Link>
        <Link className="outline-button" href="/invitations">Invite teammates</Link>
      </div>
    </section>}
    <ErrorNote message={asked ? '' : error} />
    {refreshNeeded && <button className="outline-button" disabled={pending !== null}
      onClick={() => void run(() => refreshAfterWrite(refreshNeeded), 'Unable to refresh this week.', 'refresh')}>
      {pending === 'refresh' ? 'Refreshing week…' : 'Refresh week'}
    </button>}
    {timerConfirmation && <div className="timer-confirmation" role="alertdialog" aria-modal="true" aria-labelledby="timer-confirm-title" aria-describedby="timer-confirm-copy" tabIndex={-1} ref={confirmationRef}><h2 id="timer-confirm-title">Keep this week submitted?</h2><p id="timer-confirm-copy">This week is submitted for approval. {timerConfirmation.action === 'stop' ? 'Saving this timer will withdraw it to Draft and you will need to submit it again.' : 'Starting a timer will not change it yet, but saving the timer will withdraw it to Draft.'}</p><div className="button-row">{timerConfirmation.action === 'stop' ? <><button className="stop-button" disabled={busy} onClick={() => asked ? void resolveOverdueTimer('stop', true) : void toggleTimer(true)}>Withdraw to Draft and save</button><button className="quiet-button" disabled={busy} onClick={() => setTimerConfirmation(null)}>Keep submitted</button><button className="quiet-button" disabled={busy} onClick={() => void (asked ? resolveOverdueTimer('discard') : discardRunningTimer(timerConfirmation.timerId))}>Discard timer</button></> : <><button className="start-button" disabled={busy} onClick={() => void toggleTimer(true)}>Start anyway</button><button className="quiet-button" disabled={busy} onClick={() => setTimerConfirmation(null)}>Keep submitted</button></>}</div></div>}
    {asked && <section className="panel" aria-label="End time of the timer"><h2>{forgotten ? 'Your timer has been running for more than a day' : 'When did you stop?'}</h2><StopTimer key={asked.id} startedAt={asked.startedAt} zone={zone} busy={busy} refused={error} onSave={(end) => { chosenEnd.current = end; void resolveOverdueTimer('stop'); }} onDiscard={() => { if (window.confirm('Discard this timer? Its time is not saved.')) void resolveOverdueTimer('discard'); }} onCancel={forgotten ? undefined : () => setCorrecting(false)} /></section>}
    {notices.filter((item) => item.weekStartDate !== weekStart || item.kind === 'reopened').map((item) => <div key={item.id} className={item.kind === 'approved' ? 'auth-message week-notice' : 'error-message week-notice'} role="status">
      <p>{item.kind === 'returned' ? `${item.by ?? 'Your reviewer'} sent back your week of ${weekLabel(item.weekStartDate)}` : item.kind === 'reopened' ? `${item.by ?? 'An admin'} opened your approved week of ${weekLabel(item.weekStartDate)} again` : `Your week of ${weekLabel(item.weekStartDate)} is approved`}{item.reason ? `: “${item.reason}”` : '.'}</p>
      <div className="button-row">{item.weekStartDate !== weekStart && item.kind !== 'approved' && <button className="outline-button" disabled={busy} onClick={() => goToWeek(item.weekStartDate)}>Open this week</button>}
        {item.kind === 'approved' && <button className="quiet-button" onClick={() => { localStorage.setItem(seenKey, JSON.stringify([...seen(), item.id].slice(-100))); setNotices((current) => current.filter((row) => row.id !== item.id)); }}>Got it</button>}</div>
    </div>)}
    <section className="content-grid">
      <article className="hero-card"><div><p className="eyebrow">Timer</p><h2>{timer ? 'Timer is running' : 'Ready when you are'}</h2><p className="muted">{timer ? `${projectById.get(timer.projectId)?.name ?? 'Project'} · since ${new Date(timer.startedAt).toLocaleTimeString()} · ${elapsedClock(timer.startedAt, now)}` : 'Choose a project and start tracking'}</p></div><div className="timer-controls"><select aria-label="Timer project" value={timerProject} onChange={(event) => setTimerProject(event.target.value)} disabled={!projects.length || Boolean(timer)}><option value="">{projects.length ? 'Select a project' : 'No projects available'}</option>{projectOptions}</select><select aria-label="Timer task" value={timerTaskId} onChange={(event) => setSelectedTimerTask(event.target.value)} disabled={Boolean(timer)}><option value="">No task</option>{timerTasks.map((task) => <option key={task.id} value={task.id}>{task.name}</option>)}</select><button className={timer ? 'stop-button' : 'start-button'} onClick={() => void toggleTimer()} disabled={busy || Boolean(asked) || (!timer && !timerProject)}>{pending === 'timer' ? 'Saving…' : timer ? 'Stop timer' : 'Start timer'}</button>
      {timer && !asked && !timerConfirmation && <button className="quiet-button" disabled={busy} onClick={() => setCorrecting(true)}>I stopped earlier</button>}
      {timer && !asked && !timerConfirmation && <button className="quiet-button" disabled={busy} onClick={() => void discardRunningTimer(timer.id)}>Discard timer</button>}
      </div></article>
      <div className="metric-row"><div><span className="metric-label"><CalendarDays size={16} aria-hidden="true" />This week</span><strong>{formatHours(totalSeconds)}</strong><small>{pluralCount(entries.length, 'entry', 'entries')}</small></div><div><span className="metric-label"><Clock3 size={16} aria-hidden="true" />Today</span><strong>{formatHours(daySeconds(today))}</strong><small title={viewer.member.timezone ?? viewer.company.timezone}>{(viewer.member.timezone ?? viewer.company.timezone).split('/').at(-1)?.replaceAll('_', ' ')} time</small></div><div><span className="metric-label"><ClipboardCheck size={16} aria-hidden="true" />Status</span><strong className="state-text">{timesheet ? stateLabel[timesheet.state] : '…'}</strong><small>Revision {timesheet?.revision ?? 1}</small></div></div>
      <section className="panel week-panel" id="entries">
        <div className="panel-heading wrap"><div><p className="eyebrow">Week of {dayLabel(weekStart)}</p><h2>Time entries</h2></div><div className="button-row"><button className="quiet-button" aria-label="Previous week" disabled={busy} onClick={() => goToWeek(addDays(weekStart, -7))}><ChevronLeft aria-hidden="true" /></button><button className="quiet-button" disabled={busy} onClick={() => goToWeek(localDate())}>This week</button><button className="quiet-button" aria-label="Next week" disabled={busy} onClick={() => goToWeek(addDays(weekStart, 7))}><ChevronRight aria-hidden="true" /></button>{timesheet?.state === 'submitted' && <button className="outline-button" onClick={() => void withdrawWeek()} disabled={busy}>Withdraw to edit</button>}<button className="outline-button" onClick={() => void submitWeek()} disabled={busy || !canSubmit || editOpen}>{submitLabel}</button></div></div>
        <div role="status" aria-atomic="true" className={status ? 'auth-message' : undefined}>{status}</div>
        {timesheet?.state === 'changes_requested' && <p className="error-message" role="status">Your reviewer returned this week{returnComment ? `: “${returnComment}”` : '.'} Make the changes, then resubmit.</p>}
        {timesheet?.state === 'approved' && <p className="auth-message">This week is approved. Ask an admin to reopen it if something needs to change.</p>}
        <div className="week-summary">
          <h3 id="daily-totals">Daily totals</h3>
          <span id="week-scope">The list below shows the full week.</span>
        </div>
        <div className="scroll-x" role="region" aria-labelledby="daily-totals" aria-describedby="week-scope" tabIndex={0}>
          <div className="week-grid">
            {days.map((date) => (
              <div key={date} className={`day-column${date === today ? ' today' : ''}`}>
                <time className="day-label" dateTime={date} aria-current={date === today ? 'date' : undefined}>
                  {date === today && 'Today · '}{dayLabel(date)}
                </time>
                <strong>{formatHours(daySeconds(date))}</strong>
              </div>
            ))}
          </div>
        </div>
        {entries.length ? <div className="entry-list">{entries.map((entry) => {
          const projectName = projectById.get(entry.projectId)?.name ?? 'Project';
          const taskName = tasks.find((task) => task.id === entry.taskId)?.name;
          const canEdit = entry.source === 'manual' && !entry.startedAt && !entry.endedAt;
          const edit = canSubmit && editing?.id === entry.id ? editing : null;
          return <div key={entry.id}>
            <div className="entry-row">
              <i className="project-dot" style={{ background: entry.billable ? 'var(--green)' : 'transparent' }} />
              <div className="entry-main">
                <strong>{projectName}</strong>
                <small>{dayLabel(entry.workDate)}{taskName ? ` · ${taskName}` : ''}{entry.notes ? ` · ${entry.notes}` : ''}{entry.billable ? '' : ' · non-billable'}</small>
              </div>
              <span className="entry-time">{formatHours(entry.seconds)}</span>
              <div className="button-row">
                {canEdit && <button className="icon-button" aria-label={`Edit entry for ${projectName} on ${entry.workDate}`} aria-expanded={Boolean(edit)} title="Edit entry" disabled={busy || !canSubmit || editOpen} onClick={() => openEntry(entry)}><Pencil aria-hidden="true" /></button>}
                <button className="icon-button" aria-label={`Delete entry on ${entry.workDate}`} title="Delete entry" disabled={busy || weekLocked || editOpen} onClick={() => void deleteEntry(entry)}><X aria-hidden="true" /></button>
              </div>
            </div>
            {edit && <form className="manual-entry" onSubmit={saveEntry} aria-label="Edit time entry">
              {edit.taskId === '' && <p className="task-reset" id="task-reset" role="status">
                Changing projects cleared the previous task. Choose a task for this project or select No task.
              </p>}
              <select aria-label="Edit project" value={edit.projectId} onChange={(event) => setEditing({
                ...edit, projectId: event.target.value, taskId: edit.taskId === null ? null : '',
              })} disabled={busy} required>
                {!projectById.has(edit.projectId) && <option value={edit.projectId}>Current project</option>}
                {projectOptions}
              </select>
              <select aria-label="Edit task" value={edit.taskId ?? 'none'} disabled={busy} required
                aria-describedby={edit.taskId === '' ? 'task-reset' : undefined}
                onChange={(event) => setEditing({ ...edit, taskId: event.target.value === 'none' ? null : event.target.value })}>
                {edit.taskId === '' && <option value="" disabled>Choose a task</option>}
                <option value="none">No task</option>
                {edit.taskId && !editTasks.some((task) => task.id === edit.taskId) && <option value={edit.taskId}>Current task</option>}
                {editTasks.map((task) => <option key={task.id} value={task.id}>{task.name}</option>)}
              </select>
              <Input className="w-auto" aria-label="Edit work date" type="date" value={edit.workDate} onChange={(event) => setEditing({ ...edit, workDate: event.target.value })} disabled={busy} required />
              <input aria-label="Edit duration" value={edit.duration} onChange={(event) => setEditing({ ...edit, duration: event.target.value })} placeholder="Duration, e.g. 1:30" disabled={busy} required />
              <input aria-label="Edit notes" value={edit.notes} onChange={(event) => setEditing({ ...edit, notes: event.target.value })} placeholder="Correction notes (optional)" disabled={busy} />
              {edit.version !== entry.version && <span role="status">This entry changed. Cancel and reopen it to edit the latest version.</span>}
              <button className="outline-button" disabled={busy || edit.taskId === '' || edit.version !== entry.version}>{pending === 'save' ? feedback.save.pending : 'Save changes'}</button>
              <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
            </form>}
          </div>;
        })}</div> : <p className="muted">No time entries for this week yet.</p>}
        <form className="manual-entry" onSubmit={addEntry} onChange={() => setSuccess('')} aria-label="Add time entry">
          <select aria-label="Entry project" value={form.projectId} onChange={(event) => setForm({ ...form, projectId: event.target.value, taskId: '' })} disabled={!projects.length || busy || !canSubmit}><option value="">Select a project</option>{projectOptions}</select>
          <select aria-label="Entry task" value={form.taskId} onChange={(event) => setForm({ ...form, taskId: event.target.value })} disabled={!form.projectId || busy || !canSubmit}><option value="">No task</option>{formTasks.map((task) => <option key={task.id} value={task.id}>{task.name}</option>)}</select>
          <Input className="w-auto" aria-label="Work date" disabled={busy || !canSubmit} type="date" value={form.workDate} min={days[0]} max={days[6]} onChange={(event) => setForm({ ...form, workDate: event.target.value })} />
          <input aria-label="Duration" disabled={busy || !canSubmit} value={form.duration} onChange={(event) => setForm({ ...form, duration: event.target.value })} placeholder="Duration, e.g. 1:30" />
          <input aria-label="Notes" disabled={busy || !canSubmit} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Notes (optional)" />
          <button className="outline-button" disabled={busy || !projects.length || !canSubmit}>{pending === 'add' ? feedback.add.pending : 'Add entry'}</button>
        </form>
      </section>
    </section>
  </>;
}
