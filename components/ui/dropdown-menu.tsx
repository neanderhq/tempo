"use client"

import type { ComponentProps } from "react"
import { DropdownMenu as Menu } from "radix-ui"
import { cn } from "../../lib/utils"
import { menuPanel, menuRow } from "./row-menu"

// The parts the shared multi-select is built from, in this app's menu look.
export const DropdownMenu = Menu.Root
export const DropdownMenuTrigger = Menu.Trigger
export function DropdownMenuContent({ className, ...props }: ComponentProps<typeof Menu.Content>) {
  return <Menu.Portal><Menu.Content data-motion="popup" sideOffset={6} collisionPadding={12} className={cn(menuPanel, className)} {...props} /></Menu.Portal>
}
export function DropdownMenuItem({ className, ...props }: ComponentProps<typeof Menu.Item>) {
  return <Menu.Item className={cn(menuRow, "data-[highlighted]:bg-accent", className)} {...props} />
}
export function DropdownMenuCheckboxItem({ className, ...props }: ComponentProps<typeof Menu.CheckboxItem>) {
  return <Menu.CheckboxItem className={cn(menuRow, "data-[highlighted]:bg-accent", className)} {...props} />
}
export const DropdownMenuSeparator = () => <Menu.Separator className="-mx-1.5 my-1.5 h-px bg-edge" />
