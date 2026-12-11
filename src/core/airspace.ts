import type { AirspaceCrossing, AirspaceKind, Bounds, MapAirspace, MapPath } from '../shared/tabletMap'
import { degPerPx, thinRing } from './basemap'
import { distanceNm } from './recorder'

/** One area of the airspace file, as scripts/build-airspace.mjs writes it. Heights in feet above sea level. */
export type AirspaceRow = [name: string, cls: AirspaceKind, floorFt: number, ceilingFt: number, west: number, south: number, east: number, north: number, ring: MapPath]

type Point = { lat: number; lon: number }

/** Every choice about airspace, in one place. */
export const AIRSPACE = {
  /** The zoom each kind shows from: the big ones first. */
  fromZoom: { A: 5, B: 5, C: 6, D: 7, P: 7, R: 7, Q: 8, M: 8, Z: 8 },
  /** Points of an outline closer together than this many pixels are merged. */
  thinPx: 1.5,
  /** How often a route is looked at to see what it crosses. */
  stepNm: 1
} as const

const toRad = Math.PI / 180

/** The airspace to draw for a view of the map, with outlines thinned for the zoom. */
export function airspaceIn(rows: AirspaceRow[], view: Bounds, zoom: number): MapAirspace[] {
  return rows
    .filter((row) => zoom >= AIRSPACE.fromZoom[row[1]] && row[4] <= view.east && row[6] >= view.west && row[5] <= view.north && row[7] >= view.south)
    .map(([name, cls, floorFt, ceilingFt, , , , , ring]) => ({ name, cls, floorFt, ceilingFt, ring: thinRing(ring, degPerPx(zoom) * AIRSPACE.thinPx) }))
    .filter((area) => area.ring.length > 0)
}

/** Whether a spot is inside a ring of lon, lat pairs. */
export function insideRing(ring: MapPath, lon: number, lat: number): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const crosses = ring[i + 1] > lat !== ring[j + 1] > lat && lon < ((ring[j] - ring[i]) * (lat - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]
    if (crosses) inside = !inside
  }
  return inside
}

/** The spot a share of the way along the great circle from a to b. */
function between(a: Point, b: Point, share: number): Point {
  const angle = distanceNm(a.lat, a.lon, b.lat, b.lon) / 3440.065
  if (angle < 1e-9) return a
  const fromA = Math.sin((1 - share) * angle) / Math.sin(angle)
  const fromB = Math.sin(share * angle) / Math.sin(angle)
  const x = fromA * Math.cos(a.lat * toRad) * Math.cos(a.lon * toRad) + fromB * Math.cos(b.lat * toRad) * Math.cos(b.lon * toRad)
  const y = fromA * Math.cos(a.lat * toRad) * Math.sin(a.lon * toRad) + fromB * Math.cos(b.lat * toRad) * Math.sin(b.lon * toRad)
  const z = fromA * Math.sin(a.lat * toRad) + fromB * Math.sin(b.lat * toRad)
  return { lat: Math.atan2(z, Math.hypot(x, y)) / toRad, lon: Math.atan2(y, x) / toRad }
}

/** Spots along a route through its points, one every `stepNm`, each with how far along it is. Ends with the last point. */
export function alongRoute(route: Point[], stepNm: number): (Point & { alongNm: number })[] {
  if (route.length === 0) return []
  const spots: (Point & { alongNm: number })[] = [{ ...route[0], alongNm: 0 }]
  let base = 0
  let next = stepNm
  for (let i = 1; i < route.length; i++) {
    const length = distanceNm(route[i - 1].lat, route[i - 1].lon, route[i].lat, route[i].lon)
    for (; next < base + length; next += stepNm) spots.push({ ...between(route[i - 1], route[i], (next - base) / length), alongNm: next })
    base += length
  }
  if (base > spots[spots.length - 1].alongNm) spots.push({ ...route[route.length - 1], alongNm: base })
  return spots
}

/** The airspace a route passes under, through or over, in the order it is met. */
export function airspaceAlong(rows: AirspaceRow[], route: Point[], stepNm: number = AIRSPACE.stepNm): AirspaceCrossing[] {
  const spots = alongRoute(route, stepNm)
  if (spots.length === 0) return []
  const lats = spots.map((spot) => spot.lat)
  const lons = spots.map((spot) => spot.lon)
  const box = { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) }
  const near = rows.filter((row) => row[4] <= box.east && row[6] >= box.west && row[5] <= box.north && row[7] >= box.south)
  const crossings: AirspaceCrossing[] = []
  for (const row of near) {
    let open: AirspaceCrossing | null = null
    for (const spot of spots) {
      const isIn = spot.lon >= row[4] && spot.lon <= row[6] && spot.lat >= row[5] && spot.lat <= row[7] && insideRing(row[8], spot.lon, spot.lat)
      if (isIn && !open) open = { name: row[0], cls: row[1], floorFt: row[2], ceilingFt: row[3], fromNm: spot.alongNm, toNm: spot.alongNm }
      else if (isIn && open) open.toNm = spot.alongNm
      else if (open) {
        crossings.push(open)
        open = null
      }
    }
    if (open) crossings.push(open)
  }
  return crossings.sort((a, b) => a.fromNm - b.fromNm || a.floorFt - b.floorFt)
}
