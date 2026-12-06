import { describe, expect, it } from 'vitest'
import type { Company, CompanyAircraft, Loan } from '../../shared/company'
import type { LogbookFlight } from '../../shared/logbook'
import { ACCOUNT } from './accounts'
import { aircraftType } from './catalog'
import { advance, type CompanyState, shiftSchedules } from './clock'
import { acquire, bookValueCents, leaseMonthlyCents, monthlyDepreciationCents, release, resaleCents } from './fleet'
import { balanceOf, checkEntry, MemoryLedger, post } from './ledger'
import { borrowingRoom, monthlyPayment, nextPayment, payInstalment, payOff, takeLoan, withSchedule } from './loans'
import { TUNING } from './tuning'
import { hoursToInspection, inspectionQuote, isGrounded, repairQuote, shopFactor, wear, whyUnavailable } from './wear'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const MONTH = TUNING.clock.monthMs
const T0 = 1_800_000_000_000
const c172 = aircraftType('c172')!

const plane = (extra: Partial<CompanyAircraft> = {}): CompanyAircraft => ({
  id: 'ac1', typeId: 'c172', airframeKey: 'k', registration: 'Old Blue', ownership: acquire('owned', c172, 'ac1', T0).ownership, location: 'KSAN', hours: 0, hoursSinceInspection: 0,
  condition: 100, status: 'available', assignedTo: null, busyUntil: null, joinedAt: T0, ...extra
})
const company = (extra: Partial<Company> = {}): Company => ({
  id: 'c', name: 'Coastline', callsign: 'COAST', homeBase: 'KSAN', difficulty: 'standard', createdAt: T0, clock: { settledThrough: T0, pausedAt: null }, reputation: 20, seed: 's', ...extra
})
const flight = (extra: Partial<LogbookFlight> = {}): LogbookFlight => ({
  id: 'f', aircraft: null, status: 'complete', startedAt: T0, takeoffAt: T0, landedAt: T0 + HOUR, endedAt: T0 + HOUR, origin: { lat: 0, lon: 0 }, destination: { lat: 0, lon: 0 }, startedAirborne: false,
  distanceNm: 100, maxAltitudeFt: 5000, maxG: 1.2, fuelStartGal: 40, fuelEndGal: 30,
  landings: [{ t: T0 + HOUR, lat: 0, lon: 0, touchdownFpm: -200, maxG: 1.2, iasKts: 60, gsKts: 58, headwindKts: 0, crosswindKts: 0, bounces: 0 }], events: [], ...extra
})

