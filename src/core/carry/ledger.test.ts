import { beforeEach, describe, expect, it } from 'vitest'
import type { EntryLine } from '../../shared/carry'
import { ACCOUNT, ACCOUNTS } from './accounts'
import { balanceOf, balances, balanceSheet, cashCents, checkEntry, type EntryDraft, incomeStatement, LedgerError, MemoryLedger, post, reversalKey, reverse } from './ledger'

const DAY = 86_400_000
const T0 = Date.UTC(2026, 11, 1)

let ledger: MemoryLedger
let nextId = 0
const newId = () => `e${++nextId}`

const draft = (key: string, lines: EntryLine[], postedAt = T0, memo = `Entry ${key}`): EntryDraft => ({
  postedAt,
  idempotencyKey: key,
  memo,
  source: { kind: 'flight', flightId: 'f1' },
  lines
})
const move = (debit: string, credit: string, cents: number, aircraftId?: string): EntryLine[] => [
  { account: debit, amountCents: cents, ...(aircraftId ? { aircraftId } : {}) },
  { account: credit, amountCents: -cents, ...(aircraftId ? { aircraftId } : {}) }
]
const fare = (cents: number, aircraftId?: string, account: string = ACCOUNT.passengerRevenue) => move(ACCOUNT.cash, account, cents, aircraftId)
const spend = (account: string, cents: number, aircraftId?: string) => move(account, ACCOUNT.cash, cents, aircraftId)

beforeEach(() => {
  ledger = new MemoryLedger()
  nextId = 0
})

/** A first week of carrying people about. */
function aWeekOfFlying() {
  post(ledger, draft('fuel1', spend(ACCOUNT.fuel, 310_55, 'ac1')), newId)
  post(ledger, draft('fare1', fare(1_200_00, 'ac1'), T0 + 2 * DAY), newId)
  post(ledger, draft('landing1', spend(ACCOUNT.landingFees, 35_00, 'ac1'), T0 + 2 * DAY), newId)
  post(ledger, draft('fare2', fare(800_00, 'ac2', ACCOUNT.cargoRevenue), T0 + 3 * DAY), newId)
  post(ledger, draft('fuel2', spend(ACCOUNT.fuel, 90_45, 'ac2'), T0 + 6 * DAY), newId)
}

describe('checking an entry', () => {
  it('accepts a balanced entry', () => {
    expect(() => checkEntry(draft('ok', fare(100)))).not.toThrow()
  })

  it('accepts several lines as long as they sum to zero', () => {
    const lines = [
      { account: ACCOUNT.cash, amountCents: -1_000_00 },
      { account: ACCOUNT.fuel, amountCents: 900_00 },
      { account: ACCOUNT.landingFees, amountCents: 100_00 }
    ]
    expect(() => checkEntry(draft('split', lines))).not.toThrow()
  })

  it.each([
    ['debits larger than credits', [{ account: ACCOUNT.cash, amountCents: 100 }, { account: ACCOUNT.passengerRevenue, amountCents: -99 }], "doesn't balance"],
    ['one-sided', [{ account: ACCOUNT.cash, amountCents: 100 }, { account: ACCOUNT.fuel, amountCents: 100 }], "doesn't balance"],
    ['a single line', [{ account: ACCOUNT.cash, amountCents: 100 }], 'at least two lines'],
    ['fractions of a cent', [{ account: ACCOUNT.cash, amountCents: 10.5 }, { account: ACCOUNT.passengerRevenue, amountCents: -10.5 }], 'whole cents'],
    ['not a number', [{ account: ACCOUNT.cash, amountCents: Number.NaN }, { account: ACCOUNT.passengerRevenue, amountCents: -1 }], 'whole cents'],
    ['a zero line', [{ account: ACCOUNT.cash, amountCents: 0 }, { account: ACCOUNT.passengerRevenue, amountCents: 0 }], 'zero line'],
    ['an unknown account', [{ account: '9999', amountCents: 100 }, { account: ACCOUNT.cash, amountCents: -100 }], "isn't in the chart"]
  ])('rejects %s', (_name, lines, message) => {
    expect(() => checkEntry(draft('bad', lines))).toThrow(LedgerError)
    expect(() => checkEntry(draft('bad', lines))).toThrow(message)
  })

  it('rejects an entry with no key, memo or time', () => {
    const lines = fare(100)
    expect(() => checkEntry({ ...draft('', lines) })).toThrow(LedgerError)
    expect(() => checkEntry({ ...draft('k', lines), memo: '  ' })).toThrow(LedgerError)
    expect(() => checkEntry({ ...draft('k', lines), postedAt: Number.NaN })).toThrow(LedgerError)
  })
})

