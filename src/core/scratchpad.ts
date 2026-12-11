import type { Pad, PadKind, PadSaveResult, PadStroke } from '../shared/scratchpad'

/** The Scratchpad's rules: what a pad holds, how big it may get, and how one that arrives is checked and trimmed. */

export const PAD_LIMITS = {
  /** The most pads kept. A new one past this is refused with a plain message; nothing is dropped. */
  pads: 60,
  title: 60,
  text: 4000,
  field: 300,
  /** Lines in one sketch. */
  strokes: 300,
  /** Points in one line; a longer one carries on as a new line. */
  strokePoints: 400,
  /** Points in one sketch. */
  points: 10000
}

/** A sketch is drawn on a sheet this wide, in its own units, whatever size it is shown at. */
export const SHEET_WIDTH = 1000
/** How tall the sheet is: a full page for a blank pad, a strip on a typed one. */
export const sheetHeight = (kind: PadKind) => (kind === 'blank' ? 1100 : 560)
/** Points closer together than this are dropped as the pen moves, so a pad stays small. */
export const POINT_GAP = 5
/** How near the eraser has to pass to a line to take it. */
export const ERASER_REACH = 16

export const PAD_KINDS: PadKind[] = ['blank', 'note', 'atis', 'craft']

const KIND_LABELS: Record<PadKind, string> = { blank: 'Blank', note: 'Typed note', atis: 'ATIS', craft: 'CRAFT' }
export const kindLabel = (kind: PadKind) => KIND_LABELS[kind]

export interface PadField {
  key: string
  label: string
  /** Room for more than a line. */
  long?: boolean
}

const FIELDS: Record<PadKind, PadField[]> = {
  blank: [],
  note: [],
  atis: [
    { key: 'airport', label: 'Airport' },
    { key: 'information', label: 'Information' },
    { key: 'time', label: 'Time' },
    { key: 'wind', label: 'Wind' },
    { key: 'visibility', label: 'Visibility' },
    { key: 'sky', label: 'Sky' },
    { key: 'temperature', label: 'Temp / Dew point' },
    { key: 'altimeter', label: 'Altimeter' },
    { key: 'runway', label: 'Runway' },
    { key: 'remarks', label: 'Remarks', long: true }
  ],
  craft: [
    { key: 'limit', label: 'Clearance limit' },
    { key: 'route', label: 'Route', long: true },
    { key: 'altitude', label: 'Altitude' },
    { key: 'frequency', label: 'Frequency' },
    { key: 'transponder', label: 'Transponder' }
  ]
}
/** The form a kind of pad is filled in on, in order. */
export const padFields = (kind: PadKind): PadField[] => FIELDS[kind]
/** Whether a kind of pad has a free text area. */
export const hasText = (kind: PadKind) => kind === 'note'

const isKind = (value: unknown): value is PadKind => typeof value === 'string' && (PAD_KINDS as string[]).indexOf(value) >= 0

/** Ids are made by Journeys and look like this; anything else is not an id. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const isPadId = (value: unknown): value is string => typeof value === 'string' && ID.test(value)

/** Text as typed, without control characters, cut to length. Line breaks stay only where asked. */
function tidy(value: unknown, most: number, lines: boolean): string {
  if (typeof value !== 'string') return ''
  let out = ''
  for (let i = 0; i < value.length && out.length < most; i++) {
    const code = value.charCodeAt(i)
    if (code === 10) out += lines ? '\n' : ' '
    else if (code === 9) out += ' '
    else if (code >= 32 && code !== 127) out += value[i]
  }
  return out
}

/** A new pad's title: its kind, and the flight it was started on when there is one. */
export function titleFor(kind: PadKind, legLabel?: string | null): string {
  const leg = tidy(legLabel, PAD_LIMITS.title, false).trim()
  return (leg ? `${kindLabel(kind)}, ${leg}` : kindLabel(kind)).slice(0, PAD_LIMITS.title).trim()
}

/** A pad not yet saved: it has no id until Journeys keeps it. */
export function newPad(kind: PadKind, legLabel: string | null | undefined, now: number): Pad {
  return { id: '', kind, title: titleFor(kind, legLabel), text: '', fields: {}, sketch: [], createdAt: now, changedAt: now }
}

/** A title as it is kept: trimmed, and the kind's name when nothing is left. */
export function cleanTitle(title: unknown, kind: PadKind): string {
  return tidy(title, PAD_LIMITS.title, false).trim() || kindLabel(kind)
}

