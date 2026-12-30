import type { Role } from '../lib/viewer-types';

export const settingsParts = {
  profile: 'Profile', password: 'Password', devices: 'Devices', notifications: 'Notifications', appearance: 'Appearance',
  general: 'General', people: 'People', teams: 'Teams', reminders: 'Reminders & lock', import: 'Import', email: 'Email delivery', audit: 'Audit log', backup: 'Backup',
} as const;
export type SettingsPart = keyof typeof settingsParts;
const own: SettingsPart[] = ['profile', 'password', 'devices', 'notifications', 'appearance'];
const workspace: SettingsPart[] = ['general', 'people', 'teams', 'reminders', 'import', 'email', 'audit', 'backup'];

/** What this person finds in Settings. The server checks access itself; this only decides what is listed. */
export function settingsMenu(role: Role): { caption: string; items: { part: SettingsPart; href: string; label: string }[] }[] {
  const list = (parts: SettingsPart[]) => parts.map((part) => ({ part, href: `/settings/${part}`, label: settingsParts[part] }));
  const you = { caption: 'You', items: list(own) };
  if (role === 'member') return [you];
  return [you, { caption: 'Workspace', items: list(role === 'admin' ? workspace : ['people']) }];
}
