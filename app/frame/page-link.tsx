'use client';
import type { ComponentProps } from 'react';
import Link from 'next/link';

/** A link to another page of the app. The page comes ahead, so a click shows it at once. */
export function PageLink(props: ComponentProps<typeof Link>) { return <Link prefetch {...props} />; }
