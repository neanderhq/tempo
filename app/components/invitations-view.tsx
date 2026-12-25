'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { AppShell, ErrorNote, Role, Viewer } from './app-shell';
import { apiRequest, errorMessage, sendJson } from '../lib/client-api';
import { Person, loadPeople, personName } from './settings-view';

type Invitation = { id: string; email: string; role: Role; status: string; expiresAt: string; createdAt: string; canReplace: boolean };

export default function InvitationsView() {
  return <AppShell page="invitations" title="Invitations" subtitle="Invite people to this Neander Time Tracking company. Links expire after 7 days.">{(viewer) => <Invitations viewer={viewer} />}</AppShell>;
}

function Invitations({ viewer }: { viewer: Viewer }) {
  const admin = viewer.member.role === 'admin';
  const [items, setItems] = useState<Invitation[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [draft, setDraft] = useState({ email: '', role: 'member' as Role, managerId: '' });
  const [link, setLink] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [rows, peopleRows] = await Promise.all([apiRequest<Invitation[]>('/api/invitations'), admin ? loadPeople() : Promise.resolve([])]);
      setItems([...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt))); setPeople(peopleRows);
    } catch (caught) { setError(errorMessage(caught, 'Unable to load invitations.')); }
  }, [admin]);

  useEffect(() => { const handle = window.setTimeout(() => { void load(); }, 0); return () => window.clearTimeout(handle); }, [load]);

  async function invite(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(''); setLink(''); setNotice('');
    try {
      const result = await sendJson<{ acceptPath: string } | { message: string }>('/api/invitations', 'POST', { action: 'create', email: draft.email, role: admin ? draft.role : 'member', managerId: admin && draft.managerId ? draft.managerId : undefined });
      if ('acceptPath' in result) setLink(`${window.location.origin}${result.acceptPath}`);
      else setNotice(result.message);
      setDraft({ email: '', role: 'member', managerId: '' });
      await load();
    } catch (caught) { setError(errorMessage(caught, 'Could not create the invitation.')); }
    finally { setBusy(false); }
  }

  async function replaceInvitation(invitationId: string) {
    setBusy(true); setError(''); setLink(''); setNotice('');
    try {
      const result = await sendJson<{ acceptPath: string }>('/api/invitations', 'POST', { action: 'replace', invitationId });
      setLink(`${window.location.origin}${result.acceptPath}`);
      await load();
    } catch (caught) { setError(errorMessage(caught, 'Could not replace the invitation.')); }
    finally { setBusy(false); }
  }

  return <>
    <ErrorNote message={error} />
    <section className="panel">
      <form className="form-grid" onSubmit={invite} aria-label="Invite someone">
        <label>Email<input required type="email" value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} placeholder="name@example.com" /></label>
        {admin && <label>Role<select aria-label="Role" value={draft.role} onChange={(event) => setDraft({ ...draft, role: event.target.value as Role })}><option value="member">Member</option><option value="manager">Manager</option><option value="admin">Admin</option></select></label>}
        {admin && <label>Manager<select aria-label="Manager" value={draft.managerId} onChange={(event) => setDraft({ ...draft, managerId: event.target.value })}><option value="">None</option>{people.filter((person) => person.active && person.role !== 'member').map((person) => <option key={person.id} value={person.id}>{personName(person)}</option>)}</select></label>}
        <button className="outline-button" disabled={busy}>{busy ? 'Sending…' : 'Send invitation'}</button>
      </form>
      {notice && <p className="auth-message" role="status">{notice}</p>}
      {link && <div className="auth-message" role="status"><p>Invitation created. New users need the link sent to their invited email address. You can share this link with someone who already has an account.</p><input className="copy-field" readOnly value={link} aria-label="Invitation link" onFocus={(event) => event.target.select()} /></div>}
    </section>
    <section className="panel"><h2>Sent invitations</h2>
      <div className="entry-list">{items.map((item) => <div className="entry-row" key={item.id}>
        <div className="entry-main"><strong>{item.email}</strong><small>{item.role} · expires {new Date(item.expiresAt).toLocaleDateString()}</small></div>
        <span className={`job-status ${item.status === 'accepted' ? 'good' : new Date(item.expiresAt) < new Date() ? 'quiet' : ''}`}>{item.status === 'pending' && new Date(item.expiresAt) < new Date() ? 'expired' : item.status}</span>
        {item.canReplace && <button className="quiet-button" disabled={busy} onClick={() => replaceInvitation(item.id)}>Send replacement</button>}
      </div>)}</div>
      {!items.length && <p className="muted">No invitations yet.</p>}
    </section>
  </>;
}
