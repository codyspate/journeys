import type { Bounds, MapPath } from '../shared/tabletMap'
import type { VatsimArea, VatsimAtAirport, VatsimField, VatsimMapView, VatsimStation, VatsimUse } from '../shared/vatsim'
import { insideRing } from './airspace'
import { degPerPx, thinRing } from './basemap'

/**
 * Who is controlling on the VATSIM network, worked out from its public list of who is online and the community's
 * files of where each position's airspace is. Everything here only reads what it is given.
 */

/** Every choice about VATSIM, in one place. */
export const VATSIM = {
  /** The radio band controllers talk on. Anything outside it, such as the 199.998 observers sit on, is not a position. */
  lowestMhz: 118,
  highestMhz: 137,
  /** Approach areas are drawn from this zoom; centers always. */
  approachFromZoom: 4,
  /** Points of an outline closer together than this many pixels are merged. */
  thinPx: 1.5
} as const

/** What each kind of position is called. */
export const VATSIM_USE: Record<VatsimUse, string> = {
  ATIS: 'ATIS',
  DEL: 'Clearance',
  RMP: 'Ramp',
  GND: 'Ground',
  TWR: 'Tower',
  DEP: 'Departure',
  APP: 'Approach',
  CTR: 'Center',
  FSS: 'Flight service'
}

/** The order positions are listed in: weather first, then as they are used from the ramp out. */
const USE_ORDER: VatsimUse[] = ['ATIS', 'DEL', 'RMP', 'GND', 'TWR', 'DEP', 'APP', 'CTR', 'FSS']

type Box = { west: number; south: number; east: number; north: number }
/** The outlines of one piece of airspace. */
export interface VatsimShape {
  rings: MapPath[]
  box: Box
  label: { lat: number; lon: number } | null
}
interface FirRow {
  icao: string
  name: string
  prefix: string
  boundary: string
}
interface Tracon extends VatsimShape {
  id: string
  name: string
  prefixes: string[]
  suffix: string | null
}

/** The community's files, read into what is looked up in them. */
export interface VatsimBook {
  /** By ICAO code and by every other code the airport's positions log on with. */
  airports: Map<string, { icao: string; lat: number; lon: number }>
  firs: FirRow[]
  /** Groups of sectors that one position covers, by the group's code. */
  groups: Map<string, { name: string; boundaries: string[] }>
  /** What a country's centers are called on the radio, by the start of their codes: Center, Control, Radar. */
  radio: Map<string, string>
  boundaries: Map<string, VatsimShape[]>
  tracons: Tracon[]
}

export const emptyBook = (): VatsimBook => ({ airports: new Map(), firs: [], groups: new Map(), radio: new Map(), boundaries: new Map(), tracons: [] })

/** Reads the VATSpy data file: sections in brackets, fields between bars, comments after a semicolon. */
export function readVatspy(text: string, into: VatsimBook = emptyBook()): VatsimBook {
  let section = ''
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line[0] === ';') continue
    if (line[0] === '[') {
      section = line.replace(/[[\]]/g, '').toLowerCase()
      continue
    }
    const fields = line.split('|').map((field) => field.trim())
    if (section === 'countries' && fields.length >= 3) {
      if (fields[1] && fields[2]) into.radio.set(fields[1].toUpperCase(), fields[2])
    } else if (section === 'airports' && fields.length >= 5) {
      const [icao, , lat, lon, other] = fields
      const place = { icao: icao.toUpperCase(), lat: Number(lat), lon: Number(lon) }
      if (!place.icao || !Number.isFinite(place.lat) || !Number.isFinite(place.lon)) continue
      if (!into.airports.has(place.icao) || fields[6] !== '1') into.airports.set(place.icao, place)
      // Another code never takes the place of an airport's own.
      if (other && !into.airports.has(other.toUpperCase())) into.airports.set(other.toUpperCase(), place)
    } else if (section === 'firs' && fields.length >= 4) {
      const [icao, name, prefix, boundary] = fields
      if (icao) into.firs.push({ icao: icao.toUpperCase(), name, prefix: prefix.toUpperCase(), boundary: (boundary || icao).toUpperCase() })
    } else if (section === 'uirs' && fields.length >= 3) {
      const boundaries = fields[2]
        .split(',')
        .map((id) => id.trim().toUpperCase())
        .filter(Boolean)
      if (fields[0] && boundaries.length) into.groups.set(fields[0].toUpperCase(), { name: fields[1], boundaries })
    }
  }
  return into
}

