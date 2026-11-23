'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

type Attempt = { id: string; status: string; detail: string; createdAt: string };
type Delivery = { id: string; kind: string; to: string | null; status: string; attempts: number; lastError: string | null; nextAt: string; createdAt: string; retryable: boolean; history: Attempt[] };

const statuses = ['pending', 'processing', 'retry', 'provider_accepted', 'failed', 'uncertain', 'not_configured', 'qa_blocked', 'cancelled'];
const kinds: Record<string, string> = { invitation: 'Invitation', password_reset: 'Password reset', submission_due: 'Timesheet due reminder', review_due: 'Review due reminder' };
const tone = (status: string) => status === 'provider_accepted' ? 'good' : ['failed', 'uncertain'].includes(status) ? 'bad' : ['not_configured', 'qa_blocked', 'cancelled'].includes(status) ? 'quiet' : 'busy';
const pageSize = 25;

export default function JobsPage() {
  const [items, setItems] = useState<Delivery[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    fetch(`/api/jobs?page=${page}&pageSize=${pageSize}${status ? `&status=${status}` : ''}`)
      .then(async (response) => { if (!response.ok) throw new Error(await response.text()); return response.json() as Promise<{ items: Delivery[]; total: number }>; })
      .then((data) => { setItems(data.items); setTotal(data.total); setError(''); })
      .catch((caught) => setError(caught instanceof Error ? caught.message : 'Unable to load email and jobs.'));
  }, [page, status, reload]);

  async function retry(id: string) {
    setBusy(id);
    try {
      const response = await fetch('/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
      if (!response.ok) { const body = await response.json().catch(() => null) as { error?: string } | null; throw new Error(body?.error ?? 'Retry failed.'); }
      setReload((value) => value + 1);
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Retry failed.'); } finally { setBusy(''); }
  }

  const pages = Math.max(1, Math.ceil(total / pageSize));
  return <main className="workspace"><header className="topbar"><div><p className="eyebrow">Tempo administration</p><h1>Email &amp; jobs</h1><p className="muted">Invitations, password resets and reminders queued for delivery.</p></div><Link className="quiet-button" href="/">Back to workspace</Link></header>
    {error && <p className="auth-message">{error}</p>}
    <section className="panel">
      <div className="panel-heading jobs-toolbar"><label className="muted">Status <select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}><option value="">All</option>{statuses.map((value) => <option key={value} value={value}>{value.replace('_', ' ')}</option>)}</select></label><span className="muted">{total} {total === 1 ? 'email' : 'emails'}</span></div>
      <div className="entry-list">{items.map((item) => <div className="entry-row job-row" key={item.id}>
        <div className="entry-main"><strong>{kinds[item.kind] ?? item.kind}</strong><small>{item.to ?? 'Recipient unavailable'} · queued {new Date(item.createdAt).toLocaleString()}</small>
          {item.lastError && <small>{item.lastError}</small>}
          {item.history.length > 0 && <details className="job-history"><summary>{item.history.length} {item.history.length === 1 ? 'attempt' : 'attempts'}</summary>{item.history.map((attempt) => <small key={attempt.id}>{new Date(attempt.createdAt).toLocaleString()} · {attempt.status.replace('_', ' ')} · {attempt.detail}</small>)}</details>}
        </div>
        <span className={`job-status ${tone(item.status)}`}>{item.status.replace('_', ' ')}</span>
        {item.retryable && <button className="quiet-button" disabled={busy === item.id} onClick={() => retry(item.id)}>{busy === item.id ? 'Retrying…' : 'Retry'}</button>}
      </div>)}</div>
      {!items.length && !error && <p className="muted">No email has been queued yet.</p>}
      {pages > 1 && <div className="jobs-pager"><button className="quiet-button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span className="muted">Page {page} of {pages}</span><button className="quiet-button" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>}
    </section></main>;
}
