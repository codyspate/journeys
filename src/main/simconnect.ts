import { EventEmitter } from 'node:events'
import { EventFlag, InitPosition, open, Protocol, RawBuffer, SimConnectConstants, type SimConnectConnection, SimConnectDataType, SimConnectPeriod } from 'node-simconnect'
import type { NumberRead, SavedPosition, SimPort } from '../core/restore'
import { OPTIONAL_TELEMETRY_FIELDS, type OptionalTelemetryKey, TELEMETRY_FIELDS, type TelemetrySample } from '../shared/logbook'
import type { AircraftInfo, PositionMethod, SimStatus, StateValues, StateVar } from '../shared/types'

const RECONNECT_MS = 3000
const READ_TIMEOUT_MS = 4000
const HIGHEST_PRIORITY = 1
const USER = SimConnectConstants.OBJECT_ID_USER
/** G and airspeed peaks are read every this many sim frames: often enough to catch a spike between the 1 Hz samples. */
const PEAK_EVERY_FRAMES = 2
/** Optional values older than this are dropped rather than attached to a newer sample. */
const OPTIONAL_STALE_MS = 3000

/** One sim value behind an optional telemetry field. `rejected` is set if the sim doesn't know the name. */
type OptionalDatum = { key: OptionalTelemetryKey; rejected: boolean }

type Pending = { readString: boolean; resolve: (value: number | string | null) => void }

export class SimConnection extends EventEmitter implements SimPort {
  private handle: SimConnectConnection | null = null
  private simName: string | null = null
  private retry: NodeJS.Timeout | null = null
  private stopped = false

  private nextId = 1
  private definitions = new Map<string, number>()
  private events = new Map<string, number>()
  private pending = new Map<number, Pending>()
  private sent = new Map<number, string>()
  private errors: string[] = []
  private initPositionDefinition: number | null = null
  private telemetryRequest: number | null = null
  private telemetryWarned = false
  private pauseEvent: number | null = null
  private pauseFlags = 0
  // Optional telemetry is kept apart from the main read, so nothing here can ever stop a flight being logged.
  private optionalRequest: number | null = null
  private optionalData: OptionalDatum[] = []
  private optionalSends = new Map<number, OptionalDatum>()
  /** Requests for optional extras. If the sim refuses one, this runs and nothing is reported anywhere else. */
  private quietSends = new Map<number, () => void>()
  private optional: { at: number; values: Partial<Record<OptionalTelemetryKey, number>> } | null = null
  private peakRequest: number | null = null
  private peaks: { gMin: number; gMax: number; iasMaxKts: number } | null = null
  private crashedEvent: number | null = null
  private crashResetEvent: number | null = null
  private crashed = false

  start(): void {
    void this.connect()
  }

  stop(): void {
    this.stopped = true
    if (this.retry) clearTimeout(this.retry)
    this.handle?.close()
  }

  get status(): SimStatus {
    return { connected: this.handle !== null, simName: this.simName }
  }

