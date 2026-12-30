'use client';

import { KeyboardEvent, useId, useMemo, useRef, useState } from 'react';
import { Popover } from 'radix-ui';
import { Check, ChevronDown } from 'lucide-react';
import { allZones, zoneOffset } from '../lib/zone';
import { isValidTimezone } from '../lib/validation';

const plain = (text: string) => text.toLowerCase().replace(/[_/\s]+/g, ' ').trim();

/** One time zone from the full list, found by typing a city or a region. Only names on the list can be chosen. */
export function ZonePicker({ id, label, value, onChange, empty, disabled }: {
  id?: string; label: string; value: string; onChange: (zone: string) => void;
  /** Offers "none of my own" with these words, such as "Same as the company (Europe/Rome)". */ empty?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null), listId = useId();
  const zones = useMemo(() => open ? allZones().map((zone) => ({ zone, words: plain(zone), offset: zoneOffset(zone) })) : [], [open]);
  const wanted = plain(query);
  const found = [...(empty && !wanted ? [{ zone: '', words: '', offset: '' }] : []), ...zones.filter((item) => wanted.split(' ').every((word) => item.words.includes(word) || item.offset.toLowerCase().includes(word)))];
  const known = !value || isValidTimezone(value);
  function choose(zone: string) { onChange(zone); setOpen(false); }
  function move(next: number) {
    const index = Math.max(0, Math.min(found.length - 1, next));
    setAt(index);
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }
  function keys(event: KeyboardEvent) {
    if (event.key === 'ArrowDown') { event.preventDefault(); move(at + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); move(at - 1); }
    else if (event.key === 'Enter') { event.preventDefault(); if (found[at]) choose(found[at].zone); }
  }
  return <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); if (next) { setQuery(''); setAt(0); } }}>
    <Popover.Trigger asChild>
      <button id={id} type="button" disabled={disabled} data-slot="select-trigger" data-zone-picker="" aria-label={`${label}: ${value ? value.replaceAll('_', ' ') : empty ?? 'not chosen'}`} aria-invalid={known ? undefined : true}>
        <span>{value ? value.replaceAll('_', ' ') : empty ?? 'Choose a time zone'}</span><ChevronDown aria-hidden="true" />
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content data-zone-list="" data-motion="popup" align="start" sideOffset={6} collisionPadding={12} aria-label={label}>
        <input autoFocus value={query} placeholder="Search a city or region" aria-label="Search time zones" role="combobox" aria-expanded="true" aria-controls={listId}
          aria-activedescendant={found[at] ? `${listId}-${at}` : undefined} autoComplete="off" spellCheck={false} onChange={(event) => { setQuery(event.target.value); setAt(0); }} onKeyDown={keys} />
        <div ref={list} id={listId} role="listbox" aria-label={label}>
          {found.map((item, index) => <div key={item.zone || 'none'} id={`${listId}-${index}`} role="option" aria-selected={item.zone === value} data-active={index === at || undefined} onPointerMove={() => setAt(index)} onClick={() => choose(item.zone)}>
            <span>{item.zone ? item.zone.replaceAll('_', ' ') : empty}</span><small>{item.offset}</small>{item.zone === value && <Check aria-hidden="true" />}
          </div>)}
          {!found.length && <p>No time zone matches “{query}”. Try a bigger city nearby.</p>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
