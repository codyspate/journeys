import { beforeEach, describe, expect, it } from 'vitest'
import type { EntryLine, JournalEntry } from '../../shared/company'
import { ACCOUNT, ACCOUNTS } from './accounts'
import {
  balanceOf,
  balances,
  balanceSheet,
  cashCents,
  checkEntry,
  type EntryDraft,
  incomeStatement,
  LedgerError,
  MemoryLedger,
  post,
  reversalKey,
  reverse
} from './ledger'

const DAY = 86_400_000
const T0 = Date.UTC(2026, 11, 1)

let ledger: MemoryLedger
let nextId = 0
const newId = () => `e${++nextId}`

const draft = (key: string, lines: EntryLine[], postedAt = T0, memo = `Entry ${key}`): EntryDraft => ({
  postedAt,
  idempotencyKey: key,
  memo,
  source: { kind: 'setup' },
  lines
})
const move = (debit: string, credit: string, cents: number, aircraftId?: string): EntryLine[] => [
  { account: debit, amountCents: cents, ...(aircraftId ? { aircraftId } : {}) },
  { account: credit, amountCents: -cents, ...(aircraftId ? { aircraftId } : {}) }
]

beforeEach(() => {
  ledger = new MemoryLedger()
  nextId = 0
})

/** A small company's first week. */
function aWeekOfBusiness() {
  post(ledger, draft('capital', move(ACCOUNT.cash, ACCOUNT.ownersCapital, 50_000_00)), newId)
  post(ledger, draft('loan', move(ACCOUNT.cash, ACCOUNT.loansPayable, 20_000_00)), newId)
  post(ledger, draft('buy', move(ACCOUNT.aircraft, ACCOUNT.cash, 45_000_00, 'ac1'), T0 + DAY), newId)
  post(ledger, draft('job1', move(ACCOUNT.cash, ACCOUNT.passengerRevenue, 1_200_00, 'ac1'), T0 + 2 * DAY), newId)
  post(ledger, draft('fuel1', move(ACCOUNT.fuel, ACCOUNT.cash, 310_55, 'ac1'), T0 + 2 * DAY), newId)
  post(ledger, draft('job2', move(ACCOUNT.cash, ACCOUNT.cargoRevenue, 800_00, 'ac2'), T0 + 3 * DAY), newId)
  post(ledger, draft('dep', move(ACCOUNT.depreciation, ACCOUNT.accumulatedDepreciation, 150_00, 'ac1'), T0 + 6 * DAY), newId)
}

describe('checking an entry', () => {
  it('accepts a balanced entry', () => {
    expect(() => checkEntry(draft('ok', move(ACCOUNT.cash, ACCOUNT.ownersCapital, 100))) ).not.toThrow()
  })

  it('accepts several lines as long as they sum to zero', () => {
    const lines = [
      { account: ACCOUNT.cash, amountCents: -1_000_00 },
      { account: ACCOUNT.loansPayable, amountCents: 900_00 },
      { account: ACCOUNT.interest, amountCents: 100_00 }
    ]
    expect(() => checkEntry(draft('payment', lines))).not.toThrow()
  })

  it.each([
    ['debits larger than credits', [{ account: ACCOUNT.cash, amountCents: 100 }, { account: ACCOUNT.ownersCapital, amountCents: -99 }], "doesn't balance"],
    ['credits larger than debits', [{ account: ACCOUNT.cash, amountCents: 100 }, { account: ACCOUNT.ownersCapital, amountCents: -101 }], "doesn't balance"],
    ['one-sided', [{ account: ACCOUNT.cash, amountCents: 100 }, { account: ACCOUNT.fuel, amountCents: 100 }], "doesn't balance"],
    ['a single line', [{ account: ACCOUNT.cash, amountCents: 100 }], 'at least two lines'],
    ['no lines', [], 'at least two lines'],
    ['fractions of a cent', [{ account: ACCOUNT.cash, amountCents: 10.5 }, { account: ACCOUNT.ownersCapital, amountCents: -10.5 }], 'whole cents'],
    ['not a number', [{ account: ACCOUNT.cash, amountCents: Number.NaN }, { account: ACCOUNT.ownersCapital, amountCents: -1 }], 'whole cents'],
    ['infinity', [{ account: ACCOUNT.cash, amountCents: Infinity }, { account: ACCOUNT.ownersCapital, amountCents: -Infinity }], 'whole cents'],
    ['a zero line', [{ account: ACCOUNT.cash, amountCents: 0 }, { account: ACCOUNT.ownersCapital, amountCents: 0 }], 'zero line'],
    ['an unknown account', [{ account: '9999', amountCents: 100 }, { account: ACCOUNT.cash, amountCents: -100 }], "isn't in the chart"]
  ])('rejects %s', (_name, lines, message) => {
    expect(() => checkEntry(draft('bad', lines))).toThrow(LedgerError)
    expect(() => checkEntry(draft('bad', lines))).toThrow(message)
  })

  it('rejects an entry with no key, memo or time', () => {
    const lines = move(ACCOUNT.cash, ACCOUNT.ownersCapital, 100)
    expect(() => checkEntry(draft(' ', lines))).toThrow('idempotency key')
    expect(() => checkEntry(draft('k', lines, T0, '  '))).toThrow('memo')
    expect(() => checkEntry(draft('k', lines, Number.NaN))).toThrow('posting time')
  })
})