describe('loans', () => {
  it('works out a level payment that clears the loan over its term', () => {
    expect(monthlyPayment(120_000_00, 0, 12)).toBe(10_000_00)
    let loan = takeLoan({ id: 'l', amountCents: 60_000_00, termMonths: 60, difficulty: 'standard', now: T0 }).loan
    expect(loan.monthlyPaymentCents).toBe(1_216_59)
    let paid = 0
    for (let i = 0; i < 60; i++) {
      const step = payInstalment(loan, loan.nextPaymentAt!)
      checkEntry(step.entry)
      paid += -step.entry.lines.at(-1)!.amountCents
      loan = step.loan
    }
    expect(loan.balanceCents).toBe(0)
    expect(loan.paidOffAt).toBe(T0 + 60 * MONTH)
    // Interest over five years at 8% comes to about a fifth of what was borrowed.
    expect(paid).toBeGreaterThan(72_000_00)
    expect(paid).toBeLessThan(74_000_00)
  })

  it('splits each payment into interest on what is owed and the rest off the balance', () => {
    const loan = takeLoan({ id: 'l', amountCents: 60_000_00, termMonths: 60, difficulty: 'standard', now: T0 }).loan
    expect(nextPayment(loan)).toEqual({ interestCents: 400_00, principalCents: 816_59 })
    const { entry, loan: after } = payInstalment(loan, T0 + MONTH)
    expect(entry.idempotencyKey).toBe('loan:l:payment:1')
    expect(entry.lines).toEqual([
      { account: ACCOUNT.loansPayable, amountCents: 816_59 },
      { account: ACCOUNT.interest, amountCents: 400_00 },
      { account: ACCOUNT.cash, amountCents: -1_216_59 }
    ])
    expect(after).toMatchObject({ balanceCents: 60_000_00 - 816_59, paymentsMade: 1, nextPaymentAt: T0 + 2 * MONTH })
  })

  it('puts the money in the bank when taken, at the rate for the difficulty', () => {
    const { loan, entry } = takeLoan({ id: 'l', amountCents: 20_000_00, termMonths: 12, difficulty: 'hard', now: T0 })
    checkEntry(entry)
    expect(loan).toMatchObject({ annualRateBps: 1000, balanceCents: 20_000_00, nextPaymentAt: T0 + MONTH })
    expect(entry.lines).toEqual([{ account: ACCOUNT.cash, amountCents: 20_000_00 }, { account: ACCOUNT.loansPayable, amountCents: -20_000_00 }])
  })

  it('pays a loan off early for what is left', () => {
    const loan = payInstalment(takeLoan({ id: 'l', amountCents: 20_000_00, termMonths: 12, difficulty: 'standard', now: T0 }).loan, T0 + MONTH).loan
    const { entry, loan: after } = payOff(loan, T0 + 40 * DAY)
    checkEntry(entry)
    expect(entry.lines[1]).toEqual({ account: ACCOUNT.cash, amountCents: -loan.balanceCents })
    expect(after).toMatchObject({ balanceCents: 0, paidOffAt: T0 + 40 * DAY })
  })

  it('gives a loan from before repayments existed a payment and a first due date', () => {
    const old: Loan = { id: 'l', principalCents: 60_000_00, annualRateBps: 800, termMonths: 60, takenAt: T0 - 90 * DAY, balanceCents: 60_000_00 }
    expect(withSchedule(old, T0)).toMatchObject({ monthlyPaymentCents: 1_216_59, nextPaymentAt: T0 + MONTH, paymentsMade: 0 })
  })

  it('limits borrowing by difficulty, what is owned and what is owed', () => {
    expect(borrowingRoom('standard', [], 0)).toBe(300_000_00)
    expect(borrowingRoom('standard', [], 100_000_00)).toBe(360_000_00)
    const owed = takeLoan({ id: 'l', amountCents: 250_000_00, termMonths: 12, difficulty: 'standard', now: T0 }).loan
    expect(borrowingRoom('standard', [owed], 0)).toBe(50_000_00)
    expect(borrowingRoom('standard', [{ ...owed, balanceCents: 400_000_00 }], 0)).toBe(0)
    expect(borrowingRoom('standard', [payOff(owed, T0).loan], 0)).toBe(300_000_00)
  })
})

