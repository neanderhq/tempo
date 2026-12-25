'use client';

import { LogOut } from "lucide-react";
import { Sidebar, Drawer } from "@/components/family-sidebar";
import { Account, AccountAction } from "@/components/family-account";
import { Timer as ProductIcon } from "lucide-react";
import { Card } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowUpFromLine, ClipboardCheck, ChartColumn, DatabaseBackup, Mail, ScrollText, Settings, Table2, UserPlus, type LucideIcon } from 'lucide-react';
import { ApiError, apiRequest, companyStorageKey, errorMessage } from '../lib/client-api';

export type Role = 'admin' | 'manager' | 'member';
export type Company = { id: string; name: string; timezone: string; weekStart: number; cutoffLockDate: string | null; fallbackApproverId: string | null; reminderSubmitWeekday: number; reminderSubmitHour: number; reminderSubmitMinute: number; reminderReviewWeekday: number; reminderReviewHour: number; reminderReviewMinute: number };
export type Viewer = { session: { user: { name: string; email: string } }; member: { id: string; role: Role; timezone: string | null }; company: Company };
type Membership = { company: { id: string; name: string }; membership: { role: Role } };
type Page = 'timesheet' | 'review' | 'reports' | 'settings' | 'invitations' | 'imports' | 'jobs' | 'audit' | 'backups';

export const canReview = (viewer: Viewer) => viewer.member.role !== 'member' || viewer.company.fallbackApproverId === viewer.member.id;

export function Brand({ auth = false }: { auth?: boolean }) {
  return <div className="brand"><span className="brand-mark" data-ui="brand-mark" data-auth={auth ? "" : undefined} aria-hidden="true"><ProductIcon /></span><span data-ui="brand-name">Neander Time Tracking</span></div>;
}

export function AuthCard({ children }: { children: ReactNode }) {
  return <main className="auth-shell"><div className="auth-column"><Brand auth /><Card className="auth-card">{children}</Card><p className="auth-footer">Your team&apos;s time, in rhythm.</p></div></main>;
}

export function ErrorNote({ message }: { message: string }) {
  return message ? <Alert className="error-message" variant="destructive"><AlertDescription>{message}</AlertDescription></Alert> : null;
}

const pages: { id: Page; href: string; icon: LucideIcon; label: string; show: (viewer: Viewer) => boolean }[] = [
  { id: 'timesheet', href: '/', icon: Table2, label: 'Timesheet', show: () => true },
  { id: 'review', href: '/review', icon: ClipboardCheck, label: 'Review', show: canReview },
  { id: 'reports', href: '/reports', icon: ChartColumn, label: 'Reports', show: () => true },
  { id: 'invitations', href: '/invitations', icon: UserPlus, label: 'Invitations', show: (viewer) => viewer.member.role !== 'member' },
  { id: 'imports', href: '/imports', icon: ArrowUpFromLine, label: 'Import', show: (viewer) => viewer.member.role === 'admin' },
  { id: 'settings', href: '/settings', icon: Settings, label: 'Settings', show: () => true },
  { id: 'jobs', href: '/jobs', icon: Mail, label: 'Email & jobs', show: (viewer) => viewer.member.role === 'admin' },
  { id: 'audit', href: '/audit', icon: ScrollText, label: 'Audit log', show: (viewer) => viewer.member.role === 'admin' },
  { id: 'backups', href: '/backups', icon: DatabaseBackup, label: 'Backup & restore', show: (viewer) => viewer.member.role === 'admin' },
];