describe('posting', () => {
  it('adds a balanced entry to the books', () => {
    const { entry, posted } = post(ledger, draft('capital', move(ACCOUNT.cash, ACCOUNT.ownersCapital, 50_000_00)), newId)
    expect(posted).toBe(true)
    expect(entry).toMatchObject({ id: 'e1', idempotencyKey: 'capital', postedAt: T0 })
    expect(entry.reverses).toBeUndefined()
    expect(ledger.entries()).toEqual([entry])
    expect(cashCents(ledger.entries())).toBe(50_000_00)
  })

  it('leaves the books untouched when an entry is rejected', () => {
    post(ledger, draft('capital', move(ACCOUNT.cash, ACCOUNT.ownersCapital, 100)), newId)
    const unbalanced = [{ account: ACCOUNT.cash, amountCents: 500 }, { account: ACCOUNT.passengerRevenue, amountCents: -400 }]
    expect(() => post(ledger, draft('bad', unbalanced), newId)).toThrow(LedgerError)
    expect(ledger.entries()).toHaveLength(1)
    expect(cashCents(ledger.entries())).toBe(100)
  })

  it('posts the same key only once', () => {
    const first = post(ledger, draft('job:j1:payout', move(ACCOUNT.cash, ACCOUNT.passengerRevenue, 900_00)), newId)
    const again = post(ledger, draft('job:j1:payout', move(ACCOUNT.cash, ACCOUNT.passengerRevenue, 900_00)), newId)
    expect(again.posted).toBe(false)
    expect(again.entry).toEqual(first.entry)
    expect(ledger.entries()).toHaveLength(1)
    expect(cashCents(ledger.entries())).toBe(900_00)
  })

  it('keeps the first version when a key is replayed with different amounts', () => {
    post(ledger, draft('job:j1:payout', move(ACCOUNT.cash, ACCOUNT.passengerRevenue, 900_00)), newId)
    const replay = post(ledger, draft('job:j1:payout', move(ACCOUNT.cash, ACCOUNT.passengerRevenue, 1_500_00), T0 + DAY), newId)
    expect(replay.posted).toBe(false)
    expect(replay.entry.lines[0].amountCents).toBe(900_00)
    expect(cashCents(ledger.entries())).toBe(900_00)
  })

  it('still rejects a bad entry even when its key was already used', () => {
    post(ledger, draft('k', move(ACCOUNT.cash, ACCOUNT.ownersCapital, 100)), newId)
    expect(() => post(ledger, draft('k', [{ account: ACCOUNT.cash, amountCents: 1 }, { account: ACCOUNT.fuel, amountCents: 1 }]), newId)).toThrow(LedgerError)
  })

  it('is not affected by later changes to the draft or to what it returned', () => {
    const lines = move(ACCOUNT.cash, ACCOUNT.ownersCapital, 100)
    const { entry } = post(ledger, draft('k', lines), newId)
    lines[0].amountCents = 999
    entry.lines[1].amountCents = 999
    entry.memo = 'tampered'
    expect(ledger.entries()[0].lines.map((line) => line.amountCents)).toEqual([100, -100])
    expect(ledger.entries()[0].memo).toBe('Entry k')
  })

  it('keeps entries in the order posted', () => {
    aWeekOfBusiness()
    expect(ledger.entries().map((entry) => entry.idempotencyKey)).toEqual(['capital', 'loan', 'buy', 'job1', 'fuel1', 'job2', 'dep'])
  })
})

