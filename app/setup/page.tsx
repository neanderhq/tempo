import type { Metadata } from 'next';
import SetupView from '../components/setup-view';

export const metadata: Metadata = { title: 'Set up Neander Time Tracking', referrer: 'no-referrer' };

export default function Page() {
  return <SetupView />;
}
