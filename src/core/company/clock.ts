import type { Company, CompanyAircraft, FlightSettlement, Job, Loan, StaffPilot } from '../../shared/company'
import type { Airport } from '../../shared/journey'
import { distanceNm } from '../recorder'
import { arrive, bestOffer, depart, isOnStaff, paySalary, positioningJob } from './ai'
import { aircraftType } from './catalog'
import { depreciation, leasePayment, monthlyDepreciationCents } from './fleet'
import type { EntryDraft } from './ledger'
import { isOwed, payInstalment, withSchedule } from './loans'
import { TUNING } from './tuning'
import { shopFactor, whyUnavailable } from './wear'

const MONTH = TUNING.clock.monthMs
const HOUR = 3_600_000
const DAY = 24 * HOUR

/** Everything the clock moves forward. */
export interface CompanyState {
  company: Company
  loans: Loan[]
  aircraft: CompanyAircraft[]
  /** Hired pilots. Missing means none. */
  staff?: StaffPilot[]
  /** The jobs accepted or under way. Missing means none. Jobs hired pilots take are added here. */
  jobs?: Job[]
}

/** What the clock needs to know about the world to send hired pilots out. Without it, they stay on the ground. */
export interface ClockWorld {
  airport(ident: string): Airport | undefined
  /** The jobs an airport has on offer at a moment, given the company as it then stands. Jobs it has ever taken are left out. */
  offers(ident: string, at: number, company: Company): Job[]
}

export interface ClockEvent {
  at: number
  text: string
}

const inFleet = (aircraft: CompanyAircraft) => aircraft.returnedAt === undefined

/** Moves every date still to come later by some skipped time, so nothing falls due inside a gap. */
export function shiftSchedules(state: CompanyState, ms: number): CompanyState {
  if (ms <= 0) return state
  return {
    ...state,
    loans: state.loans.map((loan) => (isOwed(loan) && loan.nextPaymentAt !== undefined ? { ...loan, nextPaymentAt: loan.nextPaymentAt + ms } : loan)),
    staff: state.staff?.map((pilot) =>
      isOnStaff(pilot)
        ? { ...pilot, nextSalaryAt: pilot.nextSalaryAt + ms, availableAt: pilot.availableAt + ms, nextLookAt: pilot.nextLookAt === null ? null : pilot.nextLookAt + ms }
        : pilot
    ),
    jobs: state.jobs?.map((job) => ({
      ...job,
      dueBy: job.dueBy + ms,
      ...(job.departedAt !== undefined ? { departedAt: job.departedAt + ms } : {}),
      ...(job.arrivesAt !== undefined ? { arrivesAt: job.arrivesAt + ms } : {})
    })),
    aircraft: state.aircraft.map((aircraft) => {
      if (!inFleet(aircraft)) return aircraft
      const o = aircraft.ownership
      const ownership = o.kind === 'owned' ? { ...o, nextDepreciationAt: o.nextDepreciationAt + ms } : o.kind === 'leased' ? { ...o, nextPaymentAt: o.nextPaymentAt + ms, endsAt: o.endsAt + ms } : o
      return { ...aircraft, ownership, busyUntil: aircraft.busyUntil === null ? null : aircraft.busyUntil + ms }
    })
  }
}

type Outcome = { state: CompanyState; entry?: EntryDraft; entries?: EntryDraft[]; settlement?: FlightSettlement; text: string | null }
type Due = { at: number; run: (state: CompanyState) => Outcome }

const replace = <T extends { id: string }>(list: T[], item: T) => list.map((existing) => (existing.id === item.id ? item : existing))

/**
 * A pilot on the standing rule looks for work: the best job on offer where their aircraft stands. An aircraft that
 * is grounded or due an inspection somewhere without a shop is flown home instead. With nothing to do, they look again later.
 */
