import type { Metadata } from 'next';
import { titled } from '../../lib/page-title';
import { Join } from './join';

export const metadata: Metadata = { ...titled('Invitation'), referrer: 'no-referrer' };
export default async function Page({ params }: { params: Promise<{ token: string }> }) { return <Join token={(await params).token} />; }