describe('buying, leasing and selling', () => {
  it('buys at list price: cash becomes an aircraft on the books', () => {
    const bought = acquire('owned', c172, 'ac1', T0)
    checkEntry(bought.entries[0])
    expect(bought.costNowCents).toBe(150_000_00)
    expect(bought.entries[0].lines).toEqual([
      { account: ACCOUNT.aircraft, amountCents: 150_000_00, aircraftId: 'ac1' },
      { account: ACCOUNT.cash, amountCents: -150_000_00, aircraftId: 'ac1' }
    ])
    expect(bought.ownership).toEqual({ kind: 'owned', boughtAt: T0, priceCents: 150_000_00, depreciatedCents: 0, nextDepreciationAt: T0 + MONTH })
  })

  it('leases for a share of list price a month, with the first month paid up front', () => {
    expect(leaseMonthlyCents(c172)).toBe(1_800_00)
    const leased = acquire('leased', c172, 'ac1', T0)
    expect(leased.costNowCents).toBe(1_800_00)
    expect(leased.entries[0].idempotencyKey).toBe('lease:ac1:1')
    expect(leased.ownership).toEqual({ kind: 'leased', monthlyCents: 1_800_00, endsAt: T0 + 12 * MONTH, nextPaymentAt: T0 + MONTH, paymentsMade: 1 })
  })

  it('rents with nothing to post', () => {
    expect(acquire('rented', c172, 'ac1', T0)).toEqual({ ownership: { kind: 'rented', hourlyCents: 70_00 }, entries: [], costNowCents: 0 })
  })

  it('writes an owned aircraft down evenly to its residual value, then stops', () => {
    const ownership = plane().ownership as Extract<CompanyAircraft['ownership'], { kind: 'owned' }>
    expect(monthlyDepreciationCents(ownership)).toBe(875_00)
    expect(monthlyDepreciationCents({ ...ownership, depreciatedCents: 105_000_00 - 100_00 })).toBe(100_00)
    expect(monthlyDepreciationCents({ ...ownership, depreciatedCents: 105_000_00 })).toBe(0)
    expect(bookValueCents({ ...ownership, depreciatedCents: 10_000_00 })).toBe(140_000_00)
  })

  it('pays less on resale for wear and for hours', () => {
    expect(resaleCents({ condition: 100, hours: 0 }, c172)).toBe(127_500_00)
    expect(resaleCents({ condition: 50, hours: 0 }, c172)).toBe(89_250_00)
    expect(resaleCents({ condition: 100, hours: 2000 }, c172)).toBe(102_000_00)
    expect(resaleCents({ condition: 100, hours: 90_000 }, c172)).toBe(63_750_00)
  })

  it('takes a sold aircraft off the books and puts the difference to gain or loss', () => {
    const owned = plane({ ownership: { kind: 'owned', boughtAt: T0, priceCents: 150_000_00, depreciatedCents: 8_750_00, nextDepreciationAt: T0 } })
    const sale = release(owned, c172, T0)
    checkEntry(sale.entries[0])
    expect(sale).toMatchObject({ label: 'Sell it', cents: 127_500_00 })
    expect(sale.entries[0].lines).toEqual([
      { account: ACCOUNT.cash, amountCents: 127_500_00, aircraftId: 'ac1' },
      { account: ACCOUNT.accumulatedDepreciation, amountCents: 8_750_00, aircraftId: 'ac1' },
      { account: ACCOUNT.aircraft, amountCents: -150_000_00, aircraftId: 'ac1' },
      { account: ACCOUNT.aircraftSaleGainOrLoss, amountCents: 13_750_00, aircraftId: 'ac1' }
    ])
  })

  it('charges a month to end a lease inside its term, and nothing after it', () => {
    const leased = plane({ ownership: acquire('leased', c172, 'ac1', T0).ownership })
    const early = release(leased, c172, T0 + 3 * MONTH)
    checkEntry(early.entries[0])
    expect(early).toMatchObject({ label: 'End the lease', cents: -1_800_00 })
    expect(release(leased, c172, T0 + 12 * MONTH)).toMatchObject({ cents: 0, entries: [] })
    expect(release(plane({ ownership: { kind: 'rented', hourlyCents: 1 } }), c172, T0)).toMatchObject({ label: 'Hand it back', cents: 0, entries: [] })
  })
})

describe('wear', () => {
  it('takes a little for every hour flown', () => {
    expect(wear(flight(), 'standard', 2)).toEqual({ conditionDelta: -0.1, notes: [] })
  })

  it('takes more for hard landings, bounces, high G, overspeed, stalls and a crash, with a note for each', () => {
    const rough = flight({
      maxG: 2.8,
      landings: [{ ...flight().landings[0], touchdownFpm: -650, bounces: 2 }],
      events: [{ t: 1, type: 'overspeed', value: 1 }, { t: 2, type: 'stall', value: 1 }, { t: 3, type: 'stall', value: 1 }],
      extras: { crashedAt: T0 }
    })
    const result = wear(rough, 'standard', 0)
    expect(result.conditionDelta).toBeCloseTo(-(3 + 1 + 1 + 1 + 0.6 + 40))
    expect(result.notes).toEqual([
      'Hard landing at 650 fpm: condition −3.0%',
      '2 bounces on landing: condition −1.0%',
      'Pulled 2.8 G: condition −1.0%',
      'Flew past the speed limit: condition −1.0%',
      'Stall warnings in flight: condition −0.6%',
      'The sim reported a crash: condition −40.0%'
    ])
  })

  it('uses the sharper G reading when there is one, and scales with difficulty', () => {
    expect(wear(flight({ extras: { peakG: 3.8 } }), 'standard', 0).conditionDelta).toBe(-4)
    expect(wear(flight({ extras: { peakG: 3.8 } }), 'relaxed', 0).conditionDelta).toBeCloseTo(-2.4)
    expect(wear(flight({ extras: { peakG: 3.8 } }), 'hard', 1).conditionDelta).toBeCloseTo(-(6 + 0.075))
  })
})

