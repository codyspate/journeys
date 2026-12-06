import type { AircraftType, CompanyAircraft, HowAcquired, Ownership } from '../../shared/company'
import { ACCOUNT } from './accounts'
import type { EntryDraft } from './ledger'
import { TUNING } from './tuning'

const F = TUNING.fleet
const MONTH = TUNING.clock.monthMs

export const leaseMonthlyCents = (type: Pick<AircraftType, 'listPriceCents'>) => Math.round((type.listPriceCents * F.leaseMonthlyShare) / 100) * 100

/** What a dealer pays for an aircraft now: less for wear, and less for hours flown. */
export function resaleCents(aircraft: Pick<CompanyAircraft, 'condition' | 'hours'>, type: Pick<AircraftType, 'listPriceCents'>): number {
  const worn = F.resaleWornShare + (1 - F.resaleWornShare) * (Math.min(100, Math.max(0, aircraft.condition)) / 100)
  const flown = Math.max(F.resaleHoursFloor, 1 - (aircraft.hours / 1000) * F.resalePerThousandHours)
  return Math.round((type.listPriceCents * F.resaleShare * worn * flown) / 100) * 100
}

/** What an owned aircraft stands at in the books: its price less what has been written off. */
export const bookValueCents = (ownership: Ownership) => (ownership.kind === 'owned' ? ownership.priceCents - ownership.depreciatedCents : 0)

/** A month's write-down: the price less what is left at the end, evenly over the aircraft's book life. */
export function monthlyDepreciationCents(ownership: Extract<Ownership, { kind: 'owned' }>): number {
  const total = Math.round(ownership.priceCents * (1 - F.residualShare))
  return Math.max(0, Math.min(Math.round(total / F.depreciationMonths), total - ownership.depreciatedCents))
}

/** The terms an aircraft joins the fleet on, and the entries that go with joining. Renting posts nothing. */
export function acquire(how: HowAcquired, type: AircraftType, aircraftId: string, now: number): { ownership: Ownership; entries: EntryDraft[]; costNowCents: number } {
  if (how === 'rented') return { ownership: { kind: 'rented', hourlyCents: type.hourlyRentCents }, entries: [], costNowCents: 0 }
  if (how === 'leased') {
    const monthlyCents = leaseMonthlyCents(type)
    const ownership: Ownership = { kind: 'leased', monthlyCents, endsAt: now + F.leaseTermMonths * MONTH, nextPaymentAt: now + MONTH, paymentsMade: 1 }
    return { ownership, entries: [leasePayment(aircraftId, type.name, monthlyCents, 1, now)], costNowCents: monthlyCents }
  }
  const ownership: Ownership = { kind: 'owned', boughtAt: now, priceCents: type.listPriceCents, depreciatedCents: 0, nextDepreciationAt: now + MONTH }
  const entry: EntryDraft = {
    postedAt: now,
    idempotencyKey: `purchase:${aircraftId}`,
    memo: `Bought a ${type.name}`,
    source: { kind: 'purchase', aircraftId },
    lines: [
      { account: ACCOUNT.aircraft, amountCents: type.listPriceCents, aircraftId },
      { account: ACCOUNT.cash, amountCents: -type.listPriceCents, aircraftId }
    ]
  }
  return { ownership, entries: [entry], costNowCents: type.listPriceCents }
}

export function leasePayment(aircraftId: string, name: string, cents: number, number: number, at: number): EntryDraft {
  return {
    postedAt: at,
    idempotencyKey: `lease:${aircraftId}:${number}`,
    memo: `Lease payment ${number} for ${name}`,
    source: { kind: 'lease', aircraftId },
    lines: [
      { account: ACCOUNT.leasesAndRentals, amountCents: cents, aircraftId },
      { account: ACCOUNT.cash, amountCents: -cents, aircraftId }
    ]
  }
}

export function depreciation(aircraft: CompanyAircraft, cents: number, at: number): EntryDraft {
  const month = aircraft.ownership.kind === 'owned' ? Math.round(aircraft.ownership.depreciatedCents / Math.max(1, cents)) + 1 : 1
  return {
    postedAt: at,
    idempotencyKey: `depreciation:${aircraft.id}:${at}`,
    memo: `Depreciation on ${aircraft.registration}, month ${month}`,
    source: { kind: 'depreciation', aircraftId: aircraft.id },
    lines: [
      { account: ACCOUNT.depreciation, amountCents: cents, aircraftId: aircraft.id },
      { account: ACCOUNT.accumulatedDepreciation, amountCents: -cents, aircraftId: aircraft.id }
    ]
  }
}

/**
 * What letting an aircraft go means in money, and the entry for it. Selling takes the aircraft and its write-downs
 * off the books and puts the difference from the sale price to gain or loss. Ending a lease inside its term costs a fee.
 */
export function release(aircraft: CompanyAircraft, type: AircraftType, now: number): { label: string; cents: number; note: string; entries: EntryDraft[] } {
  const ownership = aircraft.ownership
  if (ownership.kind === 'rented') return { label: 'Hand it back', cents: 0, note: 'Handing it back costs nothing.', entries: [] }
  if (ownership.kind === 'leased') {
    if (now >= ownership.endsAt) return { label: 'End the lease', cents: 0, note: 'The agreed term is over, so ending the lease costs nothing.', entries: [] }
    const fee = ownership.monthlyCents * F.leaseEarlyEndMonths
    const entry: EntryDraft = {
      postedAt: now,
      idempotencyKey: `lease:${aircraft.id}:end`,
      memo: `Ended the lease on ${aircraft.registration} early`,
      source: { kind: 'lease', aircraftId: aircraft.id },
      lines: [
        { account: ACCOUNT.leasesAndRentals, amountCents: fee, aircraftId: aircraft.id },
        { account: ACCOUNT.cash, amountCents: -fee, aircraftId: aircraft.id }
      ]
    }
    return { label: 'End the lease', cents: -fee, note: 'Ending the lease inside its term costs one more payment.', entries: [entry] }
  }
  const price = resaleCents(aircraft, type)
  const gain = price - bookValueCents(ownership)
  const entry: EntryDraft = {
    postedAt: now,
    idempotencyKey: `sale:${aircraft.id}`,
    memo: `Sold ${aircraft.registration}`,
    source: { kind: 'sale', aircraftId: aircraft.id },
    lines: [
      { account: ACCOUNT.cash, amountCents: price, aircraftId: aircraft.id },
      ...(ownership.depreciatedCents > 0 ? [{ account: ACCOUNT.accumulatedDepreciation, amountCents: ownership.depreciatedCents, aircraftId: aircraft.id }] : []),
      { account: ACCOUNT.aircraft, amountCents: -ownership.priceCents, aircraftId: aircraft.id },
      ...(gain !== 0 ? [{ account: ACCOUNT.aircraftSaleGainOrLoss, amountCents: -gain, aircraftId: aircraft.id }] : [])
    ]
  }
  return { label: 'Sell it', cents: price, note: 'A dealer pays less than list price, and less again for wear and hours.', entries: [entry] }
}
