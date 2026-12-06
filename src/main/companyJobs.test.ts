import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AirportIndex } from '../core/airports'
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
    if (offer) return service.acceptJob(offer.job.id).active!.job
    now += DAY
  }
  throw new Error('No job a 172 could take came up in a month')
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

  it('allows one aircraft at a time, and needs a known type and a Hangar aircraft', () => {
    service.setup(SETUP)
    expect(() => service.rentAircraft(KEY, 'zeppelin')).toThrow('Choose what type of aircraft this is.')
    expect(() => service.rentAircraft('Gone|Away', 'c172')).toThrow("isn't in your Hangar any more")
    service.rentAircraft(KEY, 'c172')
    expect(() => service.rentAircraft('Mystery Machine|White', 'c152')).toThrow('The company can have one aircraft for now. Hand back Old Blue first.')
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
    expect(board.active).toBeNull()
    expect(board.airports.map((a) => a.ident)).toEqual(['KSAN'])
    expect(board.airports[0].jobs.length).toBeGreaterThan(0)
    for (const offer of board.airports[0].jobs) expect(offer.blocked).toEqual(['Rent an aircraft on the Fleet page to take jobs.'])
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
    expect(board.active?.job.id).toBe(job.id)
    expect(board.airports.flatMap((a) => a.jobs).map((o) => o.job.id)).not.toContain(job.id)
    for (const offer of board.airports.flatMap((a) => a.jobs)) expect(offer.blocked).toContain('You have a job in hand. Finish it or give it up to take another.')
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
    expect(() => service.acceptJob(other.job.id)).toThrow('You have a job in hand')
  })

  it('gives up a job for some reputation, and frees the aircraft', () => {
    const job = withJob()
    const board = service.abandonJob(job.id)
    expect(board.active).toBeNull()
    expect(board.history[0].job).toMatchObject({ id: job.id, status: 'abandoned' })
    expect(board.reputation).toBe(TUNING.setup.startingReputation + TUNING.settlement.reputation.abandoned)
    expect(service.fleet().aircraft[0].aircraft.status).toBe('available')
    expect(() => service.abandonJob(job.id)).toThrow("That job isn't in hand.")
    expect(board.airports.flatMap((a) => a.jobs).map((o) => o.job.id)).not.toContain(job.id)
  })

  it('fails a job left unfinished long after it was due', () => {
    const job = withJob()
    now = job.dueBy + TUNING.jobs.failAfterDueHours * HOUR - 1000
    expect(service.jobBoard().active?.job.id).toBe(job.id)
    now += 2000
    const board = service.jobBoard()
    expect(board.active).toBeNull()
    expect(board.history[0].job.status).toBe('failed')
    expect(board.reputation).toBe(TUNING.setup.startingReputation + TUNING.settlement.reputation.failed)
    expect(service.fleet().aircraft[0].aircraft.status).toBe('available')
  })

  it('moves a job in hand later by the time Company mode was off', () => {
    const job = withJob()
    service.setRunning(false)
    now += 5 * DAY
    service.setRunning(true)
    expect(service.jobBoard().active?.job.dueBy).toBe(job.dueBy + 5 * DAY)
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
    expect(board.active).toBeNull()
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
    expect(service.jobBoard().active?.job.status).toBe('in-progress')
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
    expect(service.jobBoard().active?.job.status).toBe('accepted')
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
    expect(service.jobBoard().active?.job.status).toBe('accepted')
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
    raw((db) => db.exec('DROP TABLE aircraft; DROP TABLE jobs; DROP TABLE settlements; DROP TABLE boards; PRAGMA user_version = 1'))
    service = open()
    expect(service.overview()!.company.name).toBe('Coastline Air')
    expect(service.fleet().aircraft).toEqual([])
    expect(service.jobBoard().airports[0].jobs.length).toBeGreaterThan(0)
    expect(raw((db) => Number(db.prepare('PRAGMA user_version').get()?.user_version))).toBe(2)
  })
})
