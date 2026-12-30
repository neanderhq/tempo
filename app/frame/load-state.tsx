'use client';
import { CloudOff } from 'lucide-react';
import { PageSkeleton, Shimmer } from '@/components/house/motion';
import { Button } from '@/components/ui/button';
import { Empty, Notice } from '@/components/ui/display';
import { errorMessage } from '../lib/client-api';

/** Something could not be read. Never an empty list or a zero in its place. */
export function LoadFailed({ what, error, retry }: { what: string; error: unknown; retry: () => unknown }) {
  return <div data-panel="" role="alert"><Empty icon={CloudOff} title={`${what} could not be loaded`} action={<Button type="button" variant="secondary" onClick={() => void retry()}>Try again</Button>}>{errorMessage(error, 'Check your connection.').replace(' What you entered is still here.', '')}</Empty></div>;
}
/** The list is still here, but it could not be brought up to date. */
export function StaleNote({ error, retry }: { error?: Error; retry: () => unknown }) {
  if (!error) return null;
  return <Notice tone="warning" role="alert" className="mb-4">This may be out of date, the newest version could not be loaded. <button type="button" data-text-link="" onClick={() => void retry()}>Try again</button></Notice>;
}
const widths = ['w-2/5', 'w-3/5', 'w-1/2', 'w-2/3', 'w-2/5', 'w-1/2', 'w-3/5', 'w-2/3'];
/** Grey lines in the shape of a list. */
export function ListSkeleton({ label = 'Loading', rows = 6, tools = false }: { label?: string; rows?: number; tools?: boolean }) {
  return <PageSkeleton label={label}>{tools && <Shimmer className="mb-4 h-9 w-80 max-w-full rounded-lg" />}<div data-panel="" className="divide-y divide-edge">{widths.slice(0, rows).map((width, key) => <div key={key} className="px-6 py-4"><Shimmer className={`h-5 rounded-md ${width}`} /></div>)}</div></PageSkeleton>;
}
