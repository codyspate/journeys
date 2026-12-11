import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FacilityDataType, FacilityListType, open, Protocol, type RecvFacilityData, type SimConnectConnection } from 'node-simconnect'
import { corridorNm, inCorridor, navKey, spine } from '../core/navdata'
import type { AirportFrequency, NavdataState, NavKind, NavLink, NavPoint } from '../shared/navdata'

/**
 * The sim's own navigation data, read over SimConnect and kept on disk: every waypoint, VOR and NDB in the world as
 * a short list, and the airways through the ones near a flight, read the first time a flight there asks for them.
 *
 * Names and layouts are the MSFS 2024 SDK's (SimConnect_RequestAllFacilities, SimConnect_AddToFacilityDefinition:
 * the WAYPOINT entry point with its ROUTE children, and AIRPORT with its FREQUENCY children), checked against a
 * running sim. This uses its own connection, since listing the whole world needs the 2024 protocol.
 */

type Row = [ident: string, region: string, lat: number, lon: number, magVarEast: number, freqKhz?: number]
interface World {
  readAt: number
  W: Row[]
  V: Row[]
  N: Row[]
}
/** What was read for one point: the sim's waypoint type, whether it is a terminal point, and its airway stretches. */
type Detail = [wpType: number, terminal: 0 | 1, routes: [airway: string, level: 1 | 2 | 3, nextKey: string, prevKey: string][]]

const WAYPOINT_FIELDS = ['OPEN WAYPOINT', 'LATITUDE', 'LONGITUDE', 'TYPE', 'MAGVAR', 'N_ROUTES', 'ICAO', 'REGION', 'IS_TERMINAL_WPT']
const ROUTE_FIELDS = [
  'OPEN ROUTE',
  'NAME',
  'TYPE',
  'NEXT_ICAO',
  'NEXT_REGION',
  'NEXT_TYPE',
  'NEXT_LATITUDE',
  'NEXT_LONGITUDE',
  'NEXT_ALTITUDE',
  'PREV_ICAO',
  'PREV_REGION',
  'PREV_TYPE',
  'PREV_LATITUDE',
  'PREV_LONGITUDE',
  'PREV_ALTITUDE',
  'CLOSE ROUTE',
  'CLOSE WAYPOINT'
]
const AIRPORT_FIELDS = ['OPEN AIRPORT', 'LATITUDE', 'OPEN FREQUENCY', 'TYPE', 'FREQUENCY', 'NAME', 'CLOSE FREQUENCY', 'CLOSE AIRPORT']
const WAYPOINT_DEF = 1
const AIRPORT_DEF = 2
const FREQUENCY_USES = [
  '',
  'ATIS',
  'Multicom',
  'Unicom',
  'CTAF',
  'Ground',
  'Tower',
  'Clearance',
  'Approach',
  'Departure',
  'Center',
  'FSS',
  'AWOS',
  'ASOS',
  'Clearance (pre-taxi)',
  'Clearance (remote)'
]

/** The sim gives variation as degrees west, 0 to 360. Journeys keeps it east positive. */
const east = (simMagVar: number) => {
  const west = simMagVar > 180 ? simMagVar - 360 : simMagVar
  return Math.round(-west * 10) / 10
}
const place = (value: number) => Math.round(value * 1e5) / 1e5
const kindOf = (typeChar: number): NavKind | null => (typeChar === 87 ? 'W' : typeChar === 86 ? 'V' : typeChar === 78 ? 'N' : null)

interface Pending {
  key: string
  detail: Detail
  finish: (detail: Detail | null) => void
  timer: NodeJS.Timeout
}

export class Navdata {
  private world: World | null = null
  private details = new Map<string, Detail>()
  private byKey: Map<string, NavPoint> | null = null
  private handle: SimConnectConnection | null = null
  private opening: Promise<SimConnectConnection | null> | null = null
  private pending = new Map<number, Pending>()
  private bySend = new Map<number, number>()
  private frequencies = new Map<number, { rows: AirportFrequency[]; finish: (rows: AirportFrequency[] | null) => void; timer: NodeJS.Timeout }>()
  private nextRequest = 1000
  private busy: NavdataState['busy'] = null
  private problem: string | null = null
  private saveTimer: NodeJS.Timeout | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private listing: Promise<boolean> | null = null

