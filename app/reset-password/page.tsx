import type { Metadata } from 'next';
import ResetPasswordView from '../components/reset-password-view';

export const metadata: Metadata = { title: 'Choose a new password' };

export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string | string[]; error?: string | string[] }> }) {
  const params = await searchParams;
  const token = typeof params.token === 'string' ? params.token : null;
  const invalidLink = params.error === 'INVALID_TOKEN';
  return <ResetPasswordView token={token} invalidLink={invalidLink} />;
}
