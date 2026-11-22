'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

type Audit = { id: string; action: string; subject: string; details: unknown; createdAt: string };

export default function AuditPage() {
  const [events, setEvents] = useState<Audit[]>([]);
  const [error, setError] = useState('');
  useEffect(() => { fetch('/api/audit').then(async (response) => { if (!response.ok) throw new Error(await response.text()); return response.json(); }).then(setEvents).catch((caught) => setError(caught instanceof Error ? caught.message : 'Unable to load the audit log.')); }, []);
  return <main className="workspace"><header className="topbar"><div><p className="eyebrow">Tempo administration</p><h1>Audit log</h1><p className="muted">Append-only company activity.</p></div><Link className="quiet-button" href="/">Back to workspace</Link></header>{error && <p className="auth-message">{error}</p>}<section className="panel"><div className="entry-list">{events.map((event) => <div className="entry-row" key={event.id}><i className="project-dot" style={{ background: 'var(--green)' }} /><div className="entry-main"><strong>{event.action}</strong><small>{event.subject} · {new Date(event.createdAt).toLocaleString()}</small></div><span className="entry-time">{JSON.stringify(event.details)}</span></div>)}</div>{!events.length && !error && <p className="muted">No audit events yet.</p>}</section></main>;
}