  /** `simOk` says whether the sim may be reached at all (not in a sim-less test copy). */
  constructor(
    private dir: string,
    private simOk: () => boolean
  ) {
    try {
      if (existsSync(this.file('world'))) this.world = JSON.parse(readFileSync(this.file('world'), 'utf8')) as World
      if (existsSync(this.file('airways'))) this.details = new Map(Object.entries(JSON.parse(readFileSync(this.file('airways'), 'utf8')) as Record<string, Detail>))
    } catch (error) {
      console.error('Could not read the saved navigation data; it will be read from the sim again:', error)
      this.world = null
      this.details = new Map()
    }
  }

  private file(name: 'world' | 'airways') {
    return join(this.dir, `${name}.json`)
  }

  state(): NavdataState {
    return {
      listed: this.world !== null,
      waypoints: this.world?.W.length ?? 0,
      stations: (this.world?.V.length ?? 0) + (this.world?.N.length ?? 0),
      readAt: this.world?.readAt ?? null,
      simReady: this.handle !== null,
      busy: this.busy,
      problem: this.problem
    }
  }

  private write(name: 'world' | 'airways', value: unknown) {
    try {
      mkdirSync(this.dir, { recursive: true })
      const temp = `${this.file(name)}.tmp`
      writeFileSync(temp, JSON.stringify(value))
      renameSync(temp, this.file(name))
    } catch (error) {
      console.error('Could not save navigation data:', error)
    }
  }

