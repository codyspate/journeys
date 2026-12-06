import { describe, expect, it } from 'vitest'
import type { CompanyAircraft, Job } from '../../shared/company'
import type { Airport } from '../../shared/journey'
import type { LogbookFlight, TelemetrySample } from '../../shared/logbook'
import { distanceNm } from '../recorder'
import { ACCOUNT } from './accounts'
import { aircraftType } from './catalog'
import { checkEntry } from './ledger'
import { latePenalty, settleFlight, type SettleInput } from './settle'
import { TUNING } from './tuning'
import { checkJobFlight, payloadAtLiftoff } from './validate'

const HOUR = 3_600_000
const T0 = 1_800_000_000_000

const airport = (ident: string, lat: number, lon: number, size: Airport['size'] = 'small'): Airport => ({
  ident, name: ident, lat, lon, elevationFt: 0, size, city: '', country: 'US', runwayFt: 5000, hardSurface: true, scheduled: false
})
const AAA = airport('AAA', 40, -100)
const BBB = airport('BBB', 41, -100, 'medium')
const CCC = airport('CCC', 40.5, -100, 'large')
const AIRPORTS = [AAA, BBB, CCC]
const airportAt = (point: { lat: number; lon: number } | null) =>
  (point && AIRPORTS.find((a) => distanceNm(point.lat, point.lon, a.lat, a.lon) <= TUNING.settlement.atAirportNm)) ?? null
const byIdent = (ident: string) => AIRPORTS.find((a) => a.ident === ident)

const c172 = aircraftType('c172')!
const EMPTY_LB = 1700

function sample(t: number, at: Airport, onGround: boolean, extra: Partial<TelemetrySample> = {}): TelemetrySample {
  return {
    t, lat: at.lat, lon: at.lon, altFt: onGround ? 0 : 5000, aglFt: onGround ? 0 : 5000, headingTrue: 0, pitch: 0, bank: 0, iasKts: onGround ? 0 : 110,
    gsKts: onGround ? 0 : 110, vsFpm: 0, onGround: onGround ? 1 : 0, engine1: 1, engine2: 0, engine3: 0, engine4: 0, fuelGal: 40 - (t - T0) / HOUR * 9, gForce: 1,
    flaps: 0, gearDown: 1, parkingBrake: 0, stall: 0, overspeed: 0, windKts: 0, windDirTrue: 0, simRate: 1, touchdownFps: 0,
    totalWeightLb: EMPTY_LB + 170 + 400 + 240, fuelWeightLb: 240, slew: 0, crashFlag: 0,
    ...extra
  } as TelemetrySample
}

/** A one-hour flight: ground, air, ground. */
function samplesFor(from: Airport, to: Airport, extra: Partial<TelemetrySample> = {}): TelemetrySample[] {
  const list: TelemetrySample[] = [sample(T0, from, true, extra), sample(T0 + 60_000, from, true, extra)]
  for (let m = 2; m < 58; m++) list.push(sample(T0 + m * 60_000, m < 30 ? from : to, false, extra))
  list.push(sample(T0 + 58 * 60_000, to, true, extra), sample(T0 + HOUR, to, true, extra))
  return list
}

function flightFor(from: Airport, to: Airport, extra: Partial<LogbookFlight> = {}): LogbookFlight {
  return {
    id: 'f1', aircraft: { title: 'Cessna Skyhawk', livery: 'Blue' } as LogbookFlight['aircraft'], status: 'complete', startedAt: T0, takeoffAt: T0 + 120_000,
    landedAt: T0 + 58 * 60_000, endedAt: T0 + HOUR, origin: { lat: from.lat, lon: from.lon }, destination: { lat: to.lat, lon: to.lon }, startedAirborne: false,
    distanceNm: 60, maxAltitudeFt: 5000, maxG: 1.2, simSeconds: 3600, airSimSeconds: 3360, fuelStartGal: 40, fuelEndGal: 31,
    landings: [{ t: T0 + 58 * 60_000, lat: to.lat, lon: to.lon, touchdownFpm: -320, maxG: 1.3, iasKts: 60, gsKts: 58, headwindKts: 0, crosswindKts: 0, bounces: 0 }],
    events: [], extras: { aircraftClass: 'piston', emptyWeightLb: EMPTY_LB, preflight: null },
    ...extra
  }
}

