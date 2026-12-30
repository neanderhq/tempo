'use client';
import { useState } from 'react';
import { SettingRow } from '@/components/house/setting-row';
import { SearchSelect, type Choice } from '@/components/ui/search-select';
import { Select, type Option } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { errorMessage } from '../lib/client-api';
import { say } from './toast';

/** Shows the new choice at once, saves it, and goes back to the old one when that did not work. */
function useSaving<T>(value: T, save: (next: T) => Promise<unknown>) {
  const [draft, setDraft] = useState<{ next: T }>(), [error, setError] = useState('');
  async function change(next: T) {
    if (draft || next === value) return;
    setDraft({ next }); setError('');
    try { await save(next); say('Saved'); } catch (failure) { setError(errorMessage(failure, 'This could not be saved. Try again.').replace(' What you entered is still here.', '')); }
    setDraft(undefined);
  }
  return { shown: draft ? draft.next : value, busy: Boolean(draft), error: error || undefined, change };
}
type Row<T> = { id: string; label: string; help?: string; value: T; save: (next: T) => Promise<unknown>; disabled?: boolean };

export function SavingSwitch({ id, label, help, value, save, disabled }: Row<boolean>) {
  const { shown, busy, error, change } = useSaving(value, save);
  return <SettingRow id={id} label={label} help={help} error={error} control="switch"><Switch id={id} aria-describedby={help ? `${id}-help` : undefined} aria-busy={busy} disabled={disabled} checked={shown} onCheckedChange={(next) => void change(next)} /></SettingRow>;
}
/** One choice from a short list. More than eight choices get a search. */
export function SavingChoice({ id, label, help, value, save, options, disabled, warning, placeholder }: Row<string> & { options: (Option & Choice)[]; warning?: string; placeholder?: string }) {
  const { shown, error, change } = useSaving(value, save);
  return <SettingRow id={id} label={label} help={help} error={error ?? warning} control="field"><div data-saves-itself="" className="w-full sm:w-72">{options.length > 8
    ? <SearchSelect id={id} label={label} value={shown} onPick={(next) => void change(next)} options={options} disabled={disabled} placeholder={placeholder} />
    : <Select id={id} aria-label={label} value={shown} onValueChange={(next) => void change(next)} options={options} disabled={disabled} />}</div></SettingRow>;
}
