import type { ReactNode } from "react"
import { cn } from "../../lib/utils"

/** A label above its control. Pass `htmlFor` when the control holds a button of its own. */
export function Field({ label, hint, hintId, htmlFor, className, children }: { label: string; hint?: ReactNode; hintId?: string; htmlFor?: string; className?: string; children: ReactNode }) {
  const text = "text-sm leading-5 font-medium"
  return (
    <div className={cn("grid min-w-0 content-start gap-1.5", className)}>
      {htmlFor ? <><label htmlFor={htmlFor} className={text}>{label}</label>{children}</> : <label className={cn("grid gap-1.5", text)}>{label}{children}</label>}
      {hint && <p id={hintId} className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}
/** Short fields beside each other where there is room. */
export function FieldRow({ children, long = false }: { children: ReactNode; /** Labels may take two lines: the controls still line up. */ long?: boolean }) {
  return <div className={cn("grid gap-4 sm:grid-cols-2", long && "items-end")}>{children}</div>
}
