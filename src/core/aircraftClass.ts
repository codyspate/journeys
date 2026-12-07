import type { AircraftClass } from '../shared/logbook'

/** The sim's ENGINE TYPE values, from the MSFS 2024 SDK. */
const ENGINE_TYPE: Record<number, AircraftClass> = {
  0: 'piston',
  1: 'jet',
  2: 'glider',
  3: 'helicopter',
  5: 'turboprop',
  6: 'electric'
}

/**
 * What kind of aircraft this is, from the sim's ENGINE TYPE and CATEGORY. Anything not recognized, or not read,
 * is 'unknown', and checks that depend on the class are then skipped rather than guessed.
 */
export function classifyAircraft(engineType: number | null | undefined, category: string | null | undefined): AircraftClass {
  const kind = category?.trim().toLowerCase() ?? ''
  if (kind === 'helicopter') return 'helicopter'
  // Balloons and airships have no engine type of their own, and none of the aircraft rules fit them.
  if (kind !== '' && kind !== 'airplane') return 'unknown'
  if (engineType == null || !Number.isFinite(engineType)) return 'unknown'
  return ENGINE_TYPE[Math.round(engineType)] ?? 'unknown'
}
