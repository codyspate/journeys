import { type MouseEvent as ReactMouseEvent, type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import { windAt } from '../core/weather'
import type { LiveSim } from '../shared/airframe'
import type { LegBrief } from '../shared/brief'
import type { DescentSettings, Leg } from '../shared/journey'
import type { BasemapView, Bounds, LegExtras, MapAirspace, MapPath } from '../shared/tabletMap'
import { frequencyLabel, isVor } from '../shared/vorCourse'
import { Empty, num } from './ui'

/**
 * SPIKE. The tablet's moving map and its side view of the leg. Both are drawn here from scratch for the sim's
 * older browser, which can't run the desktop app's map. The ground is tinted by height from open elevation tiles;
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

/** Where the map gets what it draws. Everything comes from the desktop app, so the tablet talks to nothing else. */
export interface MapSource {
  airportsIn: (bounds: Bounds, most: number) => Promise<MapAirport[]>
  basemapIn: (bounds: Bounds, zoom: number) => Promise<BasemapView | null>
  airspaceIn: (bounds: Bounds, zoom: number) => Promise<MapAirspace[]>
  /** A map picture as a data: address, or null when there is none. */
  tile: (kind: 'terrain' | 'radar', zoom: number, x: number, y: number) => Promise<string | null>
}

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

const WATER = [26, 54, 86]
/** Height in feet to a color, low green to high pale rock. */
const RAMP: [number, number, number, number][] = [
  [0, 70, 108, 76],
  [1500, 118, 142, 90],
  [3500, 172, 160, 106],
  [6000, 174, 138, 94],
  [9000, 148, 112, 90],
  [13000, 196, 190, 184]
]

/** Turns an elevation tile (height packed into red, green and blue) into shaded ground. */
function tint(image: ImageData, metersPerPixel: number) {
  const { data } = image
  const heights = new Float32Array(TILE * TILE)
  for (let i = 0; i < heights.length; i++) heights[i] = data[i * 4] * 256 + data[i * 4 + 1] + data[i * 4 + 2] / 256 - 32768
  for (let row = 0; row < TILE; row++) {
    for (let column = 0; column < TILE; column++) {
      const i = row * TILE + column
      const meters = heights[i]
      let color: number[] = WATER
      if (meters > 0) {
        const ft = meters * 3.28084
        let stop = 0
        while (stop < RAMP.length - 2 && ft > RAMP[stop + 1][0]) stop++
        const low = RAMP[stop]
        const high = RAMP[stop + 1]
        const part = Math.max(0, Math.min(1, (ft - low[0]) / (high[0] - low[0])))
        // Light from the north-west: ground rising to the south-east faces it.
        const east = heights[row * TILE + Math.min(TILE - 1, column + 1)] - heights[row * TILE + Math.max(0, column - 1)]
        const south = heights[Math.min(TILE - 1, row + 1) * TILE + column] - heights[Math.max(0, row - 1) * TILE + column]
        const light = 1 + Math.max(-0.3, Math.min(0.3, ((east + south) / metersPerPixel) * 1.5))
        color = [1, 2, 3].map((channel) => Math.min(255, (low[channel] + (high[channel] - low[channel]) * part) * light))
      }
      data[i * 4] = color[0]
      data[i * 4 + 1] = color[1]
      data[i * 4 + 2] = color[2]
      data[i * 4 + 3] = 255
    }
  }
}

let tinted: Record<string, ImageData> = {}
let tintedCount = 0

function TerrainTile({ source, zoom, x, y, left, top }: { source: MapSource; zoom: number; x: number; y: number; left: number; top: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const context = ref.current?.getContext('2d')
    if (!context) return
    const key = `${zoom}/${x}/${y}`
    if (tinted[key]) {
      context.putImageData(tinted[key], 0, 0)
      return
    }
    let current = true
    const image = new Image()
    image.onload = () => {
      if (!current) return
      try {
        context.drawImage(image, 0, 0)
        const pixels = context.getImageData(0, 0, TILE, TILE)
        const lat = latOf((y + 0.5) * TILE, zoom)
        tint(pixels, (156543 / Math.pow(2, zoom)) * Math.cos((lat * Math.PI) / 180))
        if (tintedCount > 120) {
          tinted = {}
          tintedCount = 0
        }
        tinted[key] = pixels
        tintedCount++
        context.putImageData(pixels, 0, 0)
      } catch {
        // A browser that won't hand back the pixels leaves the tile dark, and the map still works.
        context.clearRect(0, 0, TILE, TILE)
      }
    }
    source.tile('terrain', zoom, x, y).then(
      (address) => {
        if (current && address) image.src = address
      },
      () => undefined
    )
    return () => {
      current = false
    }
    // The source is the same object for the life of the app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, x, y])
  return <canvas ref={ref} className="m-tile" width={TILE} height={TILE} style={{ left, top }} />
}

const radarKept: Record<string, { at: number; address: string }> = {}

function RadarTile({ source, zoom, x, y, left, top, size }: { source: MapSource; zoom: number; x: number; y: number; left: number; top: number; size: number }) {
  const key = `${zoom}/${x}/${y}`
  const known = radarKept[key] && Date.now() - radarKept[key].at < 5 * 60_000 ? radarKept[key].address : null
  const [address, setAddress] = useState<string | null>(known)
  useEffect(() => {
    if (known) return
    let current = true
    source.tile('radar', zoom, x, y).then(
      (got) => {
        if (got) radarKept[key] = { at: Date.now(), address: got }
        if (current) setAddress(got)
      },
      () => undefined
    )
    return () => {
      current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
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

export function MoveMap({
  leg,
  stops,
  lines,
  brief,
  live,
  source,
  weather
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
}) {
  const holder = useRef<HTMLDivElement>(null)
  const size = useSize(holder)
  const aircraft = live.connected && live.lat !== null && live.lon !== null ? { lat: live.lat, lon: live.lon } : null
  const flying = aircraft !== null && live.onGround === false
  const [follow, setFollow] = useState(true)
  const [view, setView] = useState<{ center: Point; zoom: number } | null>(null)
  const [airports, setAirports] = useState<MapAirport[]>([])
  const [drawn, setDrawn] = useState<Drawn | null>(null)
  const [showAirspace, setShowAirspace] = useState(true)
  const [showRadar, setShowRadar] = useState(true)
  const drag = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null)

  const route: Point[] = stops ?? (leg ? [leg.from, ...(leg.vorRoute ?? []), leg.to] : [])
  const flown = lines ?? []
  const whole = fit(route.length ? route : flown.length ? flown.reduce<Point[]>((all, line) => all.concat(line), []) : aircraft ? [aircraft] : [], size)
  const following = follow && flying
  const zoom = view?.zoom ?? (following ? Math.max(whole.zoom, 7) : whole.zoom)
  const center = following ? aircraft! : (view?.center ?? whole.center)
  const cx = xOf(center.lon, zoom)
  const cy = yOf(center.lat, zoom)
  const px = (point: Point): Px => ({ x: xOf(point.lon, zoom) - cx + size.w / 2, y: yOf(point.lat, zoom) - cy + size.h / 2 })
  const inView = (at: Px, margin = 20) => at.x > -margin && at.y > -margin && at.x < size.w + margin && at.y < size.h + margin

  const bounds: Bounds = {
    south: latOf(cy + size.h / 2, zoom),
    north: latOf(cy - size.h / 2, zoom),
    west: lonOf(cx - size.w / 2, zoom),
    east: lonOf(cx + size.w / 2, zoom)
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
  const shift = drawn ? `translate(${(drawn.originX - cx + size.w / 2).toFixed(1)} ${(drawn.originY - cy + size.h / 2).toFixed(1)})` : undefined

  const tiles: { key: string; x: number; y: number; left: number; top: number }[] = []
  const radar: { key: string; x: number; y: number; left: number; top: number }[] = []
  const radarZoom = Math.min(zoom, RADAR_MAX_ZOOM)
  const radarSize = TILE * Math.pow(2, zoom - radarZoom)
  if (size.w > 0) {
    const cover = (tile: number, tileZoom: number, into: typeof tiles) => {
      const count = Math.pow(2, tileZoom)
      const firstY = Math.max(0, Math.floor((cy - size.h / 2) / tile))
      const lastY = Math.min(count - 1, Math.floor((cy + size.h / 2) / tile))
      for (let ty = firstY; ty <= lastY; ty++) {
        for (let tx = Math.floor((cx - size.w / 2) / tile); tx <= Math.floor((cx + size.w / 2) / tile); tx++) {
          into.push({ key: `${tileZoom}/${tx}/${ty}`, x: ((tx % count) + count) % count, y: ty, left: Math.round(tx * tile - cx + size.w / 2), top: Math.round(ty * tile - cy + size.h / 2) })
        }
      }
    }
    cover(TILE, zoom, tiles)
    if (weather && showRadar) cover(radarSize, radarZoom, radar)
  }

  const setZoom = (next: number) => setView({ center, zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next)) })
  const down = (event: ReactMouseEvent) => {
    drag.current = { x: event.clientX, y: event.clientY, cx, cy }
  }
  const move = (event: ReactMouseEvent) => {
    const from = drag.current
    if (!from) return
    if (Math.abs(event.clientX - from.x) + Math.abs(event.clientY - from.y) < 6) return
    setFollow(false)
    setView({ center: { lat: latOf(from.cy - (event.clientY - from.y), zoom), lon: lonOf(from.cx - (event.clientX - from.x), zoom) }, zoom })
  }
  const up = () => {
    drag.current = null
  }

  const endStops = stops ?? (leg ? [leg.from, leg.to] : [])
  const ends = endStops.map((stop) => stop.ident)
  const routePx = route.map(px)
  const checkpoints = zoom >= 7 && brief ? brief.navLog.filter((row) => row.kind === 'town') : []
  const plane = aircraft ? px(aircraft) : null
  // Labels in order of what matters, leaving out any that would sit on top of one already placed.
  const taken: Px[] = [...routePx, ...checkpoints.map(px)]
  const clear = (at: Px, wide: number) => inView(at, 0) && !taken.some((other) => Math.abs(other.x - at.x) < wide && Math.abs(other.y - at.y) < 26)
  const shown: { airport: MapAirport; at: Px }[] = []
  for (const airport of airports) {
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

  const credits = ['Natural Earth', 'Terrain Tiles']
  if (showAirspace) credits.push('openAIP')
  if (weather && showRadar) credits.push('RainViewer')

  return (
    <div className="m-map" ref={holder} onMouseDown={down} onMouseMove={move} onMouseUp={up} onMouseLeave={up}>
      {tiles.map((tile) => (
        <TerrainTile key={tile.key} source={source} zoom={zoom} x={tile.x} y={tile.y} left={tile.left} top={tile.top} />
      ))}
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
      {radar.map((tile) => (
        <RadarTile key={tile.key} source={source} zoom={radarZoom} x={tile.x} y={tile.y} left={tile.left} top={tile.top} size={radarSize} />
      ))}
      {size.w > 0 && (
        <svg className="m-over" width={size.w} height={size.h}>
          {fresh && showAirspace && air && (
            <g transform={shift}>
              {air.map((kind) => (
                <path key={kind.cls} d={kind.d} className={`a-ring ${kind.cls.toLowerCase()}`} />
              ))}
            </g>
          )}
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
          {routePx.length > 1 && <polyline points={routePx.map((at) => `${at.x.toFixed(1)},${at.y.toFixed(1)}`).join(' ')} className="m-route-edge" />}
          {routePx.length > 1 && <polyline points={routePx.map((at) => `${at.x.toFixed(1)},${at.y.toFixed(1)}`).join(' ')} className="m-route" />}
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
                  <Label x={at.x + 13} y={at.y - 4} text={`${fix.ident} ${isVor(fix) ? frequencyLabel(fix) : ''}`} kind="station" />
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
          {plane && inView(plane, 40) && (
            <g transform={`translate(${plane.x.toFixed(1)} ${plane.y.toFixed(1)}) rotate(${Math.round(live.headingTrue ?? 0)}) scale(1.5)`}>
              <path d={PLANE} className="m-plane" />
            </g>
          )}
        </svg>
      )}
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
          {flying ? 'Aircraft' : stops ? 'Whole route' : 'Whole leg'}
        </button>
      </div>
      <div className="m-layers">
        <span className="m-north">N</span>
        <button type="button" className={showAirspace ? 'on' : undefined} aria-pressed={showAirspace} onClick={() => setShowAirspace(!showAirspace)}>
          Airspace
        </button>
        {weather && (
          <button type="button" className={showRadar ? 'on' : undefined} aria-pressed={showRadar} onClick={() => setShowRadar(!showRadar)}>
            Radar
          </button>
        )}
      </div>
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
  const ceiling = Math.max(cruise.suggestedFt, aircraft?.altFt ?? 0, ...profile.map((point) => point.groundFt)) * 1.12 || 1000
  const x = (nm: number) => left + (Math.max(0, Math.min(totalNm, nm)) / (totalNm || 1)) * w
  const y = (ft: number) => top + h - (Math.max(0, Math.min(ceiling, ft)) / ceiling) * h
  const ground = [`${left},${top + h}`, ...profile.map((point) => `${x(point.alongNm).toFixed(1)},${y(point.groundFt).toFixed(1)}`), `${left + w},${top + h}`].join(' ')
  const groundAt = (nm: number) => profile.reduce((best, point) => (Math.abs(point.alongNm - nm) < Math.abs(best.alongNm - nm) ? point : best), profile[0]).groundFt

  const levelOffFt = descent && brief.arrival ? brief.arrival.elevationFt + descent.arriveAboveFieldFt : null
  const todNm = levelOffFt !== null && descent ? Math.max(0, totalNm - Math.max(0, cruise.suggestedFt - levelOffFt) / (Math.tan((descent.angleDeg * Math.PI) / 180) * 6076.12)) : totalNm
  const path = [`${x(0)},${y(cruise.suggestedFt)}`, `${x(todNm).toFixed(1)},${y(cruise.suggestedFt)}`]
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
  const areas = (extras?.airspace ?? []).filter((area) => area.floorFt < ceiling).map((area) => ({ ...area, x1: x(area.fromNm), width: Math.max(3, x(area.toNm) - x(area.fromNm)) }))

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
              <path key={`barb-${i}`} d={barb(item.wind.kts)} transform={`translate(${x(item.nm).toFixed(1)} ${y(item.ft).toFixed(1)}) rotate(${Math.round(item.wind.fromTrue)})`} className="p-barb" />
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
