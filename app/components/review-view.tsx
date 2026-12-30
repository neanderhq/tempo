'use client';

import { useCallback, useEffect, useState } from 'react';
import { AppShell, ErrorNote, Viewer, formatHours } from './app-shell';
import { WeekDetail } from './week-detail';
import { weekLabel } from '../lib/display';
import { ApiError, apiRequest, errorMessage, sendJson } from '../lib/client-api';

type Bucket = 'submitted' | 'changes_requested' | 'approved' | 'missing';
type Item = { timesheet: { id: string | null; memberId: string; weekStartDate: string; state: string; version?: number }; person: { name: string | null; email: string | null }; totals?: { totalSeconds: number; billableSeconds: number } };
type OpenWeek = { key: string; version: number; ownApproval: boolean };
type Option = { id: string; name: string };
type Queue = { items: Item[]; total: number; page: number; pageSize: number; hasMore: boolean; counts: Record<Bucket, number> };

const tabs: { id: Bucket; label: string }[] = [{ id: 'submitted', label: 'Waiting for review' }, { id: 'changes_requested', label: 'Returned' }, { id: 'approved', label: 'Approved' }, { id: 'missing', label: 'Missing' }];

export default function ReviewView() {
  return <AppShell page="review" title="Review queues" subtitle="Approve or return submitted weeks for the people you review.">{(viewer) => <Review viewer={viewer} />}</AppShell>;
}

