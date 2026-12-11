import type { Airport } from '../shared/journey'
import { magnetic } from '../shared/vorCourse'
import { distanceNm } from './recorder'

/** Navigating to a point and along a path: bearing, distance, how far off a path a point is, and the nearest airports. */

export type LatLon = { lat: number; lon: number }

const EARTH_NM = 3440.065
const toRad = Math.PI / 180

/** Great-circle distance between two points, in nautical miles. */
export const distanceBetweenNm = (a: LatLon, b: LatLon) => distanceNm(a.lat, a.lon, b.lat, b.lon)

/** True bearing setting off from a toward b, from 0 up to 360. */
export function bearingTrue(a: LatLon, b: LatLon): number {
  const dLon = (b.lon - a.lon) * toRad
  const y = Math.sin(dLon) * Math.cos(b.lat * toRad)
  const x = Math.cos(a.lat * toRad) * Math.sin(b.lat * toRad) - Math.sin(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.cos(dLon)
  return (Math.atan2(y, x) / toRad + 360) % 360
}

export interface PathPosition {
  /** How far off the path the point is: positive when it is right of the path as flown, negative when left. */
  crossNm: number
  /** How far along the path the nearest spot on it is, from the path's first point. */
  alongNm: number
  totalNm: number
  toGoNm: number
  /** Which stretch of the path the point is beside: 0 is the one from the first point to the second. */
  segment: number
}

/** Where a point is beside one great-circle stretch from a to b. */
function beside(a: LatLon, b: LatLon, p: LatLon) {
  const angular = distanceBetweenNm(a, p) / EARTH_NM
  const relative = (bearingTrue(a, p) - bearingTrue(a, b)) * toRad
  const cross = Math.asin(Math.max(-1, Math.min(1, Math.sin(angular) * Math.sin(relative))))
  const along = Math.acos(Math.max(-1, Math.min(1, Math.cos(angular) / Math.cos(cross)))) * (Math.cos(relative) < 0 ? -1 : 1)
  return { alongNm: along * EARTH_NM, crossNm: cross * EARTH_NM }
}

/**
 * Where a point is against a path of points flown in order. The stretch it is measured from is the one it is
 * nearest; past the end of a stretch, nearness counts the distance to that end. null for a path of fewer than two points.
 */
export function pathPosition(path: LatLon[], point: LatLon): PathPosition | null {
  if (path.length < 2) return null
  let base = 0
  let best: { alongNm: number; crossNm: number; off: number; segment: number } | null = null
  for (let i = 1; i < path.length; i++) {
    const length = distanceBetweenNm(path[i - 1], path[i])
    if (length > 0.01) {
      const { alongNm, crossNm } = beside(path[i - 1], path[i], point)
      const clamped = Math.min(length, Math.max(0, alongNm))
      const off = alongNm < 0 || alongNm > length ? Math.sqrt(crossNm * crossNm + (alongNm - clamped) * (alongNm - clamped)) : Math.abs(crossNm)
      if (!best || off < best.off) best = { alongNm: base + clamped, crossNm, off, segment: i - 1 }
    }
    base += length
  }
  if (!best) return null
  return { crossNm: best.crossNm, alongNm: best.alongNm, totalNm: base, toGoNm: Math.max(0, base - best.alongNm), segment: best.segment }
}

/** Cross-track distance in nm from a point to a path: positive right of it, negative left. null without a path. */
export const crossTrackNm = (path: LatLon[], point: LatLon): number | null => pathPosition(path, point)?.crossNm ?? null

/** How far along a path the spot nearest a point is, in nm from the path's start. null without a path. */
export const alongPathNm = (path: LatLon[], point: LatLon): number | null => pathPosition(path, point)?.alongNm ?? null

/** Cross-track as it is read out: the distance and the side of the course the aircraft is on, such as "0.4 nm L". */
export function crossTrackText(crossNm: number): string {
  const off = Math.abs(crossNm)
  const text = off >= 99.5 ? String(Math.round(off)) : off.toFixed(1)
  return off < 0.05 ? '0.0 nm' : `${text} nm ${crossNm > 0 ? 'R' : 'L'}`
}

/**
 * Magnetic variation at a point, east positive, taken from the nearest of the stations given (a leg's radio route
 * carries each station's variation). null when none is within reach, so bearings are then given as true.
 */
export function variationFrom(point: LatLon, stations: (LatLon & { magVarDeg?: number })[] | null | undefined, withinNm = 300): number | null {
  let best: number | null = null
  let bestNm = withinNm
  for (const station of stations ?? []) {
    if (typeof station.magVarDeg !== 'number' || !isFinite(station.magVarDeg)) continue
    const nm = distanceBetweenNm(point, station)
    if (nm <= bestNm) {
      best = station.magVarDeg
      bestNm = nm
    }
  }
  return best
}

/** A true bearing as whole degrees from 1 to 360: magnetic ("M") when the variation is known, else true ("T"). */
export function bearingShown(trueDeg: number, variationDeg: number | null): { deg: number; ref: 'M' | 'T' } {
  return { deg: magnetic(trueDeg, variationDeg ?? 0), ref: variationDeg === null ? 'T' : 'M' }
}

/** A time of day a number of minutes after another, both in minutes after midnight. */
export const minutesLater = (nowMin: number, addMin: number) => ((Math.round(nowMin + addMin) % 1440) + 1440) % 1440

/** Minutes after midnight as a 24-hour time, such as 14:05. */
export function timeOfDay(minutes: number): string {
  const whole = minutesLater(minutes, 0)
  const pad = (value: number) => (value < 10 ? `0${value}` : String(value))
  return `${pad(Math.floor(whole / 60))}:${pad(whole % 60)}`
}

/** An airport on a nearest list: what a row shows, without the rest of the airport's record. */
export interface NearAirport {
  ident: string
  name: string
  lat: number
  lon: number
  elevationFt: number
  /** The longest runway, and whether it is hard. 0 when no runway length is known. */
  runwayFt: number
  hardSurface: boolean
  distanceNm: number
  bearingTrue: number
}

/** The airports nearest a point, nearest first. One pass over the list, skipping any too far north or south to make it. */
export function nearestAirports(all: Airport[], lat: number, lon: number, most: number): NearAirport[] {
  const count = Math.max(0, Math.floor(most))
  if (count === 0) return []
  const kept: { airport: Airport; nm: number }[] = []
  let worst = Infinity
  for (const airport of all) {
    if (Math.abs(airport.lat - lat) * 60 > worst) continue
    const nm = distanceNm(lat, lon, airport.lat, airport.lon)
    if (nm >= worst) continue
    let at = kept.length
    while (at > 0 && kept[at - 1].nm > nm) at--
    kept.splice(at, 0, { airport, nm })
    if (kept.length > count) kept.pop()
    if (kept.length === count) worst = kept[count - 1].nm
  }
  return kept.map(({ airport, nm }) => {
    const longest = (airport.runways ?? []).reduce<{ lengthFt: number; hardSurface: boolean } | null>(
      (best, runway) => (!best || runway.lengthFt > best.lengthFt ? runway : best),
      null
    )
    return {
      ident: airport.ident,
      name: airport.name,
      lat: airport.lat,
      lon: airport.lon,
      elevationFt: airport.elevationFt,
      runwayFt: longest ? longest.lengthFt : airport.runwayFt,
      hardSurface: longest ? longest.hardSurface : airport.hardSurface,
      distanceNm: nm,
      bearingTrue: bearingTrue({ lat, lon }, airport)
    }
  })
}