// Every signed-in screen loads the viewer once, then renders the navigation and its own content.
export function AppShell({ page, eyebrow, title, subtitle, actions, children }: { page: Page; eyebrow?: string; title: string; subtitle?: string; actions?: ReactNode; children: (viewer: Viewer) => ReactNode }) {
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'login' | 'setup' | 'choose' | 'error'>('loading');
  const [error, setError] = useState('');
  const [setupOpen, setSetupOpen] = useState(false);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const router = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async () => {
    setStatus('loading');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        setViewer(await apiRequest<Viewer>('/api/me'));
        setStatus('ready');
        apiRequest<Membership[]>('/api/companies').then(setMemberships, () => undefined);
        return;
      } catch (caught) {
        const code = caught instanceof ApiError ? caught.status : 0;
        // A remembered company the person no longer belongs to: forget it and ask again without it.
        if (code === 403 && attempt === 0 && localStorage.getItem(companyStorageKey)) { localStorage.removeItem(companyStorageKey); continue; }
        if (code === 401) {
          try { setSetupOpen((await apiRequest<{ setupOpen: boolean }>('/api/setup/status')).setupOpen); }
          catch { setSetupOpen(false); }
          setStatus('login');
        }
        else if (code === 403) setStatus('setup');
        else if (code === 400 && /multiple active company/i.test(caught instanceof Error ? caught.message : '')) {
          try { setMemberships(await apiRequest<Membership[]>('/api/companies')); setStatus('choose'); }
          catch (inner) { setError(errorMessage(inner, 'Unable to load your companies.')); setStatus('error'); }
        } else { setError(errorMessage(caught, 'Unable to load Neander Time Tracking.')); setStatus('error'); }
        return;
      }
    }
  }, []);

  useEffect(() => { const handle = window.setTimeout(() => { void load(); }, 0); return () => window.clearTimeout(handle); }, [load]);
  useEffect(() => { const refresh = () => { void apiRequest<Viewer>('/api/me').then(setViewer).catch(() => undefined); }; window.addEventListener('tempo:viewer-updated', refresh); return () => window.removeEventListener('tempo:viewer-updated', refresh); }, []);
  useEffect(() => {
    if (page === 'timesheet' && status === 'ready' && sessionStorage.getItem('tempo-focus-new-workspace')) {
      sessionStorage.removeItem('tempo-focus-new-workspace');
      heading.current?.focus();
    }
  }, [page, status]);

  function chooseCompany(id: string) { localStorage.setItem(companyStorageKey, id); window.location.reload(); }
  function switchCompany() { localStorage.removeItem(companyStorageKey); setStatus('choose'); }
  async function signOut() {
    await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
    localStorage.removeItem(companyStorageKey);
    router.push('/login');
  }

  if (status === 'loading') return <AuthCard><p className="muted">Loading your workspace…</p></AuthCard>;
  if (status === 'login') {
    const { pathname, search, hash } = window.location;
    const signInHref = `/login?next=${encodeURIComponent(pathname + search + hash)}`;
    return <AuthCard>
      <h1>{setupOpen ? 'Set up your Neander Time Tracking workspace' : 'Sign in to Neander Time Tracking'}</h1>
      <p className="muted">{setupOpen ? 'Use the email address you published with in Neander to set up the first company.' : 'Sign in to track time and review your timesheets.'}</p>
      <a className="start-button" href={setupOpen ? '/setup' : signInHref}>{setupOpen ? 'Set up Neander Time Tracking' : 'Open sign in'}</a>
      {setupOpen && <div className="auth-alt"><Link className="auth-secondary setup-sign-in" href={signInHref}>Sign in</Link></div>}
    </AuthCard>;
  }
  if (status === 'setup') return <AuthCard><h1>Company setup required</h1><p className="muted">Your account needs an active company membership before the workspace can load. If you received an invitation, open its link.</p><a className="start-button" href="/login">Return to sign in</a></AuthCard>;
  if (status === 'choose') return <AuthCard><h1>Choose a company</h1><p className="muted">You belong to more than one Neander Time Tracking company.</p><div className="choice-list">{memberships.map((row) => <button key={row.company.id} className="outline-button" onClick={() => chooseCompany(row.company.id)}>{row.company.name} <small>({row.membership.role})</small></button>)}</div></AuthCard>;
  if (status === 'error' || !viewer) return <AuthCard><h1>Neander Time Tracking could not load</h1><ErrorNote message={error} /><button className="start-button" onClick={() => void load()}>Retry</button></AuthCard>;

  const brand = <Brand />;
  const destinations = <nav aria-label="Main">{pages.filter((item) => item.show(viewer)).map((item) => <Link key={item.id} className={`nav-link${item.id === page ? ' active' : ''}`} href={item.href} aria-current={item.id === page ? 'page' : undefined} title={item.label}><item.icon aria-hidden="true" /><span className="nav-label">{item.label}</span></Link>)}</nav>;
  return (
    <div className="tempo-shell">
      <Sidebar brand={brand}>{destinations}</Sidebar>
      <div style={{ flex: 1, minWidth: 0 }}>
        <header data-ui="shell-header">
          <Drawer brand={brand}>{destinations}</Drawer>
          <nav aria-label="Breadcrumb"><Link href="/">Neander Time Tracking</Link> / <span aria-current="page">{title}</span></nav>
          <Account name={viewer.session.user.name} email={viewer.session.user.email} detail={[viewer.company.name, viewer.member.role]}>
            {memberships.length > 1 && <AccountAction onSelect={() => switchCompany()}>Switch company</AccountAction>}
            <AccountAction onSelect={() => void signOut()}><LogOut size={16} aria-hidden="true" /><span>Sign out</span></AccountAction>
          </Account>
        </header>
        <main className="workspace">
        <header className="topbar"><div><p className="eyebrow">{eyebrow ?? viewer.company.name}</p><h1 ref={heading} tabIndex={-1}>{title}</h1>{subtitle && <p className="muted">{subtitle}</p>}</div>{actions && <div className="top-actions">{actions}</div>}</header>
        {children(viewer)}
      </main></div>
    </div>
  );
}

export function formatHours(seconds: number) {
  if (seconds > 0 && seconds < 60) return '< 1m';
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60).toString().padStart(2, '0')}m`;
}

// Calendar dates are plain YYYY-MM-DD values; arithmetic happens in UTC so the browser's timezone cannot shift them.
export function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`); value.setUTCDate(value.getUTCDate() + days); return value.toISOString().slice(0, 10);
}

export function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function dayLabel(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