describe('reversing', () => {
  it('posts the mirror image and links it to the original', () => {
    const { entry: original } = post(ledger, draft('fuel', move(ACCOUNT.fuel, ACCOUNT.cash, 310_55, 'ac1'), T0, 'Fuel at KSAN'), newId)
    const { entry: reversal, posted } = reverse(ledger, original.id, { postedAt: T0 + DAY }, newId)
    expect(posted).toBe(true)
    expect(reversal).toMatchObject({ reverses: original.id, idempotencyKey: reversalKey(original.id), postedAt: T0 + DAY, memo: 'Reversal: Fuel at KSAN' })
    expect(reversal.lines).toEqual([
      { account: ACCOUNT.fuel, amountCents: -310_55, aircraftId: 'ac1' },
      { account: ACCOUNT.cash, amountCents: 310_55, aircraftId: 'ac1' }
    ])
    expect(reversal.source).toEqual(original.source)
  })

  it('brings every balance back to where it was', () => {
    aWeekOfBusiness()
    const before = balances(ledger.entries())
    const { entry } = post(ledger, draft('mistake', move(ACCOUNT.maintenance, ACCOUNT.cash, 4_000_00, 'ac1'), T0 + 6 * DAY), newId)
    expect(balances(ledger.entries())).not.toEqual(before)
    reverse(ledger, entry.id, { postedAt: T0 + 7 * DAY }, newId)
    const after = balances(ledger.entries())
    // Maintenance now has lines that cancel out, so it appears with a zero balance.
    expect(after.get(ACCOUNT.maintenance)).toBe(0)
    after.delete(ACCOUNT.maintenance)
    expect(after).toEqual(before)
  })

  it('never changes or removes the original', () => {
    const { entry: original } = post(ledger, draft('fuel', move(ACCOUNT.fuel, ACCOUNT.cash, 100)), newId)
    const snapshot = structuredClone(ledger.entries()[0])
    reverse(ledger, original.id, { postedAt: T0 + DAY }, newId)
    expect(ledger.entries()).toHaveLength(2)
    expect(ledger.entries()[0]).toEqual(snapshot)
  })

  it('reverses an entry only once', () => {
    const { entry: original } = post(ledger, draft('fuel', move(ACCOUNT.fuel, ACCOUNT.cash, 100)), newId)
    const first = reverse(ledger, original.id, { postedAt: T0 + DAY }, newId)
    const again = reverse(ledger, original.id, { postedAt: T0 + 2 * DAY, memo: 'Again' }, newId)
    expect(again.posted).toBe(false)
    expect(again.entry).toEqual(first.entry)
    expect(ledger.entries()).toHaveLength(2)
    expect(balanceOf(ledger.entries(), ACCOUNT.fuel)).toBe(0)
  })

  it('uses the memo it is given', () => {
    const { entry } = post(ledger, draft('fuel', move(ACCOUNT.fuel, ACCOUNT.cash, 100)), newId)
    expect(reverse(ledger, entry.id, { postedAt: T0, memo: 'Charged twice for one fill-up' }, newId).entry.memo).toBe('Charged twice for one fill-up')
  })

  it('will not reverse a reversal', () => {
    const { entry } = post(ledger, draft('fuel', move(ACCOUNT.fuel, ACCOUNT.cash, 100)), newId)
    const { entry: reversal } = reverse(ledger, entry.id, { postedAt: T0 }, newId)
    expect(() => reverse(ledger, reversal.id, { postedAt: T0 }, newId)).toThrow('itself a reversal')
    expect(ledger.entries()).toHaveLength(2)
  })

  it('will not reverse an entry that does not exist', () => {
    expect(() => reverse(ledger, 'nope', { postedAt: T0 }, newId)).toThrow(LedgerError)
  })

  it('lets the same event be posted correctly afterwards under a new key', () => {
    const { entry } = post(ledger, draft('flight:f1:fuel', move(ACCOUNT.fuel, ACCOUNT.cash, 999_00)), newId)
    reverse(ledger, entry.id, { postedAt: T0 }, newId)
    post(ledger, draft('flight:f1:fuel:corrected', move(ACCOUNT.fuel, ACCOUNT.cash, 99_00)), newId)
    expect(balanceOf(ledger.entries(), ACCOUNT.fuel)).toBe(99_00)
    expect(cashCents(ledger.entries())).toBe(-99_00)
  })
})

