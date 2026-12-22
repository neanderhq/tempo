'use client';

import { useEffect, useState } from 'react';
import { AppShell, ErrorNote } from './app-shell';
import { apiRequest, errorMessage } from '../lib/client-api';

type Audit = { id: string; actorName: string; entityType: string; summary: string; subject: string; createdAt: string };

export default function AuditView() {
  return <AppShell page="audit" eyebrow="Neander Time Tracking administration" title="Audit log" subtitle="Append-only company activity.">{() => <AuditList />}</AppShell>;
}

function AuditList() {
  const [events, setEvents] = useState<Audit[]>([]);
  const [error, setError] = useState('');
  useEffect(() => { apiRequest<Audit[]>('/api/audit').then(setEvents).catch((caught) => setError(errorMessage(caught, 'Unable to load the audit log.'))); }, []);
  return <><ErrorNote message={error} /><section className="panel"><div className="entry-list">{events.map((event) => <div className="entry-row wrap" key={event.id}><i className="project-dot" style={{ background: 'var(--green)' }} /><div className="entry-main"><strong>{event.summary}</strong><small>{event.actorName} · {event.entityType} · {event.subject} · {new Date(event.createdAt).toLocaleString()}</small></div></div>)}</div>{!events.length && !error && <p className="muted">No audit events yet.</p>}</section></>;
}