export const renamePad = (pad: Pad, title: string): Pad => ({ ...pad, title: cleanTitle(title, pad.kind) })

export const countPoints = (sketch: PadStroke[]) => sketch.reduce((total, stroke) => total + stroke.p.length / 2, 0)

/** Whether a sketch has room for another line. */
export const sketchFull = (sketch: PadStroke[]) => sketch.length >= PAD_LIMITS.strokes || countPoints(sketch) >= PAD_LIMITS.points

/** A sketch as it is kept: whole points on the sheet, and no more lines or points than a pad may hold. */
export function cleanSketch(value: unknown, kind: PadKind): PadStroke[] {
  if (!Array.isArray(value)) return []
  const height = sheetHeight(kind)
  const out: PadStroke[] = []
  let left = PAD_LIMITS.points
  for (const item of value) {
    if (out.length >= PAD_LIMITS.strokes || left <= 0) break
    if (!item || typeof item !== 'object') continue
    const from = (item as { p?: unknown }).p
    if (!Array.isArray(from)) continue
    const most = Math.min(PAD_LIMITS.strokePoints, left) * 2
    const p: number[] = []
    for (let i = 0; i + 1 < from.length && p.length < most; i += 2) {
      const x = from[i]
      const y = from[i + 1]
      if (typeof x !== 'number' || typeof y !== 'number' || !isFinite(x) || !isFinite(y)) continue
      p.push(Math.max(0, Math.min(SHEET_WIDTH, Math.round(x))), Math.max(0, Math.min(height, Math.round(y))))
    }
    if (p.length < 2) continue
    left -= p.length / 2
    out.push({ w: (item as { w?: unknown }).w === 2 ? 2 : 1, p })
  }
  return out
}

/**
 * A pad that arrived from a screen or from the file, checked and trimmed, or null when it isn't a pad. The id is
 * kept only when it is one of Journeys' own; fields the kind doesn't have are dropped.
 */
export function cleanPad(value: unknown): Pad | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const from = value as Record<string, unknown>
  if (!isKind(from.kind)) return null
  const kind = from.kind
  const given = from.fields && typeof from.fields === 'object' && !Array.isArray(from.fields) ? (from.fields as Record<string, unknown>) : {}
  const fields: Record<string, string> = {}
  for (const field of padFields(kind)) {
    const typed = Object.prototype.hasOwnProperty.call(given, field.key) ? tidy(given[field.key], PAD_LIMITS.field, !!field.long) : ''
    if (typed) fields[field.key] = typed
  }
  const time = (at: unknown) => (typeof at === 'number' && isFinite(at) && at > 0 ? Math.round(at) : 0)
  return {
    id: isPadId(from.id) ? from.id : '',
    kind,
    title: cleanTitle(from.title, kind),
    text: hasText(kind) ? tidy(from.text, PAD_LIMITS.text, true) : '',
    fields,
    sketch: cleanSketch(from.sketch, kind),
    createdAt: time(from.createdAt),
    changedAt: time(from.changedAt)
  }
}

/** Newest first, by when each was last changed. */
export const sortPads = (pads: Pad[]): Pad[] => pads.slice().sort((a, b) => b.changedAt - a.changedAt || b.createdAt - a.createdAt)

/** The pads in a file's contents: only the ones that check out, each id once, no more than the limit. */
export function cleanPads(value: unknown): Pad[] {
  const list = Array.isArray(value) ? value : value && typeof value === 'object' && Array.isArray((value as { pads?: unknown }).pads) ? (value as { pads: unknown[] }).pads : []
  const seen: Record<string, boolean> = {}
  const out: Pad[] = []
  for (const item of list) {
    const pad = cleanPad(item)
    if (!pad || !pad.id || seen[pad.id]) continue
    seen[pad.id] = true
    out.push(pad)
  }
  return sortPads(out).slice(0, PAD_LIMITS.pads)
}

/**
 * Keep a pad: change the one with its id, or add it as new with an id from `makeId`. The times are Journeys' own,
 * not the caller's. A new pad past the limit is refused, and nothing already kept is dropped to make room.
 */
