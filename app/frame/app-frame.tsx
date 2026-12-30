'use client';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { DropdownMenu } from 'radix-ui';
import { Building2, ChartColumn, Check, ClipboardCheck, Folder, Settings, Table2 } from 'lucide-react';
import { AppShell, type Destination } from '@/components/house/app-shell';
import { AuthFrame } from '@/components/house/auth';
import { PageEnter } from '@/components/house/motion';
import { ProductIcon, productName } from '@/components/house/shell';
import { Button } from '@/components/ui/button';
import { menuPanel, menuRow } from '@/components/ui/row-menu';
import { companyStorageKey, forgetCompany, openCompany, workIn } from '../lib/client-api';
import { changed, useData } from '../lib/data';
import { reviews, roleLabel, type Viewer, type Visit } from '../lib/viewer-types';
import { HeaderTimer, RecordTime, TimerControl } from '../timesheet/timer';
import { Coming, PageLoader } from './load-state';
import { PageLink } from './page-link';
import { PageNotice } from './page-notice';
import { settingsMenu } from './settings-menu';
import { say, Toast } from './toast';
import { VisitProvider } from './viewer';

const open = ['/login', '/setup', '/reset-password'];
const isOpen = (path: string) => open.includes(path) || path.startsWith('/invite/');
const needsSignIn = (path: string) => path === '/' || /^\/(approvals|reports|projects|settings)(\/|$)/.test(path);

/** Around every page. It asks once who is here, then stays in place while the pages change. */
export function AppFrame({ visit: given, children }: { visit: Visit; children: ReactNode }) {
  const [visit, setVisit] = useState(given), path = usePathname();
  const update = useCallback((change: (viewer: Viewer) => Viewer) => setVisit((now) => now.status === 'ready' ? { ...now, viewer: change(now.viewer) } : now), []);
  const held = useMemo(() => ({ visit, update }), [visit, update]);
  return <VisitProvider value={held}>
    {isOpen(path) ? children : visit.status === 'ready' ? <Shell viewer={visit.viewer}>{children}</Shell>
      : visit.status === 'signed-out' ? needsSignIn(path) ? <ToSignIn to={visit.empty ? '/setup' : null} /> : <main>{children}</main>
        : visit.status === 'choose' ? <ChooseCompany companies={visit.companies} />
          : visit.status === 'no-company' ? <NoCompany email={visit.email} />
            : <main><PageNotice title="The app could not be opened" action={<Button type="button" onClick={() => window.location.reload()}>Try again</Button>}>Something went wrong on our side. Your time is safe.</PageNotice></main>}
  </VisitProvider>;
}

/** Nobody is signed in: straight to the sign-in page, and back here afterwards. */
function ToSignIn({ to }: { to: string | null }) {
  useEffect(() => {
    const here = window.location.pathname + window.location.search + window.location.hash;
    window.location.replace(to ?? (here === '/' ? '/login' : `/login?next=${encodeURIComponent(here)}`));
  }, [to]);
  return <main><noscript><a href={to ?? '/login'}>Sign in to {productName}</a></noscript></main>;
}

async function leave() {
  try {
    const answer = await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    if (!answer.ok) throw new Error();
  } catch { return false; }
  forgetCompany();
  window.location.assign('/login');
  return true;
}

function ChooseCompany({ companies }: { companies: Viewer['companies'] }) {
  useEffect(() => {
    // Chosen before the choice was also kept in a cookie.
    let before: string | null = null;
    try { before = localStorage.getItem(companyStorageKey); } catch { /* Nothing was kept. */ }
    if (before && !document.cookie.includes(`${companyStorageKey}=`) && companies.some((company) => company.id === before)) openCompany(before, window.location.pathname + window.location.search);
  }, [companies]);
  return <AuthFrame title="Choose a company" description="You belong to more than one. You can switch later in the side panel." footer="" options={<button type="button" data-action="secondary" onClick={() => void leave()}>Sign out</button>}>
    <ul className="grid gap-2">{companies.map((company) => <li key={company.id}><button type="button" data-action="secondary" className="flex min-h-14 w-full items-center gap-3 rounded-lg px-4 text-start" onClick={() => openCompany(company.id, window.location.pathname + window.location.search)}>
      <Building2 aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{company.name}</span><span className="block text-xs text-muted-foreground">{roleLabel[company.role]}</span></span></button></li>)}</ul>
  </AuthFrame>;
}

function NoCompany({ email }: { email: string }) {
  return <AuthFrame title="You are not in a company yet" description={`${email} is not part of a company here, or was removed from one. Open the link in your invitation, or ask an admin to invite you.`} footer="">
    <button type="button" data-action="primary" onClick={() => void leave()}>Sign out</button>
  </AuthFrame>;
}

