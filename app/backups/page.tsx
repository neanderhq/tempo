import type { Metadata } from 'next';
import BackupsView from '../components/backups-view';
export const metadata: Metadata = { title: 'Backup & restore' };
export default function Page() { return <BackupsView />; }
