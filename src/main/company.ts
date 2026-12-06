import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ACCOUNTS } from '../core/company/accounts'
import { balanceSheet, cashCents, type EntryDraft, incomeStatement, type LedgerStore, post, reverse } from '../core/company/ledger'
import { pauseClock, resumeClock } from '../core/company/mode'
import { checkSetup, startCompany, startingMoney } from '../core/company/setup'
import type { Books, Company, CompanyOverview, CompanySetupInput, EntryLine, JournalEntry, Loan, StartingMoney } from '../shared/company'

const SCHEMA_VERSION = 1
const ENTRIES_SHOWN = 200

/** The airports the company needs to look up. The app passes its airport index. */
export interface AirportLookup {
  get(ident: string): { ident: string; name: string } | undefined
}

/**
 * One company's ledger in company.db. Entries can only be added: the database itself refuses to change or delete
 * a ledger row, and refuses a second entry with the same idempotency key.
 */
class SqliteLedger implements LedgerStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly companyId: string
  ) {}

  byId(id: string): JournalEntry | null {
    return this.one('id = ?', id)
  }

  byKey(idempotencyKey: string): JournalEntry | null {
    return this.one('idempotency_key = ?', idempotencyKey)
  }

  reversalOf(id: string): JournalEntry | null {
    return this.one('reverses = ?', id)
  }

  append(entry: JournalEntry): void {
    this.db
      .prepare('INSERT INTO ledger_entries (id, company_id, posted_at, idempotency_key, memo, source, reverses) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(entry.id, this.companyId, entry.postedAt, entry.idempotencyKey, entry.memo, JSON.stringify(entry.source), entry.reverses ?? null)
    const insertLine = this.db.prepare('INSERT INTO ledger_lines (entry_id, line, account, amount_cents, aircraft_id) VALUES (?, ?, ?, ?, ?)')
    entry.lines.forEach((line, index) => insertLine.run(entry.id, index, line.account, line.amountCents, line.aircraftId ?? null))
  }

  entries(): JournalEntry[] {
    return this.read('SELECT * FROM ledger_entries WHERE company_id = ? ORDER BY seq', this.companyId)
  }

  private one(where: string, value: string): JournalEntry | null {
    return this.read(`SELECT * FROM ledger_entries WHERE company_id = ? AND ${where}`, this.companyId, value)[0] ?? null
  }

  private read(sql: string, ...params: string[]): JournalEntry[] {
    const lines = this.db.prepare('SELECT account, amount_cents, aircraft_id FROM ledger_lines WHERE entry_id = ? ORDER BY line')
    return this.db
      .prepare(sql)
      .all(...params)
      .map((row) => ({
        id: String(row.id),
        postedAt: Number(row.posted_at),
        idempotencyKey: String(row.idempotency_key),
        memo: String(row.memo),
        source: JSON.parse(String(row.source)) as JournalEntry['source'],
        lines: lines.all(String(row.id)).map((line): EntryLine => ({
          account: String(line.account),
          amountCents: Number(line.amount_cents),
          ...(line.aircraft_id == null ? {} : { aircraftId: String(line.aircraft_id) })
        })),
        ...(row.reverses == null ? {} : { reverses: String(row.reverses) })
      }))
  }
}

/**
 * Everything Company mode stores, in its own company.db next to the logbook. Nothing here is opened, and the file
 * is not created, until Company mode is first turned on.
 */
export class CompanyService {
  private readonly db: DatabaseSync

