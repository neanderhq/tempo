"use client"

import { createContext, useContext, useState, type CSSProperties, type ReactNode } from "react"
import { Tabs } from "radix-ui"
import { PanelEnter, SlideMark } from "../house/motion"

export const tabTrack = "inline-flex w-fit items-center rounded-lg bg-muted p-0.5"
export const tabItem = "relative inline-flex h-8 flex-none items-center rounded-md px-3 text-sm font-medium whitespace-nowrap text-[color-mix(in_srgb,var(--muted-foreground)_88%,var(--foreground))] outline-none transition-colors duration-150 hover:text-foreground aria-selected:bg-(--segment-active) aria-selected:text-foreground aria-selected:shadow-sm aria-[current=page]:bg-(--segment-active) aria-[current=page]:text-foreground aria-[current=page]:shadow-sm max-md:before:absolute max-md:before:inset-x-0 max-md:before:-inset-y-1.5"
export const tabMark = "rounded-md bg-(--segment-active) shadow-sm"

/** The number is decoration for people who see it. */
export function TabCount({ value }: { value: number }) {
  return <span data-count-badge="" aria-hidden="true">{value > 99 ? "99+" : value}</span>
}

type Beside = { /** Where the filters and search of the open tab go. */ place: HTMLElement | null; read: (name: string) => string | undefined; keep: (name: string, value: string) => void }
/** Undefined on a page without tabs. */
export const BesideTabs = createContext<Beside | undefined>(undefined)
/** A filter that is still set when somebody comes back to this tab. */
export function useKept(name: string, initial = "") {
  const tabs = useContext(BesideTabs), [value, setValue] = useState(() => tabs?.read(name) ?? initial)
  return [value, (next: string) => { tabs?.keep(name, next); setValue(next) }] as const
}

/** Parts of one page. The open one is kept in the address, so a reload or a save returns to it. */
export function PageTabs({ label, initial, oneRow, tabs }: { label: string; initial?: string; /** From which width tabs, filters and search share one row, and from which the filters stand beside the tabs (rem). */ oneRow?: [all: number, filters: number]; tabs: { value: string; label: string; count?: number; content: ReactNode }[] }) {
  const [tab, setTab] = useState(tabs.some(item => item.value === initial) ? initial! : tabs[0].value)
  const [place, setPlace] = useState<HTMLElement | null>(null)
  const [kept] = useState(() => { const values = new Map<string, string>(); return { read: (name: string) => values.get(name), keep: (name: string, value: string) => { values.set(name, value) } } })
  const order = tabs.findIndex(item => item.value === tab)
  function change(next: string) {
    setTab(next)
    window.history.replaceState(null, "", `${window.location.pathname}?tab=${next}`)
  }
  return (
    <Tabs.Root value={tab} onValueChange={change}>
      <div data-tabs-bar="" className="mb-4" style={oneRow && { "--one-row": `${oneRow[0]}rem`, "--beside": `${oneRow[1]}rem` } as CSSProperties}>
      <div data-tabs="" className="max-w-full overflow-x-auto [scrollbar-width:none]">
        <Tabs.List aria-label={label} data-slide-track="" className={tabTrack}>
          <SlideMark className={tabMark} />
          {tabs.map(item => <Tabs.Trigger key={item.value} value={item.value} className={tabItem} aria-label={item.count === undefined ? undefined : `${item.label}, ${item.count}`}>{item.label}{item.count !== undefined && <TabCount value={item.count} />}</Tabs.Trigger>)}
        </Tabs.List>
      </div>
      <div ref={setPlace} data-tabs-tools="" />
      </div>
      <Tabs.Content value={tab} tabIndex={-1} className="outline-none"><BesideTabs value={{ place, ...kept }}><PanelEnter order={order}>{tabs[order].content}</PanelEnter></BesideTabs></Tabs.Content>
    </Tabs.Root>
  )
}
