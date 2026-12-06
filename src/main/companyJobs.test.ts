import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AirportIndex } from '../core/airports'
import { ACCOUNT } from '../core/company/accounts'
import { TUNING } from '../core/company/tuning'
import type { CompanySetupInput, Job } from '../shared/company'
import type { Airport } from '../shared/journey'
import type { LogbookFlight, TelemetrySample } from '../shared/logbook'
import { CompanyService, type CompanyWorld } from './company'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const START = Date.UTC(2026, 11, 6, 6)
const KEY = 'Cessna Skyhawk G1000|Blue'
const EMPTY_LB = 1700

const airport = (ident: string, lat: number, lon: number, extra: Partial<Airport> = {}): Airport => ({
  ident, name: `${ident} Field`, lat, lon, elevationFt: 0, size: 'medium', city: '', country: 'US', runwayFt: 5000, hardSurface: true, scheduled: false, ...extra
})
const all: Airport[] = [airport('KSAN', 40, -100, { name: 'San Diego International', scheduled: true })]
for (let lat = 34; lat <= 46; lat++) for (let lon = -108; lon <= -92; lon += 2) if (lat !== 40 || lon !== -100) all.push(airport(`A${lat}${-lon}`, lat, lon, { size: lat % 3 === 0 ? 'small' : 'medium' }))
const index = new AirportIndex(all)

let path: string
let now: number
let ids: number
let service: CompanyService
let hangar: { key: string; name: string; location: string | null }[]
let flights: LogbookFlight[]
let samples: Map<string, TelemetrySample[]>
const world: CompanyWorld = {
  airports: index,
  airframes: () => hangar,
  flightsFor: (key) => flights.filter((f) => `${f.aircraft?.title}|${f.aircraft?.livery}` === key).sort((a, b) => b.startedAt - a.startedAt),
  samples: (id) => samples.get(id) ?? []
}
const open = () => new CompanyService(path, index, () => now, () => `id${++ids}`, world)
const SETUP: CompanySetupInput = { name: 'Coastline Air', callsign: 'Coastline', homeBase: 'KSAN', difficulty: 'standard' }

function raw<T>(work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path)
  try {
    return work(db)
  } finally {
    db.close()
  }
}
const count = (table: string) => raw((db) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n))

/** Logs a one-hour flight between two airports, ending now, and returns it. */
function fly(id: string, from: string, to: string, extra: Partial<LogbookFlight> = {}, sampleExtra: Partial<TelemetrySample> = {}): LogbookFlight {
  const a = index.get(from)!
  const b = index.get(to)!
  const t0 = now - HOUR
  const at = (t: number, where: Airport, onGround: boolean): TelemetrySample =>
    ({
      t, lat: where.lat, lon: where.lon, altFt: onGround ? 0 : 5000, aglFt: onGround ? 0 : 5000, headingTrue: 0, pitch: 0, bank: 0, iasKts: onGround ? 0 : 110, gsKts: onGround ? 0 : 110,
      vsFpm: 0, onGround: onGround ? 1 : 0, engine1: 1, engine2: 0, engine3: 0, engine4: 0, fuelGal: 40 - ((t - t0) / HOUR) * 9, gForce: 1, flaps: 0, gearDown: 1, parkingBrake: 0,
      stall: 0, overspeed: 0, windKts: 0, windDirTrue: 0, simRate: 1, touchdownFps: 0, totalWeightLb: EMPTY_LB + 170 + 240 + 3000, fuelWeightLb: 240, slew: 0, crashFlag: 0, ...sampleExtra
    }) as TelemetrySample
  const list = [at(t0, a, true), at(t0 + 60_000, a, true)]
  for (let m = 2; m < 58; m++) list.push(at(t0 + m * 60_000, m < 30 ? a : b, false))
  list.push(at(t0 + 58 * 60_000, b, true), at(now, b, true))
  const flight: LogbookFlight = {
    id, aircraft: { title: 'Cessna Skyhawk G1000', livery: 'Blue' } as LogbookFlight['aircraft'], status: 'complete', startedAt: t0, takeoffAt: t0 + 120_000, landedAt: t0 + 58 * 60_000,
    endedAt: now, origin: { lat: a.lat, lon: a.lon }, destination: { lat: b.lat, lon: b.lon }, startedAirborne: false, distanceNm: 100, maxAltitudeFt: 5000, maxG: 1.2, simSeconds: 3600,
    airSimSeconds: 3360, fuelStartGal: 40, fuelEndGal: 31,
    landings: [{ t: t0 + 58 * 60_000, lat: b.lat, lon: b.lon, touchdownFpm: -300, maxG: 1.3, iasKts: 60, gsKts: 58, headwindKts: 0, crosswindKts: 0, bounces: 0 }],
    events: [], extras: { aircraftClass: 'piston', emptyWeightLb: EMPTY_LB, preflight: null }, ...extra
  }
  flights.push(flight)
  samples.set(id, list)
  return flight
}

/** Sets up the company with a rented 172 at home, and takes the first job it can, moving on a day at a time until one comes up. */
function withJob(): Job {
  service.setup(SETUP)
  service.rentAircraft(KEY, 'c172')
  for (let tries = 0; tries < 30; tries++) {
    const offer = service.jobBoard().airports.flatMap((a) => a.jobs).find((j) => j.blocked.length === 0)
    if (offer) return service.acceptJob(offer.job.id).active[0].job
    now += DAY
  }
  throw new Error('No job a 172 could take came up in a month')
}

/** Lets company time run to a moment, a day at a time, the way the app does while it is open. */
function passTime(until: number): void {
  while (now < until) {
    now = Math.min(until, now + DAY)
    service.tick()
  }
}

