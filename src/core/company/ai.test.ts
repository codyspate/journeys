import { describe, expect, it } from 'vitest'
import type { Company, CompanyAircraft, Job, StaffPilot } from '../../shared/company'
import type { Airport } from '../../shared/journey'
import { ACCOUNT } from './accounts'
import { arrive, bestOffer, candidates, depart, flightHours, hire, letGo, offerRound, paySalary, positioningJob, ratedTypes } from './ai'
import { aircraftType } from './catalog'
import { advance, type ClockWorld, type CompanyState, shiftSchedules } from './clock'
import { acquire } from './fleet'
import { balanceOf, checkEntry, MemoryLedger, post } from './ledger'
import { TUNING } from './tuning'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const MONTH = TUNING.clock.monthMs
const T0 = Date.UTC(2027, 0, 4, 8)
const c172 = aircraftType('c172')!

const airport = (ident: string, lat: number, lon: number, size: Airport['size'] = 'medium'): Airport => ({
  ident, name: `${ident} Field`, lat, lon, elevationFt: 0, size, city: '', country: 'US', runwayFt: 6000, hardSurface: true, scheduled: false
})
const AIRPORTS = new Map([airport('HOME', 40, -100), airport('AWAY', 41, -100, 'small'), airport('FAR', 42, -100, 'small')].map((a) => [a.ident, a]))

const company = (extra: Partial<Company> = {}): Company => ({
  id: 'c', name: 'Coastline', callsign: 'Coastline', homeBase: 'HOME', difficulty: 'standard', createdAt: T0, clock: { settledThrough: T0, pausedAt: null }, reputation: 20, seed: 'seed', ...extra
})
const plane = (extra: Partial<CompanyAircraft> = {}): CompanyAircraft => ({
  id: 'ac1', typeId: 'c172', airframeKey: null, registration: 'Coastline 1', ownership: acquire('owned', c172, 'ac1', T0).ownership, location: 'HOME', hours: 0, hoursSinceInspection: 0,
  condition: 100, status: 'available', assignedTo: null, busyUntil: null, joinedAt: T0, ...extra
})
const pilot = (extra: Partial<StaffPilot> = {}): StaffPilot => ({ ...hire(candidates('seed', 1)[0], 'p1', 'HOME', T0), rating: 3, typeRatings: ratedTypes(3), monthlySalaryCents: 4_400_00, ...extra })
const job = (extra: Partial<Job> = {}): Job => ({
  id: 'HOME-1-0', kind: 'cargo', from: 'HOME', to: 'AWAY', distanceNm: 61, passengers: 0, cargoLb: 300, payCents: 500_00, postedAt: T0, expiresAt: T0 + DAY, dueBy: T0 + DAY, minReputation: 0,
  status: 'offered', ...extra
})

describe('people to hire', () => {
  it('offers the same people for the same seed and week, and new ones the week after', () => {
    const first = candidates('seed', 10)
    expect(first).toHaveLength(TUNING.staff.offers)
    expect(candidates('seed', 10)).toEqual(first)
    expect(candidates('seed', 11).map((c) => c.name)).not.toEqual(first.map((c) => c.name))
    expect(candidates('other', 10)).not.toEqual(first)
    expect(offerRound(T0 + TUNING.staff.offersEveryMs)).toBe(offerRound(T0) + 1)
    for (const candidate of first) {
      expect(candidate.rating).toBeGreaterThanOrEqual(1)
      expect(candidate.rating).toBeLessThanOrEqual(5)
      expect(candidate.monthlySalaryCents).toBe(TUNING.staff.monthlySalaryCents[candidate.rating - 1])
      expect(candidate.typeRatings).toEqual(ratedTypes(candidate.rating))
    }
  })

  it('lets a better pilot fly bigger aircraft', () => {
    expect(ratedTypes(1)).toContain('c172')
    expect(ratedTypes(1)).not.toContain('c208')
    expect(ratedTypes(3)).toContain('c208')
    expect(ratedTypes(5).length).toBeGreaterThan(ratedTypes(4).length)
    for (let rating = 1; rating < 5; rating++) for (const id of ratedTypes(rating)) expect(ratedTypes(rating + 1)).toContain(id)
  })

  it('pays a pilot each month, and for the part of a month worked when they go', () => {
    const hired = pilot()
    expect(hired).toMatchObject({ status: 'available', nextSalaryAt: T0 + MONTH, salariesPaid: 0, aircraftId: null, takesJobs: false })
    const paid = paySalary(hired)
    checkEntry(paid.entry)
    expect(paid.entry).toMatchObject({ idempotencyKey: 'salary:p1:1', postedAt: T0 + MONTH, lines: [{ account: ACCOUNT.salaries, amountCents: 4_400_00 }, { account: ACCOUNT.cash, amountCents: -4_400_00 }] })
    expect(paid.pilot).toMatchObject({ salariesPaid: 1, nextSalaryAt: T0 + 2 * MONTH })

    const gone = letGo(paid.pilot, T0 + MONTH + 15 * DAY)
    expect(gone.entry).toMatchObject({ idempotencyKey: 'salary:p1:final', lines: [{ amountCents: 2_200_00 }, { amountCents: -2_200_00 }] })
    expect(gone.pilot).toMatchObject({ leftAt: T0 + MONTH + 15 * DAY, aircraftId: null })
    expect(letGo(hired, T0).entry).toBeNull()
  })
})

