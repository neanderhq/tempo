'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { AppShell, ErrorNote, Role, Viewer } from './app-shell';
import { dayName } from '../lib/display';
import { apiRequest, errorMessage, sendJson } from '../lib/client-api';
import { Person, loadPeople, personName } from './settings-view';

type Invitation = { id: string; email: string; role: Role; status: string; expiresAt: string; createdAt: string; canReplace: boolean; delivery: 'sent' | 'waiting' | 'link' | 'failed' };
type Created = { invitation: { id: string; email: string }; emailReady: boolean };

export default function InvitationsView() {
  return <AppShell page="invitations" title="Invitations" subtitle="Invite people to this Neander Time Tracking company. An invitation works for 7 days.">{(viewer) => <Invitations viewer={viewer} />}</AppShell>;
}

function Invitations({ viewer }: { viewer: Viewer }) {
  const admin = viewer.member.role === 'admin';
  const [items, setItems] = useState<Invitation[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [draft, setDraft] = useState({ email: '', role: 'member' as Role, managerId: '' });
  const [link, setLink] = useState<{ address: string; email: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState('');
  const [offer, setOffer] = useState<{ id: string; email: string } | null>(null);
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

  // The app only says what it knows: an email is waiting to go out, or email is not set up at all.
  function tell(result: Created) {
    if (result.emailReady) setNotice(`The invitation for ${result.invitation.email} is on its way by email.`);
    else { setNotice(`${result.invitation.email} is invited, but email is not set up here, so nothing was sent. Make a private link and pass it on yourself.`); setOffer(result.invitation); }
  }
  async function run(action: () => Promise<unknown>, fallback: string) {
    setBusy(true); setError(''); setNotice(''); setOffer(null); setLink(null); setCopied('');
    try { await action(); await load(); return true; }
    catch (caught) { setError(errorMessage(caught, fallback)); return false; }
    finally { setBusy(false); }
  }
  async function invite(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      const result = await sendJson<Created | { message: string; emailReady: boolean }>('/api/invitations', 'POST', { action: 'create', email: draft.email, role: admin ? draft.role : 'member', managerId: admin && draft.managerId ? draft.managerId : undefined });
      if ('invitation' in result) tell(result);
      else setNotice(result.emailReady ? 'Thank you. If this address can still be invited, the email is on its way.' : 'Email is not set up here, so nothing was sent. Ask an admin to pass on a private link.');
      setDraft({ email: '', role: 'member', managerId: '' });
    }, 'Could not create the invitation.');
  }
  const sendAgain = (item: { id: string }) => run(async () => tell(await sendJson<Created>('/api/invitations', 'POST', { action: 'replace', invitationId: item.id })), 'Could not send the invitation again.');
  const makeLink = (item: { id: string; email: string }) => run(async () => {
    const made = await sendJson<{ link: string; expiresAt: string }>('/api/invitations', 'POST', { action: 'link', invitationId: item.id });
    setLink({ address: made.link, email: item.email, expiresAt: made.expiresAt });
  }, 'Could not make a private link.');
  function cancel(item: Invitation) {
    if (window.confirm(`Cancel the invitation for ${item.email}? Its link stops working.`)) void run(async () => { await sendJson('/api/invitations', 'POST', { action: 'cancel', invitationId: item.id }); setNotice(`The invitation for ${item.email} is cancelled.`); }, 'Could not cancel the invitation.');
  }
  async function copy() {
    if (!link) return;
    try { await navigator.clipboard.writeText(link.address); setCopied('Copied.'); } catch { setCopied('Select the link and copy it.'); }
  }
  // One line per address: its newest invitation. Older ones that were replaced only take up room.
  const newest = items.filter((item, index) => items.findIndex((other) => other.email.toLowerCase() === item.email.toLowerCase()) === index);
  const over = (item: Invitation) => item.status === 'pending' && new Date(item.expiresAt) < new Date();
  const label = (item: Invitation) => item.status === 'accepted' ? 'Joined' : item.status === 'revoked' ? 'Cancelled' : over(item) ? 'Expired' : { sent: 'Email sent', waiting: 'Email on its way', link: 'Private link made', failed: 'Email not sent' }[item.delivery];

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
      {offer && <button type="button" className="outline-button" disabled={busy} onClick={() => void makeLink(offer)}>Make a private link</button>}
      {link && <div className="auth-message" role="status"><p>Private link for {link.email}. Give it only to them: whoever opens it can join as this person. It works once, until {dayName(link.expiresAt.slice(0, 10))}, and every earlier link has stopped working.</p><div className="button-row"><input className="copy-field" readOnly value={link.address} aria-label="Private link" onFocus={(event) => event.target.select()} /><button type="button" className="outline-button" onClick={() => void copy()}>Copy link</button><span role="status">{copied}</span></div></div>}
    </section>
    <section className="panel"><h2>Sent invitations</h2>
      <div className="entry-list">{newest.map((item) => <div className="entry-row wrap" key={item.id}>
        <div className="entry-main"><strong>{item.email}</strong><small>{{ admin: 'Admin', manager: 'Manager', member: 'Member' }[item.role]}{item.status === 'pending' ? ` · ${over(item) ? 'ran out' : 'works until'} ${dayName(item.expiresAt.slice(0, 10))}` : ''}</small></div>
        <span className={`job-status ${item.status === 'accepted' ? 'good' : item.status === 'revoked' || over(item) ? 'quiet' : item.delivery === 'failed' ? 'bad' : ''}`}>{label(item)}</span>
        {item.canReplace && <div className="button-row"><button className="quiet-button" disabled={busy} onClick={() => void sendAgain(item)}>Send again</button><button className="quiet-button" disabled={busy} onClick={() => void makeLink(item)}>Private link</button><button className="quiet-button" disabled={busy} onClick={() => cancel(item)}>Cancel</button></div>}
      </div>)}</div>
      {!items.length && <p className="muted">No invitations yet.</p>}
    </section>
  </>;
}
