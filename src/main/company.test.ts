import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ACCOUNT } from '../core/company/accounts'
import type { EntryDraft } from '../core/company/ledger'
import { TUNING } from '../core/company/tuning'
import type { CompanySetupInput } from '../shared/company'
import { CompanyService } from './company'

const airports = { get: (ident: string) => (ident === 'KSAN' ? { ident: 'KSAN', name: 'San Diego International' } : undefined) }
const SETUP: CompanySetupInput = { name: 'Coastline Air', callsign: 'Coastline', homeBase: 'KSAN', difficulty: 'standard' }
const START = Date.UTC(2026, 11, 6, 18)
const HOUR = 3_600_000

let path: string
let now: number
let ids: number
let service: CompanyService
const open = () => new CompanyService(path, airports, () => now, () => `id${++ids}`)
const fuel = (key: string, cents: number): EntryDraft => ({
  postedAt: now,
  idempotencyKey: key,
  memo: 'Fuel at KSAN',
  source: { kind: 'flight', flightId: 'f1' },
  lines: [
    { account: ACCOUNT.fuel, amountCents: cents, aircraftId: 'ac1' },
    { account: ACCOUNT.cash, amountCents: -cents }
  ]
})
/** Reads the file directly, as a check on what is really stored. */
function raw<T>(work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path)
  try {
    return work(db)
  } finally {
    db.close()
  }
}
const count = (table: string) => raw((db) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n))

beforeEach(() => {
  path = join(mkdtempSync(join(tmpdir(), 'journeys-company-')), 'company.db')
  now = START
  ids = 0
  service = open()
})
afterEach(() => service.close())

describe('setting up a company', () => {
  it('has no company to begin with', () => {
    expect(service.company()).toBeNull()
    expect(service.overview()).toBeNull()
    expect(() => service.books()).toThrow('Set up your company first')
  })

  it('creates the company and opens its books', () => {
    const overview = service.setup(SETUP)
    expect(overview.company).toMatchObject({ name: 'Coastline Air', callsign: 'COASTLINE', homeBase: 'KSAN', difficulty: 'standard', createdAt: START })
    expect(overview.homeBaseName).toBe('San Diego International')
    expect(overview.cashCents).toBe(TUNING.setup.starting.standard.capitalCents)
    expect(overview.loans).toEqual([])
  })

  it('records the starting loan on hard, with the cash it brings', () => {
    const { capitalCents, loan } = TUNING.setup.starting.hard
    const overview = service.setup({ ...SETUP, difficulty: 'hard' })
    expect(overview.cashCents).toBe(capitalCents + loan.principalCents)
    expect(overview.loans).toHaveLength(1)
    expect(overview.loans[0]).toMatchObject({ ...loan, balanceCents: loan.principalCents, takenAt: START })
    const sheet = service.books().balanceSheet
    expect(sheet.liabilities).toEqual([{ code: ACCOUNT.loansPayable, name: 'Loans payable', amountCents: loan.principalCents }])
    expect(sheet.totalAssetsCents).toBe(sheet.totalLiabilitiesCents + sheet.totalEquityCents)
  })

  it('refuses a second company', () => {
    service.setup(SETUP)
    expect(() => service.setup({ ...SETUP, name: 'Another' })).toThrow('already have a company')
    expect(count('companies')).toBe(1)
  })

  it('stores nothing when setup is refused', () => {
    expect(() => service.setup({ ...SETUP, homeBase: 'ZZZZ' })).toThrow("doesn't know an airport")
    expect(count('companies')).toBe(0)
    expect(count('ledger_entries')).toBe(0)
  })

  it('creates the company, its loan and its opening entries together or not at all', () => {
    // The second opening entry gets an id that is already taken, so it fails after the first has been written.
    service.close()
    let n = 0
    service = new CompanyService(path, airports, () => now, () => (++n >= 4 ? 'same-id' : `id${n}`))
    expect(() => service.setup({ ...SETUP, difficulty: 'hard' })).toThrow()
    expect(count('companies')).toBe(0)
    expect(count('loans')).toBe(0)
    expect(count('ledger_entries')).toBe(0)
    expect(count('ledger_lines')).toBe(0)
    expect(service.company()).toBeNull()
  })

  it('is still there after closing and opening again', () => {
    service.setup({ ...SETUP, difficulty: 'hard' })
    const before = { overview: service.overview(), books: service.books() }
    service.close()
    service = open()
    expect({ overview: service.overview(), books: service.books() }).toEqual(before)
  })
})

