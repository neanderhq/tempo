"use client"

import { useId, useRef, useState, type DragEvent } from "react"
import { FileText, Upload, X } from "lucide-react"
import { cn } from "../../lib/utils"
import { Button } from "./button"

export const fileSize = (bytes: number) => bytes < 1024 ? `${bytes} bytes` : bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`

/** One file, by choosing it or dropping it here. `note` adds what the app found in the file.
 *  With `several` it only hands the files over: the list of them belongs to the form. */
export function FilePicker({ label, hint, name, accept, required, note, several, onPick, onAdd }: {
  label: string; hint?: string; name?: string; accept?: string; required?: boolean; note?: string; several?: boolean; onAdd?: (files: File[]) => void; onPick?: (file: File | null) => void
}) {
  const id = useId(), field = useRef<HTMLInputElement>(null), [file, setFile] = useState<File | null>(null), [over, setOver] = useState(false)
  const pick = (next: File | null) => { setFile(next); onPick?.(next) }
  function chose(list: FileList | null) {
    if (!several) return pick(list?.[0] ?? null)
    const files = [...list ?? []]
    // Empty again, so the same file can be chosen after it was removed.
    if (field.current) field.current.value = ""
    if (files.length) onAdd?.(files)
  }
  function drop(event: DragEvent) {
    event.preventDefault(); setOver(false)
    if (!event.dataTransfer.files.length || !field.current) return
    const one = new DataTransfer(); for (const file of several ? event.dataTransfer.files : [event.dataTransfer.files[0]]) one.items.add(file)
    field.current.files = one.files
    for (const kind of ["input", "change"]) field.current.dispatchEvent(new Event(kind, { bubbles: true }))
  }
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm leading-5 font-medium">{label}</label>
      <div className="relative">
        {/* The field covers the box, so a click, the keyboard and a dropped file all reach it. */}
        <input ref={field} id={id} type="file" name={name} accept={accept} required={required} multiple={several} aria-describedby={hint ? `${id}-hint` : undefined}
          // A corrected file often has the same name. The browser only reports it when the field was empty.
          onClick={event => { if (!name) event.currentTarget.value = "" }}
          onChange={event => chose(event.target.files)} onDragOver={event => { event.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={drop}
          className="peer absolute inset-0 size-full cursor-pointer opacity-0" />
        <div aria-hidden={!file || undefined} className={cn("pointer-events-none flex min-h-16 items-center gap-3 rounded-lg border border-dashed border-input px-4 py-3 transition-colors peer-hover:bg-accent peer-focus-visible:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--focus-soft)]", over && "border-primary bg-accent")}>
          {file ? <FileText aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" /> : <Upload aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />}
          {file ? <span role="status" className="min-w-0 flex-1"><span className="block truncate font-medium">{file.name}</span><span className="block text-xs text-muted-foreground">{fileSize(file.size)}{note && ` · ${note}`}</span></span>
            : <span className="min-w-0 flex-1"><span className="font-medium">{several ? "Choose files" : "Choose a file"}</span><span className="text-muted-foreground max-sm:hidden"> or drop {several ? "them" : "it"} here</span></span>}
          {file && <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${file.name}`} className="pointer-events-auto z-1" onClick={() => { if (field.current) { field.current.value = ""; field.current.focus() } pick(null) }}><X aria-hidden="true" /></Button>}
        </div>
      </div>
      {hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}
