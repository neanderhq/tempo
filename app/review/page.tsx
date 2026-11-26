import type { Metadata } from 'next';
import ReviewView from '../components/review-view';

export const metadata: Metadata = { title: 'Review queues' };

export default function Page() {
  return <ReviewView />;
}
