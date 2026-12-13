import { type MouseEvent as ReactMouseEvent, type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import { bearingShown, bearingTrue, distanceBetweenNm, variationFrom } from '../core/navTo'
import { windAt } from '../core/weather'
import type { LiveSim } from '../shared/airframe'
import type { LegBrief } from '../shared/brief'
import type { DescentSettings, Leg } from '../shared/journey'
import type { AirspaceKind, BasemapView, Bounds, DirectTo, LegExtras, MapAirspace, MapPath } from '../shared/tabletMap'
import type { VatsimMapView, VatsimStation } from '../shared/vatsim'
import { frequencyLabel, isVor } from '../shared/vorCourse'
import { clock, deg, Empty, num, Switch } from './ui'

/**
 * The tablet's moving map and its side view of the leg. Both are drawn here from scratch, simply enough for the
 * sim's older browser. The ground is tinted by height from open elevation tiles;
 * borders, water, roads and towns come from the desktop app, cut to the view; airspace, radar, the route, stations,
 * airports and the aircraft are drawn over them.
 */

type Point = { lat: number; lon: number }
type Px = { x: number; y: number }

export interface MapAirport extends Point {
  ident: string
  name: string
  runwayFt: number
}

/**
 * Something under a tap on the map: an airport, a radio station on the route, or a piece of airspace. For airspace
 * the position is the spot that was tapped.
 */
export type MapHit = Point & { ident: string; name: string } & (
    | { kind: 'airport'; elevationFt: number | null; runwayFt: number | null; hardSurface: boolean | null }
    | { kind: 'navaid'; type: string; frequency: string }
    | { kind: 'airspace'; cls: AirspaceKind; floorFt: number; ceilingFt: number }
    /** Someone controlling on VATSIM: an airport's positions, or a piece of airspace and who works it. */
    | { kind: 'atc'; over: 'airport' | 'area'; stations: VatsimStation[] }
  )

/** Where the map gets what it draws. Everything comes from the desktop app, so the tablet talks to nothing else. */
export interface MapSource {
  airportsIn: (bounds: Bounds, most: number) => Promise<MapAirport[]>
  basemapIn: (bounds: Bounds, zoom: number) => Promise<BasemapView | null>
  airspaceIn: (bounds: Bounds, zoom: number) => Promise<MapAirspace[]>
  /** A map picture as a data: address, or null when there is none. */
  tile: (kind: 'terrain' | 'radar', zoom: number, x: number, y: number) => Promise<string | null>
  /** Who is controlling on VATSIM in a view. Missing where the map never shows it. */
  vatsimIn?: (bounds: Bounds, zoom: number) => Promise<VatsimMapView>
}

/** How often the map asks who is online on VATSIM. The desktop app asks VATSIM itself no more than once a minute. */
const VATSIM_FRESH_MS = 60_000
/** The letters beside an airport with controllers online, from the ramp out. */
const VATSIM_LETTERS: [letter: string, uses: string[]][] = [
  ['D', ['DEL']],
  ['G', ['GND', 'RMP']],
  ['T', ['TWR']],
  ['A', ['APP', 'DEP']]
]

/** An element's size in pixels, looked at again now and then, since the sim's browser has no way to be told. */
export function useSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const measure = () => {
      const element = ref.current
      if (!element) return
      const w = element.clientWidth
      const h = element.clientHeight
      setSize((before) => (before.w === w && before.h === h ? before : { w, h }))
    }
    measure()
    const timer = setInterval(measure, 1000)
    window.addEventListener('resize', measure)
    return () => {
      clearInterval(timer)
      window.removeEventListener('resize', measure)
    }
  }, [ref])
  return size
}

const TILE = 256
const MIN_ZOOM = 2
const MAX_ZOOM = 10
/** The radar pictures stop at this zoom; closer in, they are stretched. */
const RADAR_MAX_ZOOM = 7
const world = (zoom: number) => TILE * Math.pow(2, zoom)
const xOf = (lon: number, zoom: number) => ((lon + 180) / 360) * world(zoom)
const yOf = (lat: number, zoom: number) => {
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180)
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world(zoom)
}
const lonOf = (x: number, zoom: number) => (x / world(zoom)) * 360 - 180
const latOf = (y: number, zoom: number) => {
  const n = Math.PI - (2 * Math.PI * y) / world(zoom)
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))
}

let ground: Record<string, string> = {}
let groundCount = 0

