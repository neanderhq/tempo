'use client';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ApiError, apiRequest } from './client-api';

// What the pages read. One answer per address is kept, so a page that was open before shows at once and is checked again quietly.
type Kept = { data?: unknown; error?: Error; at: number };
const store = new Map<string, Kept>(), users = new Map<string, number>(), running = new Map<string, number>();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
let ticket = 0;

async function load(url: string) {
  // Only the newest question for an address may answer, so a slow old answer never replaces a new one.
  const mine = ++ticket;
  running.set(url, mine);
  try {
    const data = await apiRequest<unknown>(url);
    if (running.get(url) !== mine) return;
    store.set(url, { data, at: Date.now() });
  } catch (error) {
    if (running.get(url) !== mine) return;
    if (error instanceof ApiError && error.status === 401) {
      window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      return;
    }
    store.set(url, { ...store.get(url), error: error as Error, at: Date.now() });
  }
  running.delete(url);
  tell();
}

/** What a save already answered, so the page shows it at once. A question that is still on its way no longer counts. */
export function put(url: string, data: unknown) { running.delete(url); store.set(url, { data, at: Date.now() }); tell(); }

// Other windows of the app on this computer hear that something was saved here.
const windows = typeof window === 'undefined' || typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('tempo.changed');
export function onOtherWindow(listener: () => void) { windows?.addEventListener('message', listener); return () => windows?.removeEventListener('message', listener); }
/** Something was saved: everything on the page is read again, and what other pages kept is forgotten. */
export function changed() { windows?.postMessage(null); return readAgain(); }
/** The same without telling other windows, for what happened somewhere else. */
export async function readAgain() {
  for (const url of [...store.keys()]) if (!users.get(url)) store.delete(url);
  await Promise.all([...users].filter(([, count]) => count > 0).map(([url]) => load(url)));
}
/** Fetches ahead, for a page somebody is about to open. */
export function warm(url: string) { if (!store.has(url) && !running.has(url)) void load(url); }

/** `data` is undefined only until the first answer. With another address the old answer stays, marked `stale`, until the new one is here. */
export function useData<T>(url: string | null) {
  const kept = useSyncExternalStore(subscribe, () => url ? store.get(url) : undefined, () => undefined);
  const [last, setLast] = useState<T>();
  const now = kept?.data as T | undefined;
  if (now !== undefined && now !== last) setLast(now);
  useEffect(() => {
    if (!url) return;
    users.set(url, (users.get(url) ?? 0) + 1);
    const before = store.get(url);
    if (!before || before.error || Date.now() - before.at > 1500) void load(url);
    return () => { users.set(url, (users.get(url) ?? 1) - 1); };
  }, [url]);
  const reload = useCallback(() => { if (url) { const { data } = store.get(url) ?? {}; if (data === undefined) { store.delete(url); tell(); } return load(url); } return Promise.resolve(); }, [url]);
  return { data: now ?? (url ? last : undefined), error: kept?.error, stale: now === undefined && last !== undefined, reload };
}
