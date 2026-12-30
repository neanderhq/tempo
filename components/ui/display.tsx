import type { ReactNode } from "react"
import { ChevronDown, type LucideIcon } from "lucide-react"
import { InitialsAvatar } from "../house/initials-avatar"
import { cn } from "../../lib/utils"

export type Tone = "neutral" | "info" | "success" | "warning" | "critical"
export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span data-status-badge={tone} className="inline-flex h-6 w-fit shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap"><span aria-hidden="true" data-status-dot="" className="size-1.5 rounded-full bg-current" />{children}</span>
}
/** A word that is not a status: a tag, a kind of note. */
export function Chip({ children }: { children: ReactNode }) {
  return <span className="inline-flex h-6 w-fit max-w-full items-center gap-1 rounded-full bg-muted px-2.5 text-xs font-medium [&>svg]:size-3">{children}</span>
}
/** Somebody's picture and name, the same in every list. */
export function Person({ id, name }: { id?: string | null; name: string }) {
  return <span data-person-chip="" className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full bg-muted ps-1 pe-2.5 text-xs font-medium"><InitialsAvatar id={id} name={name} size="tiny" /><span className="truncate">{name}</span></span>
}
/** Numbers side by side over the whole panel, with a thin line between them. */
export function Numbers({ items }: { items: { name: string; value: ReactNode; note?: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-px overflow-clip bg-edge lg:grid-cols-4">
      {items.map(item => <div key={item.name} data-stat="" className="grid content-start gap-1 bg-card px-6 py-5 max-sm:px-4"><dt className="text-muted-foreground">{item.name}</dt><dd className="text-2xl leading-8 font-semibold tracking-tight tabular-nums">{item.value}</dd>{item.note && <dd className="text-xs text-muted-foreground">{item.note}</dd>}</div>)}
    </dl>
  )
}

const notices: Record<Tone, string> = {
  neutral: "bg-muted text-foreground",
  info: "bg-[#eff6ff] text-[#1e3a8a] dark:bg-[#172a45] dark:text-[#a5cbf7]",
  success: "bg-[#e1f3e9] text-[#185c40] dark:bg-[#12301f] dark:text-[#94dab4]",
  warning: "bg-[#fff7e6] text-[#794705] dark:bg-[#38290c] dark:text-[#f4cb82]",
  critical: "bg-[#fef2f2] text-[#991b1b] dark:bg-[#2a1212] dark:text-[#fecaca]",
}
export function Notice({ tone = "neutral", className, children, ...props }: { tone?: Tone; className?: string; children: ReactNode; role?: string }) {
  return <p data-content-enter="" className={cn("rounded-lg px-3 py-2.5 text-sm [overflow-wrap:anywhere]", notices[tone], className)} {...props}>{children}</p>
}

/** A bar beside a text that says the same. The one thickness for every progress bar. */
export function ProgressBar({ percent, tone = "neutral" }: { percent: number; tone?: "neutral" | "critical" }) {
  return <div aria-hidden="true" data-progress-track="" className="h-2 overflow-hidden rounded-full bg-muted"><div data-progress-fill={tone} className="h-full rounded-full" style={{ width: `${Math.min(100, percent)}%` }} /></div>
}

export function Empty({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div data-empty-state="" className="grid justify-items-center gap-2 px-6 py-12 text-center">
      <span aria-hidden="true" className="mb-1 grid size-10 place-items-center rounded-full bg-muted text-muted-foreground"><Icon className="size-5" /></span>
      <h3 className="text-base font-semibold">{title}</h3>
      {children && <p className="max-w-md text-muted-foreground">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

/** A part people need now and then. Closed at first, and it opens in place. */
export function Fold({ id, title, inline = false, className, children }: { id?: string; title: ReactNode; inline?: boolean; className?: string; children: ReactNode }) {
  return (
    <details id={id} data-fold={inline ? "inline" : ""} className={className}>
      <summary className={inline ? "min-h-8 max-md:min-h-11" : "min-h-12 px-6 py-3"}>{title}<ChevronDown data-chevron="" aria-hidden="true" /></summary>
      <div className={inline ? "pt-2" : "grid gap-4 px-6 pb-5"}>{children}</div>
    </details>
  )
}

/** Names and values, one pair to a line. */
export function Properties({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
      {items.map(([name, value]) => <div key={name} className="contents"><dt className="text-muted-foreground">{name}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{value || <span className="text-muted-foreground">Not set</span>}</dd></div>)}
    </dl>
  )
}

/** The frame every list stands in. It scrolls sideways inside itself, never the page. `after` is what an empty list says in place of the table. */
export function TableFrame({ label, framed = true, children, after }: { label: string; framed?: boolean; children: ReactNode; after?: ReactNode }) {
  return (
    <div data-table-frame={framed ? "" : undefined} className="overflow-clip">
      {after ? <div role="region" aria-label={label}>{after}</div> : <div data-table-scroll="" role="region" aria-label={label} tabIndex={0} className="overflow-x-auto outline-none">
        <table className="w-full border-separate border-spacing-0">{children}</table>
      </div>}
    </div>
  )
}

/** The heading of one part inside a card that holds several. */
export function SectionHeading({ id, title, children }: { id?: string; title: string; children?: ReactNode }) {
  return <div className="flex min-h-6 items-center justify-between gap-3"><h2 id={id} className="text-base leading-6 font-semibold">{title}</h2>{children}</div>
}