type Feature = { properties?: Record<string, unknown> | null; geometry?: { type?: string; coordinates?: unknown } | null }

/** The outer rings of a map file's shape, as lon, lat pairs, with the box around them. */
function shapeOf(feature: Feature): VatsimShape | null {
  const geometry = feature.geometry
  const polygons = (geometry?.type === 'MultiPolygon' ? geometry.coordinates : geometry?.type === 'Polygon' ? [geometry.coordinates] : []) as unknown[]
  if (!Array.isArray(polygons)) return null
  const rings: MapPath[] = []
  const box = { west: 999, south: 999, east: -999, north: -999 }
  for (const polygon of polygons) {
    const outer = Array.isArray(polygon) ? (polygon[0] as unknown) : null
    if (!Array.isArray(outer)) continue
    const ring: MapPath = []
    for (const point of outer) {
      if (!Array.isArray(point)) continue
      const lon = Number(point[0])
      const lat = Number(point[1])
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue
      ring.push(lon, lat)
      if (lon < box.west) box.west = lon
      if (lon > box.east) box.east = lon
      if (lat < box.south) box.south = lat
      if (lat > box.north) box.north = lat
    }
    if (ring.length >= 6) rings.push(ring)
  }
  if (rings.length === 0) return null
  const lat = Number(feature.properties?.label_lat ?? NaN)
  const lon = Number(feature.properties?.label_lon ?? NaN)
  return { rings, box, label: Number.isFinite(lat) && Number.isFinite(lon) && feature.properties?.label_lat !== '' ? { lat, lon } : null }
}

const featuresOf = (file: unknown): Feature[] => {
  const list = (file as { features?: unknown } | null)?.features
  return Array.isArray(list) ? (list.filter((feature) => feature && typeof feature === 'object') as Feature[]) : []
}

/** Reads the file of center sectors. A code can have more than one shape. */
export function readBoundaries(file: unknown, into: VatsimBook = emptyBook()): VatsimBook {
  for (const feature of featuresOf(file)) {
    const id = typeof feature.properties?.id === 'string' ? feature.properties.id.toUpperCase() : ''
    const shape = id ? shapeOf(feature) : null
    if (!shape) continue
    const known = into.boundaries.get(id)
    if (known) known.push(shape)
    else into.boundaries.set(id, [shape])
  }
  return into
}

/** Reads the file of approach areas. */
export function readTracons(file: unknown, into: VatsimBook = emptyBook()): VatsimBook {
  for (const feature of featuresOf(file)) {
    const properties = feature.properties
    if (!properties) continue
    const prefixes = (Array.isArray(properties.prefix) ? properties.prefix : [properties.prefix]).filter((prefix): prefix is string => typeof prefix === 'string' && prefix !== '')
    const shape = prefixes.length ? shapeOf(feature) : null
    if (!shape) continue
    into.tracons.push({
      ...shape,
      id: typeof properties.id === 'string' ? properties.id : prefixes[0],
      name: typeof properties.name === 'string' ? properties.name : prefixes[0],
      prefixes: prefixes.map((prefix) => prefix.toUpperCase()),
      suffix: typeof properties.suffix === 'string' && properties.suffix ? properties.suffix.toUpperCase() : null
    })
  }
  return into
}

const USES: Record<string, VatsimUse> = { ATIS: 'ATIS', DEL: 'DEL', RMP: 'RMP', GND: 'GND', TWR: 'TWR', DEP: 'DEP', APP: 'APP', CTR: 'CTR', FSS: 'FSS' }
const BY_FACILITY: (VatsimUse | null)[] = [null, 'FSS', 'DEL', 'GND', 'TWR', 'APP', 'CTR']

/** A callsign's parts: `EHAM_M__TWR` is EHAM, M, TWR. */
const partsOf = (callsign: string) => callsign.toUpperCase().split('_').filter(Boolean)

/** When VATSIM's list says it was written, in ms. Its times carry more decimals than a date reads. */
const timeOf = (text: unknown): number | null => {
  if (typeof text !== 'string') return null
  const at = Date.parse(text.replace(/(\.\d{3})\d+/, '$1'))
  return Number.isFinite(at) ? at : null
}

/**
 * The positions that are online, from VATSIM's list. Observers and supervisors are left out, and so is everything
 * about the people: only callsigns and frequencies are kept.
 */
