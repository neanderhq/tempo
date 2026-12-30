"use client"

import { useState, type ReactNode } from "react"
import { Tabs } from "radix-ui"
import { PanelEnter, SlideMark } from "../house/motion"

export const tabTrack = "inline-flex w-fit items-center rounded-lg bg-muted p-0.5"
export const tabItem = "relative inline-flex h-8 flex-none items-center rounded-md px-3 text-sm font-medium whitespace-nowrap text-[color-mix(in_srgb,var(--muted-foreground)_88%,var(--foreground))] outline-none transition-colors duration-150 hover:text-foreground aria-selected:bg-(--segment-active) aria-selected:text-foreground aria-selected:shadow-sm aria-[current=page]:bg-(--segment-active) aria-[current=page]:text-foreground aria-[current=page]:shadow-sm max-md:before:absolute max-md:before:inset-x-0 max-md:before:-inset-y-1.5"
export const tabMark = "rounded-md bg-(--segment-active) shadow-sm"

/** The number is decoration for people who see it. */
export function TabCount({ value }: { value: number }) {
  return <span data-count-badge="" aria-hidden="true">{value > 99 ? "99+" : value}</span>
}

/** Parts of one page. The open one is kept in the address, so a reload or a save returns to it. */
export function PageTabs({ label, initial, tabs }: { label: string; initial?: string; tabs: { value: string; label: string; count?: number; content: ReactNode }[] }) {
  const [tab, setTab] = useState(tabs.some(item => item.value === initial) ? initial! : tabs[0].value)
  const order = tabs.findIndex(item => item.value === tab)
  function change(next: string) {
    setTab(next)
    window.history.replaceState(null, "", `${window.location.pathname}?tab=${next}`)
  }
  return (
    <Tabs.Root value={tab} onValueChange={change}>
      <div className="mb-4 max-w-full overflow-x-auto [scrollbar-width:none]">
        <Tabs.List aria-label={label} data-slide-track="" className={tabTrack}>
          <SlideMark className={tabMark} />
          {tabs.map(item => <Tabs.Trigger key={item.value} value={item.value} className={tabItem} aria-label={item.count === undefined ? undefined : `${item.label}, ${item.count}`}>{item.label}{item.count !== undefined && <TabCount value={item.count} />}</Tabs.Trigger>)}
        </Tabs.List>
      </div>
      <Tabs.Content value={tab} tabIndex={-1} className="outline-none"><PanelEnter order={order}>{tabs[order].content}</PanelEnter></Tabs.Content>
    </Tabs.Root>
  )
}