describe('a flight by a hired pilot', () => {
  const world = { airport: (ident: string) => AIRPORTS.get(ident) }

  it('takes distance over cruise speed plus time on the ground, sometimes longer, the same every time it is worked out', () => {
    const out = depart({ job: job(), aircraft: plane(), type: c172, pilot: pilot(), at: T0, seed: 'seed' })
    expect(depart({ job: job(), aircraft: plane(), type: c172, pilot: pilot(), at: T0, seed: 'seed' })).toEqual(out)
    const hours = (out.job.arrivesAt! - T0) / HOUR
    expect(flightHours(61, c172)).toBeCloseTo(0.8, 5)
    expect(hours).toBeGreaterThanOrEqual(0.8 - 0.001)
    expect(hours).toBeLessThanOrEqual(0.8 * TUNING.ai.delayFactor[1] + 0.001)
    expect(out.job).toMatchObject({ status: 'in-progress', flownBy: 'p1', aircraftId: 'ac1', departedAt: T0, acceptedAt: T0 })
    expect(out.aircraft).toMatchObject({ status: 'on-job', assignedTo: 'p1', busyUntil: out.job.arrivesAt })
    expect(out.pilot).toMatchObject({ status: 'flying', availableAt: out.job.arrivesAt })
    // Some flights run long, and most don't.
    const lengths = Array.from({ length: 200 }, (_, i) => depart({ job: job({ id: `j${i}` }), aircraft: plane(), type: c172, pilot: pilot(), at: T0, seed: 'seed' }).job.arrivesAt! - T0)
    const long = lengths.filter((ms) => ms > 0.8 * HOUR + 1000).length
    expect(long).toBeGreaterThan(10)
    expect(long).toBeLessThan(100)
  })

  it('is charged like any flight and pays the job when it lands', () => {
    const out = depart({ job: job(), aircraft: plane(), type: c172, pilot: pilot(), at: T0, seed: 'seed' })
    const landed = arrive({ ...out, type: c172, company: company(), airport: world.airport })
    const ledger = new MemoryLedger()
    for (const entry of landed.entries) {
      checkEntry(entry)
      post(ledger, entry, () => entry.idempotencyKey)
    }
    expect(landed.entries.map((e) => e.idempotencyKey)).toEqual(['job:HOME-1-0:ai:fuel', 'job:HOME-1-0:ai:landing', 'job:HOME-1-0:ai:maintenance', 'job:HOME-1-0:payout'])
    const hours = (out.job.arrivesAt! - T0) / HOUR
    expect(balanceOf(ledger.entries(), ACCOUNT.fuel)).toBe(Math.round(hours * 9 * 680))
    expect(balanceOf(ledger.entries(), ACCOUNT.cargoRevenue)).toBe(500_00)
    const net = landed.settlement.lines.reduce((sum, line) => sum + line.amountCents, 0)
    expect(balanceOf(ledger.entries(), ACCOUNT.cash)).toBe(net)
    expect(landed.settlement).toMatchObject({ flightId: 'ai:HOME-1-0', jobId: 'HOME-1-0', jobOutcome: 'completed', flownBy: pilot().name, at: out.job.arrivesAt })
    expect(landed.job).toMatchObject({ status: 'completed', result: { onTime: true, payoutCents: 500_00, bonusCents: 0 } })
    expect(landed.reputationDelta).toBe(TUNING.settlement.reputation.onTime)
    expect(landed.aircraft).toMatchObject({ location: 'AWAY', status: 'available', assignedTo: null, busyUntil: null })
    expect(landed.aircraft.hours).toBeCloseTo(hours, 5)
    expect(landed.aircraft.condition).toBeLessThan(100)
    expect(landed.pilot).toMatchObject({ status: 'resting', availableAt: out.job.arrivesAt! + HOUR })
    expect(landed.pilot.hours).toBeCloseTo(pilot().hours + hours, 5)
  })

  it('pays less for landing late, and charges rent on a rented aircraft', () => {
    const rented = plane({ ownership: acquire('rented', c172, 'ac1', T0).ownership })
    const out = depart({ job: job({ dueBy: T0 + 60_000 }), aircraft: rented, type: c172, pilot: pilot(), at: T0, seed: 'seed' })
    const landed = arrive({ ...out, type: c172, company: company(), airport: world.airport })
    expect(landed.entries.map((e) => e.idempotencyKey)).toContain('job:HOME-1-0:ai:rental')
    expect(landed.aircraft.condition).toBe(100)
    expect(landed.job.result).toMatchObject({ onTime: false })
    expect(landed.job.result!.penaltyCents).toBeGreaterThan(0)
    expect(landed.job.result!.payoutCents).toBe(500_00 - landed.job.result!.penaltyCents)
    for (const entry of landed.entries) checkEntry(entry)
  })

  it('brings an aircraft home with nothing on board and no pay', () => {
    const home = positioningJob(plane({ location: 'AWAY' }), 'HOME', 60.2, T0)
    expect(home).toMatchObject({ from: 'AWAY', to: 'HOME', payCents: 0, positioning: true, distanceNm: 60 })
    const out = depart({ job: home, aircraft: plane({ location: 'AWAY' }), type: c172, pilot: pilot(), at: T0, seed: 'seed' })
    const landed = arrive({ ...out, type: c172, company: company(), airport: world.airport })
    expect(landed.entries.map((e) => e.idempotencyKey.split(':').at(-1))).toEqual(['fuel', 'landing', 'maintenance'])
    expect(landed.reputationDelta).toBe(0)
    expect(landed.job.result).toBeUndefined()
    expect(landed.aircraft.location).toBe('HOME')
  })

  it('picks the offer that pays best for the time it takes, among those the aircraft can fly', () => {
    const offers = [
      job({ id: 'a', payCents: 300_00, distanceNm: 61 }),
      job({ id: 'b', payCents: 900_00, distanceNm: 400 }),
      job({ id: 'c', payCents: 2_000_00, distanceNm: 61, cargoLb: 5000 }),
      job({ id: 'd', payCents: 5_000_00, distanceNm: 61, minReputation: 80 }),
      job({ id: 'e', payCents: 5_000_00, distanceNm: 61, expiresAt: T0 - 1 }),
      job({ id: 'f', payCents: 420_00, distanceNm: 61 })
    ]
    expect(bestOffer(offers, { type: c172, reputation: 20, at: T0, airport: world.airport })?.id).toBe('f')
    expect(bestOffer(offers.slice(2, 5), { type: c172, reputation: 20, at: T0, airport: world.airport })).toBeNull()
  })
})

