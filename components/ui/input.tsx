import type { ComponentProps } from "react"
import { cn } from "../../lib/utils"

const control = "w-full min-w-0 rounded-lg border border-input bg-card px-3 text-sm font-normal text-foreground outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive max-md:text-base"
const line = "h-9 max-md:h-11"

export function Input({ className, type, ...props }: ComponentProps<"input">) {
  return <input type={type} data-slot="input" className={cn(control, line, className)} {...props} />
}
export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea data-slot="textarea" className={cn(control, "block min-h-20 resize-y py-2 leading-5", className)} {...props} />
}
export function Checkbox({ className, ...props }: Omit<ComponentProps<"input">, "type">) {
  return <input type="checkbox" data-record-check="" className={cn("cursor-pointer rounded disabled:cursor-default disabled:opacity-50", className)} {...props} />
}
