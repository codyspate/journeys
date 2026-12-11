import type { AutorouteMode, NavLink, NavPoint, RoutePoint } from '../shared/navdata'
import type { Stop } from '../shared/journey'
import { distanceNm } from './recorder'

/**
 * Routes worked out over the sim's own navigation data: its waypoints, radio stations and the airways that join
 * them. Pure: the data is handed in, already cut down to the area around the flight.
 */

type LatLon = { lat: number; lon: number }

const RAD = Math.PI / 180
const between = (a: LatLon, b: LatLon) => distanceNm(a.lat, a.lon, b.lat, b.lon)

/** The key a point is known by: its kind, ident and region, since idents repeat around the world. */
export const navKey = (kind: string, ident: string, region: string) => `${kind}:${ident.trim().toUpperCase()}:${region.trim().toUpperCase()}`

/** A point a share of the way along the great circle from one place to another. */
export function along(a: LatLon, b: LatLon, share: number): LatLon {
  const [lat1, lon1, lat2, lon2] = [a.lat * RAD, a.lon * RAD, b.lat * RAD, b.lon * RAD]
  const angle = 2 * Math.asin(Math.sqrt(Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2))
  if (angle < 1e-9) return { lat: a.lat, lon: a.lon }
  const p = Math.sin((1 - share) * angle) / Math.sin(angle)
  const q = Math.sin(share * angle) / Math.sin(angle)
  const x = p * Math.cos(lat1) * Math.cos(lon1) + q * Math.cos(lat2) * Math.cos(lon2)
  const y = p * Math.cos(lat1) * Math.sin(lon1) + q * Math.cos(lat2) * Math.sin(lon2)
  const z = p * Math.sin(lat1) + q * Math.sin(lat2)
  return { lat: Math.atan2(z, Math.sqrt(x * x + y * y)) / RAD, lon: Math.atan2(y, x) / RAD }
}

/** Points spaced along the direct line, both ends included. */
export function spine(from: LatLon, to: LatLon, everyNm: number): LatLon[] {
  const steps = Math.max(1, Math.ceil(between(from, to) / everyNm))
  return Array.from({ length: steps + 1 }, (_, i) => along(from, to, i / steps))
}

/** How wide, either side of the direct line, the sim's data is read and searched for a flight. */
export function corridorNm(totalNm: number): number {
  return Math.max(60, Math.min(150, totalNm * 0.25))
}

/** Whether a place is within a distance of the direct line between two others. */
export function inCorridor(line: LatLon[], point: LatLon, widthNm: number): boolean {
  // The line's points are close together, so the nearest one is near enough to the true distance off the line.
  for (const at of line) {
    if (Math.abs(at.lat - point.lat) * 60 > widthNm + 30) continue
    if (between(at, point) <= widthNm + 15) return true
  }
  return false
}

/** The smallest-first queue the searches use. */
class Queue {
  private keys: number[] = []
  private items: number[] = []
  get size() {
    return this.items.length
  }
  push(item: number, key: number) {
    let i = this.items.length
    this.items.push(item)
    this.keys.push(key)
    while (i > 0) {
      const up = (i - 1) >> 1
      if (this.keys[up] <= key) break
      this.items[i] = this.items[up]
      this.keys[i] = this.keys[up]
      i = up
    }
    this.items[i] = item
    this.keys[i] = key
  }
  pop(): number {
    const top = this.items[0]
    const item = this.items.pop()!
    const key = this.keys.pop()!
    const size = this.items.length
    if (size === 0) return top
    let i = 0
    for (;;) {
      let child = 2 * i + 1
      if (child >= size) break
      if (child + 1 < size && this.keys[child + 1] < this.keys[child]) child++
      if (this.keys[child] >= key) break
      this.items[i] = this.items[child]
      this.keys[i] = this.keys[child]
      i = child
    }
    this.items[i] = item
    this.keys[i] = key
    return top
  }
}

interface Edge {
  to: number
  nm: number
  airway?: string
}

/**
 * The cheapest way from the departure (node 0) to the arrival (node 1) over edges, or null. `extra` is added per
 * edge taken, so a route of a few long stretches beats one of many short ones.
 */
