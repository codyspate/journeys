import { DEFAULT_DESCENT, type DescentSettings } from './journey'
import type { Snapshot } from './types'

export interface ParkedLocation {
  ident: string
  name: string
}

export interface AirframeRecord {
  key: string
  snapshot: Snapshot
  /** Nearest airport when parked, if there is one close by. */
  location: ParkedLocation | null
  /** The player's own name for this aircraft. */
  nickname?: string
}

/** One entry in an aircraft's history: a place it was parked, or a save the player made. */
export interface AirframeSave {
  id: string
  key: string
  name: string
  kind: 'parked' | 'manual'
  snapshot: Snapshot
  location: ParkedLocation | null
}

export interface RestoreOffer {
  key: string
  title: string
  livery: string
  savedAt: string
  location: ParkedLocation | null
}

/** The base map every map in the app is drawn on. */
export type MapStyleId = 'dark' | 'light' | 'colorful'

export interface Settings {
  /** Carry passengers and cargo. Missing means off, as in settings saved before it existed. */
  carry?: boolean
  saveAircraftLocation: boolean
  /** Only log flights that take off from where the aircraft last landed. */
  noTeleport: boolean
  /** Let AI assistants on this computer read flights through the Journeys MCP server. */
  shareWithAssistants: boolean
  /** Draw flights that ended without landing and parking on the Atlas and aircraft maps. */
  showUnfinishedFlights: boolean
  /** The top-of-descent pause, for whichever Journey is being flown. Remembered across restarts. */
  descent: DescentSettings
  mapStyle: MapStyleId
  /** Shade hills and mountains on every map. */
  terrainShading: boolean
  /** Fetch real-world airport weather and winds aloft. Missing means on, as in settings saved before it existed. */
  weather?: boolean
  /**
   * Keep the Journeys tablet app in the sim's Community folder, replace it when Journeys updates, and answer it
   * while Journeys runs. Missing means on, so a new player has the tablet without looking for a setting.
   */
  efbInstall?: boolean
  /**
   * Let other devices on the same network open Journeys in a browser, once they give the code shown in Settings.
   * Missing means off.
   */
  lanAccess?: boolean
  /**
   * Show who is controlling on the VATSIM network: their airspace on the map and their frequencies. While on,
   * Journeys asks VATSIM's public list of who is online about once a minute. Missing means off.
   */
  vatsim?: boolean
}

/** What happened the last time Journeys looked at the tablet app in the sim. */
export interface EfbInstallState {
  /** `no-sim`: the sim's Community folder wasn't found. `no-package`: this copy of Journeys carries no tablet app. */
  state: 'off' | 'installed' | 'updated' | 'current' | 'no-sim' | 'no-package' | 'failed'
  /** Where the tablet app is, or would be. */
  folder: string | null
  message?: string
  /** Set when the tablet app was put in the sim, or replaced, since Journeys started: the sim shows it after its next start. */
  thisRun?: 'installed' | 'updated'
}

export const DEFAULT_SETTINGS: Settings = {
  saveAircraftLocation: true,
  noTeleport: true,
  shareWithAssistants: false,
  showUnfinishedFlights: false,
  descent: DEFAULT_DESCENT,
  mapStyle: 'dark',
  terrainShading: false
}

/** What the sim is doing right now, for the Home screen. */
export interface LiveSim {
  connected: boolean
  aircraftKey: string | null
  /** The player's name for the aircraft, or its title. */
  aircraftName: string | null
  lat: number | null
  lon: number | null
  onGround: boolean | null
  /** The airport the aircraft is at or over, within a few miles. */
  nearAirport: ParkedLocation | null
  headingTrue: number | null
  /** The way the aircraft is moving over the ground, true. Null on the ground or when the sim doesn't say. */
  trackTrue: number | null
  /** The sim's own clock, in minutes after midnight: local time where the aircraft is, and UTC. */
  simLocalMin: number | null
  simZuluMin: number | null
  altFt: number | null
  gsKts: number | null
  /** True while the sim has paused itself or the player paused it. */
  paused: boolean
  /** The flight being logged right now, if any. */
  flightId: string | null
}

/** Sent when a flight starts somewhere the aircraft isn't, with No teleport on. */
export interface UntrackedFlight {
  aircraft: string
  reason: string
}

export const airframeKey = (title: string, livery: string) => `${title}|${livery}`

/** The title and livery back out of a key. Titles never contain "|", liveries might. */
export function splitAirframeKey(key: string): [string, string] {
  const at = key.indexOf('|')
  return at < 0 ? [key, ''] : [key.slice(0, at), key.slice(at + 1)]
}
