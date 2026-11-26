import type { Metadata } from 'next';
import InvitationsView from '../components/invitations-view';

export const metadata: Metadata = { title: 'Invitations' };

export default function Page() {
  return <InvitationsView />;
}
