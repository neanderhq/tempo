"use client"

import { useRef, useState } from "react"
import { Select as List } from "radix-ui"
import { Check, ChevronDown } from "lucide-react"
import { cn } from "../../lib/utils"

export type Option = { value: string; label: string; disabled?: boolean; /** Options in a row with the same group stand under its name. */ group?: string }
// The list cannot hold an empty value, so "nothing chosen" gets a name of its own inside.
const none = "~none", inside = (value: string) => value || none, outside = (value: string) => value === none ? "" : value

/** One choice from a list, drawn by the app. Without a choice the first option counts, like in any form. */
export function Select({ options, name, value, defaultValue, onValueChange, required, disabled, id, className, "aria-label": label }: {
  options: Option[]; name?: string; value?: string; defaultValue?: string; onValueChange?: (value: string) => void
  required?: boolean; disabled?: boolean; id?: string; className?: string; "aria-label"?: string
}) {
  const first = (options.find(option => option.value === defaultValue) ?? options.find(option => !option.disabled))?.value ?? ""
  const [own, setOwn] = useState(first), [given, setGiven] = useState(first)
  const trigger = useRef<HTMLButtonElement>(null), field = useRef<HTMLSelectElement>(null)
  // A quiet refresh brings a new saved value. It never replaces a choice somebody already made.
  if (given !== first) { setGiven(first); if (own === given) setOwn(first) }
  const chosen = value ?? (options.some(option => option.value === own) ? own : first), shown = options.find(option => option.value === chosen)
  function choose(next: string) {
    setOwn(outside(next)); onValueChange?.(outside(next))
    // Tells the window around it that something was entered.
    field.current?.dispatchEvent(new Event("input", { bubbles: true }))
  }
  return (
    <span className={cn("relative block min-w-0", className)}>
      <List.Root value={inside(chosen)} onValueChange={choose} disabled={disabled}>
        <List.Trigger ref={trigger} id={id} data-slot="select-trigger" data-value={chosen} aria-label={label}
          className="flex h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-input bg-card px-3 text-start text-sm font-normal text-foreground outline-none transition-[border-color,box-shadow] duration-150 disabled:cursor-not-allowed disabled:opacity-50 max-md:h-11 max-md:text-base">
          <span className={cn("min-w-0 flex-1 truncate", !chosen && required && "text-muted-foreground")}><List.Value>{shown?.label ?? ""}</List.Value></span>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </List.Trigger>
        <List.Portal>
          <List.Content data-motion="popup" data-slot="select-content" position="popper" align="start" sideOffset={6} collisionPadding={12}
            className="z-[60] max-h-[min(20rem,var(--radix-select-content-available-height))] max-w-[min(28rem,calc(100vw-24px))] min-w-(--radix-select-trigger-width) origin-(--radix-select-content-transform-origin) overflow-hidden rounded-xl border border-edge bg-popover text-popover-foreground shadow-lg">
            <List.Viewport className="p-1.5">
              {options.map((option, index) => (<List.Group key={option.value}>{option.group && option.group !== options[index - 1]?.group && <List.Label className="px-2.5 pt-2 pb-1 text-xs font-medium text-muted-foreground">{option.group}</List.Label>}
                <List.Item key={option.value} value={inside(option.value)} disabled={option.disabled} data-value={option.value}
                  className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm font-normal outline-none select-none data-[disabled]:cursor-default data-[disabled]:opacity-50 data-[highlighted]:bg-accent max-md:min-h-11">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><List.ItemText>{option.label}</List.ItemText></span>
                  <List.ItemIndicator><Check aria-hidden="true" className="size-4 text-muted-foreground" /></List.ItemIndicator>
                </List.Item></List.Group>
              ))}
            </List.Viewport>
          </List.Content>
        </List.Portal>
      </List.Root>
      {/* What the form sends, and what the browser checks when a choice is required. */}
      {name && <select ref={field} name={name} value={chosen} required={required} disabled={disabled} onChange={() => {}} onFocus={() => trigger.current?.focus()} aria-hidden="true" tabIndex={-1}
        className="pointer-events-none absolute inset-x-0 bottom-0 h-px w-full appearance-none opacity-0">{!options.some(option => !option.value) && <option value="" />}{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>}
    </span>
  )
}