  constructor(
    path: string,
    private readonly airports: AirportLookup,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = randomUUID
  ) {
    mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 2000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS companies (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS loans (id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ledger_entries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        company_id TEXT NOT NULL REFERENCES companies(id),
        posted_at INTEGER NOT NULL,
        idempotency_key TEXT NOT NULL,
        memo TEXT NOT NULL,
        source TEXT NOT NULL,
        reverses TEXT UNIQUE REFERENCES ledger_entries(id),
        UNIQUE (company_id, idempotency_key)
      );
      CREATE TABLE IF NOT EXISTS ledger_lines (
        entry_id TEXT NOT NULL REFERENCES ledger_entries(id),
        line INTEGER NOT NULL,
        account TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents != 0),
        aircraft_id TEXT,
        PRIMARY KEY (entry_id, line)
      );
      CREATE TRIGGER IF NOT EXISTS ledger_entries_no_update BEFORE UPDATE ON ledger_entries
        BEGIN SELECT RAISE(ABORT, 'Ledger entries are never changed. Post a reversal instead.'); END;
      CREATE TRIGGER IF NOT EXISTS ledger_entries_no_delete BEFORE DELETE ON ledger_entries
        BEGIN SELECT RAISE(ABORT, 'Ledger entries are never deleted. Post a reversal instead.'); END;
      CREATE TRIGGER IF NOT EXISTS ledger_lines_no_update BEFORE UPDATE ON ledger_lines
        BEGIN SELECT RAISE(ABORT, 'Ledger entries are never changed. Post a reversal instead.'); END;
      CREATE TRIGGER IF NOT EXISTS ledger_lines_no_delete BEFORE DELETE ON ledger_lines
        BEGIN SELECT RAISE(ABORT, 'Ledger entries are never deleted. Post a reversal instead.'); END;
    `)
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    if (version > SCHEMA_VERSION) {
      this.db.close()
      throw new Error('Your company was saved by a newer version of Journeys. Update Journeys to open it.')
    }
    if (version < SCHEMA_VERSION) this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  }

  /** The numbers each difficulty starts with, for the setup screen. */
  startingMoney(): StartingMoney[] {
    return startingMoney()
  }

  /** The player's company, or null before setup. */
  company(): Company | null {
    const row = this.db.prepare('SELECT data FROM companies ORDER BY created_at LIMIT 1').get()
    return row ? (JSON.parse(String(row.data)) as Company) : null
  }

  overview(): CompanyOverview | null {
    const company = this.company()
    if (!company) return null
    return {
      company,
      homeBaseName: this.airports.get(company.homeBase)?.name ?? null,
      cashCents: cashCents(this.ledger(company).entries()),
      loans: this.loans(company)
    }
  }

  /** Creates the company and opens its books, all together or not at all. */
  setup(input: CompanySetupInput): CompanyOverview {
    if (this.company()) throw new Error('You already have a company.')
    const checked = checkSetup(input, (ident) => this.airports.get(ident))
    const started = startCompany(checked, this.now(), { company: this.newId(), seed: this.newId(), loan: this.newId() })
    this.transaction(() => {
      this.db.prepare('INSERT INTO companies (id, created_at, data) VALUES (?, ?, ?)').run(started.company.id, started.company.createdAt, JSON.stringify(started.company))
      if (started.loan) this.db.prepare('INSERT INTO loans (id, company_id, data) VALUES (?, ?, ?)').run(started.loan.id, started.company.id, JSON.stringify(started.loan))
      const ledger = this.ledger(started.company)
      for (const entry of started.entries) post(ledger, entry, this.newId)
    })
    return this.overview()!
  }

  books(): Books {
    const company = this.requireCompany()
    const entries = this.ledger(company).entries()
    const now = this.now()
    const today = new Date(now)
    const monthStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)
    return {
      cashCents: cashCents(entries),
      balanceSheet: balanceSheet(entries, now),
      sinceStart: incomeStatement(entries, { to: now }),
      thisMonth: incomeStatement(entries, { from: monthStart, to: now }),
      entries: entries.slice(-ENTRIES_SHOWN).reverse(),
      accounts: [...ACCOUNTS]
    }
  }

  /**
   * Posts an entry, running `change` in the same transaction: the books and the record the entry is about change
   * together or not at all. `change` only runs when the entry is new, so replaying an event does nothing.
   */
  post(draft: EntryDraft, change?: () => void): { entry: JournalEntry; posted: boolean } {
    const ledger = this.ledger(this.requireCompany())
    return this.transaction(() => {
      const result = post(ledger, draft, this.newId)
      if (result.posted) change?.()
      return result
    })
  }

  /** Undoes an entry by posting its reversal, with `change` in the same transaction, as for post. */
  reverse(entryId: string, memo?: string, change?: () => void): { entry: JournalEntry; posted: boolean } {
    const ledger = this.ledger(this.requireCompany())
    return this.transaction(() => {
      const result = reverse(ledger, entryId, { postedAt: this.now(), memo }, this.newId)
      if (result.posted) change?.()
      return result
    })
  }

  /** Company mode was turned on or off: the company's clock runs only while it's on. */
  setRunning(running: boolean): void {
    const company = this.company()
    if (!company) return
    const clock = running ? resumeClock(company.clock, this.now()) : pauseClock(company.clock, this.now())
    if (clock !== company.clock) this.saveCompany({ ...company, clock })
  }

  close(): void {
    this.db.close()
  }

  private loans(company: Company): Loan[] {
    return this.db
      .prepare('SELECT data FROM loans WHERE company_id = ?')
      .all(company.id)
      .map((row) => JSON.parse(String(row.data)) as Loan)
  }

  private requireCompany(): Company {
    const company = this.company()
    if (!company) throw new Error('Set up your company first.')
    return company
  }

  private saveCompany(company: Company): void {
    this.db.prepare('UPDATE companies SET data = ? WHERE id = ?').run(JSON.stringify(company), company.id)
  }

  private ledger(company: Company): SqliteLedger {
    return new SqliteLedger(this.db, company.id)
  }

  private inTransaction = false

  private transaction<T>(work: () => T): T {
    if (this.inTransaction) return work()
    this.db.exec('BEGIN IMMEDIATE')
    this.inTransaction = true
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.inTransaction = false
    }
  }
}
