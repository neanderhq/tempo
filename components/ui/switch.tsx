"use client"

import type { ComponentProps } from "react"
import { Switch as Track } from "radix-ui"
import { cn } from "../../lib/utils"

/** On or off, at once. The finger gets a larger area than the eye sees. */
export function Switch({ className, ...props }: ComponentProps<typeof Track.Root>) {
  return (
    <Track.Root data-slot="switch" className={cn("relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent bg-input px-0.5 outline-none transition-colors duration-150 before:absolute before:-inset-3 disabled:cursor-not-allowed disabled:opacity-50", className)} {...props}>
      <Track.Thumb data-slot="switch-thumb" className="block size-3.5 rounded-full bg-white shadow-sm transition-transform duration-150 data-[state=checked]:translate-x-4 motion-reduce:transition-none" />
    </Track.Root>
  )
}