const job = (extra: Partial<Job> = {}): Job => ({
  id: 'AAA-1-0', kind: 'passengers', from: 'AAA', to: 'BBB', distanceNm: 60, passengers: 2, cargoLb: 0, payCents: 500_00, postedAt: T0 - HOUR, expiresAt: T0 + 20 * HOUR,
  dueBy: T0 + 30 * HOUR, minReputation: 0, status: 'accepted', acceptedAt: T0 - HOUR, aircraftId: 'ac1', flownBy: 'player', ...extra
})

const aircraft = (extra: Partial<CompanyAircraft> = {}): CompanyAircraft => ({
  id: 'ac1', typeId: 'c172', airframeKey: 'Cessna Skyhawk|Blue', registration: 'N1', ownership: { kind: 'rented', hourlyCents: 70_00 }, location: 'AAA', hours: 10,
  hoursSinceInspection: 10, condition: 100, status: 'on-job', assignedTo: 'player', busyUntil: null, joinedAt: T0 - 10 * HOUR, ...extra
})

const OWNED = { kind: 'owned' as const, boughtAt: T0, priceCents: 150_000_00, depreciatedCents: 0, nextDepreciationAt: T0 + 30 * 24 * HOUR }

const settle = (extra: Partial<SettleInput> = {}) =>
  settleFlight({
    flight: flightFor(AAA, BBB), samples: samplesFor(AAA, BBB), aircraft: aircraft(), type: c172, job: job(), difficulty: 'standard', previousFuelEndGal: 22,
    airportAt, airport: byIdent, ...extra
  })

const check = (extra: Partial<Parameters<typeof checkJobFlight>[0]> = {}) =>
  checkJobFlight({ job: job(), flight: flightFor(AAA, BBB), samples: samplesFor(AAA, BBB), from: AAA, to: BBB, ...extra })

describe('payloadAtLiftoff', () => {
  it('is the weight on board besides fuel and the pilot, just before leaving the ground', () => {
    expect(payloadAtLiftoff(samplesFor(AAA, BBB), EMPTY_LB)).toBe(400)
  })
  it('is unknown without the empty weight, the weights, or a liftoff', () => {
    expect(payloadAtLiftoff(samplesFor(AAA, BBB), undefined)).toBeNull()
    expect(payloadAtLiftoff(samplesFor(AAA, BBB, { totalWeightLb: undefined }), EMPTY_LB)).toBeNull()
    expect(payloadAtLiftoff([sample(T0, AAA, true)], EMPTY_LB)).toBeNull()
  })
  it("uses the company's pilot weight when given", () => {
    expect(payloadAtLiftoff(samplesFor(AAA, BBB), EMPTY_LB, 220)).toBe(350)
    expect(check({ job: job({ passengers: 0, cargoLb: 400 }), pilotLb: 220 }).outcome).toBe('not-counted')
    expect(settle({ job: job({ passengers: 0, cargoLb: 400 }), pilotLb: 120 }).settlement.jobOutcome).toBe('completed')
  })
  it('never goes below zero', () => {
    expect(payloadAtLiftoff(samplesFor(AAA, BBB, { totalWeightLb: EMPTY_LB + 240 + 100 }), EMPTY_LB)).toBe(0)
  })
})

