"use client"

import { useRef, useState, type KeyboardEvent } from "react"
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react"
import { cn } from "../../lib/utils"
import { Button } from "./button"
import { Popover, PopoverContent, PopoverTrigger } from "./popover"

// Days are plain YYYY-MM-DD words, counted in world time, so no clock can move them.
const day = (iso: string) => new Date(`${iso}T00:00:00Z`)
const iso = (date: Date) => date.toISOString().slice(0, 10)
const plus = (from: string, days: number) => { const date = day(from); date.setUTCDate(date.getUTCDate() + days); return iso(date) }
const months = (from: string, count: number) => {
  const date = day(from), wanted = date.getUTCDate()
  date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() + count)
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
  date.setUTCDate(Math.min(wanted, last)); return iso(date)
}
const say = (value: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(day(value))

/** Every date: a field that opens the app's own calendar. With `caption` its name stands inside, for a row of filters. */
export function DateField({ id, label, caption, value, onChange, min, max, today, weekStart = 1, clearable = false, empty, invalid, disabled, className }: {
  id?: string; label: string; caption?: string; /** YYYY-MM-DD, or an empty string. */ value: string; onChange: (day: string) => void
  min?: string; max?: string; today: string; weekStart?: number; clearable?: boolean; empty?: string; invalid?: boolean; disabled?: boolean; className?: string
}) {
  const [open, setOpen] = useState(false), trigger = useRef<HTMLButtonElement>(null), grid = useRef<HTMLTableElement>(null)
  const inside = (wanted: string) => min && wanted < min ? min : max && wanted > max ? max : wanted
  const [at, setAt] = useState(() => inside(value || today))
  const shown = value ? say(value, { month: "short", day: "numeric", year: "numeric" }) : empty ?? (caption ? "Any" : "Choose a date")
  const first = `${at.slice(0, 8)}01`, start = plus(first, -((day(first).getUTCDay() - weekStart + 7) % 7))
  const weeks = Array.from({ length: 6 }, (_, week) => Array.from({ length: 7 }, (_, index) => plus(start, week * 7 + index))).filter(week => week.some(item => item.slice(0, 7) === at.slice(0, 7)))
  const off = (item: string) => Boolean((min && item < min) || (max && item > max))

  function choose(next: string) {
    setOpen(false); onChange(next)
    trigger.current?.dispatchEvent(new Event("input", { bubbles: true }))
  }
  function go(next: string, focus = true) {
    const to = inside(next); setAt(to)
    if (focus) requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>(`[data-day="${to}"]`)?.focus())
  }
  function keys(event: KeyboardEvent) {
    const from = (day(at).getUTCDay() - weekStart + 7) % 7
    const to = { ArrowLeft: plus(at, -1), ArrowRight: plus(at, 1), ArrowUp: plus(at, -7), ArrowDown: plus(at, 7), Home: plus(at, -from), End: plus(at, 6 - from), PageUp: months(at, -1), PageDown: months(at, 1) }[event.key]
    if (!to) return
    event.preventDefault(); go(to)
  }
  return (
    <Popover open={open} onOpenChange={next => { setOpen(next); if (next) setAt(inside(value || today)) }}>
      <PopoverTrigger asChild>
        <button ref={trigger} id={id} type="button" disabled={disabled} data-slot="select-trigger" data-date={value} aria-label={`${label}: ${shown}`} aria-invalid={invalid || undefined}
          className={cn("flex h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-input bg-card px-3 text-start text-sm font-normal whitespace-nowrap text-foreground outline-none transition-[border-color,box-shadow] duration-150 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive max-md:h-11 max-md:text-base", className)}>
          <span className="min-w-0 flex-1 truncate">{caption && <span className="text-muted-foreground">{caption} </span>}<span className={value ? undefined : "text-muted-foreground"}>{shown}</span></span>
          <CalendarDays aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={label} onOpenAutoFocus={event => { event.preventDefault(); go(at) }} className="max-h-(--radix-popover-content-available-height) overflow-auto p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="icon" aria-label="Previous month" disabled={Boolean(min && plus(first, -1) < min)} onClick={() => go(months(at, -1), false)}><ChevronLeft aria-hidden="true" /></Button>
          <p aria-live="polite" className="text-sm font-medium">{say(at, { month: "long", year: "numeric" })}</p>
          <Button type="button" variant="ghost" size="icon" aria-label="Next month" disabled={Boolean(max && months(first, 1) > max)} onClick={() => go(months(at, 1), false)}><ChevronRight aria-hidden="true" /></Button>
        </div>
        <table ref={grid} role="grid" aria-label={say(at, { month: "long", year: "numeric" })} className="border-separate border-spacing-0.5" onKeyDown={keys}>
          <thead><tr>{weeks[0].map(item => <th key={item} scope="col" abbr={say(item, { weekday: "long" })} className="h-7 w-9 text-center text-xs font-medium text-muted-foreground max-md:w-10">{say(item, { weekday: "short" }).slice(0, 2)}</th>)}</tr></thead>
          <tbody>{weeks.map(week => <tr key={week[0]}>{week.map(item => (
            <td key={item} role="gridcell" aria-selected={item === value} className="p-0">
              {item.slice(0, 7) === at.slice(0, 7) && <button type="button" data-day={item} tabIndex={item === at ? 0 : -1} disabled={off(item)} aria-label={say(item, { weekday: "long", month: "long", day: "numeric", year: "numeric" })} aria-current={item === today ? "date" : undefined} onClick={() => choose(item)}
                className={cn("grid size-9 cursor-pointer place-items-center rounded-lg text-sm tabular-nums outline-none hover:bg-accent focus-visible:bg-accent disabled:cursor-default disabled:opacity-35 max-md:size-10", item === today && "font-semibold", item === value && "bg-primary text-primary-foreground hover:bg-primary focus-visible:bg-primary")}>{Number(item.slice(8))}</button>}
            </td>))}</tr>)}</tbody>
        </table>
        <div className="mt-2 flex gap-1 border-t border-edge pt-2">
          <Button type="button" variant="ghost" size="sm" className="flex-1" disabled={off(today)} onClick={() => choose(today)}>Today</Button>
          {clearable && value && <Button type="button" variant="ghost" size="sm" className="flex-1" onClick={() => choose("")}>Clear</Button>}
        </div>
      </PopoverContent>
    </Popover>
  )
}
