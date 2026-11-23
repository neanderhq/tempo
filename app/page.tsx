'use client';

import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';

type Project = { id: string; name: string; code: string; clientId: string; billableDefault: boolean };
type Entry = { id: string; projectId: string; workDate: string; seconds: number; notes: string; billable: boolean };
type Timer = { id: string; projectId: string; startedAt: string; notes: string } | null;
type Viewer = { session: { user: { name: string; email: string } }; member: { role: string; timezone: string | null }; company: { name: string } };
type Timesheet = { state: 'draft' | 'submitted' | 'changes_requested' | 'approved'; revision: number; version: number };

function formatHours(seconds: number) {
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60).toString().padStart(2, '0')}m`;
}

function startOfWeek(date = new Date()) {
  const result = new Date(date);
  const day = result.getDay();
  result.setDate(result.getDate() - (day === 0 ? 6 : day - 1));
  return result;
}

function dateValue(date: Date) {
  return date.toISOString().slice(0, 10);
}

export default function Home() {
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [timer, setTimer] = useState<Timer>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'login' | 'setup' | 'error'>('loading');
  const [error, setError] = useState('');
  const [duration, setDuration] = useState('');
  const [selectedProject, setSelectedProject] = useState('');
  const [busy, setBusy] = useState(false);
  const [timesheet, setTimesheet] = useState<Timesheet | null>(null);
  const [overdueTimer, setOverdueTimer] = useState<{ startedAt: string } | null>(null);
  // A retried stop reuses its request id so the server returns the original result instead of stopping twice.
  const stopRequestId = useRef<string | null>(null);

  async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
    if (!response.ok) {
      const text = await response.text();
      let body: { error?: string; startedAt?: string } | undefined;
      try { body = JSON.parse(text); } catch { body = undefined; }
      throw Object.assign(new Error(body?.error ?? text), { status: response.status, body });
    }
    return response.json() as Promise<T>;
  }

  async function load() {
    setStatus('loading');
    setError('');
    try {
      const me = await request<Viewer>('/api/me');
      const calendarWeek = startOfWeek();
      const from = dateValue(calendarWeek);
      const to = dateValue(new Date(calendarWeek.getTime() + 6 * 86_400_000));
      const [projectRows, entryRows, running, timesheetResult] = await Promise.all([
        request<Project[]>('/api/projects'),
        request<Entry[]>(`/api/time-entries?from=${from}&to=${to}`),
        request<Timer>('/api/timer'),
        request<{ timesheet: Timesheet }>('/api/timesheets'),
      ]);
      setViewer(me);
      setProjects(projectRows);
      setEntries(entryRows);
      setTimer(running);
      setTimesheet(timesheetResult.timesheet);
      setSelectedProject((current) => current || projectRows[0]?.id || '');
      setStatus('ready');
    } catch (caught) {
      const statusCode = (caught as { status?: number }).status;
      if (statusCode === 401) setStatus('login');
      else if (statusCode === 403) setStatus('setup');
      else { setStatus('error'); setError(caught instanceof Error ? caught.message : 'Unable to load Tempo.'); }
    }
  }

  // The initial fetch is intentionally mounted once for the current browser session.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { const handle = window.setTimeout(() => { void load(); }, 0); return () => window.clearTimeout(handle); }, []);

  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const totalSeconds = useMemo(() => entries.reduce((sum, entry) => sum + entry.seconds, 0), [entries]);
  const todaySeconds = useMemo(() => entries.filter((entry) => entry.workDate === dateValue(new Date())).reduce((sum, entry) => sum + entry.seconds, 0), [entries]);

  async function toggleTimer() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (timer) {
        stopRequestId.current ??= crypto.randomUUID();
        try {
          await request('/api/timer', { method: 'POST', body: JSON.stringify({ action: 'stop', stopRequestId: stopRequestId.current }) });
        } catch (caught) {
          const failure = caught as { status?: number; body?: { startedAt?: string } };
          if (failure.status === 409 && failure.body?.startedAt) { setOverdueTimer({ startedAt: failure.body.startedAt }); return; }
          throw caught;
        }
        stopRequestId.current = null;
      } else {
        if (!selectedProject) throw new Error('Create or select a project before starting a timer.');
        await request('/api/timer', { method: 'POST', body: JSON.stringify({ projectId: selectedProject, clientRequestId: crypto.randomUUID() }) });
      }
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Timer request failed.'); }
    finally { setBusy(false); }
  }

  async function resolveOverdueTimer(choice: 'stop' | 'discard') {
    if (busy || !overdueTimer) return;
    setBusy(true); setError('');
    try {
      stopRequestId.current ??= crypto.randomUUID();
      const endedAt = new Date(new Date(overdueTimer.startedAt).getTime() + 86_400_000).toISOString();
      await request('/api/timer', { method: 'POST', body: JSON.stringify(choice === 'stop' ? { action: 'stop', stopRequestId: stopRequestId.current, endedAt } : { action: 'discard', stopRequestId: stopRequestId.current }) });
      stopRequestId.current = null; setOverdueTimer(null); await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Timer request failed.'); }
    finally { setBusy(false); }
  }

  async function addEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProject || !duration.trim()) return;
    setBusy(true); setError('');
    try {
      await request('/api/time-entries', { method: 'POST', body: JSON.stringify({ projectId: selectedProject, workDate: dateValue(new Date()), duration: duration.trim() }) });
      setDuration(''); await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save the time entry.'); }
    finally { setBusy(false); }
  }

  async function submitTimesheet() {
    if (!timesheet || (timesheet.state !== 'draft' && timesheet.state !== 'changes_requested')) return;
    setBusy(true); setError('');
    try { await request('/api/timesheets', { method: 'POST', body: JSON.stringify({ action: 'submit', expectedVersion: timesheet.version }) }); await load(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not submit the timesheet.'); }
    finally { setBusy(false); }
  }

  if (status === 'loading') return <main className="auth-shell"><section className="auth-card"><div className="brand"><span className="brand-mark">T</span><span>Tempo</span></div><p className="muted">Loading your workspace…</p></section></main>;
  if (status === 'login') return <main className="auth-shell"><section className="auth-card"><div className="brand"><span className="brand-mark">T</span><span>Tempo</span></div><h1>Sign in to Tempo</h1><p className="muted">Your session is not active.</p><a className="start-button" href="/login">Open sign in</a></section></main>;
  if (status === 'setup') return <main className="auth-shell"><section className="auth-card"><div className="brand"><span className="brand-mark">T</span><span>Tempo</span></div><h1>Company setup required</h1><p className="muted">Your account needs an active company membership before the workspace can load.</p><a className="start-button" href="/login">Return to sign in</a></section></main>;
  if (status === 'error') return <main className="auth-shell"><section className="auth-card"><h1>Tempo could not load</h1><p className="auth-message">{error}</p><button className="start-button" onClick={() => void load()}>Retry</button></section></main>;

  return (
    <div className="tempo-shell">
      <aside className="sidebar"><div className="brand"><span className="brand-mark">T</span><span>Tempo</span></div><nav><a className="nav-link active" href="#workspace"><span>▦</span>Workspace</a><a className="nav-link" href="#entries"><span>◷</span>Time entries</a>{viewer?.member.role === 'admin' && <Link className="nav-link" href="/jobs"><span>✉</span>Email &amp; jobs</Link>}</nav><div className="sidebar-foot"><div><strong>{viewer?.session.user.name}</strong><small>{viewer?.member.role}</small></div><span className="avatar">{viewer?.session.user.name?.slice(0, 2).toUpperCase()}</span></div></aside>
      <main className="workspace" id="workspace">
        <header className="topbar"><div><p className="eyebrow">{viewer?.company.name}</p><h1>Weekly workspace</h1><p className="muted">{viewer?.session.user.email}</p></div><div className="top-actions"><button className="quiet-button" onClick={() => void load()}>Refresh</button></div></header>
        {error && <p className="auth-message">{error}</p>}
        {overdueTimer && <div className="auth-message" role="alert"><p>This timer has run for more than 24 hours since {new Date(overdueTimer.startedAt).toLocaleString()}. Save the first 24 hours or discard it.</p><button className="outline-button" disabled={busy} onClick={() => void resolveOverdueTimer('stop')}>Save first 24 hours</button> <button className="quiet-button" disabled={busy} onClick={() => void resolveOverdueTimer('discard')}>Discard timer</button></div>}
        <section className="content-grid">
          <article className="hero-card"><div><p className="eyebrow">Focus time</p><h2>{timer ? 'Timer is running' : 'Ready when you are'}</h2><p className="muted">{timer ? (projectById.get(timer.projectId)?.name ?? 'Selected project') : 'Choose a project and start tracking'}</p></div><div className="timer-controls"><select aria-label="Project" value={selectedProject} onChange={(event) => setSelectedProject(event.target.value)} disabled={!projects.length}><option value="">{projects.length ? 'Select a project' : 'No projects available'}</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select><button className={timer ? 'stop-button' : 'start-button'} onClick={() => void toggleTimer()} disabled={busy || (!timer && !selectedProject)}>{busy ? 'Saving…' : timer ? 'Stop timer' : 'Start timer'}</button></div></article>
          <div className="metric-row"><div><span className="metric-label">This week</span><strong>{formatHours(totalSeconds)}</strong><small>{entries.length} entries</small></div><div><span className="metric-label">Today</span><strong>{formatHours(todaySeconds)}</strong><small>{viewer?.member.timezone ?? 'Company timezone'}</small></div><div><span className="metric-label">Projects</span><strong>{projects.length}</strong><small>Available to you</small></div></div>
          <section className="panel week-panel"><div className="panel-heading"><div><p className="eyebrow">Current period</p><h2>Time entries</h2></div><div><strong>{timesheet?.state?.replace('_', ' ') ?? 'draft'}</strong><button className="outline-button" onClick={() => void submitTimesheet()} disabled={busy || !timesheet || (timesheet.state !== 'draft' && timesheet.state !== 'changes_requested')}>Submit week</button></div></div>{entries.length ? <div className="entry-list" id="entries">{entries.map((entry) => <div className="entry-row" key={entry.id}><i className="project-dot" style={{ background: 'var(--green)' }} /><div className="entry-main"><strong>{projectById.get(entry.projectId)?.name ?? 'Project'}</strong><small>{entry.workDate}{entry.notes ? ` · ${entry.notes}` : ''}</small></div><span className="entry-time">{formatHours(entry.seconds)}</span></div>)}</div> : <p className="muted">No time entries exist for this week.</p>}<form className="manual-entry" onSubmit={addEntry}><select aria-label="Entry project" value={selectedProject} onChange={(event) => setSelectedProject(event.target.value)} disabled={!projects.length}><option value="">Select a project</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select><input aria-label="Duration" value={duration} onChange={(event) => setDuration(event.target.value)} placeholder="Duration, e.g. 1:30" /><button className="outline-button" disabled={busy || !projects.length}>Add entry</button></form></section>
        </section>
      </main>
    </div>
  );
}