const inside = (path: string, href: string) => href === '/' ? path === '/' : href === '/settings/profile' ? path.startsWith('/settings') : path === href || path.startsWith(`${href}/`);

function Shell({ viewer, children }: { viewer: Viewer; children: ReactNode }) {
  const path = usePathname(), [target, setTarget] = useState<string | null>(null), [shown, setShown] = useState(path), [signingOut, setSigningOut] = useState(false);
  // Set while drawing, before any part of the page asks the server for something.
  workIn(viewer.company.id);
  if (shown !== path) { setShown(path); setTarget(null); }
  useEffect(() => { const back = () => setTarget(null); window.addEventListener('popstate', back); return () => window.removeEventListener('popstate', back); }, []);
  useEffect(() => {
    // Somebody comes back to the tab after a while: what they see is read again.
    let left = 0;
    const seen = () => { if (document.visibilityState === 'hidden') left = Date.now(); else if (left && Date.now() - left > 60_000) void changed(); };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, []);
  // The next page takes a moment: the logo stands in for the old one. A fast page never shows it.
  const [late, setLate] = useState<string | null>(null), slow = target !== null && late === target, within = path.startsWith('/settings') && Boolean(target?.startsWith('/settings'));
  useEffect(() => { if (!target) return; const handle = setTimeout(() => setLate(target), 140); return () => { clearTimeout(handle); setLate(null); }; }, [target]);
  const waiting = useData<{ total: number }>(reviews(viewer) ? '/api/review?state=submitted&pageSize=1' : null).data?.total;

  const items: Destination[] = [{ href: '/', label: 'Timesheet', icon: Table2 },
    ...(reviews(viewer) ? [{ href: '/approvals', label: 'Approvals', icon: ClipboardCheck, count: waiting || undefined }] : []),
    { href: '/reports', label: 'Reports', icon: ChartColumn }, ...(viewer.member.role === 'member' ? [] : [{ href: '/projects', label: 'Projects', icon: Folder }])];
  const manage: Destination[] = [{ href: '/settings/profile', label: 'Settings', icon: Settings }];
  const here = target ?? path, page = [...items, ...manage].find((item) => inside(here, item.href));
  const part = settingsMenu(viewer.member.role).flatMap((group) => group.items).find((item) => item.href === here);
  const crumbs = !page ? [{ label: 'Page not found' }] : here.startsWith('/settings') ? [{ label: 'Settings', href: '/settings/profile' }, { label: part?.label ?? 'Page not found' }] : [{ label: 'Workspace' }, { label: page.label }];

  async function signOut() {
    setSigningOut(true);
    if (await leave()) return;
    setSigningOut(false); say('You are still signed in, the server could not be reached. Try again.', { problem: true });
  }
  const go = (href: string) => { const next = new URL(href, window.location.href).pathname; setTarget(next === path ? null : next); };
  const menu = viewer.companies.length > 1 ? <DropdownMenu.Portal><DropdownMenu.Content data-motion="popup" data-side-menu="" align="start" sideOffset={6} collisionPadding={8} className={menuPanel}>
    <DropdownMenu.Label className="px-2.5 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">Your companies</DropdownMenu.Label>
    {viewer.companies.map((company) => <DropdownMenu.Item key={company.id} className={`${menuRow} data-[highlighted]:bg-accent`} onSelect={() => { if (company.id !== viewer.company.id) openCompany(company.id); }}>
      <span className="min-w-0 flex-1 truncate">{company.name}</span>{company.id === viewer.company.id && <Check aria-label="Open now" />}</DropdownMenu.Item>)}
  </DropdownMenu.Content></DropdownMenu.Portal> : undefined;

  return <Coming value={{ target, slow, go }}><TimerControl><AppShell link={PageLink} brand={{ name: productName, href: '/', mark: <ProductIcon /> }} workspace={{ name: viewer.company.name, logo: viewer.logo, menu }} lead={(rail) => <RecordTime rail={rail} />} groups={[{ caption: 'Workspace', items }]} manage={manage}
    account={{ page: { href: '/settings/profile', label: 'Profile' }, id: viewer.member.id, name: viewer.user.name, role: roleLabel[viewer.member.role], email: viewer.user.email, signOut: () => void signOut(), signingOut }}
    current={page?.href ?? ''} crumbs={crumbs} headerEnd={<HeaderTimer />} onNavigate={(_, href) => go(href)}>
    <PageEnter page={path.startsWith('/settings') ? '/settings' : path}><div className={slow && !within ? 'hidden' : 'contents'}>{children}</div></PageEnter>{slow && !within && <PageLoader />}
    <Toast />
  </AppShell></TimerControl></Coming>;
}

export function NotFoundPage() {
  return <PageNotice title="Page not found" action={<Button asChild><Link href="/">Open the timesheet</Link></Button>}>This page does not exist or has moved.</PageNotice>;
}