describe('checkJobFlight', () => {
  it('completes a job flown from its start and parked at its destination with the load on board', () => {
    expect(check()).toEqual({ outcome: 'completed', status: 'completed', onTime: true, arrivedAt: T0 + 58 * 60_000, notes: [] })
  })

  it('is late when it lands after the job was due', () => {
    expect(check({ job: job({ dueBy: T0 + 30 * 60_000 }) })).toMatchObject({ outcome: 'completed', onTime: false })
  })

  it('leaves the job open when the flight ended before parking', () => {
    for (const status of ['ended-early', 'interrupted'] as const) {
      const result = check({ flight: flightFor(AAA, BBB, { status }) })
      expect(result).toMatchObject({ outcome: 'continues', status: 'accepted' })
      expect(result.notes[0]).toBe('The flight ended before the aircraft was parked, so the job is still open.')
    }
  })

  it("doesn't count a flight that left from somewhere else", () => {
    const result = check({ flight: flightFor(CCC, BBB), samples: samplesFor(CCC, BBB) })
    expect(result).toMatchObject({ outcome: 'not-counted', status: 'accepted' })
    expect(result.notes).toEqual(["This flight didn't leave from AAA, where the job starts."])
  })

  it('keeps the job going after parking somewhere else, and finishes it on the next flight', () => {
    const diverted = check({ flight: flightFor(AAA, CCC), samples: samplesFor(AAA, CCC), parkedAt: 'CCC' })
    expect(diverted).toMatchObject({ outcome: 'continues', status: 'in-progress' })
    expect(diverted.notes).toEqual(['Parked at CCC. The job continues from here to BBB.'])
    const onward = check({ job: job({ status: 'in-progress' }), flight: flightFor(CCC, BBB), samples: samplesFor(CCC, BBB) })
    expect(onward.outcome).toBe('completed')
  })

  it("doesn't count a flight that took off too light, and says by how much", () => {
    const result = check({ job: job({ passengers: 3 }) })
    expect(result).toMatchObject({ outcome: 'not-counted', status: 'accepted' })
    expect(result.notes[0]).toBe('The aircraft took off with about 400 lb on board besides fuel and the pilot. The job needs 570 lb.')
  })

  it('allows a load a little under the job', () => {
    expect(check({ job: job({ passengers: 0, cargoLb: 440 }) }).outcome).toBe('completed')
    expect(check({ job: job({ passengers: 0, cargoLb: 450 }) }).outcome).toBe('not-counted')
  })

  it('passes the load check with a note when the weight is unknown', () => {
    const result = check({ samples: samplesFor(AAA, BBB, { totalWeightLb: undefined }) })
    expect(result.outcome).toBe('completed')
    expect(result.notes).toEqual(["The sim didn't report the aircraft's weight, so the load wasn't checked."])
  })

  it('asks nothing of the load for a ferry job', () => {
    expect(check({ job: job({ kind: 'ferry', passengers: 0 }), samples: samplesFor(AAA, BBB, { totalWeightLb: EMPTY_LB + 240 }) }).outcome).toBe('completed')
  })

  it("doesn't count a flight that used slew, and starts the job again", () => {
    const samples = samplesFor(AAA, BBB).map((s, i) => (i > 20 && i < 30 ? { ...s, slew: 1 } : s))
    const result = check({ job: job({ status: 'in-progress' }), samples })
    expect(result).toMatchObject({ outcome: 'not-counted', status: 'accepted' })
    expect(result.notes[result.notes.length - 1]).toBe('The job is still open, and starts again from AAA.')
  })

  it("doesn't count a flight the sim reported as a crash", () => {
    expect(check({ flight: flightFor(AAA, BBB, { extras: { aircraftClass: 'piston', emptyWeightLb: EMPTY_LB, crashedAt: T0 + 1000 } }) }).outcome).toBe('not-counted')
  })

  it("doesn't count a flight that began in the air", () => {
    expect(check({ flight: flightFor(AAA, BBB, { startedAirborne: true }) }).outcome).toBe('not-counted')
  })
})

describe('latePenalty', () => {
  it('takes nothing when on time or on relaxed', () => {
    expect(latePenalty(1000_00, 0, 'hard')).toEqual({ cents: 0, reputation: 0 })
    expect(latePenalty(1000_00, 5 * HOUR, 'relaxed')).toEqual({ cents: 0, reputation: 0 })
  })
  it('takes a share for each hour, up to the limit', () => {
    expect(latePenalty(1000_00, 2 * HOUR, 'standard')).toEqual({ cents: 60_00, reputation: 0 })
    expect(latePenalty(1000_00, 100 * HOUR, 'standard')).toEqual({ cents: 400_00, reputation: 0 })
    expect(latePenalty(1000_00, 2 * HOUR, 'hard')).toEqual({ cents: 100_00, reputation: -3 })
  })
})

