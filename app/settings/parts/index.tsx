'use client';
import { type ComponentType } from 'react';
import { LockKeyhole } from 'lucide-react';
import { Empty } from '@/components/ui/display';
import { settingsMenu, settingsParts, type SettingsPart } from '../../frame/settings-menu';
import { useViewer } from '../../frame/viewer';
import { AuditLog } from './audit';
import { Backup } from './backup';
import { EmailDelivery } from './email';
import { General, Reminders } from './workspace';
import { Import } from './import';
import { People } from './people';
import { Teams } from './teams';
import { Appearance, Devices, Notifications, Password, Profile } from './you';

const parts: Record<SettingsPart, ComponentType> = { profile: Profile, password: Password, devices: Devices, notifications: Notifications, appearance: Appearance, general: General, people: People, teams: Teams, reminders: Reminders, import: Import, email: EmailDelivery, audit: AuditLog, backup: Backup };
export function SettingsParts({ part }: { part: SettingsPart }) {
  const { member } = useViewer(), Part = parts[part];
  if (!settingsMenu(member.role).some((group) => group.items.some((item) => item.part === part))) return <div data-panel=""><Empty icon={LockKeyhole} title={`${part === 'people' ? 'Only managers and admins' : 'Only admins'} can open ${settingsParts[part]}`}>Ask an admin of your company if you need something changed here.</Empty></div>;
  return <Part />;
}