function Review({ viewer }: { viewer: Viewer }) {
  const [bucket, setBucket] = useState<Bucket>('submitted');
  const [page, setPage] = useState(1);
  const [range, setRange] = useState({ from: '', to: '' });
  const [filters, setFilters] = useState({ memberId: '', teamId: '', projectId: '', clientId: '' });
  const [options, setOptions] = useState({ people: [] as Option[], teams: [] as Option[], projects: [] as Option[], clients: [] as Option[] });
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  // Return comments and reopen reasons are kept per timesheet until the action succeeds.
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [week, setWeek] = useState<OpenWeek | null>(null);
  const [reading, setReading] = useState<string | null>(null);

  useEffect(() => { Promise.all([apiRequest<{items: Option[]}>('/api/members?pageSize=100'), apiRequest<Option[]>('/api/teams'), apiRequest<Option[]>('/api/projects'), apiRequest<Option[]>('/api/clients')]).then(([p,t,r,c]) => setOptions({ people:p.items, teams:t, projects:r, clients:c })).catch((caught) => setError(errorMessage(caught, 'Unable to load review filters.'))); }, []);

  const load = useCallback(async () => {
    const query = new URLSearchParams({ state: bucket, page: String(page), pageSize: '25' });
    if (range.from) query.set('from', range.from);
    if (range.to) query.set('to', range.to);
    for (const [key,value] of Object.entries(filters)) if (value) query.set(key, value);
    try { setQueue(await apiRequest<Queue>(`/api/review?${query}`)); }
    catch (caught) { setError(errorMessage(caught, 'Unable to load the review queue.')); }
  }, [bucket, page, range, filters]);

  useEffect(() => { const handle = window.setTimeout(() => { void load(); }, 0); return () => window.clearTimeout(handle); }, [load]);

  async function act(item: Item, action: 'approve' | 'return' | 'reopen') {
    const key = item.timesheet.id ?? '';
    const text = notes[key]?.trim() ?? '';
    if (action === 'return' && !text) { setOpen(key); setError('Add a comment so the person knows what to change.'); return; }
    if (action === 'reopen' && !text) { setOpen(key); setError('Add a reason for reopening this approved week.'); return; }
    setBusy(key); setError('');
    try {
      await sendJson('/api/timesheets', 'POST', { action, memberId: item.timesheet.memberId, weekStartDate: item.timesheet.weekStartDate, expectedVersion: item.timesheet.version, comment: action === 'return' ? text : undefined, reason: action === 'reopen' ? text : undefined });
      setNotes((current) => { const next = { ...current }; delete next[key]; return next; });
      setOpen(null); setReading(null); setWeek(null);
      await load();
    } catch (caught) {
      setError(errorMessage(caught, 'The review action failed.'));
      // Someone else changed this week: load its new version, leaving the typed comment open for a retry.
      if (caught instanceof ApiError && caught.status === 409) await load();
    }
    finally { setBusy(''); }
  }

  const pages = queue ? Math.max(1, Math.ceil(queue.total / queue.pageSize)) : 1;
  return <>
    <ErrorNote message={error} />
    <section className="panel">
      <div className="tabs scroll-x" role="tablist">{tabs.map((tab) => <button key={tab.id} role="tab" aria-selected={bucket === tab.id} className={bucket === tab.id ? 'tab active' : 'tab'} onClick={() => { setBucket(tab.id); setPage(1); setOpen(null); setReading(null); }}>{tab.label} <span className="count">{queue?.counts[tab.id] ?? 0}</span></button>)}</div>
      <div className="filter-row"><label>Person<select value={filters.memberId} onChange={(e)=>{setFilters({...filters,memberId:e.target.value});setPage(1)}}><option value="">All people</option>{options.people.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label><label>Team<select value={filters.teamId} onChange={(e)=>{setFilters({...filters,teamId:e.target.value});setPage(1)}}><option value="">All teams</option>{options.teams.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label><label>Project<select value={filters.projectId} onChange={(e)=>{setFilters({...filters,projectId:e.target.value});setPage(1)}}><option value="">All projects</option>{options.projects.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label><label>Client<select value={filters.clientId} onChange={(e)=>{setFilters({...filters,clientId:e.target.value});setPage(1)}}><option value="">All clients</option>{options.clients.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label><label>From<input type="date" value={range.from} onChange={(event) => { setRange({ ...range, from: event.target.value }); setPage(1); }} /></label><label>To<input type="date" value={range.to} onChange={(event) => { setRange({ ...range, to: event.target.value }); setPage(1); }} /></label></div>
      <div className="entry-list">{queue?.items.map((item) => {
        const key = item.timesheet.id ?? `${item.timesheet.memberId}:${item.timesheet.weekStartDate}`;
        const self = item.timesheet.memberId === viewer.member.id;
        return <div className="entry-row review-row" key={key}>
          <div className="entry-main"><strong>{item.person.name ?? item.person.email ?? 'Unknown person'}</strong><small>Week of {weekLabel(item.timesheet.weekStartDate)}{item.person.email ? ` · ${item.person.email}` : ''}</small></div>
          {item.totals && <span className="entry-time">{formatHours(item.totals.totalSeconds)}<small className="muted"> ({formatHours(item.totals.billableSeconds)} billable)</small></span>}
          {bucket !== 'missing' && <button className="outline-button" aria-expanded={reading === key} onClick={() => { setReading(reading === key ? null : key); setWeek(null); }}>{reading === key ? 'Close week' : 'Open week'}</button>}
          {bucket === 'submitted' && (!self || (reading === key && week?.ownApproval)) && <div className="button-row"><button className="start-button" disabled={busy === key} onClick={() => void act(item, 'approve')}>Approve</button><button className="outline-button" disabled={busy === key} onClick={() => open === key ? void act(item, 'return') : setOpen(key)}>{open === key ? 'Send back' : 'Return…'}</button></div>}
          {bucket === 'submitted' && self && reading === key && week && !week.ownApproval && <small className="muted">Somebody else has to approve your own week.</small>}
          {bucket === 'submitted' && self && reading === key && week?.ownApproval && <small className="muted">You are the only one who can review weeks here, so you can approve your own. The history says so.</small>}
          {bucket === 'approved' && viewer.member.role === 'admin' && <button className="outline-button" disabled={busy === key} onClick={() => open === key ? void act(item, 'reopen') : setOpen(key)}>{open === key ? 'Confirm reopen' : 'Reopen…'}</button>}
          {reading === key && <WeekDetail key={`${key}:${item.timesheet.version}`} memberId={item.timesheet.memberId} weekStartDate={item.timesheet.weekStartDate} onLoad={(data) => setWeek({ key, version: data.timesheet.version, ownApproval: data.ownApproval })} />}
          {open === key && <label className="note-field">{bucket === 'approved' ? 'Reason for reopening' : 'What needs to change?'}<textarea value={notes[key] ?? ''} onChange={(event) => setNotes({ ...notes, [key]: event.target.value })} rows={2} maxLength={2000} /></label>}
        </div>;
      })}</div>
      {queue && !queue.items.length && <p className="muted">Nothing in this queue.</p>}
      {pages > 1 && <div className="jobs-pager"><button className="quiet-button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span className="muted">Page {page} of {pages}</span><button className="quiet-button" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>}
    </section>
  </>;
}
