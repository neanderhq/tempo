import { titled } from '../lib/page-title';
import { SignIn } from './sign-in';

export const metadata = titled('Sign in');
export default async function Page({ searchParams }: { searchParams: Promise<{ reset?: string; forgot?: string }> }) {
  const { reset, forgot } = await searchParams;
  return <SignIn changed={reset === 'complete'} forgot={forgot !== undefined} />;
}
