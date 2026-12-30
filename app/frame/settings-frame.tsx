'use client';
import { useContext, useEffect, useRef, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Bell, CircleUserRound, Database, History, KeyRound, LockKeyhole, Mail, MonitorSmartphone, Settings2, SunMoon, Upload, Users, UsersRound, type LucideIcon } from 'lucide-react';
import { PageHeading } from '@/components/house/app-shell';
import { SlideMark } from '@/components/house/motion';
import { Coming, PageLoader } from './load-state';
import { PageLink } from './page-link';
import { settingsMenu, type SettingsPart } from './settings-menu';
import { useViewer } from './viewer';

const icons: Record<SettingsPart, LucideIcon> = { profile: CircleUserRound, password: KeyRound, devices: MonitorSmartphone, notifications: Bell, appearance: SunMoon, general: Settings2, people: Users, teams: UsersRound, reminders: LockKeyhole, import: Upload, email: Mail, audit: History, backup: Database };

/** The Settings title and menu. It stays in place while the parts beside it change. */
export function SettingsFrame({ children }: { children: ReactNode }) {
  const { member } = useViewer(), path = usePathname(), { target, slow } = useContext(Coming), current = target?.startsWith('/settings') ? target : path, menu = useRef<HTMLElement>(null);
  // An old address: clients and projects stood in Settings before.
  const router = useRouter();
  useEffect(() => { if (window.location.hash === '#clients-projects') router.replace('/projects'); }, [router]);
  // On a phone the menu is one line that scrolls: bring the open part into view.
  useEffect(() => {
    const nav = menu.current, track = nav?.firstElementChild;
    if (!nav || !track) return;
    const sizes = new ResizeObserver(() => {
      const on = nav.querySelector<HTMLElement>('[aria-current=page]');
      if (on && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2;
    });
    sizes.observe(nav); for (const group of track.children) sizes.observe(group);
    return () => sizes.disconnect();
  }, [current]);
  return <>
    <PageHeading title="Settings" description={member.role === 'member' ? 'Your account and how the app looks.' : 'Your account, and how this workspace runs.'} />
    <div className="flex flex-col gap-6 min-[1101px]:flex-row min-[1101px]:gap-8">
      <nav ref={menu} aria-label="Settings" data-stick="" data-settings-menu="" className="shrink-0 min-[1101px]:w-[206px]">
        <div data-slide-track="" className="relative flex gap-1 max-[1101px]:w-max max-[1101px]:px-6 max-[901px]:px-4 min-[1101px]:flex-col">
          <SlideMark className="rounded-lg bg-[var(--nav-active)]" />
          {settingsMenu(member.role).map((group, index) => <div key={group.caption} role="group" aria-label={group.caption} className={`flex gap-1 min-[1101px]:flex-col min-[1101px]:gap-0.5 ${index ? 'min-[1101px]:mt-4' : ''}`}>
            <p aria-hidden="true" className="px-3 pb-1 text-xs font-medium text-muted-foreground max-[1101px]:hidden">{group.caption}</p>
            {group.items.map((item) => {
              const Icon = icons[item.part];
              return <PageLink key={item.href} href={item.href} scroll={false} aria-current={current === item.href ? 'page' : undefined}
                className="relative flex min-h-9 items-center gap-2.5 rounded-lg px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground aria-[current=page]:text-foreground max-md:min-h-11 min-[1101px]:not-aria-[current=page]:hover:bg-accent"><Icon aria-hidden="true" className="size-4 shrink-0" />{item.label}</PageLink>;
            })}
          </div>)}
        </div>
      </nav>
      <div className="min-w-0 flex-1"><div className={slow ? 'hidden' : 'contents'}>{children}</div>{slow && <PageLoader />}</div>
    </div>
  </>;
}
