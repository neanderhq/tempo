import type { Metadata } from 'next';
import AuditView from '../components/audit-view';

export const metadata: Metadata = { title: 'Audit log' };

export default function Page() {
  return <AuditView />;
}