/** Changes a saved aircraft directly, to stand in for a lot of flying. */
function wearDown(id: string, change: Record<string, unknown>): void {
  raw((db) => {
    const row = db.prepare('SELECT data FROM aircraft WHERE id = ?').get(id)!
    db.prepare('UPDATE aircraft SET data = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(String(row.data)), ...change }), id)
  })
}

beforeEach(() => {
  path = join(mkdtempSync(join(tmpdir(), 'journeys-company-')), 'company.db')
  now = START
  ids = 0
  hangar = [
    { key: KEY, name: 'Old Blue', location: 'KSAN' },
    { key: 'Mystery Machine|White', name: 'Mystery Machine', location: null }
  ]
  flights = []
  samples = new Map()
  service = open()
})
afterEach(() => service.close())

describe('the fleet', () => {
  it('offers the Hangar aircraft to rent, with the type each title suggests', () => {
    service.setup(SETUP)
    const fleet = service.fleet()
    expect(fleet.aircraft).toEqual([])
    expect(fleet.candidates).toEqual([
      { airframeKey: KEY, name: 'Old Blue', location: 'KSAN', locationName: 'San Diego International', suggestedTypeId: 'c172' },
      { airframeKey: 'Mystery Machine|White', name: 'Mystery Machine', location: null, locationName: null, suggestedTypeId: null }
    ])
    expect(fleet.types.length).toBeGreaterThan(5)
  })

  it('rents an aircraft at its hourly rate, where it is parked, without touching the books', () => {
    service.setup(SETUP)
    const before = service.books().entries.length
    const fleet = service.rentAircraft(KEY, 'c172')
    expect(fleet.aircraft).toHaveLength(1)
    expect(fleet.aircraft[0]).toMatchObject({
      aircraft: { typeId: 'c172', airframeKey: KEY, registration: 'Old Blue', ownership: { kind: 'rented', hourlyCents: 70_00 }, location: 'KSAN', status: 'available', joinedAt: START },
      airframeName: 'Old Blue',
      locationName: 'San Diego International'
    })
    expect(fleet.candidates.map((c) => c.airframeKey)).toEqual(['Mystery Machine|White'])
    expect(service.books().entries).toHaveLength(before)
  })

  it('needs a known type and a Hangar aircraft, and takes each Hangar aircraft once', () => {
    service.setup(SETUP)
    expect(() => service.rentAircraft(KEY, 'zeppelin')).toThrow('Choose what type of aircraft this is.')
    expect(() => service.rentAircraft('Gone|Away', 'c172')).toThrow("isn't in your Hangar any more")
    service.rentAircraft(KEY, 'c172')
    expect(() => service.rentAircraft(KEY, 'c152')).toThrow('Old Blue is already in the fleet.')
    expect(service.rentAircraft('Mystery Machine|White', 'c152').aircraft).toHaveLength(2)
  })

  it('hands an aircraft back, keeps it on record, and lets another be rented', () => {
    service.setup(SETUP)
    const id = service.rentAircraft(KEY, 'c172').aircraft[0].aircraft.id
    now += HOUR
    const fleet = service.returnAircraft(id)
    expect(fleet.aircraft).toEqual([])
    expect(fleet.candidates).toHaveLength(2)
    expect(count('aircraft')).toBe(1)
    expect(service.rentAircraft('Mystery Machine|White', 'c152').aircraft[0].aircraft.location).toBe('')
  })

  it("won't hand back an aircraft with a job in hand", () => {
    const job = withJob()
    expect(() => service.returnAircraft(job.aircraftId!)).toThrow('This aircraft has a job in hand')
  })
})

describe('the job board', () => {
  it('shows jobs at the home base before there is an aircraft, and says what is needed', () => {
    service.setup(SETUP)
    const board = service.jobBoard()
    expect(board.active).toEqual([])
    expect(board.airports.map((a) => a.ident)).toEqual(['KSAN'])
    expect(board.airports[0].jobs.length).toBeGreaterThan(0)
    for (const offer of board.airports[0].jobs) expect(offer.blocked).toEqual(['Rent, lease or buy an aircraft on the Fleet page to take jobs.'])
    expect(board.reputation).toBe(TUNING.setup.startingReputation)
  })

  it('reads the same all day, across restarts, even when reputation changes', () => {
    service.setup(SETUP)
    const first = service.jobBoard().airports[0].jobs.map((o) => o.job)
    raw((db) => {
      const row = db.prepare('SELECT id, data FROM companies').get()!
      db.prepare('UPDATE companies SET data = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(String(row.data)), reputation: 90 }), String(row.id))
    })
    service.close()
    service = open()
    now += 3 * HOUR
    expect(service.jobBoard().airports[0].jobs.map((o) => o.job)).toEqual(first)
    now += DAY
    expect(service.jobBoard().airports[0].jobs.map((o) => o.job.id)).not.toEqual(first.map((j) => j.id))
  })

  it('shows the airport the aircraft is at as well as the home base', () => {
    service.setup(SETUP)
    hangar[0].location = 'A42100'
    service.rentAircraft(KEY, 'c172')
    expect(service.jobBoard().airports.map((a) => a.ident)).toEqual(['A42100', 'KSAN'])
  })

  it('says why a job is out of reach: wrong place, reputation, or the aircraft', () => {
    service.setup(SETUP)
    hangar[0].location = 'A42100'
    service.rentAircraft(KEY, 'c172')
    const home = service.jobBoard().airports.find((a) => a.ident === 'KSAN')!
    for (const offer of home.jobs) expect(offer.blocked[0]).toBe(`Old Blue is at A42100, and this job starts at KSAN.`)
    const reasons = service.jobBoard().airports.flatMap((a) => a.jobs).flatMap((o) => o.blocked)
    for (let d = 0; d < 20 && !reasons.some((r) => r.startsWith('Needs a reputation')); d++) {
      now += DAY
      reasons.push(...service.jobBoard().airports.flatMap((a) => a.jobs).flatMap((o) => o.blocked))
    }
    expect(reasons.some((r) => r.startsWith('Needs a reputation of'))).toBe(true)
    expect(reasons.some((r) => r.includes('the Cessna 172'))).toBe(true)
  })

  it('accepts a job: it leaves the board, becomes the job in hand and puts the aircraft on it', () => {
    const job = withJob()
    expect(job).toMatchObject({ status: 'accepted', acceptedAt: now, flownBy: 'player', from: 'KSAN' })
    const board = service.jobBoard()
    expect(board.active[0]?.job.id).toBe(job.id)
    expect(board.airports.flatMap((a) => a.jobs).map((o) => o.job.id)).not.toContain(job.id)
    for (const offer of board.airports.flatMap((a) => a.jobs)) expect(offer.blocked).toContain('Old Blue has a job in hand. Finish it or give it up to take another.')
    expect(service.fleet().aircraft[0].aircraft).toMatchObject({ status: 'on-job', assignedTo: 'player' })
  })

  it('knows the job in hand and the aircraft it is on', () => {
    expect(service.jobInHand()).toBeNull()
    const job = withJob()
    expect(service.jobInHand()).toMatchObject({ job: { id: job.id }, aircraft: { id: job.aircraftId, airframeKey: KEY } })
    service.abandonJob(job.id)
    expect(service.jobInHand()).toBeNull()
  })

  it("won't accept a job that is blocked, taken, or not on today's board", () => {
    const job = withJob()
    expect(() => service.acceptJob(job.id)).toThrow("That job isn't on offer any more.")
    expect(() => service.acceptJob('KSAN-1-0')).toThrow("That job isn't on offer any more.")
    const other = service.jobBoard().airports[0].jobs[0]
    expect(() => service.acceptJob(other.job.id)).toThrow('Old Blue has a job in hand')
  })

  it('gives up a job for some reputation, and frees the aircraft', () => {
    const job = withJob()
    const board = service.abandonJob(job.id)
    expect(board.active).toEqual([])
    expect(board.history[0].job).toMatchObject({ id: job.id, status: 'abandoned' })
    expect(board.reputation).toBe(TUNING.setup.startingReputation + TUNING.settlement.reputation.abandoned)
    expect(service.fleet().aircraft[0].aircraft.status).toBe('available')
    expect(() => service.abandonJob(job.id)).toThrow("That job isn't in hand.")
    expect(board.airports.flatMap((a) => a.jobs).map((o) => o.job.id)).not.toContain(job.id)
  })

  it('fails a job left unfinished long after it was due', () => {
    const job = withJob()
    passTime(job.dueBy + TUNING.jobs.failAfterDueHours * HOUR - 1000)
    expect(service.jobBoard().active[0]?.job.id).toBe(job.id)
    now += 2000
    const board = service.jobBoard()
    expect(board.active).toEqual([])
    expect(board.history[0].job.status).toBe('failed')
    expect(board.reputation).toBe(TUNING.setup.startingReputation + TUNING.settlement.reputation.failed)
    expect(service.fleet().aircraft[0].aircraft.status).toBe('available')
  })

  it('moves a job in hand later by the time Company mode was off', () => {
    const job = withJob()
    service.setRunning(false)
    now += 5 * DAY
    service.setRunning(true)
    expect(service.jobBoard().active[0]?.job.dueBy).toBe(job.dueBy + 5 * DAY)
  })
})

describe('settling a flight', () => {
  it('pays the job, charges the flight, and moves the aircraft, all in the books', () => {
    const job = withJob()
    const cashBefore = service.overview()!.cashCents
    now += 2 * HOUR
    const settlement = service.recordFlight(fly('f1', job.from, job.to))!
    expect(settlement).toMatchObject({ flightId: 'f1', jobId: job.id, jobOutcome: 'completed' })
    const net = settlement.lines.reduce((sum, line) => sum + line.amountCents, 0)
    expect(settlement.lines.map((l) => l.label)).toEqual([`Landing fee at ${job.to}`, 'Rental: 1.0 h at $70.00 an hour', `Job pay: ${job.from} to ${job.to}`])
    expect(service.overview()!.cashCents).toBe(cashBefore + net)
    expect(service.overview()!.company.reputation).toBe(TUNING.setup.startingReputation + 1)

    const board = service.jobBoard()
    expect(board.active).toEqual([])
    expect(board.history[0].job).toMatchObject({ id: job.id, status: 'completed', flightId: 'f1', result: { onTime: true, payoutCents: job.payCents } })
    expect(board.settlements).toEqual([settlement])
    expect(board.airports.map((a) => a.ident)).toEqual([job.to, 'KSAN'])
    expect(service.fleet().aircraft[0].aircraft).toMatchObject({ location: job.to, status: 'available', hours: 1 })
    expect(service.books().sinceStart.totalRevenueCents).toBe(job.payCents)
  })

  it('changes nothing when the same flight is recorded again', () => {
    const job = withJob()
    now += 2 * HOUR
    const flight = fly('f1', job.from, job.to)
    const first = service.recordFlight(flight)
    expect(first).not.toBeNull()
    const entries = count('ledger_entries')
    const cash = service.overview()!.cashCents
    expect(service.recordFlight(flight)).toEqual(first)
    service.close()
    service = open()
    expect(service.recordFlight(flight)).toEqual(first)
    expect(count('ledger_entries')).toBe(entries)
    expect(count('settlements')).toBe(1)
    expect(service.overview()!.cashCents).toBe(cash)
    expect(service.overview()!.company.reputation).toBe(TUNING.setup.startingReputation + 1)
  })

  it('charges for fuel added since the last company flight in that aircraft', () => {
    const job = withJob()
    now += 2 * HOUR
    expect(service.recordFlight(fly('f1', job.from, job.to))?.jobOutcome).toBe('completed')
    now += 3 * HOUR
    const back = service.recordFlight(fly('f2', job.to, job.from))!
    expect(back.jobId).toBeNull()
    expect(back.lines[0]).toEqual({ label: `Fuel: 9.0 gal at ${job.to}, ${index.get(job.to)!.size === 'small' ? '$6.20' : '$6.80'} a gallon`, amountCents: index.get(job.to)!.size === 'small' ? -55_80 : -61_20 })
  })

  it("doesn't use a flight from before the aircraft joined to work out fuel", () => {
    now += HOUR
    fly('old', 'KSAN', 'KSAN', { fuelEndGal: 5 })
    now += HOUR
    const job = withJob()
    now += 2 * HOUR
    expect(service.recordFlight(fly('f1', job.from, job.to))!.lines.map((l) => l.label)).not.toContain(expect.stringContaining('Fuel'))
  })

  it("leaves alone flights that aren't the company's", () => {
    expect(service.recordFlight(fly('f0', 'KSAN', 'A42100'))).toBeNull()
    service.setup(SETUP)
    expect(service.recordFlight(fly('f1', 'KSAN', 'A42100'))).toBeNull()
    service.rentAircraft(KEY, 'c172')
    const before = fly('f2', 'KSAN', 'A42100')
    now += 2 * HOUR
    expect(service.recordFlight(before)).toBeNull()
    expect(service.recordFlight(fly('f3', 'KSAN', 'A42100', { aircraft: { title: 'Other', livery: 'Red' } as LogbookFlight['aircraft'] }))).toBeNull()
    expect(service.recordFlight(fly('f4', 'KSAN', 'A42100', { takeoffAt: null, status: 'interrupted' }))).toBeNull()
    expect(count('settlements')).toBe(0)
    expect(service.recordFlight(fly('f5', 'KSAN', 'A42100'))).not.toBeNull()
  })

  it('treats a flight cut short as never flown, unless it ended in a crash', () => {
    const job = withJob()
    const cash = service.overview()!.cashCents
    now += 2 * HOUR
    expect(service.recordFlight(fly('f1', job.from, job.to, { status: 'interrupted' }))).toBeNull()
    expect(service.recordFlight(fly('f2', job.from, job.to, { status: 'ended-early' }))).toBeNull()
    expect(service.overview()!.cashCents).toBe(cash)
    expect(service.fleet().aircraft[0].aircraft).toMatchObject({ location: job.from, hours: 0, status: 'on-job' })
    expect(service.jobBoard().active[0].job.status).toBe('accepted')
    const crashed = service.recordFlight(fly('f3', job.from, job.to, { status: 'ended-early', extras: { aircraftClass: 'piston', emptyWeightLb: EMPTY_LB, preflight: null, crashedAt: now - 60_000 } as LogbookFlight['extras'] }))
    expect(crashed).not.toBeNull()
    expect(crashed!.jobOutcome).not.toBe('completed')
  })

  it('uses the aircraft the sim had loaded when the flight has no aircraft recorded', () => {
    service.setup(SETUP)
    service.rentAircraft(KEY, 'c172')
    now += 2 * HOUR
    const flight = fly('f1', 'KSAN', 'A42100', { aircraft: null })
    expect(service.recordFlight(flight)).toBeNull()
    expect(service.recordFlight(flight, KEY)).not.toBeNull()
  })

  it('keeps a job going through a stop on the way', () => {
    const job = withJob()
    const stop = all.find((a) => a.ident !== job.from && a.ident !== job.to)!.ident
    now += 2 * HOUR
    expect(service.recordFlight(fly('f1', job.from, stop))).toMatchObject({ jobOutcome: 'continues' })
    expect(service.jobBoard().active[0]?.job.status).toBe('in-progress')
    now += 2 * HOUR
    expect(service.recordFlight(fly('f2', stop, job.to))).toMatchObject({ jobOutcome: 'completed' })
    expect(service.jobBoard().history[0].job).toMatchObject({ status: 'completed', flightId: 'f2' })
  })

  it('charges the flight but leaves the job open when slew was used', () => {
    const job = withJob()
    now += 2 * HOUR
    const flight = fly('f1', job.from, job.to)
    samples.set('f1', samples.get('f1')!.map((s, i) => (i > 10 && i < 20 ? { ...s, slew: 1 } : s)))
    const settlement = service.recordFlight(flight)!
    expect(settlement.jobOutcome).toBe('not-counted')
    expect(settlement.lines.map((l) => l.label)).toEqual([`Landing fee at ${job.to}`, 'Rental: 1.0 h at $70.00 an hour'])
    expect(service.jobBoard().active[0]?.job.status).toBe('accepted')
    expect(service.books().sinceStart.totalRevenueCents).toBe(0)
  })

  it('books everything or nothing: a failure part-way leaves the job, the aircraft and the books as they were', () => {
    const job = withJob()
    const cash = service.overview()!.cashCents
    const entries = count('ledger_entries')
    now += 2 * HOUR
    const flight = fly('f1', job.from, job.to)
    service.close()
    // The second entry posted gets an id that is already taken, so the database refuses it.
    const taken = raw((db) => String(db.prepare('SELECT id FROM ledger_entries LIMIT 1').get()?.id))
    let n = 0
    service = new CompanyService(path, index, () => now, () => (++n === 2 ? taken : `new${n}`), world)
    expect(() => service.recordFlight(flight)).toThrow()
    expect(count('ledger_entries')).toBe(entries)
    expect(count('settlements')).toBe(0)
    expect(service.overview()!.cashCents).toBe(cash)
    expect(service.jobBoard().active[0]?.job.status).toBe('accepted')
    expect(service.fleet().aircraft[0].aircraft).toMatchObject({ location: 'KSAN', hours: 0, status: 'on-job' })
  })
})

describe('the pilot weight', () => {
  it('is the standard weight until set, and is kept once set', () => {
    service.setup(SETUP)
    expect(service.overview()!.company.pilotLb).toBeUndefined()
    expect(service.setPilotWeight(204.6).company.pilotLb).toBe(205)
    service.close()
    service = open()
    expect(service.company()!.pilotLb).toBe(205)
    expect(() => service.setPilotWeight(20)).toThrow('Enter a pilot weight between 80 and 400 lb.')
    expect(() => service.setPilotWeight(Number.NaN)).toThrow('Enter a pilot weight')
  })

  it('is what the load check takes off for the pilot', () => {
    const job = withJob()
    // The made-up flights carry 3,000 lb besides a 170 lb pilot. A pilot said to weigh 400 lb leaves 2,770 lb of load.
    service.setPilotWeight(400)
    now += 2 * HOUR
    const settlement = service.recordFlight(fly('f1', job.from, job.to))!
    expect(settlement.jobOutcome).toBe('completed')
  })
})

describe('older company files', () => {
  it('opens a company saved before jobs existed and adds what is missing', () => {
    service.setup(SETUP)
    service.close()
    raw((db) => db.exec('DROP TABLE aircraft; DROP TABLE jobs; DROP TABLE settlements; DROP TABLE boards; DROP TABLE staff; PRAGMA user_version = 1'))
    service = open()
    expect(service.overview()!.company.name).toBe('Coastline Air')
    expect(service.fleet().aircraft).toEqual([])
    expect(service.jobBoard().airports[0].jobs.length).toBeGreaterThan(0)
    expect(raw((db) => Number(db.prepare('PRAGMA user_version').get()?.user_version))).toBe(3)
  })
})

describe('buying, leasing and selling', () => {
  const MONTH = TUNING.clock.monthMs
  const cash = () => service.overview()!.cashCents

  it('buys an aircraft outright: cash becomes an aircraft in the books', () => {
    service.setup(SETUP)
    const fleet = service.acquireAircraft(KEY, 'c152', 'owned')
    expect(fleet.aircraft[0]).toMatchObject({
      aircraft: { typeId: 'c152', ownership: { kind: 'owned', priceCents: 48_000_00, depreciatedCents: 0, nextDepreciationAt: START + MONTH }, condition: 100 },
      bookValueCents: 48_000_00,
      hoursToInspection: 100,
      groundedBelow: 35,
      unavailable: [],
      release: { label: 'Sell it', cents: 40_800_00 }
    })
    expect(fleet.cashCents).toBe(27_000_00)
    const sheet = service.books().balanceSheet
    expect(sheet.totalAssetsCents).toBe(75_000_00)
    expect(sheet.assets.find((line) => line.code === ACCOUNT.aircraft)?.amountCents).toBe(48_000_00)
  })

  it("won't buy what the company can't pay for, and changes nothing", () => {
    service.setup(SETUP)
    const entries = count('ledger_entries')
    expect(() => service.acquireAircraft(KEY, 'c172', 'owned')).toThrow('That takes $150,000.00 now, and the company has $75,000.00. A loan could cover the difference.')
    expect(() => service.acquireAircraft(KEY, 'c172', 'borrowed' as never)).toThrow('Choose to rent, lease or buy.')
    expect(count('aircraft')).toBe(0)
    expect(count('ledger_entries')).toBe(entries)
  })

  it('leases an aircraft: the first month now, then one each month', () => {
    service.setup(SETUP)
    const leased = service.acquireAircraft(KEY, 'c172', 'leased').aircraft[0]
    expect(leased.aircraft.ownership).toEqual({ kind: 'leased', monthlyCents: 1_800_00, endsAt: START + 12 * MONTH, nextPaymentAt: START + MONTH, paymentsMade: 1 })
    expect(leased.release).toMatchObject({ label: 'End the lease', cents: -1_800_00 })
    expect(cash()).toBe(73_200_00)
    passTime(START + MONTH - HOUR)
    expect(cash()).toBe(73_200_00)
    passTime(START + 2 * MONTH + HOUR)
    expect(cash()).toBe(69_600_00)
    expect(service.fleet().aircraft[0].aircraft.ownership).toMatchObject({ paymentsMade: 3, nextPaymentAt: START + 3 * MONTH })
    expect(service.fleet().aircraft[0].spentCents).toBe(5_400_00)
  })

  it('ends a lease early for one more payment, and for nothing once the term is over', () => {
    service.setup(SETUP)
    const early = service.acquireAircraft(KEY, 'c152', 'leased').aircraft[0].aircraft.id
    expect(service.returnAircraft(early).aircraft).toEqual([])
    expect(cash()).toBe(75_000_00 - 2 * 576_00)

    const later = service.acquireAircraft(KEY, 'c152', 'leased').aircraft[0].aircraft.id
    passTime(now + 12 * MONTH + HOUR)
    const before = cash()
    expect(service.fleet().aircraft[0].release).toMatchObject({ cents: 0 })
    service.returnAircraft(later)
    expect(cash()).toBe(before)
  })

  it('writes an owned aircraft down each month, and books the loss when it is sold', () => {
    service.setup(SETUP)
    const id = service.acquireAircraft(KEY, 'c152', 'owned').aircraft[0].aircraft.id
    passTime(START + 2 * MONTH + HOUR)
    expect(cash()).toBe(27_000_00)
    expect(service.fleet().aircraft[0]).toMatchObject({ bookValueCents: 47_440_00, aircraft: { ownership: { depreciatedCents: 560_00 } } })
    expect(service.books().sinceStart.expenses).toEqual([{ code: ACCOUNT.depreciation, name: 'Depreciation', amountCents: 560_00 }])

    const fleet = service.returnAircraft(id)
    expect(fleet.aircraft).toEqual([])
    expect(fleet.candidates.map((c) => c.airframeKey)).toContain(KEY)
    expect(cash()).toBe(67_800_00)
    const books = service.books()
    // The aircraft and its write-downs are off the books: cash is all the company has.
    expect(books.balanceSheet.totalAssetsCents).toBe(67_800_00)
    expect(books.sinceStart.revenue).toEqual([{ code: ACCOUNT.aircraftSaleGainOrLoss, name: 'Gain or loss on aircraft sale', amountCents: -6_640_00 }])
    passTime(now + 2 * MONTH)
    expect(service.books().sinceStart.totalExpensesCents).toBe(560_00)
  })
})

describe('wear and the shop', () => {
  const owned = () => {
    service.setup(SETUP)
    return service.acquireAircraft(KEY, 'c152', 'owned').aircraft[0].aircraft.id
  }
  const hardAt = (ident: string): Partial<LogbookFlight> => {
    const { lat, lon } = index.get(ident)!
    return { landings: [{ t: now, lat, lon, touchdownFpm: -700, maxG: 1.8, iasKts: 60, gsKts: 58, headwindKts: 0, crosswindKts: 0, bounces: 0 }] }
  }

  it('charges upkeep by the hour and wears the aircraft on a flight in one the company owns', () => {
    owned()
    now += 2 * HOUR
    const settlement = service.recordFlight(fly('f1', 'KSAN', 'A42100', hardAt('A42100')))!
    expect(settlement.lines.map((l) => l.label)).toEqual(['Landing fee at A42100', 'Upkeep: 1.0 h at $14.00 an hour'])
    expect(settlement.notes).toContain('Hard landing at 700 fpm: condition −3.0%')
    const after = service.fleet().aircraft[0]
    expect(after.aircraft.condition).toBeCloseTo(96.95, 5)
    expect(after.aircraft).toMatchObject({ hours: 1, hoursSinceInspection: 1 })
    expect(after.hoursToInspection).toBe(99)
  })

  it('leaves a rented aircraft to its owner: no upkeep, no wear, no shop', () => {
    service.setup(SETUP)
    const id = service.rentAircraft(KEY, 'c152').aircraft[0].aircraft.id
    now += 2 * HOUR
    const settlement = service.recordFlight(fly('f1', 'KSAN', 'KSAN', hardAt('KSAN')))!
    expect(settlement.lines.map((l) => l.label)).toEqual(['Landing fee at KSAN', 'Rental: 1.0 h at $45.00 an hour'])
    expect(service.fleet().aircraft[0]).toMatchObject({ aircraft: { condition: 100 }, hoursToInspection: null, groundedBelow: null, inspection: null, repair: null, noShop: null, bookValueCents: null })
    wearDown(id, { condition: 5, hoursSinceInspection: 500 })
    expect(service.fleet().aircraft[0].unavailable).toEqual([])
    expect(() => service.orderMaintenance(id, { inspection: true, repair: true })).toThrow('A rented aircraft is looked after by its owner.')
  })

  it('has a shop at the home base and nowhere small', () => {
    const id = owned()
    now += 2 * HOUR
    service.recordFlight(fly('f1', 'KSAN', 'A42100', hardAt('A42100')))
    const away = service.fleet().aircraft[0]
    expect(away).toMatchObject({ inspection: null, repair: null, noShop: 'The shop is at your home base, KSAN, and at any large airport.' })
    expect(() => service.orderMaintenance(id, { inspection: true, repair: false })).toThrow('There is no shop where Old Blue is. Fly it to KSAN or to a large airport.')
    now += 2 * HOUR
    service.recordFlight(fly('f2', 'A42100', 'KSAN'))
    const home = service.fleet().aircraft[0]
    expect(home.noShop).toBeNull()
    expect(home.inspection).toEqual({ costCents: 350_00, hours: 24 })
    expect(home.repair).toEqual({ costCents: 60_00, hours: 4 })
  })

  it('takes an aircraft into the shop: paid now, back when the work is done', () => {
    const id = owned()
    wearDown(id, { condition: 60, hoursSinceInspection: 80 })
    const before = service.overview()!.cashCents
    expect(() => service.orderMaintenance(id, { inspection: false, repair: false })).toThrow('Choose an inspection, a repair or both.')
    const inShop = service.orderMaintenance(id, { inspection: true, repair: true }).aircraft[0]
    // Repair: 40 points at 0.04% of $48,000 a point. Inspection: 25 hours of upkeep.
    expect(service.overview()!.cashCents).toBe(before - 768_00 - 350_00)
    expect(inShop.aircraft).toMatchObject({ status: 'in-maintenance', work: 'inspection and repair', condition: 100, hoursSinceInspection: 0, busyUntil: now + 44 * HOUR })
    expect(inShop.unavailable).toEqual(['Old Blue is in the shop for inspection and repair, for about 44 more hours.'])
    expect(inShop.spentCents).toBe(1_118_00)
    expect(() => service.orderMaintenance(id, { inspection: true, repair: false })).toThrow('This aircraft is already in the shop.')
    expect(() => service.returnAircraft(id)).toThrow('This aircraft is in the shop. It can go once the work is done.')
    for (const offer of service.jobBoard().airports[0].jobs) expect(offer.blocked[0]).toContain('is in the shop')

    passTime(now + 45 * HOUR)
    const back = service.fleet().aircraft[0]
    expect(back.aircraft).toMatchObject({ status: 'available', busyUntil: null })
    expect(back.aircraft.work).toBeUndefined()
    expect(back.unavailable).toEqual([])
    expect(() => service.orderMaintenance(id, { inspection: false, repair: true })).toThrow("There isn't enough wear to repair.")
  })

  it('cancels shop work when the aircraft flies before it is done: the money comes back and the aircraft is as it was', () => {
    const id = owned()
    wearDown(id, { condition: 60, hoursSinceInspection: 80 })
    const before = service.overview()!.cashCents
    service.orderMaintenance(id, { inspection: true, repair: true })
    now += 2 * HOUR
    const settlement = service.recordFlight(fly('f1', 'KSAN', 'KSAN'))!
    expect(settlement.notes).toContain('Old Blue flew before its inspection and repair was done, so the work was cancelled and $1,118.00 came back. It is as it was before it went in.')
    const after = service.fleet().aircraft[0]
    expect(after.aircraft).toMatchObject({ status: 'available', busyUntil: null, hoursSinceInspection: 81 })
    expect(after.aircraft.condition).toBeCloseTo(59.95, 5)
    expect(after.aircraft.work).toBeUndefined()
    expect(after.aircraft.shop).toBeUndefined()
    const flightCost = settlement.lines.reduce((sum, line) => sum + line.amountCents, 0)
    expect(service.overview()!.cashCents).toBe(before + flightCost)
    expect(service.books().entries.some((entry) => entry.reverses !== undefined)).toBe(true)
  })

  it('cancels the work too when the flight began before it was done and ended after', () => {
    const id = owned()
    wearDown(id, { hoursSinceInspection: 80 })
    service.orderMaintenance(id, { inspection: true, repair: false })
    passTime(now + 24 * HOUR + 30 * 60_000)
    expect(service.fleet().aircraft[0].aircraft).toMatchObject({ status: 'available', hoursSinceInspection: 0 })
    // This flight started an hour ago, half an hour before the shop was finished.
    expect(service.recordFlight(fly('f1', 'KSAN', 'KSAN'))!.notes.join(' ')).toContain('the work was cancelled')
    expect(service.fleet().aircraft[0].aircraft.hoursSinceInspection).toBe(81)
    // A flight after the work was done leaves it alone.
    service.orderMaintenance(id, { inspection: true, repair: false })
    passTime(now + 30 * HOUR)
    expect(service.recordFlight(fly('f2', 'KSAN', 'KSAN'))!.notes.join(' ')).not.toContain('cancelled')
    expect(service.fleet().aircraft[0].aircraft.hoursSinceInspection).toBe(1)
  })

  it('grounds a worn aircraft, and one past its inspection, until the shop has seen it', () => {
    const id = owned()
    wearDown(id, { condition: 30.4, hoursSinceInspection: 101.5 })
    const reasons = service.fleet().aircraft[0].unavailable
    expect(reasons).toEqual([
      'Old Blue is grounded: its condition is 30%, and it needs 35% to fly jobs. A repair puts that right.',
      "Old Blue is 1.5 h past its inspection, and can't take jobs until it has one."
    ])
    const offers = service.jobBoard().airports[0].jobs
    for (const offer of offers) {
      expect(offer.canFly).toEqual([])
      expect(offer.blocked.slice(0, 2)).toEqual(reasons)
    }
    expect(() => service.acceptJob(offers[0].job.id)).toThrow('Old Blue is grounded')
    // Flying it is still allowed: the company only stops giving it jobs.
    now += 2 * HOUR
    expect(service.recordFlight(fly('f1', 'KSAN', 'KSAN'))).not.toBeNull()
  })

  it("won't send an aircraft to the shop when the company can't pay", () => {
    service.setup(SETUP)
    // $75,000 and a $109,000 loan, less a 172 bought and a month's lease on a Caravan, leaves $5,200.
    service.takeLoan(109_000_00, 60)
    const id = service.acquireAircraft(KEY, 'c172', 'owned').aircraft[0].aircraft.id
    service.acquireAircraft('Mystery Machine|White', 'c208', 'leased')
    wearDown(id, { condition: 0 })
    expect(() => service.orderMaintenance(id, { inspection: false, repair: true })).toThrow('That costs $6,000.00, and the company has $5,200.00.')
    expect(service.fleet().aircraft[0].aircraft).toMatchObject({ status: 'available', condition: 0 })
  })
})

describe('jobs with several aircraft', () => {
  const SECOND = 'Cessna 172 Skyhawk|Red'

  /** Two rented 172s at home, on a day with at least two jobs either could take. */
  function twoAircraft() {
    service.setup(SETUP)
    hangar.push({ key: SECOND, name: 'Red Two', location: 'KSAN' })
    service.rentAircraft(KEY, 'c172')
    const second = service.rentAircraft(SECOND, 'c172').aircraft[1].aircraft.id
    for (let tries = 0; tries < 90; tries++) {
      const offers = service.jobBoard().airports.flatMap((a) => a.jobs).filter((offer) => offer.canFly.length === 2)
      if (offers.length >= 2) return { second, offers }
      now += DAY
    }
    throw new Error('No day with two jobs a 172 could take came up')
  }

  it('asks which aircraft takes a job when more than one could', () => {
    const { second, offers } = twoAircraft()
    expect(offers[0].canFly.map((option) => option.name)).toEqual(['Old Blue', 'Red Two'])
    expect(() => service.acceptJob(offers[0].job.id)).toThrow('Choose which aircraft takes this job.')
    expect(() => service.acceptJob(offers[0].job.id, 'nothing')).toThrow("That aircraft can't take this job right now.")
    const board = service.acceptJob(offers[0].job.id, second)
    expect(board.active).toHaveLength(1)
    expect(board.active[0]).toMatchObject({ job: { aircraftId: second }, aircraftName: 'Red Two' })
    expect(service.fleet().aircraft.map((a) => a.aircraft.status)).toEqual(['available', 'on-job'])
  })

  it('lets each aircraft have a job of its own, and knows which is which', () => {
    const { second, offers } = twoAircraft()
    service.acceptJob(offers[0].job.id, second)
    const next = service.jobBoard().airports.flatMap((a) => a.jobs).find((offer) => offer.job.id === offers[1].job.id)!
    expect(next.canFly.map((option) => option.name)).toEqual(['Old Blue'])
    const board = service.acceptJob(next.job.id)
    expect(board.active).toHaveLength(2)
    for (const offer of board.airports.flatMap((a) => a.jobs)) expect(offer.canFly).toEqual([])

    expect(service.jobInHand()).toBeNull()
    expect(service.jobInHand(KEY)?.job.id).toBe(offers[1].job.id)
    expect(service.jobInHand(SECOND)?.job.id).toBe(offers[0].job.id)
    expect(service.jobInHand('Something|Else')).toBeNull()

    now += 2 * HOUR
    const settlement = service.recordFlight(fly('f1', offers[1].job.from, offers[1].job.to))!
    expect(settlement).toMatchObject({ jobId: offers[1].job.id, jobOutcome: 'completed' })
    expect(service.jobBoard().active.map((a) => a.job.id)).toEqual([offers[0].job.id])
  })

  it('shows the board for every airport an aircraft is at', () => {
    service.setup(SETUP)
    hangar.push({ key: SECOND, name: 'Red Two', location: 'A42100' })
    service.rentAircraft(KEY, 'c172')
    service.rentAircraft(SECOND, 'c172')
    const board = service.jobBoard()
    expect(board.airports.map((a) => a.ident)).toEqual(['KSAN', 'A42100'])
    for (const offer of board.airports[1].jobs) expect(offer.canFly.map((option) => option.name)).not.toContain('Old Blue')
  })

  it('marks the jobs some aircraft in the fleet could carry, wherever it is', () => {
    service.setup(SETUP)
    for (const offer of service.jobBoard().airports[0].jobs) expect(offer.fits).toBe(true)
    hangar[0].location = 'A42100'
    service.rentAircraft(KEY, 'c152')
    const seen: boolean[] = []
    for (let d = 0; d < 20; d++) {
      for (const offer of service.jobBoard().airports.find((a) => a.ident === 'KSAN')!.jobs) {
        seen.push(offer.fits)
        expect(offer.fits).toBe(!offer.blocked.some((reason) => reason.includes('the Cessna 152')))
      }
      now += DAY
    }
    expect(seen).toContain(true)
    expect(seen).toContain(false)
  })
})

describe('loans', () => {
  const MONTH = TUNING.clock.monthMs
  const cash = () => service.overview()!.cashCents

  it('lends up to a limit, over a term the player picks', () => {
    service.setup(SETUP)
    expect(service.loansView()).toEqual({ loans: [], availableCents: 300_000_00, annualRateBps: 800, termsMonths: [12, 36, 60], minimumCents: 5_000_00, cashCents: 75_000_00 })
    expect(() => service.takeLoan(1_000_00, 12)).toThrow('The smallest loan is $5,000.00.')
    expect(() => service.takeLoan(400_000_00, 12)).toThrow('The most the company can borrow now is $300,000.00.')
    expect(() => service.takeLoan(60_000_00, 7)).toThrow('Choose how long to repay it over.')
    const view = service.takeLoan(60_000_00, 60)
    expect(view).toMatchObject({ availableCents: 240_000_00, cashCents: 135_000_00 })
    expect(view.loans[0]).toMatchObject({ principalCents: 60_000_00, balanceCents: 60_000_00, annualRateBps: 800, monthlyPaymentCents: 1_216_59, nextPaymentAt: START + MONTH, paymentsMade: 0 })
    expect(service.books().balanceSheet.totalLiabilitiesCents).toBe(60_000_00)
  })

  it('takes a payment each month: interest on what is owed, and the rest off the loan', () => {
    service.setup(SETUP)
    service.takeLoan(60_000_00, 60)
    passTime(START + MONTH - HOUR)
    expect(cash()).toBe(135_000_00)
    passTime(START + MONTH + HOUR)
    expect(cash()).toBe(135_000_00 - 1_216_59)
    expect(service.loansView().loans[0]).toMatchObject({ balanceCents: 60_000_00 - 816_59, paymentsMade: 1, nextPaymentAt: START + 2 * MONTH })
    expect(service.books().sinceStart.expenses).toEqual([{ code: ACCOUNT.interest, name: 'Interest', amountCents: 400_00 }])
    service.close()
    service = open()
    expect(cash()).toBe(135_000_00 - 1_216_59)
  })

  it('lends more against aircraft the company owns, and can be paid off early when there is the cash', () => {
    service.setup(SETUP)
    const loan = service.takeLoan(100_000_00, 36).loans[0]
    service.acquireAircraft(KEY, 'c172', 'owned')
    expect(service.loansView()).toMatchObject({ availableCents: 300_000_00 + 90_000_00 - 100_000_00, cashCents: 25_000_00 })
    expect(() => service.payOffLoan(loan.id)).toThrow('Paying it off takes $100,000.00, and the company has $25,000.00.')
    service.returnAircraft(service.fleet().aircraft[0].aircraft.id)
    const view = service.payOffLoan(loan.id)
    expect(view.loans).toEqual([])
    expect(view.cashCents).toBe(25_000_00 + 127_500_00 - 100_000_00)
    expect(service.overview()!.loans).toEqual([])
    expect(() => service.payOffLoan(loan.id)).toThrow("That loan isn't owed any more.")
    passTime(now + 2 * MONTH)
    expect(cash()).toBe(view.cashCents)
  })

  it('starts repayments on the loan a hard company opens with', () => {
    service.setup({ ...SETUP, difficulty: 'hard' })
    expect(cash()).toBe(80_000_00)
    passTime(START + MONTH + HOUR)
    expect(service.loansView().loans[0]).toMatchObject({ paymentsMade: 1, balanceCents: 60_000_00 - 816_59 })
    expect(cash()).toBe(80_000_00 - 1_216_59)
  })

  it('charges nothing for time with Company mode off, or for a long time away', () => {
    service.setup(SETUP)
    service.takeLoan(60_000_00, 60)
    service.acquireAircraft(KEY, 'c152', 'leased')
    const before = cash()
    service.setRunning(false)
    now += 3 * MONTH
    service.setRunning(true)
    expect(cash()).toBe(before)
    expect(service.loansView().loans[0]).toMatchObject({ paymentsMade: 0, nextPaymentAt: START + 4 * MONTH })
    expect(service.fleet().aircraft[0].aircraft.ownership).toMatchObject({ paymentsMade: 1, nextPaymentAt: START + 4 * MONTH, endsAt: START + 15 * MONTH })

    // Away for two months with the mode on: a week of it counts, the rest is skipped.
    now += 2 * MONTH
    expect(cash()).toBe(before)
    expect(service.loansView().loans[0]).toMatchObject({ paymentsMade: 0, nextPaymentAt: START + 6 * MONTH - 7 * DAY })
    passTime(START + 6 * MONTH - 7 * DAY + HOUR)
    expect(service.loansView().loans[0].paymentsMade).toBe(1)
    expect(cash()).toBe(before - 1_216_59 - 576_00)
  })
})

describe('staff and hired pilots', () => {
  const MONTH = TUNING.clock.monthMs
  const cash = () => service.overview()!.cashCents

  /** A company with one hired pilot and a rented 172 kept for pilots, at home. */
  function withPilot(takesJobs = false) {
    service.setup(SETUP)
    const pilotId = service.hirePilot(service.staffView().candidates[0].id).pilots[0].pilot.id
    const aircraftId = service.acquireAircraft(null, 'c172', 'rented').aircraft[0].aircraft.id
    service.assignPilot(pilotId, aircraftId, takesJobs)
    return { pilotId, aircraftId }
  }
  /** The first job on offer the pilot's aircraft could take, moving on a day at a time until one comes up. */
  function offerFor(aircraftId: string) {
    for (let tries = 0; tries < 30; tries++) {
      const offer = service.jobBoard().airports.flatMap((a) => a.jobs).find((j) => j.canFly.some((option) => option.aircraftId === aircraftId))
      if (offer) return offer
      now += DAY
    }
    throw new Error('No job came up')
  }

  it('offers people to hire each week, and hires one', () => {
    service.setup(SETUP)
    const offered = service.staffView()
    expect(offered.pilots).toEqual([])
    expect(offered.candidates).toHaveLength(TUNING.staff.offers)
    expect(offered.candidates[0].typeNames).toContain('Cessna 172')
    const view = service.hirePilot(offered.candidates[0].id)
    expect(view.pilots).toHaveLength(1)
    expect(view.pilots[0]).toMatchObject({ pilot: { name: offered.candidates[0].name, status: 'available', hiredAt: START, nextSalaryAt: START + MONTH }, doing: 'Waiting to be given an aircraft.', aircraftName: null })
    expect(view.candidates.map((c) => c.id)).not.toContain(offered.candidates[0].id)
    expect(() => service.hirePilot(offered.candidates[0].id)).toThrow("That pilot isn't looking for work any more.")
    expect(cash()).toBe(75_000_00)
    now += TUNING.staff.offersEveryMs
    expect(service.staffView().candidates.map((c) => c.id)).not.toEqual(offered.candidates.map((c) => c.id))
    expect(() => service.hirePilot(offered.candidates[1].id)).toThrow("That pilot isn't looking for work any more.")
  })

  it('pays a pilot each month, and their last part-month when they are let go', () => {
    service.setup(SETUP)
    const { pilot } = service.hirePilot(service.staffView().candidates[0].id).pilots[0]
    passTime(START + MONTH + HOUR)
    expect(cash()).toBe(75_000_00 - pilot.monthlySalaryCents)
    expect(service.books().sinceStart.expenses).toEqual([{ code: ACCOUNT.salaries, name: 'Salaries', amountCents: pilot.monthlySalaryCents }])
    passTime(START + MONTH + 15 * DAY)
    const view = service.letPilotGo(pilot.id)
    expect(view.pilots).toEqual([])
    expect(cash()).toBe(75_000_00 - pilot.monthlySalaryCents - Math.round(pilot.monthlySalaryCents / 2))
    expect(() => service.letPilotGo(pilot.id)).toThrow("That pilot doesn't work for the company any more.")
    passTime(now + 2 * MONTH)
    expect(cash()).toBe(75_000_00 - pilot.monthlySalaryCents - Math.round(pilot.monthlySalaryCents / 2))
    expect(count('staff')).toBe(1)
  })

  it('keeps aircraft for pilots apart from the ones the player flies', () => {
    service.setup(SETUP)
    const pilotId = service.hirePilot(service.staffView().candidates[0].id).pilots[0].pilot.id
    const mine = service.rentAircraft(KEY, 'c172').aircraft[0].aircraft.id
    const fleet = service.acquireAircraft(null, 'c172', 'rented')
    expect(fleet.aircraft[1]).toMatchObject({ aircraft: { airframeKey: null, registration: 'COASTLINE 1', location: 'KSAN' }, pilot: null, canComeHome: false })
    expect(service.acquireAircraft(null, 'c152', 'rented').aircraft[2].aircraft.registration).toBe('COASTLINE 2')
    expect(fleet.candidates.map((c) => c.airframeKey)).toEqual(['Mystery Machine|White'])
    const theirs = fleet.aircraft[1].aircraft.id
    expect(() => service.assignPilot(pilotId, mine, false)).toThrow('Old Blue is one you fly yourself. Pilots fly aircraft added for them on the Fleet page.')
    expect(() => service.assignPilot(pilotId, 'nothing', false)).toThrow("That aircraft isn't in the fleet.")

    for (const offer of service.jobBoard().airports[0].jobs) expect(offer.canFly.map((o) => o.name)).not.toContain('COASTLINE 1')
    const view = service.assignPilot(pilotId, theirs, false)
    expect(view.pilots[0]).toMatchObject({ aircraftName: 'COASTLINE 1', doing: 'Standing by with COASTLINE 1. Send them on a job from the Jobs page.' })
    expect(view.aircraft.map((a) => [a.name, a.pilotId])).toEqual([['COASTLINE 1', pilotId], ['COASTLINE 2', null]])
    expect(service.fleet().aircraft[1].pilot).toEqual({ id: pilotId, name: view.pilots[0].pilot.name })
    expect(service.assignPilot(pilotId, null, true).pilots[0]).toMatchObject({ pilot: { aircraftId: null, takesJobs: false }, aircraftName: null })
  })

  it("won't give a pilot an aircraft they aren't rated for, or one another pilot flies", () => {
    service.setup(SETUP)
    let novice = service.staffView().candidates.find((c) => c.rating < 3)
    for (let weeks = 0; !novice && weeks < 20; weeks++) {
      now += TUNING.staff.offersEveryMs
      novice = service.staffView().candidates.find((c) => c.rating < 3)
    }
    const first = service.hirePilot(novice!.id).pilots[0].pilot
    const caravan = service.acquireAircraft(null, 'c208', 'rented').aircraft[0].aircraft.id
    expect(() => service.assignPilot(first.id, caravan, true)).toThrow(`${first.name} isn't rated to fly the Cessna 208 Caravan.`)
    const skyhawk = service.acquireAircraft(null, 'c172', 'rented').aircraft[1].aircraft.id
    service.assignPilot(first.id, skyhawk, false)
    const second = service.hirePilot(service.staffView().candidates[0].id).pilots[1].pilot
    expect(() => service.assignPilot(second.id, skyhawk, false)).toThrow(`COASTLINE 2 is flown by ${first.name}.`)
  })

  it('sends a pilot on a job from the board: they leave at once, and the job is settled when they land', () => {
    const { pilotId, aircraftId } = withPilot()
    const offer = offerFor(aircraftId)
    const name = service.staffView().pilots[0].pilot.name
    expect(offer.canFly).toEqual([{ aircraftId, name: 'COASTLINE 1', pilotName: name }])
    const before = cash()
    const board = service.acceptJob(offer.job.id, aircraftId)
    expect(board.active[0]).toMatchObject({ job: { id: offer.job.id, status: 'in-progress', flownBy: pilotId, departedAt: now }, aircraftName: 'COASTLINE 1', pilotName: name })
    expect(service.jobInHand()).toBeNull()
    expect(() => service.abandonJob(offer.job.id)).toThrow('A pilot is already flying this job. It will be finished when they land.')
    expect(() => service.letPilotGo(pilotId)).toThrow(`${name} is in the air. They can go once they have landed.`)
    expect(() => service.returnAircraft(aircraftId)).toThrow('This aircraft has a job in hand')
    expect(service.staffView().pilots[0]).toMatchObject({ pilot: { status: 'flying' }, doing: `Flying a job from ${offer.job.from} to ${offer.job.to} in COASTLINE 1.` })
    expect(service.fleet().aircraft[0].unavailable).toEqual([`${name} is flying it to ${offer.job.to}.`])
    for (const other of board.airports.flatMap((a) => a.jobs)) expect(other.blocked[0]).toBe('COASTLINE 1 is out on a job with a pilot.')

    // It is still under way after a restart, and lands on time.
    service.close()
    service = open()
    const arrivesAt = service.jobBoard().active[0].job.arrivesAt!
    passTime(arrivesAt - 60_000)
    expect(service.jobBoard().active).toHaveLength(1)
    passTime(arrivesAt + 60_000)
    const after = service.jobBoard()
    expect(after.active).toEqual([])
    expect(after.history[0]).toMatchObject({ job: { id: offer.job.id, status: 'completed', result: { onTime: true, payoutCents: offer.job.payCents } }, pilotName: name })
    const settlement = after.settlements[0]
    expect(settlement).toMatchObject({ flightId: `ai:${offer.job.id}`, flownBy: name, jobOutcome: 'completed' })
    expect(settlement.lines.map((l) => l.label.split(':')[0])).toEqual(['Fuel', `Landing fee at ${offer.job.to}`, 'Rental', 'Job pay'])
    expect(cash()).toBe(before + settlement.lines.reduce((sum, line) => sum + line.amountCents, 0))
    expect(after.reputation).toBe(TUNING.setup.startingReputation + 1)
    expect(service.fleet().aircraft[0].aircraft).toMatchObject({ location: offer.job.to, status: 'available', busyUntil: null })
    expect(service.staffView().pilots[0]).toMatchObject({ pilot: { status: 'resting' }, doing: 'Resting after a flight.' })
    const resting = service.jobBoard().airports.find((a) => a.ident === offer.job.to)?.jobs[0]
    if (resting) expect(resting.blocked[0]).toBe(`${name} is resting and can't fly COASTLINE 1 yet.`)
    passTime(now + 3 * HOUR)
    expect(service.staffView().pilots[0].pilot.status).toBe('available')
  })

  it('lets a pilot on the standing rule find their own work while the player is away', () => {
    const { aircraftId } = withPilot(true)
    expect(service.staffView().pilots[0].doing).toBe('Looking for work from KSAN.')
    const before = cash()
    passTime(START + 5 * DAY)
    const board = service.jobBoard()
    const flown = board.history.filter((entry) => entry.job.status === 'completed')
    expect(flown.length).toBeGreaterThan(2)
    for (const entry of flown) expect(entry.job.flownBy).not.toBe('player')
    const aircraft = service.fleet().aircraft.find((a) => a.aircraft.id === aircraftId)!
    expect(aircraft.aircraft.hours).toBeGreaterThan(2)
    expect(aircraft.earnedCents).toBeGreaterThan(0)
    expect(cash()).toBe(before + aircraft.earnedCents - aircraft.spentCents)
    expect(board.reputation).toBeGreaterThan(TUNING.setup.startingReputation)
    // The same history gives the same result.
    const total = count('ledger_entries')
    service.tick()
    expect(count('ledger_entries')).toBe(total)
  })

  it('has a pilot bring an aircraft home with nothing on board', () => {
    const { aircraftId } = withPilot()
    expect(() => service.bringHome(aircraftId)).toThrow('COASTLINE 1 is already at KSAN.')
    wearDown(aircraftId, { location: 'A42100' })
    expect(service.fleet().aircraft[0].canComeHome).toBe(true)
    const fleet = service.bringHome(aircraftId)
    expect(fleet.aircraft[0]).toMatchObject({ aircraft: { status: 'on-job' }, canComeHome: false })
    expect(service.staffView().pilots[0].doing).toBe('Bringing COASTLINE 1 to KSAN.')
    expect(() => service.bringHome(aircraftId)).toThrow("isn't free to fly yet")
    const before = cash()
    passTime(now + 6 * HOUR)
    expect(service.fleet().aircraft[0].aircraft).toMatchObject({ location: 'KSAN', status: 'available' })
    const settlement = service.jobBoard().settlements[0]
    expect(settlement.notes).toContain('COASTLINE 1 was brought to KSAN with nothing on board.')
    expect(cash()).toBeLessThan(before)
    expect(service.books().sinceStart.totalRevenueCents).toBe(0)
  })

  it('takes a pilot off an aircraft that leaves the fleet', () => {
    const { aircraftId } = withPilot(true)
    service.returnAircraft(aircraftId)
    expect(service.staffView().pilots[0]).toMatchObject({ pilot: { aircraftId: null, nextLookAt: null }, doing: 'Waiting to be given an aircraft.' })
    passTime(now + 2 * DAY)
    expect(service.jobBoard().history).toEqual([])
  })
})
