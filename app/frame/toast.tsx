'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { Check, CircleAlert, X } from 'lucide-react';

type More = { /** Offers the way back. */ undo?: () => void; /** One thing to do next. */ next?: { label: string; run: () => void }; /** Something did not work: it stays longer. */ problem?: boolean; /** Offers to do it once more. It stays until somebody has read it. */ again?: () => void };
type Said = More & { text: string; id: number } | null;
let said: Said = null;
const listeners = new Set<() => void>();
const set = (next: Said) => { said = next; listeners.forEach(listener => listener()); };
/** A short confirmation at the bottom of the window. */
export const say = (text: string, more: More = {}) => set({ ...more, text, id: (said?.id ?? 0) + 1 });

export function Toast() {
  const now = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => said, () => null);
  useEffect(() => { if (!now || now.again) return; const timer = setTimeout(() => set(null), now.problem ? 12000 : now.undo || now.next ? 8000 : 3000); return () => clearTimeout(timer); }, [now]);
  return <div role="status" data-toast-place="" className="pointer-events-none fixed inset-x-0 z-[70] flex justify-center px-4">
    {now && <p key={now.id} data-toast="" data-content-enter="" className="flex items-center gap-2 rounded-lg border border-edge bg-popover px-3.5 py-2 text-sm font-medium text-popover-foreground shadow-lg">{now.problem ? <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" /> : <Check aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}<span className="max-w-xl [overflow-wrap:anywhere]">{now.text}</span>{now.undo && <button type="button" data-text-link="" className="pointer-events-auto relative ms-2 before:absolute before:-inset-3" onClick={() => { const { undo } = now; set(null); undo!(); }}>Undo</button>}{now.next && <button type="button" data-text-link="" className="pointer-events-auto relative ms-2 whitespace-nowrap before:absolute before:-inset-3" onClick={() => { const { next } = now; set(null); next!.run(); }}>{now.next.label}</button>}{now.again && <><button type="button" data-text-link="" className="pointer-events-auto relative ms-2 whitespace-nowrap before:absolute before:-inset-3" onClick={() => { const { again } = now; set(null); again!(); }}>Try again</button>
      <button type="button" aria-label="Close this message" className="pointer-events-auto relative ms-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground before:absolute before:-inset-2.5 hover:bg-accent hover:text-foreground" onClick={() => set(null)}><X aria-hidden="true" className="size-4" /></button></>}</p>}
  </div>;
}