export function putPad(pads: Pad[], incoming: unknown, now: number, makeId: () => string): { pads: Pad[]; result: PadSaveResult } {
  const pad = cleanPad(incoming)
  if (!pad) return { pads, result: { ok: false, reason: "Journeys couldn't read that pad, so it wasn't saved." } }
  const at = pad.id ? pads.findIndex((kept) => kept.id === pad.id) : -1
  if (at >= 0) {
    const old = pads[at]
    // A pad never changes kind; one that claims to is read again as the kind it was.
    const read = old.kind === pad.kind ? pad : (cleanPad({ ...(incoming as object), kind: old.kind }) as Pad)
    const kept: Pad = { ...read, createdAt: old.createdAt, changedAt: now }
    return { pads: sortPads(pads.map((old, i) => (i === at ? kept : old))), result: { ok: true, pad: kept } }
  }
  if (pads.length >= PAD_LIMITS.pads) {
    return { pads, result: { ok: false, reason: `The Scratchpad holds ${PAD_LIMITS.pads} pads and is full. Delete one you no longer need to keep a new one.` } }
  }
  let id = pad.id
  if (!id) {
    id = makeId()
    if (!isPadId(id) || pads.some((kept) => kept.id === id)) return { pads, result: { ok: false, reason: "Journeys couldn't name the new pad, so it wasn't saved. Try again." } }
  }
  const saved: Pad = { ...pad, id, createdAt: now, changedAt: now }
  return { pads: sortPads(pads.concat([saved])), result: { ok: true, pad: saved } }
}

/** The pads without the one with this id. An id that isn't one of Journeys' own removes nothing. */
export const dropPad = (pads: Pad[], id: unknown): Pad[] => (isPadId(id) ? pads.filter((pad) => pad.id !== id) : pads)

/**
 * Add a point to a line being drawn, in place. Returns false when it was dropped: too close to the last one, or
 * the line is as long as one may be.
 */
export function addPoint(points: number[], x: number, y: number, height: number): boolean {
  const px = Math.max(0, Math.min(SHEET_WIDTH, Math.round(x)))
  const py = Math.max(0, Math.min(height, Math.round(y)))
  const n = points.length
  if (n >= PAD_LIMITS.strokePoints * 2) return false
  if (n >= 2) {
    const dx = px - points[n - 2]
    const dy = py - points[n - 1]
    if (dx * dx + dy * dy < POINT_GAP * POINT_GAP) return false
  }
  points.push(px, py)
  return true
}

function distanceToSegment(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const length = dx * dx + dy * dy
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length))
  return Math.sqrt((x - ax - t * dx) * (x - ax - t * dx) + (y - ay - t * dy) * (y - ay - t * dy))
}

/** Whether the eraser at a point touches a line. */
export function touches(stroke: PadStroke, x: number, y: number, reach: number = ERASER_REACH): boolean {
  const p = stroke.p
  const near = reach + (stroke.w === 2 ? 4 : 2)
  if (p.length === 2) return distanceToSegment(x, y, p[0], p[1], p[0], p[1]) <= near
  for (let i = 0; i + 3 < p.length; i += 2) if (distanceToSegment(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= near) return true
  return false
}

/** The sketch without the whole lines the eraser touches at a point; the same array back when it touches none. */
export function eraseAt(sketch: PadStroke[], x: number, y: number, reach: number = ERASER_REACH): PadStroke[] {
  const kept = sketch.filter((stroke) => !touches(stroke, x, y, reach))
  return kept.length === sketch.length ? sketch : kept
}

/** Whether two copies of a pad hold the same thing, whenever they were saved. */
export function samePad(a: Pad, b: Pad): boolean {
  if (a.id !== b.id || a.kind !== b.kind || a.title !== b.title || a.text !== b.text) return false
  return JSON.stringify(a.fields) === JSON.stringify(b.fields) && JSON.stringify(a.sketch) === JSON.stringify(b.sketch)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** When a pad was changed, short: the time of day today, the date before that, with the year once it differs. */
export function whenChanged(at: number, now: number): string {
  const then = new Date(at)
  const today = new Date(now)
  const two = (value: number) => String(value).padStart(2, '0')
  if (then.getFullYear() === today.getFullYear() && then.getMonth() === today.getMonth() && then.getDate() === today.getDate()) {
    return `${two(then.getHours())}:${two(then.getMinutes())}`
  }
  const day = `${MONTHS[then.getMonth()]} ${then.getDate()}`
  return then.getFullYear() === today.getFullYear() ? day : `${day}, ${then.getFullYear()}`
}

/** What a pad says, in a line for the list: the first things typed on it, or how much is drawn. */
export function padSummary(pad: Pad): string {
  const typed = padFields(pad.kind)
    .map((field) => pad.fields[field.key] ?? '')
    .concat([pad.text])
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' · ')
  if (typed) return typed.length > 80 ? `${typed.slice(0, 79)}…` : typed
  return pad.sketch.length ? 'Sketch' : 'Empty'
}