describe('posting', () => {
  it('adds a balanced entry', () => {
    const { entry, posted } = post(ledger, draft('fare', fare(500_00)), newId)
    expect(posted).toBe(true)
    expect(entry.id).toBe('e1')
    expect(ledger.entries()).toHaveLength(1)
    expect(cashCents(ledger.entries())).toBe(500_00)
  })

  it('leaves everything untouched when an entry is rejected', () => {
    post(ledger, draft('fare', fare(100)), newId)
    const unbalanced = [{ account: ACCOUNT.cash, amountCents: 500 }, { account: ACCOUNT.passengerRevenue, amountCents: -400 }]
    expect(() => post(ledger, draft('bad', unbalanced), newId)).toThrow(LedgerError)
    expect(ledger.entries()).toHaveLength(1)
    expect(cashCents(ledger.entries())).toBe(100)
  })

  it('posts the same key only once, keeping the first version', () => {
    const first = post(ledger, draft('party:p1:fare', fare(900_00)), newId)
    const replay = post(ledger, draft('party:p1:fare', fare(1_500_00), T0 + DAY), newId)
    expect(replay.posted).toBe(false)
    expect(replay.entry).toEqual(first.entry)
    expect(ledger.entries()).toHaveLength(1)
    expect(cashCents(ledger.entries())).toBe(900_00)
  })

  it('still rejects a bad entry even when its key was already used', () => {
    post(ledger, draft('k', fare(100)), newId)
    expect(() => post(ledger, draft('k', [{ account: ACCOUNT.cash, amountCents: 5 }]), newId)).toThrow(LedgerError)
  })

  it('is not affected by later changes to the draft or to what it returned', () => {
    const lines = fare(100)
    const { entry } = post(ledger, draft('k', lines), newId)
    lines[0].amountCents = 999
    entry.lines[0].amountCents = 999
    entry.memo = 'changed'
    expect(ledger.entries()[0].lines[0].amountCents).toBe(100)
    expect(ledger.entries()[0].memo).toBe('Entry k')
  })

  it('keeps entries in the order posted', () => {
    aWeekOfFlying()
    expect(ledger.entries().map((entry) => entry.idempotencyKey)).toEqual(['fuel1', 'fare1', 'landing1', 'fare2', 'fuel2'])
  })
})

describe('reversing', () => {
  it('posts the mirror image and links it to the original', () => {
    const { entry } = post(ledger, draft('fuel', spend(ACCOUNT.fuel, 400_00, 'ac1')), newId)
    const { entry: undo, posted } = reverse(ledger, entry.id, { postedAt: T0 + DAY }, newId)
    expect(posted).toBe(true)
    expect(undo.reverses).toBe(entry.id)
    expect(undo.idempotencyKey).toBe(reversalKey(entry.id))
    expect(undo.memo).toBe('Reversal: Entry fuel')
    expect(undo.lines).toEqual([
      { account: ACCOUNT.fuel, amountCents: -400_00, aircraftId: 'ac1' },
      { account: ACCOUNT.cash, amountCents: 400_00, aircraftId: 'ac1' }
    ])
  })

  it('brings every balance back to where it was, without touching the original', () => {
    aWeekOfFlying()
    const before = balances(ledger.entries())
    const { entry } = post(ledger, draft('wrong', spend(ACCOUNT.fuel, 77_00), T0 + 7 * DAY), newId)
    const snapshot = JSON.stringify(entry)
    reverse(ledger, entry.id, { postedAt: T0 + 7 * DAY }, newId)
    expect(balances(ledger.entries())).toEqual(before)
    expect(JSON.stringify(ledger.byId(entry.id))).toBe(snapshot)
    expect(ledger.entries()).toHaveLength(7)
  })

  it('reverses an entry only once', () => {
    const { entry } = post(ledger, draft('fuel', spend(ACCOUNT.fuel, 100)), newId)
    const first = reverse(ledger, entry.id, { postedAt: T0 }, newId)
    const again = reverse(ledger, entry.id, { postedAt: T0 + DAY }, newId)
    expect(again.posted).toBe(false)
    expect(again.entry).toEqual(first.entry)
    expect(cashCents(ledger.entries())).toBe(0)
  })

  it('uses the memo it is given', () => {
    const { entry } = post(ledger, draft('fuel', spend(ACCOUNT.fuel, 100)), newId)
    expect(reverse(ledger, entry.id, { postedAt: T0, memo: 'Flight deleted' }, newId).entry.memo).toBe('Flight deleted')
  })

  it('will not reverse a reversal, or an entry that does not exist', () => {
    const { entry } = post(ledger, draft('fuel', spend(ACCOUNT.fuel, 100)), newId)
    const undo = reverse(ledger, entry.id, { postedAt: T0 }, newId).entry
    expect(() => reverse(ledger, undo.id, { postedAt: T0 }, newId)).toThrow('itself a reversal')
    expect(() => reverse(ledger, 'nope', { postedAt: T0 }, newId)).toThrow(LedgerError)
  })
})

