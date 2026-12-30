import type { Metadata } from 'next';
import { titled } from '../lib/page-title';
import { NewPassword } from './new-password';

export const metadata: Metadata = { ...titled('Choose a new password'), referrer: 'no-referrer' };
export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string | string[]; error?: string | string[] }> }) {
  const params = await searchParams;
  return <NewPassword token={typeof params.token === 'string' && params.error !== 'INVALID_TOKEN' ? params.token : null} />;
}
