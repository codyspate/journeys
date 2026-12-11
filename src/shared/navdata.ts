/** The sim's own navigation data, as Journeys keeps it: waypoints, radio stations and the airways that join them. */

/** W: a waypoint (fix). V: a VOR. N: an NDB. */
export type NavKind = 'W' | 'V' | 'N'

export interface NavPoint {
  /** Kind, ident and region together, since idents repeat around the world. */
  key: string
  ident: string
  region: string
  kind: NavKind
  lat: number
  lon: number
  name?: string
  freqKhz?: number
  /** East positive. */
  magVarDeg?: number
  /** For waypoints, the sim's own type number: 1 named, 2 unnamed, 3 VOR, 4 NDB, 5 off route, 6 IAF, 7 FAF, 8 RNAV, 9 VFR. */
  wpType?: number
  /** Part of an airport's own procedures rather than the en-route structure. */
  terminal?: boolean
}

/** One stretch of an airway between two points. */
export interface NavLink {
  a: string
  b: string
  airway: string
  /** Low (Victor) airways, high (jet) routes, or one that serves both. */
  level: 'low' | 'high' | 'both'
}

/** How a flight's route is worked out. */
export type AutorouteMode = 'direct' | 'vor' | 'low' | 'high' | 'rnav'

export const AUTOROUTE_MODES: { mode: AutorouteMode; label: string; hint: string; needsSim: boolean }[] = [
  { mode: 'vor', label: 'VOR to VOR', hint: 'From radio station to radio station', needsSim: false },
  { mode: 'low', label: 'Low airways', hint: 'Victor airways, below 18,000 ft', needsSim: true },
  { mode: 'high', label: 'High airways', hint: 'Jet routes, 18,000 ft and above', needsSim: true },
  { mode: 'rnav', label: 'RNAV', hint: 'Nearly direct, over named waypoints', needsSim: true },
  { mode: 'direct', label: 'Direct', hint: 'Straight from departure to destination', needsSim: false }
]

/** A point on a worked-out route. */
export interface RoutePoint {
  ident: string
  name: string
  kind: NavKind
  lat: number
  lon: number
  magVarDeg: number
  freqKhz?: number
  /** The airway flown to reach this point. */
  airway?: string
}

/** What Journeys has read of the sim's navigation data so far. */
export interface NavdataState {
  /** The world's waypoints and stations have been listed at least once. */
  listed: boolean
  waypoints: number
  stations: number
  /** When the list was read from the sim, in ms since 1970, or null. */
  readAt: number | null
  /** The sim is connected for reading right now. */
  simReady: boolean
  /** A read is under way: what it is doing, and how far along (0 to 1) when known. */
  busy: { doing: string; share: number | null } | null
  /** The last thing that went wrong, in plain words. */
  problem: string | null
}

/** One radio frequency at an airport. */
export interface AirportFrequency {
  /** What it is for, in words: Tower, Ground, ATIS and so on. */
  use: string
  name: string
  mhz: number
}