export function stationsOnline(feed: unknown): { at: number | null; stations: VatsimStation[] } {
  const data = (feed ?? {}) as { general?: { update_timestamp?: unknown }; controllers?: unknown; atis?: unknown }
  const stations: VatsimStation[] = []
  const seen = new Set<string>()
  const read = (list: unknown, atis: boolean) => {
    if (!Array.isArray(list)) return
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue
      const { callsign, frequency, facility, atis_code: code } = entry as Record<string, unknown>
      if (typeof callsign !== 'string' || !/^[A-Za-z0-9_-]{3,20}$/.test(callsign)) continue
      const parts = partsOf(callsign)
      const suffix = parts[parts.length - 1]
      const mhz = Number(frequency)
      if (parts.length < 2 || !(mhz >= VATSIM.lowestMhz && mhz < VATSIM.highestMhz)) continue
      if (suffix === 'OBS' || suffix === 'SUP') continue
      const use = atis ? 'ATIS' : (USES[suffix] ?? BY_FACILITY[Number(facility)] ?? null)
      if (!use || (!atis && use === 'ATIS')) continue
      const name = callsign.toUpperCase()
      if (seen.has(name)) continue
      seen.add(name)
      stations.push({
        callsign: name,
        use,
        mhz: Math.round(mhz * 1000) / 1000,
        ...(atis && typeof code === 'string' && /^[A-Za-z]$/.test(code) ? { code: code.toUpperCase() } : {})
      })
    }
  }
  read(data.controllers, false)
  read(data.atis, true)
  return { at: timeOf(data.general?.update_timestamp), stations }
}

/** The sectors a center or flight service callsign covers: the longest start of it the files know, then its code. */
function centerOf(parts: string[], book: VatsimBook): { id: string; name: string; boundaries: string[] } | null {
  const lead = parts.slice(0, -1)
  for (let n = lead.length; n >= 1; n--) {
    const key = lead.slice(0, n).join('_')
    const rows = book.firs.filter((fir) => fir.prefix === key)
    if (rows.length) return { id: rows[0].icao, name: rows[0].name, boundaries: unique(rows.map((row) => row.boundary)) }
    const group = book.groups.get(key)
    if (group) return { id: key, name: group.name, boundaries: group.boundaries }
  }
  const rows = book.firs.filter((fir) => fir.icao === lead[0])
  return rows.length ? { id: rows[0].icao, name: rows[0].name, boundaries: unique(rows.map((row) => row.boundary)) } : null
}

const unique = (list: string[]) => list.filter((item, i) => list.indexOf(item) === i)

/** The approach areas a callsign covers: the ones named for the longest start of it, and for its ending when they say one. */
function traconsOf(callsign: string, book: VatsimBook): Tracon[] {
  let best: Tracon[] = []
  let score = 0
  for (const tracon of book.tracons) {
    if (tracon.suffix && !callsign.endsWith(`_${tracon.suffix}`)) continue
    for (const prefix of tracon.prefixes) {
      if (!callsign.startsWith(`${prefix}_`)) continue
      const worth = prefix.length * 2 + (tracon.suffix ? 1 : 0)
      if (worth > score) {
        best = [tracon]
        score = worth
      } else if (worth === score && best.indexOf(tracon) < 0) best.push(tracon)
    }
  }
  return best
}

/** The network as it is drawn and listed: the airspace being worked, with boxes for finding it, and the airports. */
export interface VatsimPicture {
  at: number | null
  areas: (VatsimArea & { boxes: Box[] })[]
  fields: VatsimField[]
}

const ranked = (stations: VatsimStation[]) =>
  stations.slice().sort((a, b) => USE_ORDER.indexOf(a.use) - USE_ORDER.indexOf(b.use) || (a.callsign < b.callsign ? -1 : a.callsign > b.callsign ? 1 : 0))

