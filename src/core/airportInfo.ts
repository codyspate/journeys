import type { InfoRunway, RouteWxRow, RunwayEnd } from '../shared/airportInfo'
import type { Wind } from '../shared/brief'
import type { Airport } from '../shared/journey'
import type { AirportWeather, WeatherNear } from '../shared/weather'
import { alongRoute } from './airspace'
import { distanceNm } from './recorder'

const toRad = Math.PI / 180
type Point = { lat: number; lon: number }

/** Every number about the Airport Info page that is a choice, in one place. */
export const AIRPORT_INFO = {
  /** Below this the wind is called calm and no runway is favored. */
  calmKts: 3,
  /** The usual light-aircraft pattern, above the field. */
  patternAboveFt: 1000,
  /** A crosswind smaller than this has no side worth naming. */
  crossSideKts: 0.5,
  /** Reporting stations count as on the route when they are within this far of it. */
  corridorNm: 25,
  /** At most this many stations between the ends, and never closer together along the route than this. */
  mostStations: 12,
  closestNm: 10,
  /** The route is followed in steps this long when working out how far along and off it a station is. */
  stepNm: 20
} as const

/** Field elevation plus 1,000 ft, to the nearest 10. */
export const patternAltitudeFt = (elevationFt: number) => Math.round((elevationFt + AIRPORT_INFO.patternAboveFt) / 10) * 10

/** The true bearing from one spot to another, 0 to 360. */
export function bearingTrue(from: Point, to: Point): number {
  const dLon = (to.lon - from.lon) * toRad
  const y = Math.sin(dLon) * Math.cos(to.lat * toRad)
  const x = Math.cos(from.lat * toRad) * Math.sin(to.lat * toRad) - Math.sin(from.lat * toRad) * Math.cos(to.lat * toRad) * Math.cos(dLon)
  return (Math.atan2(y, x) / toRad + 360) % 360
}

/** The wind a report gives, when it gives one with a direction. A calm report is a wind of nothing. */
export function reportedWind(report: WeatherNear | null): Wind | null {
  const wind = report?.weather.wind
  return wind && wind.fromTrue !== null ? { fromTrue: wind.fromTrue, kts: wind.kts } : wind && wind.kts < AIRPORT_INFO.calmKts ? { fromTrue: 0, kts: 0 } : null
}

function endInWind(ident: string, headingTrue: number | null, wind: Wind | null): RunwayEnd {
  if (!wind || headingTrue === null) return { ident, headingTrue, headwindKts: null, crosswindKts: null, crossFrom: null }
  const angle = (wind.fromTrue - headingTrue) * toRad
  const across = wind.kts * Math.sin(angle)
  return {
    ident,
    headingTrue,
    headwindKts: wind.kts * Math.cos(angle),
    crosswindKts: Math.abs(across),
    crossFrom: Math.abs(across) < AIRPORT_INFO.crossSideKts ? null : across > 0 ? 'right' : 'left'
  }
}

/**
 * Every runway with the wind along and across each end, and the end to favor: the one with the most headwind,
 * unless that runway's crosswind is far worse than another's. No end is favored in a calm.
 */
export function runwaysInWind(airport: Pick<Airport, 'runways'>, wind: Wind | null): { runways: InfoRunway[]; favored: string | null } {
  const runways = (airport.runways ?? []).map((runway): InfoRunway => {
    const ends: [RunwayEnd, RunwayEnd] = [
      endInWind(runway.ends[0], runway.headingTrue, wind),
      endInWind(runway.ends[1], runway.headingTrue === null ? null : (runway.headingTrue + 180) % 360, wind)
    ]
    const known = ends[0].headwindKts !== null && ends[1].headwindKts !== null
    return {
      ends,
      lengthFt: runway.lengthFt,
      hardSurface: runway.hardSurface,
      windEnd: known ? (ends[0].headwindKts! >= ends[1].headwindKts! ? ends[0].ident : ends[1].ident) : null
    }
  })
  const best = runways
    .flatMap((runway) => runway.ends.filter((end) => end.ident === runway.windEnd))
    .sort((a, b) => b.headwindKts! - b.crosswindKts! * 0.5 - (a.headwindKts! - a.crosswindKts! * 0.5))[0]
  const windy = wind !== null && wind.kts >= AIRPORT_INFO.calmKts
  return { runways, favored: windy && best ? best.ident : null }
}

export interface RouteStation {
  report: AirportWeather
  alongNm: number
  offNm: number
  side: 'left' | 'right' | null
}