function cheapest(count: number, edges: Edge[][], extra: number): { path: number[]; via: (string | undefined)[] } | null {
  const cost = new Float64Array(count).fill(Infinity)
  const previous = new Int32Array(count).fill(-1)
  const via: (string | undefined)[] = new Array(count)
  const queue = new Queue()
  cost[0] = 0
  queue.push(0, 0)
  while (queue.size) {
    const at = queue.pop()
    if (at === 1) break
    for (const edge of edges[at]) {
      const next = cost[at] + edge.nm + extra
      if (next < cost[edge.to]) {
        cost[edge.to] = next
        previous[edge.to] = at
        via[edge.to] = edge.airway
        queue.push(edge.to, next)
      }
    }
  }
  if (cost[1] === Infinity) return null
  const path: number[] = []
  for (let at = 1; at !== -1; at = previous[at]) path.unshift(at)
  return { path, via }
}

const routePoint = (point: NavPoint, airway?: string): RoutePoint => ({
  ident: point.ident,
  name: point.name ?? point.ident,
  kind: point.kind,
  lat: point.lat,
  lon: point.lon,
  magVarDeg: point.magVarDeg ?? 0,
  ...(point.freqKhz ? { freqKhz: point.freqKhz } : {}),
  ...(airway ? { airway } : {})
})

export type Autoroute = { ok: true; points: RoutePoint[]; distanceNm: number } | { ok: false; reason: string }

const length = (from: LatLon, points: LatLon[], to: LatLon) => [...points, to].reduce((sum, point, i) => sum + between(i === 0 ? from : points[i - 1], point), 0)
const done = (from: Stop, to: Stop, points: RoutePoint[]): Autoroute => ({ ok: true, points, distanceNm: length(from, points, to) })

export interface AutorouteOptions {
  /** Radio beacons (NDBs) may be used as well as VORs on a VOR route. */
  ndbs?: boolean
  /** The longest stretch between two stations on a VOR route. */
  maxHopNm?: number
}

/** The kinds of airway a level of flying uses: low takes Victor routes, high takes jet routes, and some serve both. */
const serves = (link: NavLink, mode: 'low' | 'high') => link.level === 'both' || link.level === mode

/** Along airways: on at a point near the departure, off at one near the arrival. */
function byAirways(from: Stop, to: Stop, mode: 'low' | 'high', points: Map<string, NavPoint>, links: NavLink[]): Autoroute {
  const index = new Map<string, number>()
  const nodes: NavPoint[] = []
  const edges: Edge[][] = [[], []]
  const nodeOf = (key: string): number | null => {
    const known = index.get(key)
    if (known !== undefined) return known
    const point = points.get(key)
    if (!point) return null
    index.set(key, nodes.length + 2)
    nodes.push(point)
    edges.push([])
    return nodes.length + 1
  }
  for (const link of links) {
    if (!serves(link, mode)) continue
    const [a, b] = [nodeOf(link.a), nodeOf(link.b)]
    if (a === null || b === null || a === b) continue
    const nm = between(nodes[a - 2], nodes[b - 2])
    // A stretch this long is almost surely two airways of the same name far apart, not one piece of an airway.
    if (nm > 600) continue
    edges[a].push({ to: b, nm, airway: link.airway })
    edges[b].push({ to: a, nm, airway: link.airway })
  }
  if (!nodes.length) return { ok: false, reason: `Journeys found no ${mode} airways between ${from.ident} and ${to.ident}.` }
  const total = between(from, to)
  const reach = Math.max(40, Math.min(120, total * 0.35))
  nodes.forEach((node, i) => {
    const out = between(from, node)
    const back = between(node, to)
    // Getting on and off counts a little extra, so the nearest sensible point is picked over a far one.
    if (out <= reach) edges[0].push({ to: i + 2, nm: out * 1.25 })
    if (back <= reach) edges[i + 2].push({ to: 1, nm: back * 1.25 })
  })
  const found = cheapest(nodes.length + 2, edges, 0)
  if (!found) return { ok: false, reason: `No ${mode} airways join up between ${from.ident} and ${to.ident}. Try RNAV or VOR to VOR.` }
  const route = found.path.slice(1, -1).map((node) => routePoint(nodes[node - 2], found.via[node]))
  if (length(from, route, to) > total * 1.6 + 40)
    return { ok: false, reason: `The ${mode} airways between ${from.ident} and ${to.ident} go a long way around. Try RNAV or VOR to VOR.` }
  return done(from, to, route)
}

