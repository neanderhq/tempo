import type { Metadata } from 'next';
import InviteAccept from '../../components/invite-accept';

export const metadata: Metadata = { title: 'Accept invitation', referrer: 'no-referrer' };

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <InviteAccept token={token} />;
}