function look(state: CompanyState, pilot: StaffPilot, at: number, world: ClockWorld): Outcome {
  const later = (when: number | null): Outcome => ({ state: { ...state, staff: replace(state.staff ?? [], { ...pilot, nextLookAt: when }) }, text: null })
  const aircraft = state.aircraft.find((candidate) => candidate.id === pilot.aircraftId && inFleet(candidate))
  const type = aircraft && aircraftType(aircraft.typeId)
  if (!aircraft || !type || !pilot.typeRatings.includes(type.id) || !aircraft.location) return later(null)
  const soon = at + TUNING.ai.lookEveryHours * HOUR
  if (aircraft.status !== 'available') return later(soon)

  const company = state.company
  const send = (job: Job, text: string): Outcome => {
    const out = depart({ job, aircraft, type, pilot, at, seed: company.seed })
    return { state: { ...state, staff: replace(state.staff ?? [], out.pilot), aircraft: replace(state.aircraft, out.aircraft), jobs: [...(state.jobs ?? []), out.job] }, text }
  }
  if (whyUnavailable(aircraft, type, company.difficulty, at).length > 0) {
    const here = world.airport(aircraft.location)
    const home = world.airport(company.homeBase)
    if (!here || !home || shopFactor(here, company.homeBase) !== null) return later(soon)
    return send(positioningJob(aircraft, home.ident, distanceNm(here.lat, here.lon, home.lat, home.lon), at), `${pilot.name} set off for ${home.ident} to bring ${aircraft.registration} to the shop.`)
  }
  const taken = new Set((state.jobs ?? []).map((job) => job.id))
  const offer = bestOffer(world.offers(aircraft.location, at, company).filter((job) => !taken.has(job.id)), { type, reputation: company.reputation, at, airport: world.airport })
  // Nothing here today: the board changes at midnight UTC.
  if (!offer) return later((Math.floor(at / DAY) + 1) * DAY)
  return send(offer, `${pilot.name} took a job from ${offer.from} to ${offer.to} in ${aircraft.registration}.`)
}

/** The next thing due, if anything is. Ties go in a fixed order, so the same state always works out the same way. */
function nextDue(state: CompanyState, world?: ClockWorld): Due | null {
  const due: Due[] = []
  for (const loan of state.loans) {
    if (!isOwed(loan) || loan.nextPaymentAt === undefined) continue
    due.push({
      at: loan.nextPaymentAt,
      run: (s) => {
        const paid = payInstalment(loan, loan.nextPaymentAt!)
        return { state: { ...s, loans: replace(s.loans, paid.loan) }, entry: paid.entry, text: paid.loan.balanceCents === 0 ? 'The last payment on a loan was made.' : 'A loan payment was made.' }
      }
    })
  }
  for (const aircraft of state.aircraft) {
    if (!inFleet(aircraft)) continue
    const o = aircraft.ownership
    if (aircraft.status === 'in-maintenance' && aircraft.busyUntil !== null) {
      due.push({
        at: aircraft.busyUntil,
        run: (s) => {
          const { work: _work, ...rest } = aircraft
          const back: CompanyAircraft = { ...rest, status: 'available', busyUntil: null, ...(rest.shop ? { shop: { ...rest.shop, doneAt: aircraft.busyUntil! } } : {}) }
          return { state: { ...s, aircraft: replace(s.aircraft, back) }, text: `${aircraft.registration} came out of the shop.` }
        }
      })
    }
    if (o.kind === 'leased') {
      due.push({
        at: o.nextPaymentAt,
        run: (s) => {
          const number = o.paymentsMade + 1
          const next: CompanyAircraft = { ...aircraft, ownership: { ...o, nextPaymentAt: o.nextPaymentAt + MONTH, paymentsMade: number } }
          return { state: { ...s, aircraft: replace(s.aircraft, next) }, entry: leasePayment(aircraft.id, aircraft.registration, o.monthlyCents, number, o.nextPaymentAt), text: `The lease on ${aircraft.registration} was paid.` }
        }
      })
    }
    if (o.kind === 'owned') {
      const cents = monthlyDepreciationCents(o)
      // Fully written down: nothing more comes due.
      if (cents > 0) {
        due.push({
          at: o.nextDepreciationAt,
          run: (s) => {
            const next: CompanyAircraft = { ...aircraft, ownership: { ...o, depreciatedCents: o.depreciatedCents + cents, nextDepreciationAt: o.nextDepreciationAt + MONTH } }
            return { state: { ...s, aircraft: replace(s.aircraft, next) }, entry: depreciation(aircraft, cents, o.nextDepreciationAt), text: `${aircraft.registration} was written down for the month.` }
          }
        })
      }
    }
  }
  for (const pilot of state.staff ?? []) {
    if (!isOnStaff(pilot)) continue
    due.push({
      at: pilot.nextSalaryAt,
      run: (s) => {
        const paid = paySalary(pilot)
        return { state: { ...s, staff: replace(s.staff ?? [], paid.pilot) }, entry: paid.entry, text: `${pilot.name} was paid for the month.` }
      }
    })
    if (pilot.status === 'resting') {
      due.push({
        at: pilot.availableAt,
        run: (s) => ({ state: { ...s, staff: replace(s.staff ?? [], { ...pilot, status: 'available', nextLookAt: pilot.takesJobs && pilot.aircraftId ? pilot.availableAt : null }) }, text: null })
      })
    }
    if (world && pilot.status === 'available' && pilot.takesJobs && pilot.aircraftId && pilot.nextLookAt !== null) {
      const at = pilot.nextLookAt
      due.push({ at, run: (s) => look(s, pilot, at, world) })
    }
  }
  for (const job of state.jobs ?? []) {
    if (job.status !== 'in-progress' || job.arrivesAt === undefined || !job.flownBy || job.flownBy === 'player') continue
    const pilot = (state.staff ?? []).find((candidate) => candidate.id === job.flownBy)
    const aircraft = state.aircraft.find((candidate) => candidate.id === job.aircraftId)
    const type = aircraft && aircraftType(aircraft.typeId)
    if (!pilot || !aircraft || !type) continue
    due.push({
      at: job.arrivesAt,
      run: (s) => {
        const landed = arrive({ job, aircraft, type, pilot, company: s.company, airport: (ident) => world?.airport(ident) })
        const reputation = Math.min(100, Math.max(0, s.company.reputation + landed.reputationDelta))
        return {
          state: {
            ...s,
            company: { ...s.company, reputation },
            staff: replace(s.staff ?? [], landed.pilot),
            aircraft: replace(s.aircraft, landed.aircraft),
            jobs: replace(s.jobs ?? [], landed.job)
          },
          entries: landed.entries,
          settlement: landed.settlement,
          text: `${pilot.name} landed ${aircraft.registration} at ${job.to}.`
        }
      }
    })
  }
  if (due.length === 0) return null
  return due.reduce((first, candidate) => (candidate.at < first.at ? candidate : first))
}

