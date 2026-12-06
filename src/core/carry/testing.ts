import type { Job, Party } from '../../shared/carry'
import type { Airport } from '../../shared/journey'
import type { FlightExtras, LandingRecord, LogbookFlight, TelemetrySample } from '../../shared/logbook'

// Builders for tests: airports, a recorded flight between two of them, and the parties on it.

export const T0 = Date.UTC(2026, 11, 1, 12)
export const HOUR = 3_600_000

export const airport = (ident: string, lat: number, lon: number, extra: Partial<Airport> = {}): Airport => ({
  ident,
  name: `${ident} Airport`,
  lat,
  lon,
  elevationFt: 0,
  size: 'medium',
  city: `${ident} City`,
  country: 'US',
  runwayFt: 6000,
  hardSurface: true,
  scheduled: false,
  ...extra
})

/** A grid of airports around a hub: a mix of sizes, with strips among them. */
export function world(): Airport[] {
  const list: Airport[] = [airport('HUB', 40, -100, { size: 'large', runwayFt: 11_000, scheduled: true })]
  let i = 0
  for (let lat = 30; lat <= 50; lat += 1) {
    for (let lon = -115; lon <= -85; lon += 1.5) {
      i++
      if (i % 4 === 0) list.push(airport(`S${i}`, lat + 0.2, lon + 0.3, { size: 'small', runwayFt: 1900, hardSurface: false }))
      else if (i % 4 === 1) list.push(airport(`L${i}`, lat + 0.1, lon, { size: 'large', runwayFt: 9000, scheduled: true }))
      else list.push(airport(`M${i}`, lat, lon + 0.2, { runwayFt: 4500 }))
    }
  }
  return list
}

export interface FlownOptions {
  id?: string
  startedAt?: number
  /** What is on board besides fuel and the pilot. */
  payloadLb?: number
  pilotLb?: number
  fuelStartGal?: number
  touchdownFpm?: number
  bounces?: number
  /** Seconds in the air. */
  airSeconds?: number
  /** Changes to the samples in the air, by seconds since liftoff. */
  air?: (second: number) => Partial<TelemetrySample>
  extras?: FlightExtras
  title?: string
}

const EMPTY_LB = 1600

/** A flight from one airport to another, landed and parked, with its samples. One sample a second. */
export function flown(from: Airport, to: Airport, options: FlownOptions = {}): { flight: LogbookFlight; samples: TelemetrySample[] } {
  const startedAt = options.startedAt ?? T0
  const airSeconds = options.airSeconds ?? 1200
  const fuelStart = options.fuelStartGal ?? 40
  const pilot = options.pilotLb ?? 170
  const samples: TelemetrySample[] = []
  let t = startedAt
  let fuel = fuelStart
  const push = (changes: Partial<TelemetrySample>) => {
    t += 1000
    fuel -= 10 / 3600
    samples.push({
      t, lat: from.lat, lon: from.lon, altFt: 100, aglFt: 0, headingTrue: 0, pitch: 0, bank: 0, iasKts: 0, gsKts: 0, vsFpm: 0, onGround: 1,
      engine1: 1, engine2: 0, engine3: 0, engine4: 0, fuelGal: fuel, gForce: 1, flaps: 0, gearDown: 1, parkingBrake: 0, stall: 0, overspeed: 0,
      windKts: 0, windDirTrue: 0, simRate: 1, touchdownFps: 0,
      slew: 0, crashFlag: 0, crashed: 0, fuelFlowGph: 10,
      totalWeightLb: EMPTY_LB + pilot + (options.payloadLb ?? 0) + fuel * 6,
      fuelWeightLb: fuel * 6,
      ...changes
    })
  }
  for (let i = 0; i < 60; i++) push({ gsKts: 12, iasKts: 12 })
  for (let i = 0; i < 25; i++) push({ gsKts: 20 + i * 2, iasKts: 20 + i * 2 })
  const takeoffAt = t + 1000
  for (let i = 0; i < airSeconds; i++) {
    const share = i / airSeconds
    push({
      onGround: 0, lat: from.lat + (to.lat - from.lat) * share, lon: from.lon + (to.lon - from.lon) * share,
      altFt: 5500, aglFt: 5400, gsKts: 120, iasKts: 115, vsFpm: i < 60 ? 600 : i > airSeconds - 60 ? -500 : 0, pitch: -2,
      ...(options.air?.(i) ?? {})
    })
  }
  const landedAt = t + 1000
  for (let i = 0; i < 30; i++) push({ lat: to.lat, lon: to.lon, gsKts: Math.max(12, 60 - i * 2), iasKts: Math.max(12, 60 - i * 2) })
  for (let i = 0; i < 60; i++) push({ lat: to.lat, lon: to.lon, gsKts: 12, iasKts: 12 })
  for (const gs of [8, 4]) push({ lat: to.lat, lon: to.lon, gsKts: gs, iasKts: gs })
  for (let i = 0; i < 5; i++) push({ lat: to.lat, lon: to.lon, parkingBrake: 1 })
  const landing: LandingRecord = { t: landedAt, lat: to.lat, lon: to.lon, touchdownFpm: options.touchdownFpm ?? -200, maxG: 1.2, iasKts: 60, gsKts: 60, headwindKts: 0, crosswindKts: 0, bounces: options.bounces ?? 0 }
  const flight: LogbookFlight = {
    id: options.id ?? 'f1',
    aircraft: { title: options.title ?? 'Cessna Skyhawk G1000 Asobo', livery: 'Blue' } as LogbookFlight['aircraft'],
    status: 'complete',
    startedAt,
    takeoffAt,
    landedAt,
    endedAt: t,
    origin: { lat: from.lat, lon: from.lon },
    destination: { lat: to.lat, lon: to.lon },
    startedAirborne: false,
    distanceNm: 100,
    maxAltitudeFt: 5500,
    maxG: 1.2,
    fuelStartGal: fuelStart,
    fuelEndGal: fuel,
    landings: [landing],
    events: [],
    extras: { aircraftClass: 'piston', emptyWeightLb: EMPTY_LB, preflight: { armedAt: startedAt - 60_000, enginesRunningWhenArmed: false, engineStartAt: startedAt - 30_000, beaconOnAtEngineStart: null }, ...options.extras }
  }
  return { flight, samples }
}

export const job = (from: Airport, to: Airport, extra: Partial<Job> = {}): Job => ({
  id: `${from.ident}-1-0`,
  kind: 'passengers',
  from: from.ident,
  to: to.ident,
  distanceNm: 100,
  passengers: 2,
  cargoLb: 0,
  payCents: 500_00,
  postedAt: T0 - HOUR,
  expiresAt: T0 + 12 * HOUR,
  dueBy: T0 + 24 * HOUR,
  minReputation: 0,
  nature: 'regular',
  reason: 'Visiting family.',
  ...extra
})

export const party = (taken: Job, extra: Partial<Party> = {}): Party => ({
  id: taken.id,
  job: taken,
  airframeKey: 'Cessna Skyhawk G1000 Asobo|Blue',
  acceptedAt: T0 - HOUR,
  at: taken.from,
  flown: false,
  status: 'open',
  comfort: 95,
  comfortLines: [],
  flightIds: [],
  ...extra
})