describe('the shop', () => {
  it('grounds an owned aircraft below the difficulty threshold, and never a rented one', () => {
    expect(isGrounded(plane({ condition: 34 }), 'standard')).toBe(true)
    expect(isGrounded(plane({ condition: 35 }), 'standard')).toBe(false)
    expect(isGrounded(plane({ condition: 34 }), 'relaxed')).toBe(false)
    expect(isGrounded(plane({ condition: 10, ownership: { kind: 'rented', hourlyCents: 1 } }), 'hard')).toBe(false)
  })

  it('is at the home base, or at a large airport for more', () => {
    expect(shopFactor({ ident: 'KSAN', size: 'small' }, 'KSAN')).toBe(1)
    expect(shopFactor({ ident: 'KLAX', size: 'large' }, 'KSAN')).toBe(1.5)
    expect(shopFactor({ ident: 'KSEE', size: 'medium' }, 'KSAN')).toBeNull()
    expect(shopFactor(undefined, 'KSAN')).toBeNull()
  })

  it('quotes an inspection and a repair', () => {
    expect(inspectionQuote(c172, 1)).toEqual({ costCents: 500_00, hours: 24 })
    expect(inspectionQuote(c172, 1.5)).toEqual({ costCents: 750_00, hours: 24 })
    expect(repairQuote(plane({ condition: 60 }), c172, 1)).toEqual({ costCents: 2_400_00, hours: 20 })
    expect(repairQuote(plane({ condition: 97 }), c172, 1)).toEqual({ costCents: 180_00, hours: 4 })
    expect(repairQuote(plane({ condition: 99.5 }), c172, 1)).toBeNull()
  })

  it('says why an aircraft cannot take jobs', () => {
    expect(whyUnavailable(plane(), c172, 'standard', T0)).toEqual([])
    expect(hoursToInspection(plane({ hoursSinceInspection: 97.5 }), c172)).toBe(2.5)
    expect(whyUnavailable(plane({ hoursSinceInspection: 103.2 }), c172, 'standard', T0)).toEqual(["Old Blue is 3.2 h past its inspection, and can't take jobs until it has one."])
    expect(whyUnavailable(plane({ condition: 30.9 }), c172, 'standard', T0)).toEqual(['Old Blue is grounded: its condition is 30%, and it needs 35% to fly jobs. A repair puts that right.'])
    expect(whyUnavailable(plane({ status: 'in-maintenance', busyUntil: T0 + 5 * HOUR, work: 'inspection' }), c172, 'standard', T0)).toEqual(['Old Blue is in the shop for inspection, for about 5 more hours.'])
    expect(whyUnavailable(plane({ condition: 5, hoursSinceInspection: 500, ownership: { kind: 'rented', hourlyCents: 1 } }), c172, 'hard', T0)).toEqual([])
  })
})