/** Puts each online position where it belongs: at its airport, or over its approach area or center sectors. */
export function pictureOf(online: { at: number | null; stations: VatsimStation[] }, book: VatsimBook): VatsimPicture {
  const areas = new Map<string, VatsimArea & { boxes: Box[] }>()
  const fields = new Map<string, VatsimField>()
  const area = (key: string, id: string, name: string, kind: 'CTR' | 'APP', shapes: VatsimShape[], station: VatsimStation) => {
    const known = areas.get(key)
    if (known) {
      // Two positions can share an area by name and each bring a part of it.
      for (const shape of shapes) {
        if (known.boxes.indexOf(shape.box) >= 0) continue
        known.rings.push(...shape.rings)
        known.boxes.push(shape.box)
      }
      return void known.stations.push(station)
    }
    const rings = shapes.reduce<MapPath[]>((all, shape) => all.concat(shape.rings), [])
    if (rings.length === 0) return
    areas.set(key, { id, name, kind, stations: [station], rings, boxes: shapes.map((shape) => shape.box), label: shapes.find((shape) => shape.label)?.label ?? null })
  }
  for (const station of online.stations) {
    const parts = partsOf(station.callsign)
    if (station.use === 'CTR' || station.use === 'FSS') {
      const center = centerOf(parts, book)
      if (!center) continue
      const shapes = center.boundaries.reduce<VatsimShape[]>((all, id) => all.concat(book.boundaries.get(id) ?? []), [])
      const radio = station.use === 'FSS' ? 'Radio' : (book.radio.get(center.id.slice(0, 2)) ?? book.radio.get(center.id.slice(0, 1)) ?? 'Center')
      area(`CTR:${center.boundaries.join(',')}`, center.id, /center|control|radar|radio/i.test(center.name) ? center.name : `${center.name} ${radio}`, 'CTR', shapes, station)
      continue
    }
    if (station.use === 'APP' || station.use === 'DEP') {
      const tracons = traconsOf(station.callsign, book)
      if (tracons.length) area(`APP:${tracons[0].id}:${tracons[0].name}`, tracons[0].id, tracons[0].name, 'APP', tracons, station)
    }
    const airport = book.airports.get(parts[0])
    if (!airport) continue
    const known = fields.get(airport.icao)
    if (known) known.stations.push(station)
    else fields.set(airport.icao, { ident: airport.icao, lat: airport.lat, lon: airport.lon, stations: [station] })
  }
  return {
    at: online.at,
    areas: Array.from(areas.values()).map((one) => ({ ...one, stations: ranked(one.stations) })),
    fields: Array.from(fields.values()).map((field) => ({ ...field, stations: ranked(field.stations) }))
  }
}

const meets = (box: Box, view: Bounds) => box.west <= view.east && box.east >= view.west && box.south <= view.north && box.north >= view.south

/** What the map draws for a view: the airspace being worked that reaches into it, thinned for the zoom, and the airports. */
export function vatsimIn(picture: VatsimPicture, view: Bounds, zoom: number): Pick<VatsimMapView, 'areas' | 'fields'> {
  const gap = degPerPx(zoom) * VATSIM.thinPx
  const areas: VatsimArea[] = []
  for (const { boxes, ...area } of picture.areas) {
    if (area.kind === 'APP' && zoom < VATSIM.approachFromZoom) continue
    if (!boxes.some((box) => meets(box, view))) continue
    const rings = area.rings.map((ring) => thinRing(ring, gap)).filter((ring) => ring.length > 0)
    if (rings.length) areas.push({ ...area, rings })
  }
  return { areas, fields: picture.fields.filter((field) => field.lat >= view.south && field.lat <= view.north && field.lon >= view.west && field.lon <= view.east) }
}

/** Who to call at an airport: the positions at it, then the approach areas and the centers it sits under. */
export function vatsimAt(picture: VatsimPicture, airport: { ident: string; codes?: string[]; lat: number; lon: number }): VatsimAtAirport['stations'] {
  const idents = [airport.ident, ...(airport.codes ?? [])].map((code) => code.toUpperCase())
  const listed: VatsimAtAirport['stations'] = []
  const add = (station: VatsimStation, name: string) => {
    if (!listed.some((other) => other.callsign === station.callsign)) listed.push({ ...station, name })
  }
  const field = picture.fields.find((one) => idents.indexOf(one.ident) >= 0)
  for (const station of field?.stations ?? []) if (station.use !== 'APP' && station.use !== 'DEP') add(station, VATSIM_USE[station.use])
  const over = (area: VatsimPicture['areas'][number]) =>
    area.boxes.some((box) => airport.lon >= box.west && airport.lon <= box.east && airport.lat >= box.south && airport.lat <= box.north) &&
    area.rings.some((ring) => insideRing(ring, airport.lon, airport.lat))
  for (const area of picture.areas) if (area.kind === 'APP' && over(area)) for (const station of area.stations) add(station, area.name)
  for (const station of field?.stations ?? []) add(station, VATSIM_USE[station.use])
  for (const area of picture.areas) if (area.kind === 'CTR' && over(area)) for (const station of area.stations) add(station, area.name)
  return listed
}
