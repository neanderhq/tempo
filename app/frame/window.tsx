'use client';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { Dialog } from 'radix-ui';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AskToLeave, WindowBody } from '@/components/ui/dialog';
import { PendingLabel } from '@/components/house/motion';
import { Notice } from '@/components/ui/display';
import { errorMessage } from '../lib/client-api';

/** A window the page opens itself, from a row, a menu or its address. It asks before typed text is lost and stays while something is saved.
 *  `drawer` floats at the right, for a record or a longer form. */
export function Window({ open, onClose, title, description, status, drawer = false, wide = false, children }: {
  open: boolean; onClose: () => void; title: string; description?: ReactNode; status?: ReactNode; drawer?: boolean; wide?: boolean; children: ReactNode
}) {
  const [asking, setAsking] = useState(false), typed = useRef(false), content = useRef<HTMLDivElement>(null);
  useEffect(() => { typed.current = false; }, [open]);
  // A small form in a record that otherwise saves by itself is marked data-asks: what stands in it is not saved yet.
  const leave = () => { if (content.current?.querySelector('form[aria-busy=true]')) return; if (typed.current || [...content.current?.querySelectorAll<HTMLInputElement>('[data-asks] input') ?? []].some((input) => input.value.trim())) setAsking(true); else onClose(); };
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) leave(); }}><Dialog.Portal>
    <Dialog.Overlay data-motion="overlay" className="fixed inset-0 z-50 bg-black/50" />
    <Dialog.Content ref={content} data-slot="dialog-content" data-drawer={drawer ? '' : undefined} data-motion={drawer ? 'drawer' : 'dialog'} {...(description ? {} : { 'aria-describedby': undefined })}
      style={drawer ? { maxWidth: wide ? 760 : 600 } : undefined} onInput={(event) => { if (!(event.target as Element).closest('[data-saves-itself]')) typed.current = true; }} onReset={() => { typed.current = false; }}
      onEscapeKeyDown={(event) => { if (document.activeElement?.closest('[data-inline-text]')) event.preventDefault(); }}
      onOpenAutoFocus={(event) => {
        const box = event.currentTarget as HTMLElement; event.preventDefault();
        (box.querySelector<HTMLElement>('form [data-window-body] :is(input:not([type=hidden], [type=checkbox], [type=file]), [data-slot=select-trigger], textarea)') ?? box).focus();
      }}
      className="fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg flex-col overflow-hidden border border-edge bg-popover text-popover-foreground shadow-xl outline-none">
      <header className="flex shrink-0 items-start gap-4 border-b border-edge py-4 ps-6 pe-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><Dialog.Title className="text-base leading-6 font-semibold [overflow-wrap:anywhere]">{title}</Dialog.Title>{status}</div>
          {description && <Dialog.Description className="mt-0.5 text-sm text-muted-foreground">{description}</Dialog.Description>}
        </div>
        <Dialog.Close asChild><Button type="button" variant="ghost" size="icon" aria-label="Close" className="-my-1.5"><X aria-hidden="true" /></Button></Dialog.Close>
      </header>
      {children}
      <AskToLeave open={asking} onOpenChange={setAsking} onLeave={() => { typed.current = false; setAsking(false); onClose(); }} />
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}

/** The form inside a window: its fields, what went wrong, Cancel and one blue button. `save` throws the words to show and closes the window itself. */
export function WindowForm({ action, pending = 'Saving…', save, disabled, children }: { action: string; pending?: string; save: () => Promise<unknown>; disabled?: boolean; children: ReactNode }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function submit(event: FormEvent) {
    event.preventDefault(); event.stopPropagation();
    if (busy) return;
    setBusy(true); setError('');
    try { await save(); } catch (failure) { if (alive.current) setError(errorMessage(failure, 'This could not be saved. Try again.')); }
    if (alive.current) setBusy(false);
  }
  return <form noValidate aria-busy={busy} onSubmit={submit} onInput={() => setError('')} className="flex min-h-0 flex-1 flex-col">
    <WindowBody>{children}{error && <Notice tone="critical" role="alert">{error}</Notice>}</WindowBody>
    <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-edge px-6 py-4">
      <Dialog.Close asChild><Button type="button" variant="secondary">Cancel</Button></Dialog.Close>
      <Button type="submit" disabled={disabled} aria-disabled={busy}><PendingLabel busy={busy} label={action} pending={pending} /></Button>
    </footer>
  </form>;
}

/** One word in the address, such as the open record. Setting it can be undone with Back; clearing it goes back when this page set it. */
export function useAddress(name: string) {
  const search = useSearchParams(), path = usePathname(), value = search.get(name), pushed = useRef(false);
  const at = (next: string | null, more: Record<string, string | null> = {}) => {
    const query = new URLSearchParams(window.location.search);
    for (const [key, word] of Object.entries({ ...more, [name]: next })) if (word) query.set(key, word); else query.delete(key);
    return path + (query.size ? `?${query}` : '');
  };
  return {
    value,
    open(next: string) { pushed.current = true; window.history.pushState(null, '', at(next)); },
    close() { if (pushed.current) { pushed.current = false; window.history.back(); } else window.history.replaceState(null, '', at(null)); },
    /** Without a step of its own in the history: a filter, a tab, a week. */
    set(next: string | null, more?: Record<string, string | null>) { window.history.replaceState(null, '', at(next, more)); },
  };
}
