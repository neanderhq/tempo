"use client"

import type { ComponentProps } from "react"
import { Popover as Pop } from "radix-ui"
import { cn } from "../../lib/utils"

export const Popover = Pop.Root
export const PopoverTrigger = Pop.Trigger
export const PopoverAnchor = Pop.Anchor
export function PopoverContent({ className, ...props }: ComponentProps<typeof Pop.Content>) {
  return <Pop.Portal><Pop.Content data-motion="popup" align="start" sideOffset={6} collisionPadding={12} className={cn("z-[60] origin-(--radix-popover-content-transform-origin) rounded-xl border border-edge bg-popover text-popover-foreground shadow-lg outline-none", className)} {...props} /></Pop.Portal>
}
