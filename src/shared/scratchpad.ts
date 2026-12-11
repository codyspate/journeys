/** The Scratchpad: pads the player jots a clearance, ATIS or anything else on during a flight. */

/** What a pad is laid out for. A blank pad is a drawing; the others are typed, and can carry a sketch as well. */
export type PadKind = 'blank' | 'note' | 'atis' | 'craft'

/**
 * One line drawn without lifting the pen. Points are whole numbers on a sheet 1000 wide, written x, y, x, y;
 * `w` is the pen: 1 thin, 2 thick.
 */
export interface PadStroke {
  w: 1 | 2
  p: number[]
}

export interface Pad {
  /** Given by Journeys when the pad is first saved; empty until then. */
  id: string
  kind: PadKind
  title: string
  /** The typed part of a note. */
  text: string
  /** What was typed in an ATIS or CRAFT form, by field key. */
  fields: Record<string, string>
  sketch: PadStroke[]
  /** Milliseconds since 1970. */
  createdAt: number
  changedAt: number
}

export interface PadList {
  /** Newest first. */
  pads: Pad[]
  /** The most pads Journeys keeps. */
  limit: number
}

/** What saving a pad came to: the pad as kept, or why it wasn't, in words for the player. */
export type PadSaveResult = { ok: true; pad: Pad } | { ok: false; reason: string }