/**
 * Works the company out from where it was last settled up to now: loan and lease payments, depreciation, and
 * aircraft coming out of the shop, in time order. Nothing happens while Company mode is off. After longer away than
 * the difficulty allows, the rest of the gap is skipped: everything due moves later by it and nothing is charged.
 * Pure: the same state and time always give the same result.
 */
export function advance(
  input: CompanyState,
  now: number,
  world?: ClockWorld
): { state: CompanyState; entries: EntryDraft[]; log: ClockEvent[]; settlements: FlightSettlement[]; skippedMs: number; changed: boolean } {
  let state: CompanyState = { ...input, loans: input.loans.map((loan) => (isOwed(loan) ? withSchedule(loan, now) : loan)) }
  const clock = state.company.clock
  if (clock.pausedAt !== null || now <= clock.settledThrough) return { state, entries: [], log: [], settlements: [], skippedMs: 0, changed: false }

  const limit = TUNING.clock.catchUpDays[state.company.difficulty] * DAY
  const skippedMs = Math.max(0, now - clock.settledThrough - limit)
  if (skippedMs > 0) state = shiftSchedules(state, skippedMs)

  const entries: EntryDraft[] = []
  const log: ClockEvent[] = []
  const settlements: FlightSettlement[] = []
  let changed = skippedMs > 0
  for (let due = nextDue(state, world); due && due.at <= now; due = nextDue(state, world)) {
    const result = due.run(state)
    state = result.state
    changed = true
    if (result.entry) entries.push(result.entry)
    if (result.entries) entries.push(...result.entries)
    if (result.settlement) settlements.push(result.settlement)
    if (result.text !== null) log.push({ at: due.at, text: result.text })
  }
  return { state: { ...state, company: { ...state.company, clock: { ...state.company.clock, settledThrough: now } } }, entries, log, settlements, skippedMs, changed }
}