describe('the stored ledger', () => {
  beforeEach(() => service.setup(SETUP))
  const cash = () => service.overview()!.cashCents
  const capital = TUNING.setup.starting.standard.capitalCents

  it('posts an entry and shows it in the books, newest first', () => {
    now += HOUR
    const { entry, posted } = service.post(fuel('flight:f1:fuel', 310_55))
    expect(posted).toBe(true)
    expect(cash()).toBe(capital - 310_55)
    const books = service.books()
    expect(books.entries[0]).toEqual(entry)
    expect(books.entries[0].lines[0]).toEqual({ account: ACCOUNT.fuel, amountCents: 310_55, aircraftId: 'ac1' })
    expect(books.entries[0].lines[1]).toEqual({ account: ACCOUNT.cash, amountCents: -310_55 })
    expect(books.entries.at(-1)?.source).toEqual({ kind: 'setup' })
    expect(books.sinceStart).toMatchObject({ totalExpensesCents: 310_55, netIncomeCents: -310_55 })
    expect(books.cashCents).toBe(cash())
  })

  it('posts the same key only once, even after a restart', () => {
    service.post(fuel('flight:f1:fuel', 310_55))
    expect(service.post(fuel('flight:f1:fuel', 310_55)).posted).toBe(false)
    service.close()
    service = open()
    expect(service.post(fuel('flight:f1:fuel', 999_99)).posted).toBe(false)
    expect(cash()).toBe(capital - 310_55)
    expect(count('ledger_entries')).toBe(2)
  })

  it('rejects an unbalanced entry and stores none of it', () => {
    const bad = fuel('bad', 100)
    bad.lines[1].amountCents = -99
    expect(() => service.post(bad)).toThrow("doesn't balance")
    expect(count('ledger_entries')).toBe(1)
    expect(count('ledger_lines')).toBe(2)
    expect(cash()).toBe(capital)
  })

  it('undoes the posting when the change to the related record fails', () => {
    expect(() => service.post(fuel('flight:f1:fuel', 100), () => { throw new Error('record change failed') })).toThrow('record change failed')
    expect(count('ledger_entries')).toBe(1)
    expect(cash()).toBe(capital)
    // Nothing was kept, so the same event can be posted properly afterwards.
    expect(service.post(fuel('flight:f1:fuel', 100)).posted).toBe(true)
  })

  it('runs the record change once, not again on a replay', () => {
    let changes = 0
    service.post(fuel('flight:f1:fuel', 100), () => changes++)
    service.post(fuel('flight:f1:fuel', 100), () => changes++)
    expect(changes).toBe(1)
  })

  it('reverses an entry once and restores the balances', () => {
    const { entry } = service.post(fuel('flight:f1:fuel', 310_55))
    now += HOUR
    const first = service.reverse(entry.id, 'Charged for fuel that was never added')
    expect(first.posted).toBe(true)
    expect(first.entry).toMatchObject({ reverses: entry.id, postedAt: START + HOUR, memo: 'Charged for fuel that was never added' })
    expect(service.reverse(entry.id).posted).toBe(false)
    expect(cash()).toBe(capital)
    expect(service.books().entries).toHaveLength(3)
    expect(service.books().sinceStart.netIncomeCents).toBe(0)
  })

  it('rolls back a reversal whose record change fails', () => {
    const { entry } = service.post(fuel('flight:f1:fuel', 310_55))
    expect(() => service.reverse(entry.id, undefined, () => { throw new Error('nope') })).toThrow('nope')
    expect(cash()).toBe(capital - 310_55)
    expect(count('ledger_entries')).toBe(2)
  })

  it('will not let anything change or delete a ledger row, even from outside the app', () => {
    service.post(fuel('flight:f1:fuel', 310_55))
    raw((db) => {
      expect(() => db.exec('UPDATE ledger_lines SET amount_cents = 1')).toThrow('never changed')
      expect(() => db.exec("UPDATE ledger_entries SET memo = 'x'")).toThrow('never changed')
      expect(() => db.exec('DELETE FROM ledger_lines')).toThrow('never deleted')
      expect(() => db.exec('DELETE FROM ledger_entries')).toThrow('never deleted')
    })
    expect(cash()).toBe(capital - 310_55)
  })

  it('stores amounts as whole numbers and refuses anything else', () => {
    service.post(fuel('flight:f1:fuel', 310_55))
    raw((db) => {
      const kinds = db.prepare('SELECT DISTINCT typeof(amount_cents) AS kind FROM ledger_lines').all()
      expect(kinds).toEqual([{ kind: 'integer' }])
      const entryId = String(db.prepare('SELECT id FROM ledger_entries LIMIT 1').get()?.id)
      expect(() => db.prepare("INSERT INTO ledger_lines VALUES (?, 9, '1000', 0.5, NULL)").run(entryId)).toThrow()
      expect(() => db.prepare("INSERT INTO ledger_lines VALUES (?, 9, '1000', 0, NULL)").run(entryId)).toThrow()
    })
  })

  it('refuses a second entry with the same key at the database level too', () => {
    service.post(fuel('flight:f1:fuel', 310_55))
    raw((db) => {
      const row = db.prepare("SELECT company_id FROM ledger_entries WHERE idempotency_key = 'flight:f1:fuel'").get()
      const insert = db.prepare("INSERT INTO ledger_entries (id, company_id, posted_at, idempotency_key, memo, source) VALUES ('dup', ?, 1, 'flight:f1:fuel', 'm', '{}')")
      expect(() => insert.run(String(row?.company_id))).toThrow()
    })
  })

  it('every stored entry sums to zero', () => {
    service.post(fuel('a', 310_55))
    const { entry } = service.post(fuel('b', 42))
    service.reverse(entry.id)
    const sums = raw((db) => db.prepare('SELECT SUM(amount_cents) AS total FROM ledger_lines GROUP BY entry_id').all())
    expect(sums).toHaveLength(4)
    expect(sums.every((row) => Number(row.total) === 0)).toBe(true)
  })

  it('reports this month separately from everything since the start', () => {
    service.post(fuel('december', 100_00))
    now = Date.UTC(2027, 0, 15)
    service.post(fuel('january', 40_00))
    const books = service.books()
    expect(books.sinceStart.totalExpensesCents).toBe(140_00)
    expect(books.thisMonth.totalExpensesCents).toBe(40_00)
    expect(books.thisMonth.from).toBe(Date.UTC(2027, 0, 1))
  })
})

describe('the company clock and the mode switch', () => {
  it('pauses when Company mode is turned off and skips that time when it comes back', () => {
    service.setup(SETUP)
    now += 2 * HOUR
    service.setRunning(false)
    expect(service.company()!.clock).toEqual({ settledThrough: START, pausedAt: START + 2 * HOUR })
    now += 100 * HOUR
    service.setRunning(true)
    expect(service.company()!.clock).toEqual({ settledThrough: START + 100 * HOUR, pausedAt: null })
  })

  it('does nothing when there is no company yet', () => {
    expect(() => service.setRunning(false)).not.toThrow()
    expect(service.company()).toBeNull()
  })

  it('leaves the books alone', () => {
    service.setup(SETUP)
    const before = service.books().entries
    service.setRunning(false)
    service.setRunning(true)
    expect(service.books().entries).toEqual(before)
  })
})

describe('the company file', () => {
  it('is its own file', () => {
    expect(existsSync(path)).toBe(true)
  })

  it('will not open a company saved by a newer version', () => {
    service.close()
    raw((db) => db.exec('PRAGMA user_version = 99'))
    expect(open).toThrow('newer version of Journeys')
    service = { close: () => {} } as CompanyService
  })
})