/** Where a spot is against a route: how far along it the closest point is, and how far off to which side. */
function against(path: (Point & { alongNm: number })[], spot: Point): { alongNm: number; offNm: number; side: 'left' | 'right' | null; beyond: boolean } | null {
  let best: { alongNm: number; offNm: number; side: 'left' | 'right' | null; beyond: boolean } | null = null
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]
    const b = path[i]
    // Flat ground around a short step is close enough: east and north in nautical miles from its start.
    const east = 60 * Math.cos(((a.lat + b.lat) / 2) * toRad)
    const turn = (lon: number) => ((lon - a.lon + 540) % 360) - 180
    const bx = turn(b.lon) * east
    const by = (b.lat - a.lat) * 60
    const px = turn(spot.lon) * east
    const py = (spot.lat - a.lat) * 60
    const length = bx * bx + by * by
    if (length < 1e-9) continue
    const share = (px * bx + py * by) / length
    const held = Math.max(0, Math.min(1, share))
    const offNm = Math.hypot(px - held * bx, py - held * by)
    if (best && offNm >= best.offNm) continue
    const turned = bx * py - by * px
    best = {
      alongNm: a.alongNm + held * (b.alongNm - a.alongNm),
      offNm,
      side: offNm < 0.5 ? null : turned > 0 ? 'left' : 'right',
      // Behind the departure or past the destination.
      beyond: (i === 1 && share < 0) || (i === path.length - 1 && share > 1)
    }
  }
  return best
}

/**
 * The reporting stations to show along a route, in the order they are passed: those within the corridor, not behind
 * the departure or past the destination, thinned so that along any stretch only the one nearest the route is kept.
 * `skip` leaves out stations already shown for the ends of the leg.
 */
export function routeStations(
  route: Point[],
  reports: AirportWeather[],
  options: { corridorNm?: number; most?: number; closestNm?: number; skip?: string[] } = {}
): { totalNm: number; stations: RouteStation[] } {
  const path = alongRoute(route, AIRPORT_INFO.stepNm)
  const totalNm = path.length > 0 ? path[path.length - 1].alongNm : 0
  if (path.length < 2) return { totalNm, stations: [] }
  const corridorNm = options.corridorNm ?? AIRPORT_INFO.corridorNm
  const stretchNm = Math.max(options.closestNm ?? AIRPORT_INFO.closestNm, totalNm / Math.max(1, options.most ?? AIRPORT_INFO.mostStations))
  const skip = options.skip ?? []
  const kept = new Map<number, RouteStation>()
  const seen = new Set<string>()
  for (const report of reports) {
    if (skip.includes(report.ident) || seen.has(report.ident)) continue
    seen.add(report.ident)
    // A quick look north and south saves the full sum for stations nowhere near.
    if (!path.some((spot) => Math.abs(spot.lat - report.lat) * 60 <= corridorNm + AIRPORT_INFO.stepNm)) continue
    const where = against(path, report)
    if (!where || where.beyond || where.offNm > corridorNm) continue
    const stretch = Math.min(Math.floor(where.alongNm / stretchNm), Math.ceil(totalNm / stretchNm) - 1)
    const known = kept.get(stretch)
    if (!known || where.offNm < known.offNm) kept.set(stretch, { report, alongNm: where.alongNm, offNm: where.offNm, side: where.side })
  }
  return { totalNm, stations: [...kept.values()].sort((a, b) => a.alongNm - b.alongNm) }
}

/** The lines of the Route Wx table: the departure, the stations along the way, then the destination. */
export function routeWeatherRows(
  from: { ident: string; name: string; report: WeatherNear | null },
  to: { ident: string; name: string; report: WeatherNear | null },
  route: Point[],
  reports: AirportWeather[],
  isAirport: (ident: string) => boolean,
  options: { corridorNm?: number; most?: number; closestNm?: number } = {}
): { totalNm: number; rows: RouteWxRow[] } {
  const skip = [from.ident, to.ident, ...(from.report ? [from.report.weather.ident] : []), ...(to.report ? [to.report.weather.ident] : [])]
  const { totalNm, stations } = routeStations(route, reports, { ...options, skip })
  const end = (airport: typeof from, role: 'departure' | 'destination'): RouteWxRow => ({
    ident: airport.ident,
    name: airport.name,
    role,
    alongNm: role === 'departure' ? 0 : totalNm,
    offNm: 0,
    side: null,
    weather: airport.report?.weather ?? null,
    stationNm: airport.report?.distanceNm ?? 0,
    known: true
  })
  return {
    totalNm,
    rows: [
      end(from, 'departure'),
      ...stations.map((station): RouteWxRow => ({
        ident: station.report.ident,
        name: station.report.name,
        role: 'enroute',
        alongNm: station.alongNm,
        offNm: station.offNm,
        side: station.side,
        weather: station.report,
        stationNm: 0,
        known: isAirport(station.report.ident)
      })),
      end(to, 'destination')
    ]
  }
}

/** The route's total length the way the table measures it, for spacing requests along it. */
export const routeLengthNm = (route: Point[]) => route.slice(1).reduce((sum, spot, i) => sum + distanceNm(route[i].lat, route[i].lon, spot.lat, spot.lon), 0)
