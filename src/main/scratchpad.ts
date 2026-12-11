import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanPads, dropPad, isPadId, PAD_LIMITS, putPad } from '../core/scratchpad'
import type { Pad, PadList, PadSaveResult } from '../shared/scratchpad'

/** The one file the Scratchpad's pads are kept in. Its name is fixed: nothing a screen sends is ever part of a path. */
const FILE = 'scratchpad.json'
const TEMP = 'scratchpad.json.tmp'
/** A file that couldn't be read is set aside under this name rather than written over. */
const DAMAGED = 'scratchpad.damaged.json'

/**
 * Adds the Scratchpad's calls to the tablet's: list the pads, save one, delete one. Every pad that arrives is
 * checked and trimmed by the pure code in core before it is kept.
 */
export function registerScratchpadCalls(tabletCalls: Record<string, (...args: unknown[]) => unknown>, dir: string): void {
  const path = join(dir, FILE)
  let pads: Pad[] | null = null

  const load = (): Pad[] => {
    if (pads) return pads
    pads = []
    if (existsSync(path)) {
      try {
        pads = cleanPads(JSON.parse(readFileSync(path, 'utf8')))
      } catch (error) {
        console.error('[scratchpad] could not read the pads; setting the file aside:', error)
        try {
          renameSync(path, join(dir, DAMAGED))
        } catch {
          // Left where it is; the next save writes over it.
        }
      }
    }
    return pads
  }

  /** Written whole to a file beside it, then moved into place, so a crash never leaves half a file. */
  const write = (next: Pad[]): void => {
    mkdirSync(dir, { recursive: true })
    const temp = join(dir, TEMP)
    writeFileSync(temp, JSON.stringify({ version: 1, pads: next }), 'utf8')
    renameSync(temp, path)
    pads = next
  }

  tabletCalls.tabletPadsList = (): PadList => ({ pads: load(), limit: PAD_LIMITS.pads })

  tabletCalls.tabletPadSave = (pad: unknown): PadSaveResult => {
    const { pads: next, result } = putPad(load(), pad, Date.now(), randomUUID)
    if (!result.ok) return result
    try {
      write(next)
    } catch (error) {
      console.error('[scratchpad] could not save a pad:', error)
      return { ok: false, reason: "Journeys couldn't write the Scratchpad's file, so this pad isn't saved yet." }
    }
    return result
  }

  tabletCalls.tabletPadDelete = (id: unknown): boolean => {
    if (!isPadId(id)) return false
    const kept = load()
    const next = dropPad(kept, id)
    if (next === kept || next.length === kept.length) return true
    try {
      write(next)
    } catch (error) {
      console.error('[scratchpad] could not delete a pad:', error)
      return false
    }
    return true
  }
}
