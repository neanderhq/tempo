import type { Metadata } from 'next';
import JobsView from '../components/jobs-view';

export const metadata: Metadata = { title: 'Email & jobs' };

export default function Page() {
  return <JobsView />;
}
