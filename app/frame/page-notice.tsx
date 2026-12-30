'use client';
import type { ReactNode } from 'react';
import { ProductIcon } from '@/components/house/shell';
import { TabTitle } from './tab-title';

/** One calm message in place of a page, inside the frame or on its own. */
export function PageNotice({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <div className="grid min-h-[calc(100dvh-160px)] place-items-center px-4 py-10"><TabTitle page={title} /><div className="grid max-w-md justify-items-center gap-2 text-center">
    <span data-brand-mark="" aria-hidden="true" className="mb-2 grid size-11 place-items-center rounded-full bg-[var(--product-mark)] text-white [&>svg]:size-6"><ProductIcon /></span>
    <h1 className="text-2xl leading-8 font-semibold tracking-tight">{title}</h1><p className="text-muted-foreground">{children}</p>{action && <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div>}</div></div>;
}
