import type { Vor, VorClass, VorFix } from '../shared/journey'

/** One row of resources/navaids.json, built by scripts/build-navaids.mjs. */
export type VorRow = [string, string, Vor['type'], number, number, number, number, VorClass, string, number?]

export const vorsFromRows = (rows: VorRow[]): Vor[] =>
  rows.map(([ident, name, type, freqKhz, lat, lon, elevationFt, serviceClass, country, magVarDeg = 0]) => ({
    ident,
    name,
    type,
    freqKhz,
    lat,
    lon,
    elevationFt,
    serviceClass,
    country,
    magVarDeg
  }))

/** The altitude reception is worked out for when the player hasn't set the highest they'll fly. */
export const ASSUMED_ALTITUDE_FT = 6500
/**
 * With no highest altitude set, the player is assumed to be at least this far above any station, since
 * nobody cruises a few hundred feet over a VOR on a high plateau.
 */
const ASSUMED_ABOVE_STATION_FT = 3000
/** How far each class of station is rated to reach: VORs as published, NDBs by the FAA's classes. */
const VOR_RANGE_NM: Record<VorClass, number> = { T: 25, L: 40, H: 130 }
const NDB_RANGE_NM: Record<VorClass, number> = { T: 15, L: 25, H: 50 }

export const isNdb = (navaid: Pick<Vor, 'type'>) => navaid.type === 'NDB' || navaid.type === 'NDB-DME'

/**
 * How far out a station can be counted on at the altitude flown. A VOR is line of sight, so it's its
 * rated range but never past the radio horizon (about 1.23 × √feet above the station). An NDB's signal
 * follows the ground, so it's just its rated range.
 */
export function receptionNm(navaid: Pick<Vor, 'type' | 'serviceClass' | 'elevationFt'>, altitudeFt: number | null): number {
  if (isNdb(navaid)) return NDB_RANGE_NM[navaid.serviceClass]
  const above =
    altitudeFt === null
      ? Math.max(ASSUMED_ABOVE_STATION_FT, ASSUMED_ALTITUDE_FT - navaid.elevationFt)
      : Math.max(500, altitudeFt - navaid.elevationFt)
  return Math.min(VOR_RANGE_NM[navaid.serviceClass], 1.23 * Math.sqrt(above))
}

export const toFix = (vor: Vor, rangeNm: number): VorFix => ({
  ident: vor.ident,
  name: vor.name,
  type: vor.type,
  freqMhz: vor.freqKhz / 1000,
  lat: vor.lat,
  lon: vor.lon,
  magVarDeg: vor.magVarDeg,
  rangeNm: Math.round(rangeNm)
})

/** A leg's own route: the waypoints the player chose for it, by hand or with Autoroute. */
export interface VorRoute {
  fixes: VorFix[]
  /** Along the route, from the departure through each waypoint to the arrival. */
  distanceNm: number
}
