import type { MapPath } from './tabletMap'

/** What the tablet shows of the VATSIM network: who is controlling right now, where, and on which frequency. */

/** The kind of position a controller is working. RMP is a ramp or apron position, DEP a departure one. */
export type VatsimUse = 'ATIS' | 'DEL' | 'RMP' | 'GND' | 'TWR' | 'DEP' | 'APP' | 'CTR' | 'FSS'

/** One position that is online. No person's name or number is kept: only the position. */
export interface VatsimStation {
  callsign: string
  use: VatsimUse
  mhz: number
  /** For an ATIS: its letter, when it has one. */
  code?: string
}

/** A piece of airspace someone is controlling: a center's sector or an approach area, with its outlines. */
export interface VatsimArea {
  /** The sector or approach area, such as KZOA or NCT. */
  id: string
  name: string
  kind: 'CTR' | 'APP'
  stations: VatsimStation[]
  /** Closed rings of lon, lat pairs. */
  rings: MapPath[]
  /** Where to write its name, when the data says. */
  label: { lat: number; lon: number } | null
}

/** An airport with someone working it. */
export interface VatsimField {
  ident: string
  lat: number
  lon: number
  stations: VatsimStation[]
}

/**
 * `off`: VATSIM mode is off. `ok`: this is the network now. `failed`: VATSIM didn't answer, so nothing is known.
 * `partial`: who is online is known, but the outlines of the airspace haven't been fetched yet.
 */
export type VatsimState = 'off' | 'ok' | 'partial' | 'failed'

/** What the map draws for a view. */
export interface VatsimMapView {
  state: VatsimState
  areas: VatsimArea[]
  fields: VatsimField[]
}

/** Who to call at one airport: the positions at it, then the approach and center over it. */
export interface VatsimAtAirport {
  state: VatsimState
  /** When VATSIM last wrote its list, in ms. Null when nothing is known. */
  at: number | null
  stations: (VatsimStation & { name: string })[]
}