  private async connect(): Promise<void> {
    try {
      const { recvOpen, handle } = await open('Journeys', Protocol.KittyHawk)
      this.handle = handle
      this.simName = recvOpen.applicationName
      handle.on('simObjectData', (recv) => {
        if (recv.requestID === this.telemetryRequest) {
          this.handleTelemetry(recv.defineCount, recv.data)
          return
        }
        if (recv.requestID === this.optionalRequest) {
          this.handleOptional(recv.defineCount, recv.data)
          return
        }
        if (recv.requestID === this.peakRequest) {
          this.handlePeaks(recv.defineCount, recv.data)
          return
        }
        const entry = this.pending.get(recv.requestID)
        if (!entry) return
        this.pending.delete(recv.requestID)
        entry.resolve(entry.readString ? recv.data.readString256() : recv.data.readFloat64())
      })
      handle.on('exception', (recv) => {
        // An optional value this sim or aircraft doesn't have is simply left out from then on.
        const datum = this.optionalSends.get(recv.sendId)
        if (datum) {
          datum.rejected = true
          return
        }
        const refused = this.quietSends.get(recv.sendId)
        if (refused) {
          refused()
          return
        }
        const context = this.sent.get(recv.sendId) ?? 'unknown request'
        this.errors.push(`${recv.exceptionName} on ${context}`)
      })
      handle.on('event', (recv) => {
        if (recv.clientEventId === this.pauseEvent) this.pauseFlags = recv.data
        else if (recv.clientEventId === this.crashedEvent) this.crashed = true
        else if (recv.clientEventId === this.crashResetEvent) this.crashed = false
      })
      this.pauseEvent = this.nextId++
      this.track(handle.subscribeToSystemEvent(this.pauseEvent, 'Pause_EX1'), 'Pause_EX1 subscription')
      handle.on('quit', () => this.handleDisconnect())
      handle.on('close', () => this.handleDisconnect())
      handle.on('error', () => this.handleDisconnect())
      this.subscribeTelemetry(handle)
      this.subscribeOptional(handle)
      this.emit('status', this.status)
    } catch {
      this.scheduleReconnect()
    }
  }

  private subscribeTelemetry(handle: SimConnectConnection): void {
    const definition = this.nextId++
    for (const [, simvar, unit] of TELEMETRY_FIELDS) {
      this.track(handle.addToDataDefinition(definition, simvar, unit, SimConnectDataType.FLOAT64), `telemetry ${simvar}`)
    }
    this.telemetryRequest = this.nextId++
    this.track(handle.requestDataOnSimObject(this.telemetryRequest, definition, USER, SimConnectPeriod.SECOND), 'telemetry subscription')
  }

  /**
   * The optional values, the high-rate G and airspeed peaks, and the sim's crash events. Each is its own request,
   * separate from the main telemetry, and anything the sim refuses is left out of the samples.
   */
  private subscribeOptional(handle: SimConnectConnection): void {
    try {
      const definition = this.nextId++
      this.optionalData = []
      this.optionalSends.clear()
      for (const [key, simvars, unit] of OPTIONAL_TELEMETRY_FIELDS) {
        for (const simvar of typeof simvars === 'string' ? [simvars] : simvars) {
          const datum: OptionalDatum = { key, rejected: false }
          this.optionalData.push(datum)
          this.optionalSends.set(handle.addToDataDefinition(definition, simvar, unit, SimConnectDataType.FLOAT64), datum)
        }
      }
      this.optionalRequest = this.nextId++
      this.quietSends.set(handle.requestDataOnSimObject(this.optionalRequest, definition, USER, SimConnectPeriod.SECOND), () => {
        this.optionalRequest = null
        this.optional = null
      })

      const peaks = this.nextId++
      const noPeaks = () => {
        this.peakRequest = null
        this.peaks = null
      }
      this.quietSends.set(handle.addToDataDefinition(peaks, 'G FORCE', 'GForce', SimConnectDataType.FLOAT64), noPeaks)
      this.quietSends.set(handle.addToDataDefinition(peaks, 'AIRSPEED INDICATED', 'Knots', SimConnectDataType.FLOAT64), noPeaks)
      this.peakRequest = this.nextId++
      this.quietSends.set(handle.requestDataOnSimObject(this.peakRequest, peaks, USER, SimConnectPeriod.SIM_FRAME, 0, 0, PEAK_EVERY_FRAMES), noPeaks)

      // Without the crash event, samples say nothing about crashes rather than claiming there were none.
      this.crashedEvent = this.nextId++
      this.quietSends.set(handle.subscribeToSystemEvent(this.crashedEvent, 'Crashed'), () => (this.crashedEvent = null))
      this.crashResetEvent = this.nextId++
      this.quietSends.set(handle.subscribeToSystemEvent(this.crashResetEvent, 'CrashReset'), () => (this.crashResetEvent = null))
    } catch (error) {
      console.error('Optional telemetry is unavailable:', error)
    }
  }