/** Waypoint types (as the sim numbers them) that are named points fit to file a route over. */
const NAMED = [1, 3, 4, 8]

/** Nearly direct, over named waypoints close to the line. */
function byRnav(from: Stop, to: Stop, points: Map<string, NavPoint>): Autoroute {
  const total = between(from, to)
  const count = Math.round(total / 90)
  if (count < 1) return done(from, to, [])
  // Five-letter names are the en-route waypoints; shorter and longer idents are mostly points on approaches.
  const usable = [...points.values()].filter(
    (point) => !point.terminal && (point.kind !== 'W' ? point.kind === 'V' : point.ident.length === 5 && (point.wpType === undefined || NAMED.indexOf(point.wpType) >= 0))
  )
  if (!usable.length) return { ok: false, reason: `Journeys has no waypoints between ${from.ident} and ${to.ident} yet.` }
  const off = Math.min(15, total / (count + 1) / 4)
  const picked: NavPoint[] = []
  for (let step = 1; step <= count; step++) {
    const want = along(from, to, step / (count + 1))
    let best: NavPoint | null = null
    let bestNm = off
    for (const point of usable) {
      if (Math.abs(point.lat - want.lat) * 60 > off) continue
      const nm = between(want, point)
      if (nm < bestNm) {
        best = point
        bestNm = nm
      }
    }
    if (best && picked.indexOf(best) < 0) picked.push(best)
  }
  return done(
    from,
    to,
    picked.map((point) => routePoint(point))
  )
}

/** From station to station. */
function byVors(from: Stop, to: Stop, points: Map<string, NavPoint>, options: AutorouteOptions): Autoroute {
  const hop = options.maxHopNm ?? 140
  const total = between(from, to)
  const stations = [...points.values()].filter((point) => point.kind === 'V' || (options.ndbs === true && point.kind === 'N'))
  const spots: LatLon[] = [from, to, ...stations]
  const edges: Edge[][] = spots.map(() => [])
  for (let a = 0; a < spots.length; a++) {
    for (let b = a + 1; b < spots.length; b++) {
      if (a === 0 && b === 1) continue
      if (Math.abs(spots[a].lat - spots[b].lat) * 60 > hop) continue
      const nm = between(spots[a], spots[b])
      // The ends may sit a little further from the first and last station than stations do from each other.
      if (nm > (a < 2 ? hop * 1.25 : hop)) continue
      edges[a].push({ to: b, nm })
      edges[b].push({ to: a, nm })
    }
  }
  if (total <= hop * 0.6 && !stations.length) return done(from, to, [])
  const found = cheapest(spots.length, edges, 12)
  if (!found) return { ok: false, reason: `No chain of stations within ${Math.round(hop)} nm of each other joins ${from.ident} and ${to.ident}.` }
  const route = found.path.slice(1, -1).map((node) => routePoint(stations[node - 2]))
  if (length(from, route, to) > total * 1.6 + 40) return { ok: false, reason: `The stations between ${from.ident} and ${to.ident} are a long way around. Try RNAV or direct.` }
  return done(from, to, route)
}

/** A route between two airports, of the kind asked for, over the points and airways given. */
export function autoroute(from: Stop, to: Stop, mode: AutorouteMode, points: Map<string, NavPoint>, links: NavLink[], options: AutorouteOptions = {}): Autoroute {
  if (mode === 'direct') return done(from, to, [])
  if (mode === 'vor') return byVors(from, to, points, options)
  if (mode === 'rnav') return byRnav(from, to, points)
  return byAirways(from, to, mode, points, links)
}

/** A route as it is written on a flight plan: idents, with an airway's name in place of the points along it. */
export function routeString(from: string, points: Pick<RoutePoint, 'ident' | 'airway'>[], to: string): string {
  const parts: string[] = [from]
  points.forEach((point, i) => {
    const next = points[i + 1]
    if (point.airway && next?.airway === point.airway) {
      if (parts[parts.length - 1] !== point.airway) parts.push(point.airway)
      return
    }
    if (point.airway && parts[parts.length - 1] !== point.airway) parts.push(point.airway)
    parts.push(point.ident)
  })
  parts.push(to)
  return parts.join(' ')
}
