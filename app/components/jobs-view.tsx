'use client';

import { useEffect, useState } from 'react';
import { AppShell, ErrorNote } from './app-shell';
import { apiRequest, errorMessage, sendJson } from '../lib/client-api';

type Attempt = { id: string; status: string; detail: string; createdAt: string };
type Delivery = { id: string; kind: string; to: string | null; status: string; attempts: number; lastError: string | null; nextAt: string; createdAt: string; retryable: boolean; reissuable: boolean; history: Attempt[] };

const statuses = ['pending', 'processing', 'retry', 'queued', 'provider_accepted', 'failed', 'rejected', 'expired', 'uncertain', 'not_configured', 'qa_blocked', 'cancelled'];
const kinds: Record<string, string> = { invitation: 'Invitation', password_reset: 'Password reset', submission_due: 'Timesheet due reminder', review_due: 'Review due reminder', week_returned: 'Week sent back', week_reopened: 'Week opened again' };
const tone = (status: string) => status === 'provider_accepted' ? 'good' : ['failed', 'rejected', 'expired', 'uncertain'].includes(status) ? 'bad' : ['not_configured', 'qa_blocked', 'cancelled'].includes(status) ? 'quiet' : 'busy';
const pageSize = 25;

export default function JobsView() {
  return <AppShell page="jobs" eyebrow="Neander Time Tracking administration" title="Email & jobs" subtitle="Invitations, password resets and reminders queued for delivery.">{() => <Jobs />}</AppShell>;
}

function Jobs() {
  const [items, setItems] = useState<Delivery[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    apiRequest<{ items: Delivery[]; total: number }>(`/api/jobs?page=${page}&pageSize=${pageSize}${status ? `&status=${status}` : ''}`)
      .then((data) => { setItems(data.items); setTotal(data.total); setError(''); })
      .catch((caught) => setError(errorMessage(caught, 'Unable to load email and jobs.')));
  }, [page, status, reload]);

  async function recover(id: string, action: 'retry' | 'reissue') {
    setBusy(id);
    try {
      await sendJson('/api/jobs', 'POST', { id, action });
      setReload((value) => value + 1);
    } catch (caught) { setError(errorMessage(caught, 'Could not queue the email.')); } finally { setBusy(''); }
  }

  const pages = Math.max(1, Math.ceil(total / pageSize));
  return <>
    <ErrorNote message={error} />
    <section className="panel">
      <div className="panel-heading jobs-toolbar"><label className="muted">Status <select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}><option value="">All</option>{statuses.map((value) => <option key={value} value={value}>{value.replace('_', ' ')}</option>)}</select></label><span className="muted">{total} {total === 1 ? 'email' : 'emails'}</span></div>
      <div className="entry-list">{items.map((item) => <div className="entry-row job-row" key={item.id}>
        <div className="entry-main"><strong>{kinds[item.kind] ?? item.kind}</strong><small>{item.to ?? 'Recipient unavailable'} · queued {new Date(item.createdAt).toLocaleString()}</small>
          {item.lastError && <small>{item.lastError}</small>}
          {item.history.length > 0 && <details className="job-history"><summary>{item.history.length} {item.history.length === 1 ? 'attempt' : 'attempts'}</summary>{item.history.map((attempt) => <small key={attempt.id}>{new Date(attempt.createdAt).toLocaleString()} · {attempt.status.replace('_', ' ')} · {attempt.detail}</small>)}</details>}
        </div>
        <span className={`job-status ${tone(item.status)}`}>{item.status.replace('_', ' ')}</span>
        {item.retryable && <button className="quiet-button" disabled={busy === item.id} onClick={() => recover(item.id, 'retry')}>{busy === item.id ? 'Retrying…' : 'Retry'}</button>}
        {item.reissuable && <button className="quiet-button" disabled={busy === item.id} onClick={() => recover(item.id, 'reissue')}>{busy === item.id ? 'Queuing…' : 'Send again'}</button>}
        {item.kind === 'password_reset' && ['rejected', 'expired'].includes(item.status) && <small>Ask the person to request a fresh reset link.</small>}
      </div>)}</div>
      {!items.length && !error && <p className="muted">No email has been queued yet.</p>}
      {pages > 1 && <div className="jobs-pager"><button className="quiet-button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span className="muted">Page {page} of {pages}</span><button className="quiet-button" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>}
    </section></>;
}
