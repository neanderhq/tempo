'use client';
import { useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Search, SearchX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Empty } from '@/components/ui/display';
import { Input } from '@/components/ui/input';
import { BesideTabs } from '@/components/ui/page-tabs';

/** The one row above a list: its filters first, the search at the right end. On a page with tabs it stands beside them. */
export function ListTools({ children, search }: { children?: ReactNode; search?: { label: string; value: string; onChange: (text: string) => void } }) {
  const tabs = useContext(BesideTabs), tools = <div role="search" data-list-tools="" className={tabs === undefined ? 'mb-4' : undefined}>{children && <div data-list-filters="">{children}</div>}
    {search && <label data-list-search="" className="relative"><span className="sr-only">{search.label}</span><Search aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 my-auto size-4 text-muted-foreground" />
      <Input type="search" value={search.value} onChange={(event) => search.onChange(event.target.value)} placeholder={search.label} className="ps-9" /></label>}
  </div>;
  return tabs === undefined ? tools : tabs.place && createPortal(tools, tabs.place);
}
/** The first column's name with how many rows the list has. */
export function Counted({ children, count }: { children: ReactNode; count: number }) {
  return <span className="inline-flex items-center gap-2">{children}<span data-count-badge="">{count}</span></span>;
}
export function NothingFound({ what, clear }: { what: string; clear: () => void }) {
  return <Empty icon={SearchX} title={`No matching ${what}`} action={<Button type="button" variant="secondary" onClick={clear}>Clear filters</Button>}>Try another search or other filters.</Empty>;
}
export function Pager({ label, page, pages, go }: { label: string; page: number; pages: number; go: (page: number) => void }) {
  if (pages < 2) return null;
  return <nav aria-label={label} className="mt-4 flex items-center justify-end gap-2 text-muted-foreground"><p className="me-2">Page {page} of {pages}</p>
    <Button type="button" variant="secondary" disabled={page <= 1} onClick={() => go(page - 1)}>Previous</Button>
    <Button type="button" variant="secondary" disabled={page >= pages} onClick={() => go(page + 1)}>Next</Button></nav>;
}
const size = 25;
/** Cuts a list that is already here into pages. A shorter list falls back to its last page. */
export function usePages<T>(rows: readonly T[]) {
  const [wanted, go] = useState(1), pages = Math.max(1, Math.ceil(rows.length / size)), page = Math.min(wanted, pages);
  return { shown: rows.slice((page - 1) * size, page * size), page, pages, go };
}
export const matches = (text: string, ...words: (string | null | undefined)[]) => { const wanted = text.trim().toLowerCase(); return !wanted || words.join(' ').toLowerCase().includes(wanted); };
