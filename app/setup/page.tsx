import type { Metadata } from 'next';
import { titled } from '../lib/page-title';
import { Setup } from './setup';

export const metadata: Metadata = { ...titled('Set up'), referrer: 'no-referrer' };
export default function Page() { return <Setup />; }