/** One square of shaded ground. The desktop app colors it, so the tablet's browser only has to show a picture. */
function TerrainTile({ source, zoom, x, y, left, top, grow }: { source: MapSource; zoom: number; x: number; y: number; left: number; top: number; grow?: boolean }) {
  const key = `${zoom}/${x}/${y}`
  const [address, setAddress] = useState<string | null>(ground[key] ?? null)
  useEffect(() => {
    if (ground[key]) return setAddress(ground[key])
    let current = true
    setAddress(null)
    source.tile('terrain', zoom, x, y).then(
      (got) => {
        if (got) {
          if (groundCount > 160) {
            ground = {}
            groundCount = 0
          }
          ground[key] = got
          groundCount++
        }
        if (current) setAddress(got)
      },
      () => undefined
    )
    return () => {
      current = false
    }
    // The source is the same object for the life of the app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  if (!address) return null
  // On a turned map each square is a pixel bigger, so no hairline of background shows between neighbors.
  return <img className="m-tile" src={address} alt="" draggable={false} style={grow ? { left, top, width: TILE + 1, height: TILE + 1 } : { left, top }} />
}

/** How long a radar picture counts as current. The service brings out a new one about every ten minutes. */
const RADAR_FRESH_MS = 5 * 60_000

const radarKept: Record<string, { at: number; address: string }> = {}

function RadarTile({ source, zoom, x, y, left, top, size }: { source: MapSource; zoom: number; x: number; y: number; left: number; top: number; size: number }) {
  const key = `${zoom}/${x}/${y}`
  const known = radarKept[key] && Date.now() - radarKept[key].at < RADAR_FRESH_MS ? radarKept[key].address : null
  const [address, setAddress] = useState<string | null>(known)
  // A map left open keeps asking: the picture on screen stays until a newer one arrives.
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTurn((before) => before + 1), RADAR_FRESH_MS + 10_000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (known && turn === 0) return
    let current = true
    source.tile('radar', zoom, x, y).then(
      (got) => {
        if (got) radarKept[key] = { at: Date.now(), address: got }
        if (current && (got || turn === 0)) setAddress(got)
      },
      () => undefined
    )
    return () => {
      current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, turn])
  return address ? <img className="m-radar" alt="" src={address} style={{ left, top, width: size, height: size }} /> : null
}

/** Text that stays readable over any ground: a dark outline drawn under the letters. */
function Label({ x, y, text, kind, anchor }: { x: number; y: number; text: string; kind?: string; anchor?: 'start' | 'middle' | 'end' }) {
  return (
    <g className={kind ? `m-label ${kind}` : 'm-label'} textAnchor={anchor ?? 'start'}>
      <text x={x} y={y} className="m-halo">
        {text}
      </text>
      <text x={x} y={y}>
        {text}
      </text>
    </g>
  )
}

const hexagon = (x: number, y: number, r: number) =>
  [0, 1, 2, 3, 4, 5].map((corner) => `${(x + r * Math.cos((corner * Math.PI) / 3)).toFixed(1)},${(y + r * Math.sin((corner * Math.PI) / 3)).toFixed(1)}`).join(' ')

const PLANE = 'M9 3.5v-2l-7.5-4.7V-8a1.5 1.5 0 0 0-3 0v4.8L-9 1.5v2l7.5-2.3V6l-2 1.5V9L0 8l3.5 1V7.5L1.5 6V1.2z'

/** The view that shows a whole leg in a space, with room around it. */
function fit(points: Point[], size: { w: number; h: number }): { center: Point; zoom: number } {
  if (points.length === 0) return { center: { lat: 39, lon: -98 }, zoom: 4 }
  const lats = points.map((point) => point.lat)
  const lons = points.map((point) => point.lon)
  const south = Math.min(...lats)
  const north = Math.max(...lats)
  const west = Math.min(...lons)
  const east = Math.max(...lons)
  let zoom = MAX_ZOOM
  while (zoom > MIN_ZOOM && (xOf(east, zoom) - xOf(west, zoom) > size.w * 0.75 || yOf(south, zoom) - yOf(north, zoom) > size.h * 0.7)) zoom--
  return { center: { lat: latOf((yOf(north, zoom) + yOf(south, zoom)) / 2, zoom), lon: (west + east) / 2 }, zoom }
}

/** What was fetched for one view, with the spot its drawing is measured from. */
interface Drawn {
  zoom: number
  originX: number
  originY: number
  base: BasemapView | null
  air: MapAirspace[]
}

/** Lines as one drawing instruction, in pixels from an origin, so moving the map moves them without redrawing. */
const trace = (paths: MapPath[], zoom: number, originX: number, originY: number, closed = false) =>
  paths
    .map((path) => {
      let d = ''
      for (let i = 0; i < path.length; i += 2) d += `${i ? 'L' : 'M'}${(xOf(path[i], zoom) - originX).toFixed(1)} ${(yOf(path[i + 1], zoom) - originY).toFixed(1)}`
      return closed ? `${d}Z` : d
    })
    .join('')

/** Ceiling over floor in hundreds of feet, as charts print them: 100/SFC, 40/12. */
const shelf = (area: { floorFt: number; ceilingFt: number }) => `${Math.round(area.ceilingFt / 100)}/${area.floorFt <= 0 ? 'SFC' : Math.round(area.floorFt / 100)}`

/** Whether a spot is inside a closed ring of lon, lat pairs. */
function inRing(ring: MapPath, lon: number, lat: number): boolean {
  let within = false
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const crosses = ring[i + 1] > lat !== ring[j + 1] > lat
    if (crosses && lon < ((ring[j] - ring[i]) * (lat - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) within = !within
  }
  return within
}

/** How near a tap has to be to an airport or station to pick it, in pixels. */
const TAP_REACH = 24

/** Track up or north up on the Map page, kept while the app is open. */
const orientKept = { trackUp: false }

/** What the map can switch on and off. */
type MapLayers = { radar: boolean; airspace: boolean; terrain: boolean; airports: boolean; labels: boolean; vatsim: boolean }
/** The Map page's choices, kept while the app is open, so leaving the page and coming back doesn't reset them. */
const layersKept: MapLayers = { radar: true, airspace: true, terrain: true, airports: true, labels: true, vatsim: true }

export function MoveMap({
  leg,
  stops,
  lines,
  brief,
  live,
  source,
  weather,
  vatsim = false,
  efb = false,
  onPick,
  direct = null,
  marked = null,
  ruler = false,
  cruiseKts = null,
  turns = false
}: {
  leg: Leg | null
  /** A whole Journey to show in place of one leg: every airport on it, in order. */
  stops?: (Point & { ident: string })[]
  /** Paths to draw as flown tracks, such as a logbook flight. With no leg or stops, the map fits them. */
  lines?: Point[][]
  brief: LegBrief | null
  live: LiveSim
  source: MapSource
  weather: boolean
  /** VATSIM mode: outline the airspace with a controller online and mark the airports with one. */
  vatsim?: boolean
  /**
   * The Map page's buttons: Map Settings, Center on Flight Plan and Center on Aircraft bottom left, zoom bottom
   * right, north top right. Without it the map has its plain zoom, whole-route and layer buttons.
   */
  efb?: boolean
  /** Called with what is under a tap that wasn't a drag: nothing in the list when the tap was on open map. Without it a tap picks nothing. */
  onPick?: (hits: MapHit[]) => void
  /** A place being flown straight to: a line is drawn to it from the aircraft, or from the departure, and the route is dimmed. */
  direct?: DirectTo | null
  /** A spot to ring, such as the one a details sheet is about. */
  marked?: Point | null
  /** With efb: a ruler button, to measure between two taps. */
  ruler?: boolean
  /** The planned cruise speed, for the ruler's time. */
  cruiseKts?: number | null
  /** With efb: North Up or Track Up in Map Settings and on the compass. */
  turns?: boolean
}) {
  const holder = useRef<HTMLDivElement>(null)
  const size = useSize(holder)
  const aircraft = live.connected && live.lat !== null && live.lon !== null ? { lat: live.lat, lon: live.lon } : null
  const flying = aircraft !== null && live.onGround === false
  const [follow, setFollow] = useState(true)
  const [view, setView] = useState<{ center: Point; zoom: number } | null>(null)
  const [airports, setAirports] = useState<MapAirport[]>([])
  const [drawn, setDrawn] = useState<Drawn | null>(null)
  const [layers, setLayers] = useState<MapLayers>(() => (efb ? { ...layersKept } : { radar: true, airspace: true, terrain: true, airports: true, labels: true, vatsim: true }))
  const [settings, setSettings] = useState(false)
  const showAirspace = layers.airspace
  const showRadar = layers.radar
  const setLayer = (key: keyof MapLayers, on: boolean) => {
    if (efb) layersKept[key] = on
    setLayers((before) => ({ ...before, [key]: on }))
  }
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null)
  /** Fingers held on the map: how many, where their middle was and how far apart, and the spot of the map under it. */
  const pinch = useRef<{ fingers: number; x: number; y: number; apart: number; wx: number; wy: number; zoom: number; moved: boolean; many: boolean } | null>(null)
  const touched = useRef(0)
  const [trackUp, setTrackUpState] = useState(() => turns && orientKept.trackUp)
  const setTrackUp = (on: boolean) => {
    orientKept.trackUp = on
    setTrackUpState(on)
  }
  const [ruling, setRuling] = useState(false)
  const [rule, setRule] = useState<Point[]>([])
  // Track up: the whole map is turned about its middle so the way the aircraft is moving points up. Positions are
  // turned as numbers, so labels are still drawn upright; only the ground pictures and outlines are turned as drawings.
  const turn = turns && trackUp && aircraft ? Math.round((((live.trackTrue ?? live.headingTrue ?? 0) % 360) + 360) % 360) : 0
  const cos = Math.cos((turn * Math.PI) / 180)
  const sin = Math.sin((turn * Math.PI) / 180)
  /** A distance across the screen as the distance across the unturned map. */
  const unturn = (dx: number, dy: number): Px => ({ x: dx * cos - dy * sin, y: dx * sin + dy * cos })

  const route: Point[] = stops ?? (leg ? [leg.from, ...(leg.vorRoute ?? []), leg.to] : [])
  const flown = lines ?? []
  const whole = fit(route.length ? route : flown.length ? flown.reduce<Point[]>((all, line) => all.concat(line), []) : aircraft ? [aircraft] : [], size)
  const following = follow && flying
  const zoom = view?.zoom ?? (following ? Math.max(whole.zoom, 7) : whole.zoom)
  const center = following ? aircraft! : (view?.center ?? whole.center)
  const cx = xOf(center.lon, zoom)
  const cy = yOf(center.lat, zoom)
  const px = (point: Point): Px => {
    const dx = xOf(point.lon, zoom) - cx
    const dy = yOf(point.lat, zoom) - cy
    return { x: size.w / 2 + dx * cos + dy * sin, y: size.h / 2 - dx * sin + dy * cos }
  }
  // Half the width and height of map that the view covers, which is more than the view's own when the map is turned.
  const halfW = (size.w * Math.abs(cos) + size.h * Math.abs(sin)) / 2
  const halfH = (size.w * Math.abs(sin) + size.h * Math.abs(cos)) / 2
  const inView = (at: Px, margin = 20) => at.x > -margin && at.y > -margin && at.x < size.w + margin && at.y < size.h + margin

  const bounds: Bounds = {
    south: latOf(cy + halfH, zoom),
    north: latOf(cy - halfH, zoom),
    west: lonOf(cx - halfW, zoom),
    east: lonOf(cx + halfW, zoom)
  }
  // Rounded to about a sixth of the view, so a small move doesn't ask again; what is asked for reaches past the edges.
  const grain = size.w ? Math.max(0.05, (bounds.east - bounds.west) / 6) : 1
  const snap = (value: number) => Math.round(value / grain) * grain
  const boundsKey = size.w ? `${zoom}:${[bounds.south, bounds.west, bounds.north, bounds.east].map((value) => snap(value).toFixed(2)).join(',')}` : ''
  useEffect(() => {
    if (!boundsKey) return
    let current = true
    const wide: Bounds = { south: snap(bounds.south) - grain, west: snap(bounds.west) - grain, north: snap(bounds.north) + grain, east: snap(bounds.east) + grain }
    const timer = setTimeout(() => {
      source.airportsIn(bounds, 36).then(
        (found) => current && setAirports(found),
        () => undefined
      )
      Promise.all([source.basemapIn(wide, zoom).catch(() => null), source.airspaceIn(wide, zoom).catch(() => [])]).then(([base, air]) => {
        if (current) setDrawn({ zoom, originX: xOf(wide.west, zoom), originY: yOf(wide.north, zoom), base, air })
      })
    }, 300)
    return () => {
      current = false
      clearTimeout(timer)
    }
    // The key stands for the view; the source is the same object for the life of the app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundsKey])

  // Who is online on VATSIM in the view, asked again as the view moves and once a minute while it stays.
  const [network, setNetwork] = useState<{ zoom: number; originX: number; originY: number; view: VatsimMapView } | null>(null)
  const [networkTurn, setNetworkTurn] = useState(0)
  const showNetwork = vatsim && layers.vatsim && source.vatsimIn !== undefined
  useEffect(() => {
    if (!showNetwork) return
    const timer = setInterval(() => setNetworkTurn((n) => n + 1), VATSIM_FRESH_MS)
    return () => clearInterval(timer)
  }, [showNetwork])
  useEffect(() => {
    if (!showNetwork || !boundsKey || !source.vatsimIn) return setNetwork(null)
    let current = true
    const wide: Bounds = { south: snap(bounds.south) - grain, west: snap(bounds.west) - grain, north: snap(bounds.north) + grain, east: snap(bounds.east) + grain }
    const timer = setTimeout(() => {
      source.vatsimIn!(wide, zoom).then(
        (found) => current && setNetwork({ zoom, originX: xOf(wide.west, zoom), originY: yOf(wide.north, zoom), view: found }),
        () => undefined
      )
    }, 300)
    return () => {
      current = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundsKey, showNetwork, networkTurn])
  const controlled = useMemo(() => {
    if (!network) return null
    const of = (kind: string) =>
      trace(
        network.view.areas.filter((area) => area.kind === kind).reduce<MapPath[]>((all, area) => all.concat(area.rings), []),
        network.zoom,
        network.originX,
        network.originY,
        true
      )
    return { centers: of('CTR'), approaches: of('APP') }
  }, [network])

  const ground = useMemo(() => {
    if (!drawn?.base) return null
    const { base, zoom: z, originX, originY } = drawn
    return {
      lakes: trace(base.lakes, z, originX, originY, true),
      rivers: trace(base.rivers, z, originX, originY),
      roads: trace(base.roads, z, originX, originY),
      smallRoads: trace(base.smallRoads, z, originX, originY),
      states: trace(base.states, z, originX, originY),
      borders: trace(base.borders, z, originX, originY)
    }
  }, [drawn])
  const air = useMemo(() => {
    if (!drawn) return null
    const of = (cls: string) =>
      trace(
        drawn.air.filter((area) => area.cls === cls).map((area) => area.ring),
        drawn.zoom,
        drawn.originX,
        drawn.originY,
        true
      )
    return ['Z', 'M', 'Q', 'R', 'P', 'D', 'C', 'A', 'B'].map((cls) => ({ cls, d: of(cls) }))
  }, [drawn])
  const fresh = drawn !== null && drawn.zoom === zoom
  const spin = turn ? `rotate(${-turn} ${(size.w / 2).toFixed(1)} ${(size.h / 2).toFixed(1)}) ` : ''
  const shift = drawn ? `${spin}translate(${(drawn.originX - cx + size.w / 2).toFixed(1)} ${(drawn.originY - cy + size.h / 2).toFixed(1)})` : undefined
  const networkNow = showNetwork && network !== null && network.zoom === zoom ? network : null
  const networkShift = networkNow ? `${spin}translate(${(networkNow.originX - cx + size.w / 2).toFixed(1)} ${(networkNow.originY - cy + size.h / 2).toFixed(1)})` : undefined
  // The ground and radar pictures sit in a holder the size of the view, which is what turns.
  const turning = { position: 'absolute' as const, top: 0, left: 0, width: size.w, height: size.h, transform: turn ? `rotate(${-turn}deg)` : undefined }

  const tiles: { key: string; x: number; y: number; left: number; top: number }[] = []
  const radar: { key: string; x: number; y: number; left: number; top: number }[] = []
  const radarZoom = Math.min(zoom, RADAR_MAX_ZOOM)
  const radarSize = TILE * Math.pow(2, zoom - radarZoom)
  if (size.w > 0) {
    const cover = (tile: number, tileZoom: number, into: typeof tiles) => {
      const count = Math.pow(2, tileZoom)
      const firstY = Math.max(0, Math.floor((cy - halfH) / tile))
      const lastY = Math.min(count - 1, Math.floor((cy + halfH) / tile))
      for (let ty = firstY; ty <= lastY; ty++) {
        for (let tx = Math.floor((cx - halfW) / tile); tx <= Math.floor((cx + halfW) / tile); tx++) {
          into.push({
            key: `${tileZoom}/${tx}/${ty}`,
            x: ((tx % count) + count) % count,
            y: ty,
            left: Math.round(tx * tile - cx + size.w / 2),
            top: Math.round(ty * tile - cy + size.h / 2)
          })
        }
      }
    }
    if (layers.terrain) cover(TILE, zoom, tiles)
    if (weather && showRadar) cover(radarSize, radarZoom, radar)
  }

  const setZoom = (next: number) => setView({ center, zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next)) })
  // The mouse wheel zooms a step at a time, keeping the spot under the pointer where it is. While the map follows
  // the aircraft it stays centered on it. The sim's tablet browser may only know the older 'mousewheel' event.
  const wheel = useRef<(event: WheelEvent) => void>(() => undefined)
  const wheeled = useRef(0)
  wheel.current = (event) => {
    if ((event.target as Element | null)?.closest?.('.mp-settings')) return
    event.preventDefault()
    const old = event as WheelEvent & { wheelDelta?: number }
    const turned = event.deltaY || -(old.wheelDelta ?? 0)
    const now = Date.now()
    if (!turned || now - wheeled.current < 120) return
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom + (turned < 0 ? 1 : -1)))
    if (next === zoom) return
    wheeled.current = now
    const box = holder.current?.getBoundingClientRect()
    if ((follow && flying) || !box) return setView({ center, zoom: next })
    const { x: dx, y: dy } = unturn(event.clientX - box.left - size.w / 2, event.clientY - box.top - size.h / 2)
    const scale = Math.pow(2, next - zoom)
    setView({ center: { lat: latOf((cy + dy) * scale - dy, next), lon: lonOf((cx + dx) * scale - dx, next) }, zoom: next })
  }
  useEffect(() => {
    const element = holder.current
    if (!element) return
    const on = (event: Event) => wheel.current(event as WheelEvent)
    const name = 'onwheel' in element ? 'wheel' : 'mousewheel'
    element.addEventListener(name, on, { passive: false } as AddEventListenerOptions)
    return () => element.removeEventListener(name, on)
  }, [])
  const down = (event: ReactMouseEvent) => {
    // A finger is handled by the touch events below; the mouse press a browser sends after one is not a second press.
    if (Date.now() - touched.current < 800) return
    drag.current = { x: event.clientX, y: event.clientY, cx, cy, moved: false }
  }
  const move = (event: ReactMouseEvent) => {
    const from = drag.current
    if (!from) return
    if (!from.moved && Math.abs(event.clientX - from.x) + Math.abs(event.clientY - from.y) < 6) return
    from.moved = true
    const by = unturn(event.clientX - from.x, event.clientY - from.y)
    setFollow(false)
    setView({ center: { lat: latOf(from.cy - by.y, zoom), lon: lonOf(from.cx - by.x, zoom) }, zoom })
  }
  const leave = () => {
    drag.current = null
  }
  const toPlan = () => {
    if (flying) setFollow(false)
    setView(null)
  }
  const toAircraft = () => {
    if (!aircraft) return
    setFollow(true)
    setView(flying ? null : { center: aircraft, zoom: Math.max(zoom, 7) })
  }
  // A press on a button or the settings panel is not the start of a drag of the map.
  const hold = (event: ReactMouseEvent) => event.stopPropagation()

  const endStops = stops ?? (leg ? [leg.from, leg.to] : [])
  const ends = endStops.map((stop) => stop.ident)
  const routePx = route.map(px)
  const checkpoints = layers.labels && zoom >= 7 && brief ? brief.navLog.filter((row) => row.kind === 'town') : []
  const plane = aircraft ? px(aircraft) : null
  // Labels in order of what matters, leaving out any that would sit on top of one already placed.
  const taken: Px[] = [...routePx, ...checkpoints.map(px)]
  const clear = (at: Px, wide: number) => inView(at, 0) && !taken.some((other) => Math.abs(other.x - at.x) < wide && Math.abs(other.y - at.y) < 26)
  const shown: { airport: MapAirport; at: Px }[] = []
  for (const airport of layers.airports ? airports : []) {
    if (ends.indexOf(airport.ident) >= 0) continue
    const at = px(airport)
    if (!clear(at, 70)) continue
    taken.push(at)
    shown.push({ airport, at })
  }
  const towns: { name: string; at: Px }[] = []
  for (const town of fresh && drawn?.base ? drawn.base.towns : []) {
    const at = px(town)
    if (!clear(at, 90)) continue
    taken.push(at)
    towns.push({ name: town.name, at })
  }
  const shelves =
    fresh && showAirspace && zoom >= 8 && drawn
      ? drawn.air
          .filter((area) => area.cls === 'A' || area.cls === 'B' || area.cls === 'C')
          .map((area) => {
            // Labeled at the middle of its north edge, which is where a shelf is narrowest to read across.
            let north = -90
            let lon = 0
            for (let i = 0; i < area.ring.length; i += 2) {
              if (area.ring[i + 1] > north) {
                north = area.ring[i + 1]
                lon = area.ring[i]
              }
            }
            const at = px({ lat: north, lon })
            return { area, at: { x: at.x, y: at.y + 14 } }
          })
          .filter(({ at }) => inView(at, 0))
      : []

  // VATSIM: the airports with a controller at them, and where each piece of worked airspace is named.
  const staffed = (networkNow ? networkNow.view.fields : [])
    .map((field) => ({
      field,
      at: px(field),
      letters: VATSIM_LETTERS.filter(([, uses]) => field.stations.some((station) => uses.indexOf(station.use) >= 0))
        .map(([letter]) => letter)
        .join(' ')
    }))
    .filter(({ at, letters }) => letters !== '' && inView(at, 0))
    .map((one) => {
      // The ring always shows; the letters only where they won't sit on another label.
      const named = ends.indexOf(one.field.ident) >= 0 || shown.some(({ airport }) => airport.ident === one.field.ident)
      const labeled = named || clear(one.at, 80)
      if (labeled && !named) taken.push(one.at)
      return { ...one, text: labeled ? (named ? one.letters : `${one.field.ident} ${one.letters}`) : null }
    })
  const sectors = (networkNow ? networkNow.view.areas : []).flatMap((area) => {
    if (!area.label || (area.kind === 'APP' && zoom < 7)) return []
    const at = px(area.label)
    return inView(at, 0) ? [{ area, at }] : []
  })

  // Where a Direct To line starts: the aircraft, or the departure when the sim gives no position.
  const directFrom: Point | null = direct ? (aircraft ?? leg?.from ?? stops?.[0] ?? null) : null
  const directPx = direct ? px(direct) : null
  const directKnown =
    direct !== null &&
    (ends.indexOf(direct.ident) >= 0 || (leg?.vorRoute ?? []).some((fix) => fix.ident === direct.ident) || shown.some(({ airport }) => airport.ident === direct.ident))
  const markedPx = marked ? px(marked) : null
  const rulePx = rule.map(px)
  const measured =
    rule.length === 2
      ? (() => {
          const variation = variationFrom(rule[0], leg?.vorRoute)
          const nm = distanceBetweenNm(rule[0], rule[1])
          return {
            nm,
            out: bearingShown(bearingTrue(rule[0], rule[1]), variation),
            back: bearingShown(bearingTrue(rule[1], rule[0]), variation),
            minutes: cruiseKts && cruiseKts > 0 ? (nm / cruiseKts) * 60 : null
          }
        })()
      : null

  /** What is drawn under a spot on the screen: airports and stations nearest first, then the airspace over it, lowest first. */
  const under = (sx: number, sy: number, at: Point): MapHit[] => {
    const near: { hit: MapHit; off: number }[] = []
    const consider = (hit: MapHit) => {
      const spot = px(hit)
      const off = Math.sqrt((spot.x - sx) * (spot.x - sx) + (spot.y - sy) * (spot.y - sy))
      if (off <= TAP_REACH && !near.some((other) => other.hit.kind === hit.kind && other.hit.ident === hit.ident)) near.push({ hit, off })
    }
    for (const stop of endStops) {
      const field = brief && leg ? (stop.ident === brief.arrival?.ident ? brief.arrival : stop.ident === brief.departure?.ident ? brief.departure : null) : null
      const longest = field
        ? field.runways.reduce<{ lengthFt: number; hardSurface: boolean } | null>((best, runway) => (!best || runway.lengthFt > best.lengthFt ? runway : best), null)
        : null
      consider({
        kind: 'airport',
        ident: stop.ident,
        name: (stop as { name?: string }).name ?? field?.name ?? stop.ident,
        lat: stop.lat,
        lon: stop.lon,
        elevationFt: field ? field.elevationFt : null,
        runwayFt: longest ? longest.lengthFt : null,
        hardSurface: longest ? longest.hardSurface : null
      })
    }
    for (const fix of leg?.vorRoute ?? []) {
      consider({ kind: 'navaid', ident: fix.ident, name: fix.name, lat: fix.lat, lon: fix.lon, type: fix.type, frequency: frequencyLabel(fix) })
    }
    for (const { airport } of shown) {
      consider({
        kind: 'airport',
        ident: airport.ident,
        name: airport.name,
        lat: airport.lat,
        lon: airport.lon,
        elevationFt: null,
        runwayFt: airport.runwayFt > 0 ? airport.runwayFt : null,
        hardSurface: null
      })
    }
    for (const { field } of staffed) {
      consider({ kind: 'atc', over: 'airport', ident: field.ident, name: 'Controllers online on VATSIM', lat: field.lat, lon: field.lon, stations: field.stations })
    }
    const hits = near.sort((a, b) => a.off - b.off).map((entry) => entry.hit)
    if (networkNow) {
      // Approach before center: the smaller airspace is the one to call first.
      const over = networkNow.view.areas.filter((area) => area.rings.some((ring) => inRing(ring, at.lon, at.lat)))
      for (const area of over.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'APP' ? -1 : 1)))
        hits.push({ kind: 'atc', over: 'area', ident: area.id, name: area.name, lat: at.lat, lon: at.lon, stations: area.stations })
    }
    if (fresh && showAirspace && drawn) {
      const over = drawn.air.filter((area) => inRing(area.ring, at.lon, at.lat)).sort((a, b) => a.floorFt - b.floorFt)
      for (const area of over)
        hits.push({ kind: 'airspace', ident: '', name: area.name, lat: at.lat, lon: at.lon, cls: area.cls, floorFt: area.floorFt, ceilingFt: area.ceilingFt })
    }
    return hits
  }
  // A press let go without moving is a tap: a point for the ruler while it is on, else a pick of what is under it.
  const tap = (clientX: number, clientY: number) => {
    if (!onPick && !ruling) return
    const box = holder.current?.getBoundingClientRect()
    if (!box) return
    const sx = clientX - box.left
    const sy = clientY - box.top
    const off = unturn(sx - size.w / 2, sy - size.h / 2)
    const at = { lat: latOf(cy + off.y, zoom), lon: lonOf(cx + off.x, zoom) }
    if (ruling) return setRule((before) => (before.length >= 2 ? [at] : [...before, at]))
    if (onPick) onPick(under(sx, sy, at))
  }
  const up = (event: ReactMouseEvent) => {
    const from = drag.current
    drag.current = null
    if (from && !from.moved) tap(event.clientX, event.clientY)
  }
  // Fingers: one drags the map, two pinch it in and out a step at a time around the spot between them, and a
  // touch let go without moving is a tap. Each time a finger lands or lifts the hold starts again from there.
  const touch = useRef<(event: TouchEvent) => void>(() => undefined)
  touch.current = (event) => {
    const starting = event.type === 'touchstart'
    if (starting && (event.target as Element | null)?.closest?.('button, input, .mp-settings, .mp-ruler, .mp-tools, .mp-zoom')) return
    const before = pinch.current
    if (!starting && !before) return
    touched.current = Date.now()
    const box = holder.current?.getBoundingClientRect()
    const fingers = event.touches
    if (event.type === 'touchmove') {
      event.preventDefault()
      if (!before || !box || fingers.length !== before.fingers) return
      const two = fingers.length >= 2
      const mx = (two ? (fingers[0].clientX + fingers[1].clientX) / 2 : fingers[0].clientX) - box.left
      const my = (two ? (fingers[0].clientY + fingers[1].clientY) / 2 : fingers[0].clientY) - box.top
      const apart = two ? Math.sqrt(Math.pow(fingers[0].clientX - fingers[1].clientX, 2) + Math.pow(fingers[0].clientY - fingers[1].clientY, 2)) : 0
      if (!before.moved && Math.abs(mx - before.x) + Math.abs(my - before.y) < 10 && (!two || Math.abs(apart - before.apart) < 10)) return
      before.moved = true
      const next = two && before.apart > 0 ? Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(before.zoom + Math.log(apart / before.apart) / Math.LN2))) : before.zoom
      // Two fingers while the map follows the aircraft only zoom, the way the wheel does; one finger takes the map away from it.
      if (two && follow && flying) return setView({ center, zoom: next })
      const at = unturn(mx - size.w / 2, my - size.h / 2)
      const scale = Math.pow(2, next - before.zoom)
      setFollow(false)
      setView({ center: { lat: latOf(before.wy * scale - at.y, next), lon: lonOf(before.wx * scale - at.x, next) }, zoom: next })
      return
    }
    if (!starting) event.preventDefault()
    if (event.type === 'touchend' && before && before.fingers === 1 && !before.moved && !before.many && fingers.length === 0) {
      const lifted = event.changedTouches[0]
      if (lifted) tap(lifted.clientX, lifted.clientY)
    }
    if (fingers.length === 0 || !box || event.type === 'touchcancel') {
      pinch.current = null
      return
    }
    const two = fingers.length >= 2
    const mx = (two ? (fingers[0].clientX + fingers[1].clientX) / 2 : fingers[0].clientX) - box.left
    const my = (two ? (fingers[0].clientY + fingers[1].clientY) / 2 : fingers[0].clientY) - box.top
    const at = unturn(mx - size.w / 2, my - size.h / 2)
    pinch.current = {
      fingers: fingers.length,
      x: mx,
      y: my,
      apart: two ? Math.sqrt(Math.pow(fingers[0].clientX - fingers[1].clientX, 2) + Math.pow(fingers[0].clientY - fingers[1].clientY, 2)) : 0,
      wx: cx + at.x,
      wy: cy + at.y,
      zoom,
      // Carried on from a hold that had already moved, so lifting one finger of a pinch is not a tap.
      moved: before ? before.moved : false,
      many: two || (before ? before.many : false)
    }
  }
  useEffect(() => {
    const element = holder.current
    if (!element) return
    const on = (event: Event) => touch.current(event as TouchEvent)
    const names = ['touchstart', 'touchmove', 'touchend', 'touchcancel']
    for (const name of names) element.addEventListener(name, on, { passive: false } as AddEventListenerOptions)
    return () => {
      for (const name of names) element.removeEventListener(name, on)
    }
  }, [])
  const toggleRuler = () => {
    setRule([])
    setRuling(!ruling)
    if (!ruling) {
      setSettings(false)
      if (onPick) onPick([])
    }
  }

  const credits = layers.terrain ? ['Natural Earth', 'Terrain Tiles'] : ['Natural Earth']
  if (showAirspace) credits.push('openAIP')
  if (weather && showRadar) credits.push('RainViewer')
  if (showNetwork) credits.push('VATSIM', 'VATSpy', 'SimAware')

  return (
    <div className="m-map" ref={holder} onMouseDown={down} onMouseMove={move} onMouseUp={up} onMouseLeave={leave}>
      <div style={turning}>
        {tiles.map((tile) => (
          <TerrainTile key={tile.key} source={source} zoom={zoom} x={tile.x} y={tile.y} left={tile.left} top={tile.top} grow={turn !== 0} />
        ))}
      </div>
      {size.w > 0 && fresh && ground && (
        <svg className="m-over" width={size.w} height={size.h}>
          <g transform={shift}>
            <path d={ground.lakes} className="b-lake" />
            <path d={ground.rivers} className="b-river" />
            <path d={ground.smallRoads} className="b-road small" />
            <path d={ground.roads} className="b-road-edge" />
            <path d={ground.roads} className="b-road" />
            <path d={ground.states} className="b-state" />
            <path d={ground.borders} className="b-border-edge" />
            <path d={ground.borders} className="b-border" />
          </g>
        </svg>
      )}
      <div style={turning}>
        {radar.map((tile) => (
          <RadarTile key={tile.key} source={source} zoom={radarZoom} x={tile.x} y={tile.y} left={tile.left} top={tile.top} size={radarSize} />
        ))}
      </div>
      {size.w > 0 && (
        <svg className="m-over" width={size.w} height={size.h}>
          {fresh && showAirspace && air && (
            <g transform={shift}>
              {air.map((kind) => (
                <path key={kind.cls} d={kind.d} className={`a-ring ${kind.cls.toLowerCase()}`} />
              ))}
            </g>
          )}
          {networkNow && controlled && (
            <g transform={networkShift}>
              <path d={controlled.centers} className="v-ring center" />
              <path d={controlled.approaches} className="v-ring approach" />
            </g>
          )}
          {sectors.map(({ area, at }, i) => (
            <Label key={`sector-${i}`} x={at.x} y={at.y} text={area.id} kind={area.kind === 'CTR' ? 'sector' : 'sector approach'} anchor="middle" />
          ))}
          {shelves.map(({ area, at }, i) => (
            <Label key={`shelf-${i}`} x={at.x} y={at.y} text={shelf(area)} kind={`shelf ${area.cls.toLowerCase()}`} anchor="middle" />
          ))}
          {towns.map((town) => (
            <g key={`town-${town.name}-${town.at.x.toFixed(0)}`}>
              <rect x={town.at.x - 3} y={town.at.y - 3} width={6} height={6} className="m-town-dot" />
              <Label x={town.at.x + 8} y={town.at.y + 4} text={town.name} kind="town" />
            </g>
          ))}
          {shown.map(({ airport, at }) => (
            <g key={airport.ident}>
              <circle cx={at.x} cy={at.y} r={5} className="m-airport" />
              <Label x={at.x + 9} y={at.y + 4} text={airport.ident} kind="small" />
            </g>
          ))}
          {staffed.map(({ field, at, text }) => (
            <g key={`staffed-${field.ident}`}>
              <circle cx={at.x} cy={at.y} r={9} className="v-field" />
              {text && <Label x={at.x} y={at.y - 14} text={text} kind="sector field" anchor="middle" />}
            </g>
          ))}
          {flown.map((line, i) => (
            <polyline
              key={`line-${i}`}
              points={line
                .map(px)
                .map((at) => `${at.x.toFixed(1)},${at.y.toFixed(1)}`)
                .join(' ')}
              className="m-track"
            />
          ))}
          {routePx.length > 1 && (
            <polyline points={routePx.map((at) => `${at.x.toFixed(1)},${at.y.toFixed(1)}`).join(' ')} className={direct ? 'm-route-edge mp-dim' : 'm-route-edge'} />
          )}
          {routePx.length > 1 && <polyline points={routePx.map((at) => `${at.x.toFixed(1)},${at.y.toFixed(1)}`).join(' ')} className={direct ? 'm-route mp-dim' : 'm-route'} />}
          {checkpoints.map((row, i) => {
            const at = px(row)
            if (!inView(at)) return null
            return (
              <g key={`checkpoint-${i}`}>
                <rect x={at.x - 4} y={at.y - 4} width={8} height={8} transform={`rotate(45 ${at.x.toFixed(1)} ${at.y.toFixed(1)})`} className="m-town" />
                <Label x={at.x + 10} y={at.y + 4} text={row.name} kind="small" />
              </g>
            )
          })}
          {leg &&
            (leg.vorRoute ?? []).map((fix) => {
              const at = px(fix)
              if (!inView(at)) return null
              return (
                <g key={`fix-${fix.ident}`}>
                  <polygon points={hexagon(at.x, at.y, 9)} className="m-station" />
                  <circle cx={at.x} cy={at.y} r={2} className="m-station-dot" />
                  {layers.labels && <Label x={at.x + 13} y={at.y - 4} text={`${fix.ident} ${isVor(fix) ? frequencyLabel(fix) : ''}`} kind="station" />}
                </g>
              )
            })}
          {endStops.map((stop, i) => {
            const at = px(stop)
            if (!inView(at)) return null
            return (
              <g key={`end-${stop.ident}-${i}`}>
                <circle cx={at.x} cy={at.y} r={8} className="m-end" />
                <Label x={at.x + 13} y={at.y + 5} text={stop.ident} kind="end" />
              </g>
            )
          })}
          {direct && directPx && directFrom && (
            <g>
              <polyline points={[px(directFrom), directPx].map((at) => `${at.x.toFixed(1)},${at.y.toFixed(1)}`).join(' ')} className="mp-direct-edge" />
              <polyline points={[px(directFrom), directPx].map((at) => `${at.x.toFixed(1)},${at.y.toFixed(1)}`).join(' ')} className="mp-direct" />
            </g>
          )}
          {direct && directPx && inView(directPx) && (
            <g>
              <rect
                x={directPx.x - 7}
                y={directPx.y - 7}
                width={14}
                height={14}
                transform={`rotate(45 ${directPx.x.toFixed(1)} ${directPx.y.toFixed(1)})`}
                className={directKnown ? 'mp-direct-mark known' : 'mp-direct-mark'}
              />
              {!directKnown && <Label x={directPx.x + 14} y={directPx.y + 5} text={direct.ident} kind="end" />}
            </g>
          )}
          {markedPx && inView(markedPx) && <circle cx={markedPx.x} cy={markedPx.y} r={16} className="mp-marked" />}
          {rulePx.length === 2 && (
            <g>
              <polyline points={rulePx.map((at) => `${at.x.toFixed(1)},${at.y.toFixed(1)}`).join(' ')} className="mp-rule-edge" />
              <polyline points={rulePx.map((at) => `${at.x.toFixed(1)},${at.y.toFixed(1)}`).join(' ')} className="mp-rule" />
            </g>
          )}
          {rulePx.map((at, i) => (
            <circle key={`rule-${i}`} cx={at.x} cy={at.y} r={6} className="mp-rule-end" />
          ))}
          {plane && inView(plane, 40) && (
            <g transform={`translate(${plane.x.toFixed(1)} ${plane.y.toFixed(1)}) rotate(${Math.round((live.headingTrue ?? 0) - turn)}) scale(1.5)`}>
              <path d={PLANE} className="m-plane" />
            </g>
          )}
        </svg>
      )}
      {efb ? (
        <>
          {turns ? (
            <button
              type="button"
              className={trackUp ? 'mp-north tap on' : 'mp-north tap'}
              aria-label={trackUp ? 'Track Up. Change to North Up' : 'North Up. Change to Track Up'}
              onMouseDown={hold}
              onClick={() => setTrackUp(!trackUp)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <g transform={`rotate(${-turn} 12 12)`}>
                  <path d="M12 0.8l3.6 6.6H8.4z" className="mp-north-arrow" />
                  <path d="M12 23.2l-2.2-3.8h4.4z" className="mp-north-tail" />
                </g>
                <path d="M8.6 15.25v-6.5h1.6l3.2 4v-4h1.6v6.5h-1.6l-3.2-4v4z" />
              </svg>
            </button>
          ) : (
            <div className="mp-north" role="img" aria-label="North is up">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 2l5 9h-3.6v3h-2.8v-3H7z" className="mp-north-arrow" />
                <path d="M8.6 22v-6.5h1.6l3.2 4v-4h1.6V22h-1.6l-3.2-4v4z" />
              </svg>
            </div>
          )}
          {settings && (
            <div className="mp-settings" onMouseDown={hold}>
              <div className="mp-settings-head">
                <strong>Map Settings</strong>
                <span>Overlays</span>
              </div>
              {weather && <Switch label="Radar" on={layers.radar} onChange={(on) => setLayer('radar', on)} />}
              <Switch label="Airspace" on={layers.airspace} onChange={(on) => setLayer('airspace', on)} />
              {vatsim && <Switch label="VATSIM controllers" on={layers.vatsim} onChange={(on) => setLayer('vatsim', on)} />}
              <Switch label="Terrain" on={layers.terrain} onChange={(on) => setLayer('terrain', on)} />
              <Switch label="Airports" on={layers.airports} onChange={(on) => setLayer('airports', on)} />
              <Switch label="Route labels" on={layers.labels} onChange={(on) => setLayer('labels', on)} />
              {turns && (
                <>
                  <div className="mp-settings-head sub">
                    <span>Orientation</span>
                  </div>
                  <div className="mp-orient">
                    <button type="button" className={trackUp ? undefined : 'on'} aria-pressed={!trackUp} onClick={() => setTrackUp(false)}>
                      North Up
                    </button>
                    <button type="button" className={trackUp ? 'on' : undefined} aria-pressed={trackUp} onClick={() => setTrackUp(true)}>
                      Track Up
                    </button>
                  </div>
                  {trackUp && !aircraft && <p className="mp-orient-note">The map turns once the sim is running.</p>}
                </>
              )}
            </div>
          )}
          {ruler && ruling && (
            <div className="mp-ruler" onMouseDown={hold} role="status">
              {measured ? (
                <div className="mp-ruler-row">
                  <div className="mp-ruler-cell">
                    <span>DIST</span>
                    <strong>
                      {measured.nm >= 100 ? num(measured.nm) : measured.nm.toFixed(1)}
                      <small>nm</small>
                    </strong>
                  </div>
                  <div className="mp-ruler-cell wide">
                    <span>BRG {measured.out.ref === 'M' ? 'magnetic' : 'true'}</span>
                    <strong>
                      {deg(measured.out.deg)}
                      <small>back</small>
                      {deg(measured.back.deg)}
                    </strong>
                  </div>
                  {measured.minutes !== null && (
                    <div className="mp-ruler-cell">
                      <span>ETE at {Math.round(cruiseKts ?? 0)} kt</span>
                      <strong>{clock(measured.minutes)}</strong>
                    </div>
                  )}
                </div>
              ) : (
                <p>{rule.length === 0 ? 'Ruler: tap the first point on the map.' : 'Tap the second point.'}</p>
              )}
            </div>
          )}
          <div className="mp-tools" onMouseDown={hold}>
            <button type="button" className={settings ? 'mp-tool on' : 'mp-tool'} aria-label="Map Settings" aria-pressed={settings} onClick={() => setSettings(!settings)}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 3l9 4.5-9 4.5-9-4.5z" />
                <path d="M3 12l9 4.5 9-4.5M3 16.5L12 21l9-4.5" className="mp-line" />
              </svg>
            </button>
            <button
              type="button"
              className={!following && !view ? 'mp-tool on' : 'mp-tool'}
              aria-label={stops ? 'Center on route' : 'Center on Flight Plan'}
              disabled={route.length === 0 && flown.length === 0}
              onClick={toPlan}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 18L18 6" className="mp-line" />
                <circle cx="6" cy="18" r="3" />
                <circle cx="18" cy="6" r="3" />
                <path d="M3 8V3h5M21 16v5h-5" className="mp-line" />
              </svg>
            </button>
            <button type="button" className={following ? 'mp-tool on' : 'mp-tool'} aria-label="Center on Aircraft" disabled={!aircraft} onClick={toAircraft}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="7" className="mp-line" />
                <path d="M12 1.5V6M12 18v4.5M1.5 12H6M18 12h4.5" className="mp-line" />
                <circle cx="12" cy="12" r="2.5" />
              </svg>
            </button>
            {ruler && (
              <button type="button" className={ruling ? 'mp-tool on' : 'mp-tool'} aria-label="Ruler" aria-pressed={ruling} onClick={toggleRuler}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M3.5 16.5l13-13 4 4-13 13z" className="mp-line" />
                  <path d="M7.5 12.5l2 2M10.5 9.5l2 2M13.5 6.5l2 2" className="mp-line" />
                </svg>
              </button>
            )}
          </div>
          <div className="mp-zoom" onMouseDown={hold}>
            <button type="button" className="mp-tool" aria-label="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={() => setZoom(zoom + 1)}>
              +
            </button>
            <button type="button" className="mp-tool" aria-label="Zoom out" disabled={zoom <= MIN_ZOOM} onClick={() => setZoom(zoom - 1)}>
              -
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="m-tools">
            <button type="button" aria-label="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={() => setZoom(zoom + 1)}>
              +
            </button>
            <button type="button" aria-label="Zoom out" disabled={zoom <= MIN_ZOOM} onClick={() => setZoom(zoom - 1)}>
              -
            </button>
            <button
              type="button"
              className={following || (!view && !flying) ? 'wide on' : 'wide'}
              onClick={() => {
                setFollow(true)
                setView(null)
              }}
            >
              {flying ? 'Aircraft' : stops ? 'Whole route' : 'Whole flight'}
            </button>
          </div>
          <div className="m-layers">
            <span className="m-north">N</span>
            <button type="button" className={showAirspace ? 'on' : undefined} aria-pressed={showAirspace} onClick={() => setLayer('airspace', !showAirspace)}>
              Airspace
            </button>
            {weather && (
              <button type="button" className={showRadar ? 'on' : undefined} aria-pressed={showRadar} onClick={() => setLayer('radar', !showRadar)}>
                Radar
              </button>
            )}
          </div>
        </>
      )}
      <span className="m-credit">{credits.join(', ')}</span>
    </div>
  )
}