describe('balances', () => {
  beforeEach(aWeekOfFlying)

  it('always sum to zero across all accounts', () => {
    expect([...balances(ledger.entries()).values()].reduce((a, b) => a + b, 0)).toBe(0)
  })

  it('give cash as the balance of the cash account', () => {
    expect(cashCents(ledger.entries())).toBe(-310_55 + 1_200_00 - 35_00 + 800_00 - 90_45)
  })

  it('let cash go below zero: money never stops a flight', () => {
    expect(cashCents(ledger.entries(), T0 + DAY)).toBe(-310_55)
  })

  it('read each kind of account the natural way round', () => {
    const entries = ledger.entries()
    expect(balanceOf(entries, ACCOUNT.passengerRevenue)).toBe(1_200_00)
    expect(balanceOf(entries, ACCOUNT.fuel)).toBe(401_00)
  })

  it('can be read as of an earlier time, and narrowed to one aircraft', () => {
    const entries = ledger.entries()
    expect(balanceOf(entries, ACCOUNT.fuel, { through: T0 + 3 * DAY })).toBe(310_55)
    expect(balanceOf(entries, ACCOUNT.cash, { aircraftId: 'ac2' })).toBe(800_00 - 90_45)
    expect(balanceOf(entries, ACCOUNT.cargoRevenue, { aircraftId: 'ac1' })).toBe(0)
  })

  it('refuse an account that is not in the chart', () => {
    expect(() => balanceOf(ledger.entries(), '9999')).toThrow(LedgerError)
  })

  it('stay exact over many small postings', () => {
    for (let i = 0; i < 1000; i++) post(ledger, draft(`drip${i}`, fare(1)), newId)
    expect(balanceOf(ledger.entries(), ACCOUNT.passengerRevenue)).toBe(1_200_00 + 1000)
  })
})

describe('the income statement', () => {
  beforeEach(aWeekOfFlying)

  it('totals what was earned and spent', () => {
    const statement = incomeStatement(ledger.entries(), { to: T0 + 30 * DAY })
    expect(statement.revenue.map((line) => [line.name, line.amountCents])).toEqual([
      ['Passenger fares', 1_200_00],
      ['Cargo fares', 800_00]
    ])
    expect(statement.totalExpensesCents).toBe(310_55 + 35_00 + 90_45)
    expect(statement.netIncomeCents).toBe(2_000_00 - 436_00)
  })

  it('covers only the period asked for', () => {
    const statement = incomeStatement(ledger.entries(), { from: T0 + 3 * DAY, to: T0 + 5 * DAY })
    expect(statement.totalRevenueCents).toBe(800_00)
    expect(statement.totalExpensesCents).toBe(0)
  })

  it('shows a loss as a negative net income', () => {
    expect(incomeStatement(ledger.entries(), { to: T0 + DAY }).netIncomeCents).toBe(-310_55)
  })
})

describe('the balance sheet', () => {
  const balanced = (at: number) => {
    const sheet = balanceSheet(ledger.entries(), at)
    return sheet.totalAssetsCents === sheet.totalLiabilitiesCents + sheet.totalEquityCents
  }

  it('is all zeros before anything happened', () => {
    expect(balanceSheet(ledger.entries(), T0)).toMatchObject({ totalAssetsCents: 0, totalLiabilitiesCents: 0, totalEquityCents: 0 })
  })

  it('balances at every moment, including while cash is below zero and after a reversal', () => {
    aWeekOfFlying()
    for (let day = 0; day <= 8; day++) expect(balanced(T0 + day * DAY)).toBe(true)
    reverse(ledger, ledger.byKey('fuel2')!.id, { postedAt: T0 + 9 * DAY }, newId)
    expect(balanced(T0 + 10 * DAY)).toBe(true)
    expect(balanceSheet(ledger.entries(), T0 + 10 * DAY).totalAssetsCents).toBe(2_000_00 - 345_55)
  })
})

describe('the chart of accounts', () => {
  it('has no duplicate codes or names', () => {
    expect(new Set(ACCOUNTS.map((account) => account.code)).size).toBe(ACCOUNTS.length)
    expect(new Set(ACCOUNTS.map((account) => account.name)).size).toBe(ACCOUNTS.length)
  })

  it('numbers each kind of account in its own range', () => {
    const first = { asset: '1', liability: '2', equity: '3', revenue: '4', expense: '5' } as const
    for (const account of ACCOUNTS) expect(account.code[0]).toBe(first[account.kind])
  })
})
