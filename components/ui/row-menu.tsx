"use client"

import type { ReactNode } from "react"
import { DropdownMenu } from "radix-ui"
import { Ellipsis } from "lucide-react"
import { Button } from "./button"

export const menuPanel = "z-[60] max-h-(--radix-dropdown-menu-content-available-height) min-w-44 origin-(--radix-dropdown-menu-content-transform-origin) overflow-y-auto rounded-xl border border-edge bg-popover p-1.5 text-popover-foreground shadow-lg outline-none"
export const menuRow = "flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none data-[disabled]:cursor-default data-[disabled]:opacity-50 max-md:min-h-11 [&>svg]:size-4 [&>svg]:text-muted-foreground"

export function Menu({ trigger, align = "end", children }: { trigger: ReactNode; align?: "start" | "end"; children: ReactNode }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal><DropdownMenu.Content data-motion="popup" align={align} sideOffset={6} collisionPadding={12} className={menuPanel}>{children}</DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
/** What can be done with one row, behind three dots at its end. */
export function RowMenu({ label, children }: { label: string; children: ReactNode }) {
  return <Menu trigger={<Button type="button" variant="ghost" size="icon" className="max-md:size-11" data-above-row="" aria-label={label}><Ellipsis aria-hidden="true" /></Button>}>{children}</Menu>
}
