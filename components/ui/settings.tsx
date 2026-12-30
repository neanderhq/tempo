import type { ReactNode } from "react"

/** One part of Settings: its name, one line about it, its main button, and what it holds. */
export function SettingsSection({ title, description, action, children }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby="settings-section" className="min-w-0">
      <div className="mb-4 flex items-start justify-between gap-x-6 gap-y-3 max-sm:flex-wrap">
        <div className="min-w-0"><h2 id="settings-section" className="text-lg leading-6 font-semibold">{title}</h2>{description && <p className="mt-1 max-w-3xl text-muted-foreground">{description}</p>}</div>
        {action && <div className="flex flex-wrap sm:shrink-0 items-center gap-2">{action}</div>}
      </div>
      {children}
    </section>
  )
}