  private handleOptional(defineCount: number, data: RawBuffer): void {
    const active = this.optionalData.filter((datum) => !datum.rejected)
    // Unless the record is exactly the values the sim accepted, there's no telling which is which.
    if (defineCount !== active.length) return
    const values: Partial<Record<OptionalTelemetryKey, number>> = {}
    for (const { key } of active) {
      const value = data.readFloat64()
      // Fields read from several sim values, such as fuel flow per engine, hold their sum.
      if (Number.isFinite(value)) values[key] = (values[key] ?? 0) + value
    }
    this.optional = { at: Date.now(), values }
  }

  private handlePeaks(defineCount: number, data: RawBuffer): void {
    if (defineCount !== 2) return
    const g = data.readFloat64()
    const ias = data.readFloat64()
    if (!Number.isFinite(g) || !Number.isFinite(ias)) return
    this.peaks = this.peaks
      ? { gMin: Math.min(this.peaks.gMin, g), gMax: Math.max(this.peaks.gMax, g), iasMaxKts: Math.max(this.peaks.iasMaxKts, ias) }
      : { gMin: g, gMax: g, iasMaxKts: ias }
  }

  private handleTelemetry(defineCount: number, data: RawBuffer): void {
    // A rejected variable would shift every later field, so never decode a short record.
    if (defineCount !== TELEMETRY_FIELDS.length) {
      if (!this.telemetryWarned) {
        this.telemetryWarned = true
        console.error(`Telemetry ignored: expected ${TELEMETRY_FIELDS.length} fields, got ${defineCount}`, this.errors)
      }
      return
    }
    const sample = { t: Date.now() } as TelemetrySample
    for (const [key] of TELEMETRY_FIELDS) sample[key] = data.readFloat64()
    sample.pauseFlags = this.pauseFlags
    if (this.optional && sample.t - this.optional.at <= OPTIONAL_STALE_MS) Object.assign(sample, this.optional.values)
    // The peaks cover the time since the last sample, then start afresh.
    if (this.peaks) Object.assign(sample, this.peaks)
    this.peaks = null
    if (this.crashedEvent !== null) sample.crashed = this.crashed ? 1 : 0
    this.emit('telemetry', sample)
  }