describe('balances', () => {
  beforeEach(aWeekOfBusiness)

  it('always sum to zero across all accounts', () => {
    const total = [...balances(ledger.entries()).values()].reduce((a, b) => a + b, 0)
    expect(total).toBe(0)
  })

  it('give cash as the balance of the cash account', () => {
    // 50,000 + 20,000 - 45,000 + 1,200 - 310.55 + 800
    expect(cashCents(ledger.entries())).toBe(26_689_45)
    expect(balanceOf(ledger.entries(), ACCOUNT.cash)).toBe(26_689_45)
  })

  it('read each kind of account the natural way round', () => {
    const entries = ledger.entries()
    expect(balanceOf(entries, ACCOUNT.loansPayable)).toBe(20_000_00)
    expect(balanceOf(entries, ACCOUNT.ownersCapital)).toBe(50_000_00)
    expect(balanceOf(entries, ACCOUNT.passengerRevenue)).toBe(1_200_00)
    expect(balanceOf(entries, ACCOUNT.fuel)).toBe(310_55)
    expect(balanceOf(entries, ACCOUNT.aircraft)).toBe(45_000_00)
    expect(balanceOf(entries, ACCOUNT.accumulatedDepreciation)).toBe(-150_00)
    expect(balanceOf(entries, ACCOUNT.salaries)).toBe(0)
  })

  it('can be read as of an earlier time', () => {
    expect(cashCents(ledger.entries(), T0)).toBe(70_000_00)
    expect(cashCents(ledger.entries(), T0 + DAY)).toBe(25_000_00)
    expect(cashCents(ledger.entries(), T0 - 1)).toBe(0)
  })

  it('can be narrowed to one aircraft', () => {
    const entries = ledger.entries()
    expect(balanceOf(entries, ACCOUNT.passengerRevenue, { aircraftId: 'ac1' })).toBe(1_200_00)
    expect(balanceOf(entries, ACCOUNT.cargoRevenue, { aircraftId: 'ac1' })).toBe(0)
    expect(balanceOf(entries, ACCOUNT.cargoRevenue, { aircraftId: 'ac2' })).toBe(800_00)
    expect(balanceOf(entries, ACCOUNT.fuel, { aircraftId: 'ac1' })).toBe(310_55)
  })

  it('refuse an account that is not in the chart', () => {
    expect(() => balanceOf(ledger.entries(), '1234')).toThrow(LedgerError)
  })

  it('stay exact over many small postings', () => {
    const many = new MemoryLedger()
    for (let i = 0; i < 1000; i++) post(many, draft(`fee:${i}`, move(ACCOUNT.landingAndParkingFees, ACCOUNT.cash, 10)), newId)
    // 1,000 payments of ten cents is exactly one hundred dollars, with no rounding drift.
    expect(balanceOf(many.entries(), ACCOUNT.landingAndParkingFees)).toBe(100_00)
    expect(cashCents(many.entries())).toBe(-100_00)
  })
})

describe('the income statement', () => {
  beforeEach(aWeekOfBusiness)

  it('totals revenue and expenses and leaves out everything else', () => {
    const statement = incomeStatement(ledger.entries(), { to: T0 + 7 * DAY })
    expect(statement.revenue).toEqual([
      { code: ACCOUNT.passengerRevenue, name: 'Passenger revenue', amountCents: 1_200_00 },
      { code: ACCOUNT.cargoRevenue, name: 'Cargo revenue', amountCents: 800_00 }
    ])
    expect(statement.expenses).toEqual([
      { code: ACCOUNT.fuel, name: 'Fuel', amountCents: 310_55 },
      { code: ACCOUNT.depreciation, name: 'Depreciation', amountCents: 150_00 }
    ])
    expect(statement).toMatchObject({ from: null, totalRevenueCents: 2_000_00, totalExpensesCents: 460_55, netIncomeCents: 1_539_45 })
  })

  it('covers only the period asked for', () => {
    const statement = incomeStatement(ledger.entries(), { from: T0 + 3 * DAY, to: T0 + 5 * DAY })
    expect(statement.revenue.map((line) => line.code)).toEqual([ACCOUNT.cargoRevenue])
    expect(statement.expenses).toEqual([])
    expect(statement.netIncomeCents).toBe(800_00)
  })

  it('is empty before anything was earned or spent', () => {
    expect(incomeStatement(ledger.entries(), { to: T0 + DAY })).toMatchObject({ revenue: [], expenses: [], netIncomeCents: 0 })
  })

  it('shows a loss as a negative net income', () => {
    post(ledger, draft('repair', move(ACCOUNT.maintenance, ACCOUNT.cash, 9_000_00), T0 + 6 * DAY), newId)
    expect(incomeStatement(ledger.entries(), { to: T0 + 7 * DAY }).netIncomeCents).toBe(-7_460_55)
  })
})