describe('settleFlight', () => {
  const amounts = (result: ReturnType<typeof settle>) => Object.fromEntries(result.settlement.lines.map((l) => [l.label, l.amountCents]))

  it('posts fuel, landing fee, rental and the payout, each balanced and with its own key', () => {
    const result = settle()
    for (const entry of result.entries) checkEntry(entry)
    expect(result.entries.map((e) => e.idempotencyKey)).toEqual(['flight:f1:fuel', 'flight:f1:landing', 'flight:f1:rental', 'job:AAA-1-0:payout'])
    expect(amounts(result)).toEqual({
      'Fuel: 18.0 gal at AAA, $6.20 a gallon': -111_60,
      'Landing fee at BBB': -21_70,
      'Rental: 1.0 h at $70.00 an hour': -70_00,
      'Job pay: AAA to BBB': 500_00
    })
    const payout = result.entries[3]
    expect(payout.source).toEqual({ kind: 'job', jobId: 'AAA-1-0', flightId: 'f1' })
    expect(payout.lines).toEqual([
      { account: ACCOUNT.cash, amountCents: 500_00, aircraftId: 'ac1' },
      { account: ACCOUNT.passengerRevenue, amountCents: -500_00, aircraftId: 'ac1' }
    ])
    expect(result.entries[0].lines[0]).toEqual({ account: ACCOUNT.fuel, amountCents: 111_60, aircraftId: 'ac1' })
  })

  it('completes the job, frees the aircraft and moves it', () => {
    const result = settle()
    expect(result.job).toMatchObject({ status: 'completed', flightId: 'f1', result: { onTime: true, payoutCents: 500_00, bonusCents: 0, penaltyCents: 0, reputationDelta: 1 } })
    expect(result.aircraft).toMatchObject({ location: 'BBB', status: 'available', assignedTo: null, hours: 11, hoursSinceInspection: 11 })
    expect(result.reputationDelta).toBe(1)
    expect(result.settlement).toMatchObject({ flightId: 'f1', aircraftId: 'ac1', jobId: 'AAA-1-0', jobOutcome: 'completed' })
    expect(result.settlement.notes).toContain('Burned 9.0 gal of fuel.')
  })

  it('adds a bonus for a smooth landing with no bounce', () => {
    const smooth = flightFor(AAA, BBB)
    smooth.landings[0].touchdownFpm = -120
    const result = settle({ flight: smooth })
    expect(result.job?.result).toMatchObject({ bonusCents: 10_00, payoutCents: 510_00 })
    expect(result.settlement.lines).toContainEqual({ label: 'Smooth landing at 120 fpm: +2% bonus', amountCents: 10_00 })
    expect(result.settlement.notes).not.toContain('Smooth landing at 120 fpm: +2% bonus')
    expect(result.job?.result?.notes).toContain('Smooth landing at 120 fpm: +2% bonus')
    smooth.landings[0].bounces = 1
    expect(settle({ flight: smooth }).job?.result?.bonusCents).toBe(0)
  })

  it('takes a late penalty out of the pay and books it as a penalty', () => {
    const result = settle({ job: job({ dueBy: T0 + 58 * 60_000 - 2 * HOUR }) })
    const payout = result.entries.find((e) => e.idempotencyKey.startsWith('job:'))!
    checkEntry(payout)
    expect(payout.lines).toEqual([
      { account: ACCOUNT.cash, amountCents: 470_00, aircraftId: 'ac1' },
      { account: ACCOUNT.penalties, amountCents: 30_00, aircraftId: 'ac1' },
      { account: ACCOUNT.passengerRevenue, amountCents: -500_00, aircraftId: 'ac1' }
    ])
    expect(result.settlement.lines).toContainEqual({ label: 'Arrived 2 hours late', amountCents: -30_00 })
    expect(result.reputationDelta).toBe(0)
    expect(settle({ job: job({ dueBy: T0 }), difficulty: 'hard' }).reputationDelta).toBe(-3)
  })

  it('says a late arrival costs nothing on relaxed', () => {
    const result = settle({ job: job({ dueBy: T0 }), difficulty: 'relaxed' })
    expect(result.job?.result).toMatchObject({ onTime: false, penaltyCents: 0, payoutCents: 500_00 })
    expect(result.job?.result?.notes).toContain('Arrived 58 minutes late. Nothing is taken off for that on this difficulty.')
  })

  it('books each kind of work to its own revenue account', () => {
    const account = (kind: Job['kind']) => settle({ job: job({ kind }) }).entries[3].lines.at(-1)!.account
    expect(account('cargo')).toBe(ACCOUNT.cargoRevenue)
    expect(account('charter')).toBe(ACCOUNT.charterRevenue)
    expect(account('bush')).toBe(ACCOUNT.bushRevenue)
  })

  it('charges costs but pays nothing when the flight could not count', () => {
    const samples = samplesFor(AAA, BBB).map((s, i) => (i > 20 && i < 30 ? { ...s, slew: 1 } : s))
    const result = settle({ samples })
    expect(result.entries.map((e) => e.idempotencyKey)).toEqual(['flight:f1:fuel', 'flight:f1:landing', 'flight:f1:rental'])
    expect(result.job?.status).toBe('accepted')
    expect(result.settlement.jobOutcome).toBe('not-counted')
    expect(result.aircraft.status).toBe('on-job')
    expect(result.reputationDelta).toBe(0)
  })

  it('keeps the job in progress after a diversion', () => {
    const result = settle({ flight: flightFor(AAA, CCC), samples: samplesFor(AAA, CCC) })
    expect(result.job?.status).toBe('in-progress')
    expect(result.aircraft).toMatchObject({ location: 'CCC', status: 'on-job' })
    expect(result.settlement.lines.map((l) => l.label)).toContain('Landing fee at CCC')
    expect(result.settlement.lines.find((l) => l.label === 'Landing fee at CCC')?.amountCents).toBe(-74_40)
  })

  it('charges no fuel without an earlier flight to compare with, or for a gauge wobble', () => {
    expect(settle({ previousFuelEndGal: null }).entries.map((e) => e.idempotencyKey)).not.toContain('flight:f1:fuel')
    expect(settle({ previousFuelEndGal: 39.8 }).entries.map((e) => e.idempotencyKey)).not.toContain('flight:f1:fuel')
    expect(settle({ previousFuelEndGal: 45 }).entries.map((e) => e.idempotencyKey)).not.toContain('flight:f1:fuel')
  })

  it('settles a flight with no job: costs only', () => {
    const result = settle({ job: null, aircraft: aircraft({ status: 'available', assignedTo: null }) })
    expect(result.entries).toHaveLength(3)
    expect(result.job).toBeNull()
    expect(result.settlement).toMatchObject({ jobId: null, jobOutcome: null })
  })

  it('charges rental but no landing fee for a flight that never landed, and leaves the aircraft where it was', () => {
    const flight = flightFor(AAA, BBB, { status: 'interrupted', landings: [], destination: null, landedAt: null })
    const result = settle({ flight })
    expect(result.entries.map((e) => e.idempotencyKey)).toEqual(['flight:f1:fuel', 'flight:f1:rental'])
    expect(result.aircraft.location).toBe('AAA')
    expect(result.job?.status).toBe('accepted')
  })

  it('records an aircraft parked away from any airport as nowhere known', () => {
    const flight = flightFor(AAA, BBB, { destination: { lat: 45, lon: -90 } })
    flight.landings[0] = { ...flight.landings[0], lat: 45, lon: -90 }
    const result = settle({ flight, job: null })
    expect(result.aircraft.location).toBe('')
    expect(result.entries.map((e) => e.idempotencyKey)).toEqual(['flight:f1:fuel', 'flight:f1:rental'])
  })

  it('charges no rental on an aircraft that is not rented', () => {
    const result = settle({ aircraft: aircraft({ ownership: OWNED }) })
    expect(result.entries.map((e) => e.idempotencyKey)).not.toContain('flight:f1:rental')
  })

  it('charges upkeep by the hour on an owned or leased aircraft, and wears it', () => {
    const result = settle({ aircraft: aircraft({ ownership: OWNED }) })
    expect(result.entries.map((e) => e.idempotencyKey)).toEqual(['flight:f1:fuel', 'flight:f1:landing', 'flight:f1:maintenance', 'job:AAA-1-0:payout'])
    expect(result.settlement.lines).toContainEqual({ label: 'Upkeep: 1.0 h at $20.00 an hour', amountCents: -20_00 })
    expect(result.entries[2].lines[0]).toEqual({ account: ACCOUNT.maintenance, amountCents: 20_00, aircraftId: 'ac1' })
    expect(result.aircraft.condition).toBeCloseTo(100 - TUNING.wear.perHour)
  })

  it('wears an aircraft more for a hard landing, and says so on the card', () => {
    const hard = flightFor(AAA, BBB)
    hard.landings[0].touchdownFpm = -700
    const result = settle({ flight: hard, aircraft: aircraft({ ownership: OWNED }) })
    expect(result.aircraft.condition).toBeCloseTo(100 - TUNING.wear.perHour - 3)
    expect(result.settlement.notes).toContain('Hard landing at 700 fpm: condition −3.0%')
  })

  it('leaves the condition of a rented aircraft alone', () => {
    const hard = flightFor(AAA, BBB)
    hard.landings[0].touchdownFpm = -1200
    expect(settle({ flight: hard }).aircraft.condition).toBe(100)
  })
})