  private handleDisconnect(): void {
    if (!this.handle) return
    this.handle = null
    this.simName = null
    // Ids are only valid for one connection.
    this.definitions.clear()
    this.events.clear()
    this.sent.clear()
    this.initPositionDefinition = null
    this.telemetryRequest = null
    this.pauseEvent = null
    this.pauseFlags = 0
    this.optionalRequest = null
    this.optionalData = []
    this.optionalSends.clear()
    this.quietSends.clear()
    this.optional = null
    this.peakRequest = null
    this.peaks = null
    this.crashedEvent = null
    this.crashResetEvent = null
    this.crashed = false
    for (const entry of this.pending.values()) entry.resolve(null)
    this.pending.clear()
    this.emit('status', this.status)
    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.retry) return
    this.retry = setTimeout(() => {
      this.retry = null
      void this.connect()
    }, RECONNECT_MS)
  }

  private requireHandle(): SimConnectConnection {
    if (!this.handle) throw new Error('Not connected to Microsoft Flight Simulator.')
    return this.handle
  }

  private track(sendId: number, context: string): void {
    this.sent.set(sendId, context)
  }

  private definitionFor(simvar: string, unit: string | null, type: SimConnectDataType): number {
    const key = `${simvar}|${unit}`
    const existing = this.definitions.get(key)
    if (existing !== undefined) return existing
    const id = this.nextId++
    this.track(this.requireHandle().addToDataDefinition(id, simvar, unit, type), simvar)
    this.definitions.set(key, id)
    return id
  }

  /** Each variable is requested on its own, so one the aircraft lacks can't sink the rest. */
  private read(simvar: string, unit: string | null, readString: boolean): Promise<number | string | null> {
    const handle = this.requireHandle()
    const type = readString ? SimConnectDataType.STRING256 : SimConnectDataType.FLOAT64
    const definition = this.definitionFor(simvar, unit, type)
    const request = this.nextId++
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pending.delete(request)
        resolve(null)
      }, READ_TIMEOUT_MS)
      this.pending.set(request, {
        readString,
        resolve: (value) => {
          clearTimeout(timeout)
          resolve(value)
        }
      })
      this.track(handle.requestDataOnSimObject(request, definition, USER, SimConnectPeriod.ONCE), simvar)
    })
  }

  async readNumbers(vars: NumberRead[]): Promise<StateValues> {
    const results = await Promise.all(vars.map(async (v) => [v.id, (await this.read(v.simvar, v.unit, false)) as number | null] as const))
    return Object.fromEntries(results)
  }

  async readAircraft(): Promise<AircraftInfo> {
    const [title, livery, atcId] = await Promise.all([this.read('TITLE', null, true), this.read('LIVERY NAME', null, true), this.read('ATC ID', null, true)])
    return { title: String(title ?? 'Unknown'), livery: String(livery ?? ''), atcId: String(atcId ?? '') }
  }

  /** What the sim says about the kind of aircraft loaded, for working out its class. Anything unread is null. */
  async readAircraftKind(): Promise<{ engineType: number | null; category: string | null; emptyWeightLb: number | null }> {
    const [engineType, category, emptyWeightLb] = await Promise.all([
      this.read('ENGINE TYPE', 'Enum', false),
      this.read('CATEGORY', null, true),
      this.read('EMPTY WEIGHT', 'Pounds', false)
    ])
    return {
      engineType: typeof engineType === 'number' ? engineType : null,
      category: typeof category === 'string' ? category : null,
      emptyWeightLb: typeof emptyWeightLb === 'number' ? emptyWeightLb : null
    }
  }

  /** Every payload station the loaded aircraft has, numbered from 1. Empty when the sim gives no count. */
  async readPayloadStations(maxStations: number): Promise<{ index: number; name: string; weightLb: number }[]> {
    const count = await this.read('PAYLOAD STATION COUNT', 'Number', false)
    if (typeof count !== 'number' || !(count >= 1)) return []
    const indexes = Array.from({ length: Math.min(Math.round(count), maxStations) }, (_, i) => i + 1)
    const stations = await Promise.all(
      indexes.map(async (index) => {
        const [name, weight] = await Promise.all([this.read(`PAYLOAD STATION NAME:${index}`, null, true), this.read(`PAYLOAD STATION WEIGHT:${index}`, 'Pounds', false)])
        return typeof weight === 'number' ? [{ index, name: typeof name === 'string' && name.trim() ? name.trim() : `Station ${index}`, weightLb: weight }] : []
      })
    )
    return stations.flat()
  }

  /** Sets one payload station's weight. The sim may refuse, or the aircraft may put its own value back. */
  setPayloadStation(index: number, weightLb: number): void {
    this.writeNumber(`PAYLOAD STATION WEIGHT:${index}`, 'Pounds', weightLb)
  }

  async readWeights(): Promise<{ totalLb: number | null; fuelLb: number | null; emptyLb: number | null }> {
    const [totalLb, fuelLb, emptyLb] = await Promise.all([
      this.read('TOTAL WEIGHT', 'Pounds', false),
      this.read('FUEL TOTAL QUANTITY WEIGHT', 'Pounds', false),
      this.read('EMPTY WEIGHT', 'Pounds', false)
    ])
    const number = (value: number | string | null) => (typeof value === 'number' ? value : null)
    return { totalLb: number(totalLb), fuelLb: number(fuelLb), emptyLb: number(emptyLb) }
  }

  /**
   * The way the aircraft is moving over the ground and the sim's own clock. Names and units as the MSFS 2024 SDK
   * lists them: GPS GROUND TRUE TRACK (radians), and ZULU TIME and LOCAL TIME (seconds since midnight).
   */
  async readNav(): Promise<{ trackTrue: number | null; zuluSec: number | null; localSec: number | null }> {
    const [track, zulu, local] = await Promise.all([
      this.read('GPS GROUND TRUE TRACK', 'Radians', false),
      this.read('ZULU TIME', 'Seconds', false),
      this.read('LOCAL TIME', 'Seconds', false)
    ])
    const number = (value: number | string | null) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
    const radians = number(track)
    return { trackTrue: radians === null ? null : ((((radians * 180) / Math.PI) % 360) + 360) % 360, zuluSec: number(zulu), localSec: number(local) }
  }

  /** The aircraft's weight limits. The zero-fuel limit is 0 in aircraft that don't have one. */
  async readWeightLimits(): Promise<{ maxGrossLb: number | null; maxZeroFuelLb: number | null }> {
    const [maxGrossLb, maxZeroFuelLb] = await Promise.all([this.read('MAX GROSS WEIGHT', 'Pounds', false), this.read('MAX ZERO FUEL WEIGHT', 'Pounds', false)])
    const number = (value: number | string | null) => (typeof value === 'number' ? value : null)
    return { maxGrossLb: number(maxGrossLb), maxZeroFuelLb: number(maxZeroFuelLb) }
  }

  setNumber(variable: StateVar, value: number): void {
    this.writeNumber(variable.simvar, variable.unit, value)
  }

  private writeNumber(simvar: string, unit: string, value: number): void {
    const definition = this.definitionFor(simvar, unit, SimConnectDataType.FLOAT64)
    const buffer = new RawBuffer(8)
    buffer.writeFloat64(value)
    const sendId = this.requireHandle().setDataOnSimObject(definition, USER, { buffer, arrayCount: 0, tagged: false })
    this.track(sendId, `write ${simvar}`)
  }

  fireEvent(event: string, value = 0): void {
    const handle = this.requireHandle()
    let id = this.events.get(event)
    if (id === undefined) {
      id = this.nextId++
      this.track(handle.mapClientEventToSimEvent(id, event), `event ${event}`)
      this.events.set(event, id)
    }
    const sendId = handle.transmitClientEvent(USER, id, value, HIGHEST_PRIORITY, EventFlag.EVENT_FLAG_GROUPID_IS_PRIORITY)
    this.track(sendId, `event ${event}`)
  }

  setPosition(position: SavedPosition, method: PositionMethod): void {
    if (method === 'simvars') {
      this.writeNumber('PLANE LATITUDE', 'Degrees', position.latitude)
      this.writeNumber('PLANE LONGITUDE', 'Degrees', position.longitude)
      this.writeNumber('PLANE ALTITUDE', 'Feet', position.altitude)
      this.writeNumber('PLANE HEADING DEGREES TRUE', 'Degrees', position.heading)
      return
    }

    const handle = this.requireHandle()
    if (this.initPositionDefinition === null) {
      this.initPositionDefinition = this.nextId++
      this.track(handle.addToDataDefinition(this.initPositionDefinition, 'Initial Position', null, SimConnectDataType.INITPOSITION), 'Initial Position')
    }
    const init = new InitPosition()
    init.latitude = position.latitude
    init.longitude = position.longitude
    init.altitude = position.altitude
    init.heading = position.heading
    init.pitch = 0
    init.bank = 0
    init.onGround = true
    init.airspeed = 0
    this.track(handle.setDataOnSimObject(this.initPositionDefinition, USER, [init]), 'write Initial Position')
  }

  drainErrors(): string[] {
    const errors = this.errors
    this.errors = []
    return errors
  }
}
