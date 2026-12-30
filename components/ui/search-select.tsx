"use client"

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react"
import { Check, ChevronDown, Search } from "lucide-react"
import { InitialsAvatar } from "../house/initials-avatar"
import { cn } from "../../lib/utils"
import { Input } from "./input"
import { Popover, PopoverContent, PopoverTrigger } from "./popover"

export type Choice = { value: string; label: string; /** A second, quiet line: an email address, a client. It is searched too. */ detail?: string; /** Shows their picture. */ person?: boolean }
const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[_/\s]+/g, " ").trim()

/** A search on top of a list, by name and by the quiet line. An option without a value stays on top. The arrow keys move, Enter chooses. */
export function SearchList({ label, value, onPick, options, hint = "Search", nothing, beside = false, focus = false }: {
  label: string; value: string; onPick: (value: string) => void; options: readonly Choice[]; hint?: string
  /** What an empty list says when nothing was typed. */
  nothing?: string; /** The quiet words stand at the right instead of below. */ beside?: boolean; /** Takes the keyboard when it appears. */ focus?: boolean
}) {
  const list = useId(), field = useRef<HTMLInputElement>(null)
  const [term, setTerm] = useState(""), [at, setAt] = useState(() => Math.max(0, options.findIndex(option => option.value === value)))
  const words = plain(term).split(" ").filter(Boolean), top = options.filter(option => !option.value)
  const found = options.filter(option => option.value && words.every(word => plain(`${option.label} ${option.detail ?? ""}`).includes(word)))
  const rows = [...(words.length ? [] : top), ...found], active = rows[Math.min(at, rows.length - 1)]
  const idOf = (option: Choice) => `${list}-${option.value || "none"}`
  useEffect(() => { if (active) document.getElementById(`${list}-${active.value || "none"}`)?.scrollIntoView({ block: "nearest" }) }, [active, list])
  useEffect(() => { if (focus) field.current?.focus() }, [focus])
  function keys(event: KeyboardEvent) {
    const last = rows.length - 1
    const to = { ArrowDown: Math.min(last, at + 1), ArrowUp: Math.max(0, at - 1), PageDown: Math.min(last, at + 8), PageUp: Math.max(0, at - 8) }[event.key]
    if (to !== undefined) setAt(to)
    else if (event.key === "Enter") { if (active && !event.nativeEvent.isComposing) onPick(active.value) }
    else return
    event.preventDefault()
  }
  return <>
    <div className="relative flex-none border-b border-edge p-2">
      <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input ref={field} role="combobox" aria-label={hint} aria-expanded="true" aria-controls={list} aria-autocomplete="list" aria-activedescendant={active ? idOf(active) : undefined} autoComplete="off" spellCheck={false} placeholder={hint} value={term}
        onChange={event => { setTerm(event.target.value); setAt(0) }} onKeyDown={keys} className="pl-9" />
    </div>
    <ul id={list} role="listbox" aria-label={label} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
      {rows.map((option, index) => (
        <li key={option.value} id={idOf(option)} role="option" aria-selected={option.value === value} data-value={option.value} onPointerDown={event => event.preventDefault()} onPointerMove={() => setAt(index)} onClick={() => onPick(option.value)}
          className={cn("flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm max-md:min-h-11", option === active && "bg-accent")}>
          {option.person && <InitialsAvatar id={option.value} name={option.label} size="small" />}
          <span className="min-w-0 flex-1"><span className="block [overflow-wrap:anywhere]">{option.label}</span>{!beside && option.detail && <span className="block truncate text-xs leading-4 text-muted-foreground">{option.detail}</span>}</span>
          {beside && option.detail && <span className="max-w-[45%] shrink-0 truncate text-muted-foreground">{option.detail}</span>}
          {option.value === value && <Check aria-hidden="true" className="size-4 flex-none text-muted-foreground" />}
        </li>
      ))}
    </ul>
    <p role="status" className={!rows.length ? "flex-none px-4 pb-3 text-sm text-muted-foreground" : "sr-only"}>{rows.length ? words.length ? `${found.length} found` : "" : words.length ? `Nothing matches “${term.trim()}”.` : nothing ?? "There is nothing to choose yet."}</p>
  </>
}

/** One choice out of many, as a field. */
export function SearchSelect({ id, label, value, onPick, options, placeholder = "Choose", hint = "Search", nothing, invalid, disabled, describedBy, className }: {
  id?: string; label: string; value: string; onPick: (value: string) => void; options: readonly Choice[]; placeholder?: string; hint?: string
  nothing?: string; invalid?: boolean; disabled?: boolean; describedBy?: string; className?: string
}) {
  const trigger = useRef<HTMLButtonElement>(null), [open, setOpen] = useState(false), [times, setTimes] = useState(0)
  const chosen = options.find(option => option.value === value)
  function pick(next: string) {
    setOpen(false)
    if (next === value) return
    onPick(next)
    // The window around it listens for this, to know that closing would lose something.
    trigger.current?.dispatchEvent(new Event("input", { bubbles: true }))
  }
  return (
    <Popover open={open} onOpenChange={next => { setOpen(next); /* A new search each time, also when it opens again before it has gone. */ if (next) setTimes(times + 1) }} modal>
      <PopoverTrigger asChild>
        <button ref={trigger} id={id} type="button" disabled={disabled} data-slot="select-trigger" data-value={value} aria-label={`${label}: ${chosen?.label ?? placeholder}`} aria-expanded={open} aria-haspopup="listbox" aria-invalid={invalid || undefined} aria-describedby={describedBy}
          className={cn("flex h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-input bg-card px-3 text-start text-sm font-normal text-foreground outline-none transition-[border-color,box-shadow] duration-150 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive max-md:h-11 max-md:text-base", className)}>
          {chosen?.person && <InitialsAvatar id={chosen.value} name={chosen.label} size="tiny" />}
          <span className={cn("min-w-0 flex-1 truncate", !chosen && "text-muted-foreground")}>{chosen?.label ?? placeholder}</span>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      {/* What is typed here only searches. It is no change to the form around the field. */}
      <PopoverContent aria-label={label} onInput={event => event.stopPropagation()} className="flex max-h-[min(24rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) max-w-[calc(100vw-1.5rem)] min-w-[min(18rem,calc(100vw-1.5rem))] flex-col">
        <SearchList key={times} label={label} value={value} onPick={pick} options={options} hint={hint} nothing={nothing} />
      </PopoverContent>
    </Popover>
  )
}
