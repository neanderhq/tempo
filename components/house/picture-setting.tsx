import { useEffect, useRef, useState, type ReactNode } from "react"
import { Camera, LoaderCircle } from "lucide-react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { SettingRow } from "./setting-row"

// The company's logo or a person's photo, as one row of the settings. The picture itself is the button: it adds one, or opens a menu to choose another or remove it. Saved at once.
// The picture is opened here and saved as a fresh, small copy, so nothing else that was in the file is kept.
async function readPicture(file: File, photo: boolean, limit: number): Promise<Blob> {
  if (file.size > 20 * 1024 * 1024) throw new Error("Choose a picture of up to 20 MB.")
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode().catch(() => { throw new Error("This file couldn’t be opened as a picture. Try a PNG or JPEG file.") })
    const { naturalWidth: width, naturalHeight: height } = image
    // A photo is cut to a square around its middle. A logo is never cut.
    const wide = photo ? Math.min(width, height) : width, high = photo ? wide : height
    for (const most of [512, 384, 256, 160]) {
      const scale = Math.min(1, most / Math.max(wide, high)), canvas = document.createElement("canvas")
      canvas.width = Math.max(1, Math.round(wide * scale)); canvas.height = Math.max(1, Math.round(high * scale))
      const ink = canvas.getContext("2d")!
      // A JPEG has nothing see-through: without this it would turn black.
      if (photo) { ink.fillStyle = "#fff"; ink.fillRect(0, 0, canvas.width, canvas.height) }
      ink.drawImage(image, (width - wide) / 2, (height - high) / 2, wide, high, 0, 0, canvas.width, canvas.height)
      const copy = await new Promise<Blob | null>(done => canvas.toBlob(done, photo ? "image/jpeg" : "image/png", .9))
      if (copy && copy.size <= limit) return copy
    }
    throw new Error("This picture has too much detail. Choose a simpler one.")
  } finally { URL.revokeObjectURL(url) }
}

/** `picture` is the address of the saved one. `empty` stands in its place until there is one: the first letter of the company, or the person's avatar. `onSave` gets null to remove it and throws an Error with the words to show. Without `onSave` the picture is only shown. */
export function PictureSetting({ id, label, help, picture, empty, photo = false, limit = 128 * 1024, onSave }: {
  id: string; label: string; help: string; picture?: string | null; empty: ReactNode; photo?: boolean; limit?: number
  onSave?: (picture: Blob | null) => Promise<void>
}) {
  const input = useRef<HTMLInputElement>(null), button = useRef<HTMLButtonElement>(null), back = useRef(false)
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState(""), [status, setStatus] = useState("")
  const name = label.toLowerCase(), words = `${picture ? "Change" : "Add"} ${name}`
  // The button is a new one when a picture came or went: the keyboard goes back to it after that.
  useEffect(() => { if (!busy && back.current) { back.current = false; button.current?.focus({ preventScroll: true }) } }, [busy, picture])
  async function save(file: File | null) {
    if (!onSave || busy) return
    setBusy(true); setProblem(""); setStatus("")
    try {
      await onSave(file && await readPicture(file, photo, limit))
      setStatus(file ? `${label} saved.` : `${label} removed.`)
    } catch (error) { setProblem((error as Error).message) }
    back.current = true
    setBusy(false)
  }
  const choose = () => { if (!busy) input.current?.click() }
  const shown = <span data-picture={photo ? "photo" : "logo"}>{picture ? <img src={picture} alt={onSave ? "" : label} /> : empty}</span>
  if (!onSave) return <SettingRow id={id} label={label} help={help}>{shown}</SettingRow>
  const press = (
    <button ref={button} type="button" data-picture-button={photo ? "photo" : "logo"} data-busy={busy || undefined} aria-label={words} title={words} aria-disabled={busy || undefined} aria-describedby={`${id}-help`} onClick={picture ? undefined : choose}>
      {shown}
      <span data-picture-layer="" aria-hidden="true">{busy ? <LoaderCircle data-loader="spin" /> : <Camera />}</span>
      <span data-picture-badge="" aria-hidden="true"><Camera /></span>
    </button>
  )
  return (
    <SettingRow id={id} label={label} help={help} error={problem} status={status}>
      <input ref={input} type="file" accept="image/*" hidden
        onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void save(file) }} />
      {picture && !busy ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>{press}</DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={choose}>Choose another</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void save(null)}>Remove {name}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : press}
    </SettingRow>
  )
}
