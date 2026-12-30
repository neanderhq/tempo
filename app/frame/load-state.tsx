'use client';
import { createContext, useLayoutEffect, useRef } from 'react';
import { CloudOff } from 'lucide-react';
import { LogoLoader } from '@/components/house/loader';
import { ProductIcon } from '@/components/house/shell';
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
/** The product's logo as a round mark, for the loader. */
export const loaderMark = <span className="grid size-full place-items-center bg-[var(--product-mark)] text-white [&>svg]:size-1/2"><ProductIcon /></span>;
let left = -Infinity;
/** The logo while a page or a record loads, in the middle of the content area where there is room. `small` is for a window. */
export function PageLoader({ label = 'Loading', small = false }: { label?: string; small?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const own = box.current!, main = own.closest<HTMLElement>('main');
    // Every loader beats on the same clock, so one that takes over from another goes on instead of starting again.
    for (const motion of own.getAnimations({ subtree: true })) if (motion.effect?.getTiming().iterations === Infinity) motion.startTime = 0;
    if (performance.now() - left < 100) for (let part: HTMLElement | null = own; part && part !== main; part = part.parentElement) for (const motion of part.getAnimations()) motion.finish();
    const place = () => {
      let top = 0;
      for (let part: HTMLElement | null = own; part && part !== main; part = part.offsetParent as HTMLElement | null) top += part.offsetTop - (part.offsetParent === main?.offsetParent ? main?.offsetTop ?? 0 : 0);
      own.style.height = `${Math.max(144, window.innerHeight - (main?.offsetTop ?? 0) - 2 * top)}px`;
    };
    // What stands above it can still grow, such as filters that come a moment later.
    const sizes = new ResizeObserver(place);
    if (!small) { place(); window.addEventListener('resize', place); if (main) sizes.observe(main); }
    return () => { left = performance.now(); sizes.disconnect(); window.removeEventListener('resize', place); };
  }, [small]);
  return <div ref={box} data-page-loader="" className={`grid place-items-center ${small ? 'min-h-48' : 'min-h-36'}`}><LogoLoader label={label} size={small ? 'small' : 'default'} mark={loaderMark} /></div>;
}
/** The page that is on its way and whether it takes a moment, for a frame that stays while only its part changes. */
export const Coming = createContext<{ target: string | null; slow: boolean; go: (href: string) => void }>({ target: null, slow: false, go: () => {} });
