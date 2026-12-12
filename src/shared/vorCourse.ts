import type { Leg, Stop, VorFix } from './journey'

const EARTH_NM = 3440.065
const toRad = Math.PI / 180

type Point = Pick<Stop, 'lat' | 'lon'>

function distanceNm(a: Point, b: Point): number {
  const dLat = (b.lat - a.lat) * toRad
  const dLon = (b.lon - a.lon) * toRad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_NM * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** True bearing setting off from a toward b, 0 to 360. */
function initialBearing(a: Point, b: Point): number {
  const dLon = (b.lon - a.lon) * toRad
  const y = Math.sin(dLon) * Math.cos(b.lat * toRad)
  const x = Math.cos(a.lat * toRad) * Math.sin(b.lat * toRad) - Math.sin(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.cos(dLon)
  return (Math.atan2(y, x) / toRad + 360) % 360
}

/** True bearing arriving at b from a. On a long great circle it differs from the bearing setting off. */
const finalBearing = (a: Point, b: Point) => (initialBearing(b, a) + 180) % 360

/** Magnetic = true − variation (east positive), as a whole degree from 1 to 360, the way it's flown. */
export function magnetic(trueDeg: number, variationDeg: number): number {
  const deg = Math.round((((trueDeg - variationDeg) % 360) + 360) % 360)
  return deg === 0 ? 360 : deg
}

export const formatCourse = (deg: number) => `${String(deg).padStart(3, '0')}°`

export interface RouteSegment {
  from: Stop | VorFix
  to: Stop | VorFix
  /** Set when the stretch starts at a VOR: the radial to track out on, measured at that station. */
  outboundRadial: number | null
  /** Set when the stretch ends at a VOR: the course to track in on, measured at that station. */
  inboundCourse: number | null
  distanceNm: number
  /**
   * How much of the stretch is out of reception of both ends, flown on heading until the next station comes in.
   * 0 when it's covered all the way, or when the ranges weren't kept with the route.
   */
  gapNm: number
}

/** A radio station on the route, VOR or NDB, as opposed to the departure or arrival. */
export const isVor = (point: Stop | VorFix): point is VorFix => 'freqMhz' in point
export const isNdbFix = (fix: Pick<VorFix, 'type'>) => fix.type === 'NDB' || fix.type === 'NDB-DME'
/** As it's tuned: MHz for a VOR, kHz for an NDB. */
export const frequencyLabel = (fix: Pick<VorFix, 'type' | 'freqMhz'>) =>
  fix.type === 'FIX' ? '' : isNdbFix(fix) ? `${Math.round(fix.freqMhz * 1000)} kHz` : fix.freqMhz.toFixed(2)
/** A point with a station to tune, as opposed to a waypoint found by GPS. */
const isTuned = (point: Stop | VorFix): point is VorFix => isVor(point) && point.type !== 'FIX'
const coverage = (point: Stop | VorFix) => (isVor(point) ? (point.rangeNm ?? Infinity) : 0)

/** Which stretch the aircraft is on, from how far along the route it is. */
export function currentSegment(leg: Pick<Leg, 'from' | 'to' | 'vorRoute'>, alongNm: number): number {
  const segments = routeSegments(leg)
  let end = 0
  for (let i = 0; i < segments.length; i++) {
    end += segments[i].distanceNm
    if (alongNm < end) return i
  }
  return segments.length - 1
}

/** Each stretch of a leg's radio route, with what to set on the OBS for it. */
export function routeSegments(leg: Pick<Leg, 'from' | 'to' | 'vorRoute'>): RouteSegment[] {
  if (!leg.vorRoute || leg.vorRoute.length === 0) return []
  const points: (Stop | VorFix)[] = [leg.from, ...leg.vorRoute, leg.to]
  const segments = points.slice(1).map((to, i) => {
    const from = points[i]
    return {
      from,
      to,
      outboundRadial: isTuned(from) ? magnetic(initialBearing(from, to), from.magVarDeg ?? 0) : null,
      inboundCourse: isTuned(to) ? magnetic(finalBearing(from, to), to.magVarDeg ?? 0) : null,
      distanceNm: distanceNm(from, to),
      gapNm: Math.max(0, distanceNm(from, to) - coverage(from) - coverage(to))
    }
  })
  // A VOR on the airport itself leaves a stretch of almost nothing to fly; it isn't worth a line.
  return segments.filter((segment, i) => segment.distanceNm >= ON_FIELD_NM || (i !== 0 && i !== segments.length - 1))
}

const ON_FIELD_NM = 1
