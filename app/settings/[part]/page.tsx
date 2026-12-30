import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { settingsParts, type SettingsPart } from '../../frame/settings-menu';
import { titled } from '../../lib/page-title';
import { SettingsParts } from '../parts';

type Props = { params: Promise<{ part: string }> };
const known = (part: string): part is SettingsPart => Object.hasOwn(settingsParts, part);
export async function generateMetadata({ params }: Props): Promise<Metadata> { const { part } = await params; return titled(known(part) ? settingsParts[part] : 'Page not found'); }
export default async function SettingsPartPage({ params }: Props) {
  const { part } = await params;
  if (!known(part)) notFound();
  return <SettingsParts part={part} />;
}