describe('the company clock', () => {
  const loan = takeLoan({ id: 'l', amountCents: 60_000_00, termMonths: 60, difficulty: 'standard', now: T0 }).loan
  const leased = plane({ id: 'ac2', registration: 'Leased One', ownership: acquire('leased', c172, 'ac2', T0).ownership })
  const state = (extra: Partial<CompanyState> = {}): CompanyState => ({ company: company(), loans: [loan], aircraft: [plane(), leased], ...extra })

  it('does nothing before anything is due, and moves the settled time on', () => {
    const result = advance(state(), T0 + 5 * DAY)
    expect(result.entries).toEqual([])
    expect(result.state.company.clock.settledThrough).toBe(T0 + 5 * DAY)
  })

  it('posts what fell due, in time order, each balanced', () => {
    // Stay inside the catch-up limit by advancing a few days at a time.
    let current = state()
    const keys: string[] = []
    for (let day = 5; day <= 62; day += 3) {
      const result = advance(current, T0 + day * DAY)
      for (const entry of result.entries) checkEntry(entry)
      keys.push(...result.entries.map((e) => e.idempotencyKey))
      current = result.state
    }
    expect(keys).toEqual([
      'loan:l:payment:1', `depreciation:ac1:${T0 + MONTH}`, 'lease:ac2:2',
      'loan:l:payment:2', `depreciation:ac1:${T0 + 2 * MONTH}`, 'lease:ac2:3'
    ])
    expect(current.loans[0]).toMatchObject({ paymentsMade: 2, nextPaymentAt: T0 + 3 * MONTH })
    expect(current.aircraft[0].ownership).toMatchObject({ depreciatedCents: 1_750_00 })
    expect(current.aircraft[1].ownership).toMatchObject({ paymentsMade: 3 })
  })

  it('gives the same result worked out twice, and nothing new the second time round', () => {
    const once = advance(state(), T0 + 6 * DAY)
    const first = advance(once.state, T0 + 6 * DAY + MONTH - 6 * DAY + HOUR - 0)
    const again = advance(once.state, T0 + MONTH + HOUR)
    expect(again).toEqual(first)
    expect(advance(first.state, T0 + MONTH + HOUR).entries).toEqual([])
  })

  it('keeps the books balanced through payments and write-downs', () => {
    const ledger = new MemoryLedger()
    let id = 0
    const newId = () => `e${++id}`
    post(ledger, { postedAt: T0, idempotencyKey: 'open', memo: 'Opening', source: { kind: 'setup' }, lines: [{ account: ACCOUNT.cash, amountCents: 300_000_00 }, { account: ACCOUNT.ownersCapital, amountCents: -300_000_00 }] }, newId)
    post(ledger, takeLoan({ id: 'l', amountCents: 60_000_00, termMonths: 60, difficulty: 'standard', now: T0 }).entry, newId)
    for (const entry of acquire('owned', c172, 'ac1', T0).entries) post(ledger, entry, newId)
    let current = state()
    for (let day = 5; day <= 95; day += 5) {
      const result = advance(current, T0 + day * DAY)
      for (const entry of result.entries) post(ledger, entry, newId)
      current = result.state
    }
    expect(balanceOf(ledger.entries(), ACCOUNT.loansPayable)).toBe(current.loans[0].balanceCents)
    expect(balanceOf(ledger.entries(), ACCOUNT.accumulatedDepreciation)).toBe(-3 * 875_00)
    expect(balanceOf(ledger.entries(), ACCOUNT.aircraft) + balanceOf(ledger.entries(), ACCOUNT.accumulatedDepreciation)).toBe(bookValueCents(current.aircraft[0].ownership))
  })

  it('skips whatever is past the catch-up limit after a long time away', () => {
    const away = advance(state(), T0 + 100 * DAY)
    expect(away.skippedMs).toBe(93 * DAY)
    expect(away.entries).toEqual([])
    expect(away.state.loans[0].nextPaymentAt).toBe(T0 + MONTH + 93 * DAY)
    expect(away.state.aircraft[1].ownership).toMatchObject({ nextPaymentAt: T0 + MONTH + 93 * DAY, endsAt: T0 + 12 * MONTH + 93 * DAY })
    expect(advance({ ...state(), company: company({ difficulty: 'hard' }) }, T0 + 100 * DAY).skippedMs).toBe(86 * DAY)
  })

  it('does nothing while Company mode is off', () => {
    const paused = state({ company: company({ clock: { settledThrough: T0, pausedAt: T0 + DAY } }) })
    const result = advance(paused, T0 + 300 * DAY)
    expect(result.entries).toEqual([])
    expect(result.state.company.clock).toEqual({ settledThrough: T0, pausedAt: T0 + DAY })
  })

  it('brings an aircraft out of the shop when its work is done', () => {
    const inShop = plane({ status: 'in-maintenance', busyUntil: T0 + 24 * HOUR, work: 'inspection' })
    expect(advance(state({ aircraft: [inShop], loans: [] }), T0 + 23 * HOUR).state.aircraft[0].status).toBe('in-maintenance')
    const done = advance(state({ aircraft: [inShop], loans: [] }), T0 + 25 * HOUR)
    expect(done.state.aircraft[0]).toMatchObject({ status: 'available', busyUntil: null })
    expect(done.state.aircraft[0].work).toBeUndefined()
    expect(done.log).toEqual([{ at: T0 + 24 * HOUR, text: 'Old Blue came out of the shop.' }])
  })

  it('leaves alone loans that are paid off and aircraft that have left', () => {
    const gone = { ...leased, returnedAt: T0 + DAY }
    const result = advance(state({ loans: [payOff(loan, T0).loan], aircraft: [gone] }), T0 + 6 * DAY)
    const later = advance(result.state, T0 + 6 * DAY + 6 * DAY)
    expect([...result.entries, ...later.entries]).toEqual([])
    expect(shiftSchedules(state({ aircraft: [gone], loans: [] }), DAY).aircraft[0]).toEqual(gone)
  })
})
