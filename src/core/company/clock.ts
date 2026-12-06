import type { Company, CompanyAircraft, Loan } from '../../shared/company'
import { depreciation, leasePayment, monthlyDepreciationCents } from './fleet'
import type { EntryDraft } from './ledger'
import { isOwed, payInstalment, withSchedule } from './loans'
import { TUNING } from './tuning'

const MONTH = TUNING.clock.monthMs
const DAY = 24 * 3_600_000

/** Everything the clock moves forward. Jobs are not here: they only change when flown, given up, or found overdue. */
export interface CompanyState {
  company: Company
  loans: Loan[]
  aircraft: CompanyAircraft[]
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
    aircraft: state.aircraft.map((aircraft) => {
      if (!inFleet(aircraft)) return aircraft
      const o = aircraft.ownership
      const ownership = o.kind === 'owned' ? { ...o, nextDepreciationAt: o.nextDepreciationAt + ms } : o.kind === 'leased' ? { ...o, nextPaymentAt: o.nextPaymentAt + ms, endsAt: o.endsAt + ms } : o
      return { ...aircraft, ownership, busyUntil: aircraft.busyUntil === null ? null : aircraft.busyUntil + ms }
    })
  }
}

type Due = { at: number; run: (state: CompanyState) => { state: CompanyState; entry?: EntryDraft; text: string } }

const replace = <T extends { id: string }>(list: T[], item: T) => list.map((existing) => (existing.id === item.id ? item : existing))

/** The next thing due, if anything is. Ties go in a fixed order, so the same state always works out the same way. */
function nextDue(state: CompanyState): Due | null {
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
  if (due.length === 0) return null
  return due.reduce((first, candidate) => (candidate.at < first.at ? candidate : first))
}

/**
 * Works the company out from where it was last settled up to now: loan and lease payments, depreciation, and
 * aircraft coming out of the shop, in time order. Nothing happens while Company mode is off. After longer away than
 * the difficulty allows, the rest of the gap is skipped: everything due moves later by it and nothing is charged.
 * Pure: the same state and time always give the same result.
 */
export function advance(input: CompanyState, now: number): { state: CompanyState; entries: EntryDraft[]; log: ClockEvent[]; skippedMs: number } {
  let state: CompanyState = { ...input, loans: input.loans.map((loan) => (isOwed(loan) ? withSchedule(loan, now) : loan)) }
  const clock = state.company.clock
  if (clock.pausedAt !== null || now <= clock.settledThrough) return { state, entries: [], log: [], skippedMs: 0 }

  const limit = TUNING.clock.catchUpDays[state.company.difficulty] * DAY
  const skippedMs = Math.max(0, now - clock.settledThrough - limit)
  if (skippedMs > 0) state = shiftSchedules(state, skippedMs)

  const entries: EntryDraft[] = []
  const log: ClockEvent[] = []
  for (let due = nextDue(state); due && due.at <= now; due = nextDue(state)) {
    const result = due.run(state)
    state = result.state
    if (result.entry) entries.push(result.entry)
    log.push({ at: due.at, text: result.text })
  }
  return { state: { ...state, company: { ...state.company, clock: { ...clock, settledThrough: now } } }, entries, log, skippedMs }
}