describe('the clock with staff', () => {
  const offersAt = (list: Record<string, Job[]>): ClockWorld => ({ airport: (ident) => AIRPORTS.get(ident), offers: (ident, at) => (list[ident] ?? []).filter((offer) => offer.expiresAt > at) })
  const state = (extra: Partial<CompanyState> = {}): CompanyState => ({ company: company(), loans: [], aircraft: [plane()], staff: [pilot({ aircraftId: 'ac1', takesJobs: true, nextLookAt: T0 })], jobs: [], ...extra })

  it('pays salaries as the months come round', () => {
    const result = advance({ ...state(), staff: [pilot()] }, T0 + 5 * DAY + 0 * MONTH)
    expect(result.entries).toEqual([])
    let s = result.state
    const keys: string[] = []
    for (let day = 6; day <= 65; day += 5) {
      const step = advance(s, T0 + day * DAY)
      keys.push(...step.entries.map((e) => e.idempotencyKey).filter((key) => key.startsWith('salary')))
      s = step.state
    }
    expect(keys).toEqual(['salary:p1:1', 'salary:p1:2'])
  })

  it('sends a pilot on the standing rule out, lands them, rests them and sends them out again', () => {
    const world = offersAt({
      HOME: [job({ id: 'HOME-1-0' }), job({ id: 'HOME-1-1', payCents: 100_00 })],
      AWAY: [job({ id: 'AWAY-1-0', from: 'AWAY', to: 'HOME' })]
    })
    const out = advance(state(), T0 + 60_000, world)
    expect(out.log.map((event) => event.text)).toEqual([`${pilot().name} took a job from HOME to AWAY in Coastline 1.`])
    expect(out.state.jobs).toHaveLength(1)
    expect(out.state.jobs![0]).toMatchObject({ id: 'HOME-1-0', status: 'in-progress', flownBy: 'p1' })
    expect(out.entries).toEqual([])

    // Each flight is about 0.8 h, or up to 1.3 h if it runs long, with an hour's rest after it.
    const later = advance(out.state, T0 + 4 * HOUR, world)
    expect(later.settlements.map((s) => s.jobId)).toEqual(['HOME-1-0', 'AWAY-1-0'])
    expect(later.state.jobs!.slice(0, 2).map((j) => [j.id, j.status])).toEqual([['HOME-1-0', 'completed'], ['AWAY-1-0', 'completed']])
    expect(later.state.aircraft[0].hours).toBeGreaterThan(1.5)
    expect(later.state.company.reputation).toBe(22)
    expect(later.changed).toBe(true)
    for (const entry of later.entries) checkEntry(entry)
    // Working it out in one go from the start gives the same result as in two steps.
    const whole = advance(state(), T0 + 4 * HOUR, world)
    expect(whole.state.jobs).toEqual(later.state.jobs)
    expect(whole.state.aircraft).toEqual(later.state.aircraft)
    expect(whole.entries).toEqual(later.entries)
  })

  it('looks again at midnight UTC when there is nothing to take, and leaves a pilot without the rule alone', () => {
    const none = advance(state(), T0 + HOUR, offersAt({}))
    expect(none.state.staff![0].nextLookAt).toBe(Date.UTC(2027, 0, 5))
    expect(none.state.jobs).toEqual([])
    const idle = advance(state({ staff: [pilot({ aircraftId: 'ac1', takesJobs: false })] }), T0 + HOUR, offersAt({ HOME: [job()] }))
    expect(idle.state.jobs).toEqual([])
    // Without the world there is nothing to look at.
    expect(advance(state(), T0 + HOUR).state.jobs).toEqual([])
  })

  it('waits while the aircraft is in the shop, and flies a grounded aircraft home from somewhere with no shop', () => {
    const inShop = advance(state({ aircraft: [plane({ status: 'in-maintenance', busyUntil: T0 + 3 * HOUR, work: 'inspection' })] }), T0 + 2 * HOUR, offersAt({ HOME: [job()] }))
    expect(inShop.state.jobs).toEqual([])
    expect(inShop.state.staff![0].nextLookAt).toBe(T0 + 3 * HOUR)
    const after = advance(inShop.state, T0 + 3 * HOUR + 60_000, offersAt({ HOME: [job()] }))
    expect(after.state.jobs).toHaveLength(1)

    const grounded = state({ aircraft: [plane({ location: 'AWAY', condition: 10 })] })
    const home = advance(grounded, T0 + 60_000, offersAt({ AWAY: [job({ id: 'AWAY-1-0', from: 'AWAY', to: 'FAR' })] }))
    expect(home.state.jobs![0]).toMatchObject({ positioning: true, from: 'AWAY', to: 'HOME' })
    const landed = advance(home.state, T0 + 5 * HOUR, offersAt({}))
    expect(landed.state.aircraft[0]).toMatchObject({ location: 'HOME', status: 'available' })
    // At home it waits for the shop instead of taking work.
    expect(advance(landed.state, T0 + 9 * HOUR, offersAt({ HOME: [job()] })).state.jobs!.filter((j) => j.status === 'in-progress')).toEqual([])
  })

  it('moves a flight under way, pay days and rest later by skipped time', () => {
    const out = advance(state(), T0 + 60_000, offersAt({ HOME: [job()] })).state
    const shifted = shiftSchedules(out, 3 * DAY)
    expect(shifted.jobs![0]).toMatchObject({ arrivesAt: out.jobs![0].arrivesAt! + 3 * DAY, departedAt: T0 + 3 * DAY, dueBy: out.jobs![0].dueBy + 3 * DAY })
    expect(shifted.staff![0]).toMatchObject({ nextSalaryAt: T0 + MONTH + 3 * DAY, availableAt: out.staff![0].availableAt + 3 * DAY })
    expect(shifted.aircraft[0].busyUntil).toBe(out.aircraft[0].busyUntil! + 3 * DAY)
  })

  it("doesn't pay or fly anyone who has left", () => {
    const gone = letGo(pilot({ aircraftId: 'ac1', takesJobs: true, nextLookAt: T0 }), T0).pilot
    const result = advance(state({ staff: [gone] }), T0 + 5 * DAY, offersAt({ HOME: [job({ expiresAt: T0 + 9 * DAY })] }))
    expect(result.entries).toEqual([])
    expect(result.state.jobs).toEqual([])
  })
})
