// The pages somebody can come back to after signing in. Settings parts are listed in frame/settings-menu.ts.
const pages = ['/approvals', '/reports', '/projects', ...['profile', 'password', 'devices', 'notifications', 'appearance', 'general', 'people', 'teams', 'reminders', 'import', 'email', 'audit', 'backup'].map((part) => `/settings/${part}`)];

/** Where to go after signing in: one of this app's own pages with its filters, or an invitation. Anything else opens the timesheet. */
export function nextPage(asked: string | null): string {
  const base = 'http://app.invalid';
  if (!asked?.startsWith('/') || !URL.canParse(asked, base)) return '/';
  const { origin, pathname, search, hash } = new URL(asked, base);
  if (origin !== base) return '/';
  const token = /^\/invite\/([\w-]+)$/.exec(pathname)?.[1];
  if (token) return `/invite/${encodeURIComponent(token)}#${hash.slice(1)}`;
  return `${pages.find((page) => page === pathname) ?? '/'}?${pathname === '/' || pages.includes(pathname) ? search.slice(1) : ''}`.replace(/\?$/, '');
}
