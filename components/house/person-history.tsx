import type { ReactNode } from "react"
import { Badge } from "@/components/ui/display"

type Entry = {
  id: string; name: string; avatar: ReactNode; role?: string; timestamp: string; displayTime: string
  status?: { label: string; tone: "neutral" | "info" | "success" | "warning" | "critical" }; comment?: string
}

// Who did what and when, such as approvals. It reads the width of its own column, not of the window:
// in a narrow card the status stands below the date instead of beside the name.
export function PersonHistory({ label, entries }: { label: string; entries: readonly Entry[] }) {
  return (
    <ol data-person-history="" aria-label={label}>
      {entries.map(({ id, name, avatar, role, timestamp, displayTime, status, comment }) => (
        <li key={id}>
          {avatar}
          <div data-entry="">
            <p data-entry-name="">{name}</p>
            <p data-entry-meta="">{role && <span>{role}</span>}<time dateTime={timestamp}>{displayTime}</time></p>
            {status && <Badge tone={status.tone}>{status.label}</Badge>}
            {comment && <p data-entry-comment="">{comment}</p>}
          </div>
        </li>
      ))}
    </ol>
  )
}