describe('the balance sheet', () => {
  const balancedAt = (entries: JournalEntry[], asOf: number) => {
    const sheet = balanceSheet(entries, asOf)
    expect(sheet.totalAssetsCents).toBe(sheet.totalLiabilitiesCents + sheet.totalEquityCents)
    return sheet
  }

  it('is all zeros for empty books', () => {
    expect(balanceSheet([], T0)).toMatchObject({ assets: [], liabilities: [], equity: [], totalAssetsCents: 0, totalLiabilitiesCents: 0, totalEquityCents: 0 })
  })

  it('lists what the company has, owes and is worth', () => {
    aWeekOfBusiness()
    const sheet = balancedAt(ledger.entries(), T0 + 7 * DAY)
    expect(sheet.assets).toEqual([
      { code: ACCOUNT.cash, name: 'Cash', amountCents: 26_689_45 },
      { code: ACCOUNT.aircraft, name: 'Aircraft at cost', amountCents: 45_000_00 },
      { code: ACCOUNT.accumulatedDepreciation, name: 'Accumulated depreciation', amountCents: -150_00 }
    ])
    expect(sheet.liabilities).toEqual([{ code: ACCOUNT.loansPayable, name: 'Loans payable', amountCents: 20_000_00 }])
    expect(sheet.equity).toEqual([
      { code: ACCOUNT.ownersCapital, name: "Owner's capital", amountCents: 50_000_00 },
      { code: ACCOUNT.retainedEarnings, name: 'Retained earnings', amountCents: 1_539_45 }
    ])
    expect(sheet.totalAssetsCents).toBe(71_539_45)
  })

  it('balances at every moment in the company’s history', () => {
    aWeekOfBusiness()
    for (let day = -1; day <= 8; day++) balancedAt(ledger.entries(), T0 + day * DAY)
  })

  it('still balances after a loss and a reversal', () => {
    aWeekOfBusiness()
    const { entry } = post(ledger, draft('repair', move(ACCOUNT.maintenance, ACCOUNT.cash, 30_000_00), T0 + 6 * DAY), newId)
    expect(balancedAt(ledger.entries(), T0 + 7 * DAY).equity.at(-1)).toMatchObject({ code: ACCOUNT.retainedEarnings, amountCents: -28_460_55 })
    reverse(ledger, entry.id, { postedAt: T0 + 7 * DAY }, newId)
    expect(balancedAt(ledger.entries(), T0 + 7 * DAY).equity.at(-1)).toMatchObject({ amountCents: 1_539_45 })
  })

  it('adds any balance posted straight to retained earnings to what was earned', () => {
    post(ledger, draft('capital', move(ACCOUNT.cash, ACCOUNT.ownersCapital, 1_000_00)), newId)
    post(ledger, draft('job', move(ACCOUNT.cash, ACCOUNT.charterRevenue, 300_00)), newId)
    post(ledger, draft('adjust', move(ACCOUNT.cash, ACCOUNT.retainedEarnings, 50_00)), newId)
    expect(balancedAt(ledger.entries(), T0).equity.at(-1)).toMatchObject({ code: ACCOUNT.retainedEarnings, amountCents: 350_00 })
  })
})

describe('the chart of accounts', () => {
  it('has no duplicate codes or names', () => {
    expect(new Set(ACCOUNTS.map((account) => account.code)).size).toBe(ACCOUNTS.length)
    expect(new Set(ACCOUNTS.map((account) => account.name)).size).toBe(ACCOUNTS.length)
  })

  it('numbers each kind of account in its own range', () => {
    const range = { asset: '1', liability: '2', equity: '3', revenue: '4', expense: '5' }
    for (const account of ACCOUNTS) expect(account.code.startsWith(range[account.kind])).toBe(true)
  })
})
