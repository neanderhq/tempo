'use client';
import { useContext, type ComponentProps } from 'react';
import Link from 'next/link';
import { Coming } from './load-state';

/** A link to another page of the app. The page comes ahead, so a click shows it at once. */
export function PageLink({ onClick, ...props }: ComponentProps<typeof Link>) {
  const { go } = useContext(Coming);
  return <Link prefetch {...props} onClick={(event) => {
    onClick?.(event);
    if (!event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) go(String(props.href));
  }} />;
}