  private saveSoon() {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.write('airways', Object.fromEntries(this.details))
    }, 3000)
  }

  /** Opens the connection used for navigation data, or null when the sim isn't there. Closed again after a quiet spell. */
  private connect(): Promise<SimConnectConnection | null> {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => this.close(), 120_000)
    if (this.handle) return Promise.resolve(this.handle)
    if (!this.simOk()) return Promise.resolve(null)
    this.opening ??= open('Journeys navigation data', Protocol.SunRise).then(
      ({ handle }) => {
        this.opening = null
        this.handle = handle
        for (const field of [...WAYPOINT_FIELDS, ...ROUTE_FIELDS]) handle.addToFacilityDefinition(WAYPOINT_DEF, field)
        for (const field of AIRPORT_FIELDS) handle.addToFacilityDefinition(AIRPORT_DEF, field)
        handle.on('facilityData', (recv) => this.onData(recv))
        handle.on('facilityDataEnd', (recv) => this.onEnd(recv.userRequestId))
        handle.on('exception', (recv) => {
          const request = this.bySend.get(recv.sendId)
          if (request !== undefined) this.onEnd(request, true)
        })
        const gone = () => {
          if (this.handle === handle) this.handle = null
        }
        handle.on('close', gone)
        handle.on('quit', gone)
        handle.on('error', gone)
        return handle
      },
      () => {
        this.opening = null
        return null
      }
    )
    return this.opening
  }

  close() {
    try {
      this.handle?.close()
    } catch {
      // Already gone.
    }
    this.handle = null
  }

  private onData(recv: RecvFacilityData) {
    const data = recv.data
    const frequency = this.frequencies.get(recv.userRequestId)
    if (frequency) {
      if (recv.type !== FacilityDataType.FREQUENCY) return
      const type = data.readInt32()
      const hz = data.readInt32()
      const name = data.readString64()
      if (hz > 0) frequency.rows.push({ use: FREQUENCY_USES[type] || 'Other', name: name.trim(), mhz: Math.round(hz / 1000) / 1000 })
      return
    }
    const pending = this.pending.get(recv.userRequestId)
    if (!pending) return
    if (recv.type === FacilityDataType.WAYPOINT) {
      data.readFloat64()
      data.readFloat64()
      pending.detail[0] = data.readInt32()
      data.readFloat32()
      data.readInt32()
      data.readString8()
      data.readString8()
      pending.detail[1] = data.readInt32() ? 1 : 0
    } else if (recv.type === FacilityDataType.ROUTE) {
      const airway = data.readString32().trim()
      const type = data.readInt32()
      const end = () => {
        const [ident, region, kind] = [data.readString8(), data.readString8(), kindOf(data.readInt32())]
        data.readFloat64()
        data.readFloat64()
        data.readFloat32()
        return kind && ident.trim() ? navKey(kind, ident, region) : ''
      }
      const next = end()
      const prev = end()
      if (airway && (type === 1 || type === 2 || type === 3) && (next || prev)) pending.detail[2].push([airway, type, next, prev])
    }
  }

  private onEnd(request: number, failed = false) {
    const frequency = this.frequencies.get(request)
    if (frequency) {
      clearTimeout(frequency.timer)
      this.frequencies.delete(request)
      frequency.finish(failed ? null : frequency.rows)
      return
    }
    const pending = this.pending.get(request)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(request)
    pending.finish(failed ? null : pending.detail)
  }

  /** Reads the list of every waypoint and station in the world, once, and keeps it. False when the sim isn't there. */
  list(again = false): Promise<boolean> {
    if (this.world && !again) return Promise.resolve(true)
    this.listing ??= this.readWorld().finally(() => (this.listing = null))
    return this.listing
  }

  private async readWorld(): Promise<boolean> {
    const handle = await this.connect()
    if (!handle) return false
    this.busy = { doing: "Reading the sim's waypoints and stations", share: null }
    const world: World = { readAt: Date.now(), W: [], V: [], N: [] }
    const parts = { W: 0, V: 0, N: 0 }
    const ended = new Set<string>()
    return new Promise<boolean>((resolve) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer)
        handle.off('waypointList', onWaypoints)
        handle.off('vorList', onVors)
        handle.off('ndbList', onNdbs)
        this.busy = null
        if (ok && world.W.length > 1000) {
          this.world = world
          this.byKey = null
          this.problem = null
          this.write('world', world)
        } else this.problem = "The sim didn't hand over its list of waypoints. Journeys will ask again next time."
        resolve(ok && this.world !== null)
      }
      const timer = setTimeout(() => finish(false), 90_000)
      const part = (kind: 'W' | 'V' | 'N', outOf: number) => {
        parts[kind]++
        if (parts[kind] >= outOf) ended.add(kind)
        if (ended.size === 3) finish(true)
      }
      const onWaypoints = (list: { waypoints: { icao: string; region: string; latitude: number; longitude: number; magVar: number }[]; outOf: number }) => {
        for (const w of list.waypoints) world.W.push([w.icao.trim(), w.region.trim(), place(w.latitude), place(w.longitude), east(w.magVar)])
        part('W', list.outOf)
      }
      const onVors = (list: { vors: { icao: string; region: string; latitude: number; longitude: number; magVar: number; frequency: number }[]; outOf: number }) => {
        for (const v of list.vors) world.V.push([v.icao.trim(), v.region.trim(), place(v.latitude), place(v.longitude), east(v.magVar), Math.round(v.frequency / 1000)])
        part('V', list.outOf)
      }
      const onNdbs = (list: { ndbs: { icao: string; region: string; latitude: number; longitude: number; magVar: number; frequency: number }[]; outOf: number }) => {
        for (const n of list.ndbs) world.N.push([n.icao.trim(), n.region.trim(), place(n.latitude), place(n.longitude), east(n.magVar), Math.round(n.frequency / 1000)])
        part('N', list.outOf)
      }
      handle.on('waypointList', onWaypoints)
      handle.on('vorList', onVors)
      handle.on('ndbList', onNdbs)
      // The wrapper sends these two arguments the other way round from the SDK (type first, then the request id),
      // so they are given to it swapped.
      const ask = handle.requestAllFacilities.bind(handle) as unknown as (type: number, request: number) => number
      ask(FacilityListType.WAYPOINT, 901)
      ask(FacilityListType.VOR, 902)
      ask(FacilityListType.NDB, 903)
    })
  }

  private index(): Map<string, NavPoint> {
    if (this.byKey) return this.byKey
    const all = new Map<string, NavPoint>()
    if (this.world) {
      for (const kind of ['W', 'V', 'N'] as const) {
        for (const [ident, region, lat, lon, magVarDeg, freqKhz] of this.world[kind]) {
          const key = navKey(kind, ident, region)
          all.set(key, { key, ident, region, kind, lat, lon, magVarDeg, ...(freqKhz ? { freqKhz } : {}) })
        }
      }
    }
    return (this.byKey = all)
  }

  private detail(handle: SimConnectConnection, point: NavPoint): Promise<Detail | null> {
    return new Promise((resolve) => {
      const request = this.nextRequest++
      const timer = setTimeout(() => this.onEnd(request, true), 8000)
      this.pending.set(request, { key: point.key, detail: [0, 0, []], finish: resolve, timer })
      try {
        const send = handle.requestFacilityData(WAYPOINT_DEF, request, point.ident, point.region, point.kind as never)
        this.bySend.set(send, request)
        if (this.bySend.size > 20000) this.bySend.clear()
      } catch {
        this.onEnd(request, true)
      }
    })
  }

  /**
   * The points and airways around the direct line between two places. Whatever the sim hasn't been asked about yet
   * is read now, when the sim is running; otherwise the answer holds what was read before.
   */
  async around(from: { lat: number; lon: number }, to: { lat: number; lon: number }): Promise<{ points: Map<string, NavPoint>; links: NavLink[]; complete: boolean }> {
    await this.list()
    const all = this.index()
    const total = spine(from, to, 25)
    const width = corridorNm((total.length - 1) * 25)
    const [south, north] = [Math.min(from.lat, to.lat) - width / 50, Math.max(from.lat, to.lat) + width / 50]
    const points = new Map<string, NavPoint>()
    for (const point of all.values()) {
      if (point.lat < south || point.lat > north) continue
      if (inCorridor(total, point, width)) points.set(point.key, point)
    }
    const missing = [...points.values()].filter((point) => !this.details.has(point.key))
    let complete = missing.length === 0
    if (missing.length) {
      const handle = await this.connect()
      if (handle) {
        let finished = 0
        let failed = 0
        this.busy = { doing: 'Reading airways from the sim', share: 0 }
        const queue = [...missing]
        const worker = async () => {
          for (let point = queue.pop(); point; point = queue.pop()) {
            const detail = this.handle ? await this.detail(handle, point) : null
            if (detail) this.details.set(point.key, detail)
            else failed++
            finished++
            if (this.busy) this.busy.share = finished / missing.length
          }
        }
        await Promise.all(Array.from({ length: 60 }, worker))
        this.busy = null
        this.saveSoon()
        // A few points the sim won't answer for are normal; many means the read didn't really happen.
        complete = failed < missing.length * 0.2
        this.problem = complete ? null : "The sim didn't answer for many of the waypoints here. Try again in a moment."
      }
    }
    const links: NavLink[] = []
    const seen = new Set<string>()
    const add = (a: string, b: string, airway: string, level: 1 | 2 | 3) => {
      if (!a || !b) return
      const id = a < b ? `${airway}|${a}|${b}` : `${airway}|${b}|${a}`
      if (seen.has(id)) return
      seen.add(id)
      // A stretch may lead to a point just outside the corridor; it is brought in so the airway can be followed.
      for (const key of [a, b]) {
        if (points.has(key)) continue
        const outside = all.get(key)
        if (!outside) return
        points.set(key, outside)
      }
      links.push({ a, b, airway, level: level === 1 ? 'low' : level === 2 ? 'high' : 'both' })
    }
    for (const point of [...points.values()]) {
      const detail = this.details.get(point.key)
      if (!detail) continue
      if (point.kind === 'W') {
        point.wpType = detail[0]
        point.terminal = detail[1] === 1
      }
      for (const [airway, level, next, prev] of detail[2]) {
        add(point.key, next, airway, level)
        add(prev, point.key, airway, level)
      }
    }
    return { points, links, complete }
  }

  /** An airport's radio frequencies, from the sim. Null when the sim isn't running or doesn't answer. */
  async airportFrequencies(ident: string): Promise<AirportFrequency[] | null> {
    const handle = await this.connect()
    if (!handle) return null
    return new Promise((resolve) => {
      const request = this.nextRequest++
      const timer = setTimeout(() => this.onEnd(request, true), 6000)
      this.frequencies.set(request, { rows: [], finish: resolve, timer })
      try {
        // Airports are asked for by ident alone; the sim refuses an airport request that names a type.
        const send = handle.requestFacilityData(AIRPORT_DEF, request, ident)
        this.bySend.set(send, request)
      } catch {
        this.onEnd(request, true)
      }
    })
  }
}