const step = (span: number, about: number) => {
  const raw = span / about
  const size = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10))
  const lead = raw / size
  return (lead < 1.5 ? 1 : lead < 3.5 ? 2 : lead < 7.5 ? 5 : 10) * size
}

/**
 * A wind barb with its foot at 0,0 and its staff pointing up, to be turned to where the wind is from: a long
 * stroke for each 10 kt, a short one for 5, a flag for 50.
 */
function barb(kts: number): string {
  let left = Math.round(kts / 5) * 5
  let d = 'M0 0V-20'
  let at = -20
  for (; left >= 50; left -= 50, at += 6) d += `M0 ${at}L9 ${at + 2}L0 ${at + 5}Z`
  for (; left >= 10; left -= 10, at += 4) d += `M0 ${at}L9 ${at - 4}`
  if (left >= 5) d += `M0 ${at === -20 ? at + 4 : at}L5 ${(at === -20 ? at + 4 : at) - 2}`
  return d
}

/** The leg from the side: the ground, airspace, winds, the planned cruise and descent, the checkpoints, and the aircraft. */
export function Profile({
  leg,
  brief,
  descent,
  aircraft,
  extras
}: {
  leg: Leg
  brief: LegBrief
  descent: DescentSettings | null
  aircraft: { alongNm: number; altFt: number } | null
  extras: LegExtras | null
}) {
  const holder = useRef<HTMLDivElement>(null)
  const size = useSize(holder)
  const { profile, totalNm, cruise } = brief
  if (profile.length < 2) return <Empty>No terrain data.</Empty>

  const left = 50
  const right = 12
  const top = 30
  const bottom = 22
  const w = Math.max(10, size.w - left - right)
  const h = Math.max(10, size.h - top - bottom)
  const ceiling = Math.max(cruise.plannedFt, aircraft?.altFt ?? 0, ...profile.map((point) => point.groundFt)) * 1.12 || 1000
  const x = (nm: number) => left + (Math.max(0, Math.min(totalNm, nm)) / (totalNm || 1)) * w
  const y = (ft: number) => top + h - (Math.max(0, Math.min(ceiling, ft)) / ceiling) * h
  const ground = [`${left},${top + h}`, ...profile.map((point) => `${x(point.alongNm).toFixed(1)},${y(point.groundFt).toFixed(1)}`), `${left + w},${top + h}`].join(' ')
  const groundAt = (nm: number) => profile.reduce((best, point) => (Math.abs(point.alongNm - nm) < Math.abs(best.alongNm - nm) ? point : best), profile[0]).groundFt

  const levelOffFt = descent && brief.arrival ? brief.arrival.elevationFt + descent.arriveAboveFieldFt : null
  const todNm =
    levelOffFt !== null && descent ? Math.max(0, totalNm - Math.max(0, cruise.plannedFt - levelOffFt) / (Math.tan((descent.angleDeg * Math.PI) / 180) * 6076.12)) : totalNm
  const path = [`${x(0)},${y(cruise.plannedFt)}`, `${x(todNm).toFixed(1)},${y(cruise.plannedFt)}`]
  if (levelOffFt !== null) path.push(`${x(totalNm)},${y(levelOffFt).toFixed(1)}`)

  const feetStep = step(ceiling, 4)
  const feetTicks: number[] = []
  for (let ft = 0; ft <= ceiling; ft += feetStep) feetTicks.push(ft)
  const nmStep = step(totalNm, Math.max(3, Math.floor(w / 90)))
  const nmTicks: number[] = []
  for (let nm = 0; nm <= totalNm; nm += nmStep) nmTicks.push(nm)

  let lastEnd = -1000
  const pills = [{ text: leg.from.ident, at: 0 }, ...brief.navLog.filter((row) => row.ident).map((row) => ({ text: row.ident!, at: row.totalNm }))]
    .map((pill) => ({ ...pill, width: pill.text.length * 8 + 16 }))
    .filter((pill) => {
      const start = x(pill.at) - pill.width / 2
      if (start < lastEnd + 6) return false
      lastEnd = start + pill.width
      return true
    })

  // Winds at two heights between each pair of height lines, wherever that is clear of the ground.
  const barbs = (extras?.winds ?? []).flatMap((column) =>
    feetTicks
      .flatMap((ft) => [ft + feetStep / 4, ft + (feetStep * 3) / 4])
      .filter((ft) => ft < ceiling && ft > groundAt(column.alongNm) + feetStep / 4)
      // Kept a barb's length inside each end, so none hangs off the edge.
      .map((ft) => ({ nm: Math.max(totalNm * 0.03, Math.min(totalNm * 0.97, column.alongNm)), ft, wind: windAt({ at: 0, levels: column.levels }, ft) }))
  )
  // An area only as wide as a line still needs to be seen.
  const areas = (extras?.airspace ?? [])
    .filter((area) => area.floorFt < ceiling)
    .map((area) => ({ ...area, x1: x(area.fromNm), width: Math.max(3, x(area.toNm) - x(area.fromNm)) }))

  return (
    <div className="p-profile" ref={holder}>
      {size.w > 0 && (
        <svg width={size.w} height={size.h} role="img" aria-label="The leg from the side">
          <defs>
            <linearGradient id="p-ground" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#b09668" />
              <stop offset="1" stopColor="#4c7350" />
            </linearGradient>
          </defs>
          <rect x={left} y={top} width={w} height={h} className="p-sky" />
          {feetTicks.map((ft) => (
            <g key={`ft-${ft}`}>
              <line x1={left} x2={left + w} y1={y(ft)} y2={y(ft)} className="p-grid" />
              <text x={left - 6} y={y(ft) + 4} textAnchor="end" className="p-tick">
                {num(ft)}
              </text>
            </g>
          ))}
          {pills.map((pill) => (
            <line key={`drop-${pill.text}-${pill.at}`} x1={x(pill.at)} x2={x(pill.at)} y1={top} y2={top + h} className="p-grid" />
          ))}
          {areas.map((area, i) => (
            <g key={`area-${i}`} className={`p-area ${area.cls.toLowerCase()}`}>
              <rect x={area.x1} y={y(area.ceilingFt)} width={area.width} height={Math.max(2, y(area.floorFt) - y(area.ceilingFt))} />
              {area.width > 16 && (
                <text x={area.x1 + area.width / 2} y={y(area.ceilingFt) + 13} textAnchor="middle">
                  {area.cls}
                </text>
              )}
            </g>
          ))}
          {barbs.map((item, i) =>
            item.wind.kts < 3 ? (
              <circle key={`barb-${i}`} cx={x(item.nm)} cy={y(item.ft)} r={3} className="p-barb" />
            ) : (
              <path
                key={`barb-${i}`}
                d={barb(item.wind.kts)}
                transform={`translate(${x(item.nm).toFixed(1)} ${y(item.ft).toFixed(1)}) rotate(${Math.round(item.wind.fromTrue)})`}
                className="p-barb"
              />
            )
          )}
          <polygon points={ground} fill="url(#p-ground)" />
          <polyline points={path.join(' ')} className="p-path" />
          {nmTicks.map((nm) => (
            <text key={`nm-${nm}`} x={x(nm)} y={top + h + 16} textAnchor={nm === 0 ? 'start' : 'middle'} className="p-tick">
              {num(nm)}
            </text>
          ))}
          <text x={left + w} y={top + h + 16} textAnchor="end" className="p-tick">
            nm
          </text>
          {pills.map((pill) => (
            <g key={`pill-${pill.text}-${pill.at}`}>
              <rect x={Math.max(2, Math.min(size.w - pill.width - 2, x(pill.at) - pill.width / 2))} y={4} width={pill.width} height={20} rx={10} className="p-pill" />
              <text x={Math.max(2, Math.min(size.w - pill.width - 2, x(pill.at) - pill.width / 2)) + pill.width / 2} y={18} textAnchor="middle" className="p-pill-text">
                {pill.text}
              </text>
            </g>
          ))}
          {aircraft && (
            <g>
              <line x1={x(aircraft.alongNm)} x2={x(aircraft.alongNm)} y1={y(aircraft.altFt)} y2={top + h} className="p-you-line" />
              <circle cx={x(aircraft.alongNm)} cy={y(aircraft.altFt)} r={11} className="p-you-ring" />
              <circle cx={x(aircraft.alongNm)} cy={y(aircraft.altFt)} r={5} className="p-you" />
            </g>
          )}
        </svg>
      )}
    </div>
  )
}
