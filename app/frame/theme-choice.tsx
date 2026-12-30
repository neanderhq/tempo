'use client';
import { useSyncExternalStore } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { ChoiceCards } from '@/components/house/choice-cards';
import { themeKey } from '@/components/house/theme';

const options = [
  { value: 'system', label: 'Same as computer', note: 'Follows your device', icon: Monitor },
  { value: 'light', label: 'Light', note: 'Always light', icon: Sun },
  { value: 'dark', label: 'Dark', note: 'Always dark', icon: Moon },
];
const saved = () => { try { return localStorage.getItem(themeKey) || 'system'; } catch { return 'system'; } };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  // The account menu changes the same choice, on this page or in another tab.
  const watch = new MutationObserver(listener);
  watch.observe(document.documentElement, { attributeFilter: ['class'] });
  listeners.add(listener); window.addEventListener('storage', listener);
  return () => { watch.disconnect(); listeners.delete(listener); window.removeEventListener('storage', listener); };
};

export function ThemeChoice() {
  const value = useSyncExternalStore(subscribe, saved, () => 'system');
  function change(next: string) {
    const apply = () => { document.documentElement.classList.toggle('dark', next === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : next === 'dark'); };
    try { if (next === 'system') localStorage.removeItem(themeKey); else localStorage.setItem(themeKey, next); } catch { /* Keep it for this visit. */ }
    listeners.forEach(listener => listener());
    if (typeof document.startViewTransition !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) apply();
    else document.startViewTransition(apply);
  }
  return <ChoiceCards legend="Theme" options={options} value={value} onChange={change} />;
}
