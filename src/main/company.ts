import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ACCOUNT, ACCOUNTS } from '../core/company/accounts'
import { candidates, depart, hire, isOnStaff, letGo, offerRound, positioningJob } from '../core/company/ai'
import { AIRCRAFT_TYPES, aircraftType, typeForTitle } from '../core/company/catalog'
import { advance, shiftSchedules } from '../core/company/clock'
import { fitProblems } from '../core/company/fit'
import { acquire, bookValueCents, release } from '../core/company/fleet'
import { dayOf, generateJobs } from '../core/company/jobs'
import { balanceSheet, balances, cashCents, type EntryDraft, incomeStatement, type LedgerStore, post, reverse } from '../core/company/ledger'
import { borrowingRoom, isOwed, payOff, takeLoan } from '../core/company/loans'
import { pauseClock, resumeClock } from '../core/company/mode'
import { settleFlight } from '../core/company/settle'
import { checkSetup, startCompany, startingMoney } from '../core/company/setup'
import { TUNING } from '../core/company/tuning'
import { groundedBelow, hoursToInspection, inspectionQuote, repairQuote, shopFactor, whyUnavailable } from '../core/company/wear'
import { distanceNm } from '../core/recorder'
import { formatMoney } from '../shared/money'
import { airframeKey, splitAirframeKey } from '../shared/airframe'
import type {
  AircraftType,
  BoardJob,
  Books,
  Company,
  CompanyAircraft,
  CompanyOverview,
  CompanySetupInput,
  EntryLine,
  FleetAircraft,
  FleetView,
  FlightSettlement,
  HowAcquired,
  Job,
  JobBoard,
  JournalEntry,
  Loan,
  LoansView,
  StaffPilot,
  StaffView,
  StartingMoney
} from '../shared/company'
import type { Airport } from '../shared/journey'
import type { LogbookFlight, TelemetrySample } from '../shared/logbook'

const SCHEMA_VERSION = 3
const ENTRIES_SHOWN = 200
const HISTORY_SHOWN = 30
const SETTLEMENTS_SHOWN = 10
const HOUR_MS = 3_600_000
/** Day's boards older than this are cleared out. They can always be worked out again. */
const KEEP_BOARD_DAYS = 2

/** The airports the company needs to look up. The app passes its airport index. */
export interface AirportLookup {
  get(ident: string): { ident: string; name: string } | undefined
}

/** What the company reads from the rest of Journeys: airports, the Hangar and the logbook. It never writes to them. */
export interface CompanyWorld {
  airports: { all: Airport[]; get(ident: string): Airport | undefined; nearest(lat: number, lon: number, withinNm: number): Airport | null }
  /** The aircraft in the Hangar, with where each is parked. */
  airframes(): { key: string; name: string; location: string | null }[]
  /** Every flight in one aircraft, newest first. */
  flightsFor(airframeKey: string): LogbookFlight[]
  samples(flightId: string): TelemetrySample[]
}

const isOpen = (job: Job) => job.status === 'accepted' || job.status === 'in-progress'
const clampReputation = (value: number) => Math.min(100, Math.max(0, value))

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
    private readonly newId: () => string = randomUUID,
    private readonly world?: CompanyWorld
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
      CREATE TABLE IF NOT EXISTS aircraft (id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS staff (id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs (
        company_id TEXT NOT NULL REFERENCES companies(id),
        id TEXT NOT NULL,
        status TEXT NOT NULL,
        accepted_at INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (company_id, id)
      );
      CREATE TABLE IF NOT EXISTS settlements (
        company_id TEXT NOT NULL REFERENCES companies(id),
        flight_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (company_id, flight_id)
      );
      CREATE TABLE IF NOT EXISTS boards (
        company_id TEXT NOT NULL REFERENCES companies(id),
        ident TEXT NOT NULL,
        day INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (company_id, ident, day)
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
    if (!this.company()) return null
    const company = this.current()
    return {
      company,
      homeBaseName: this.airports.get(company.homeBase)?.name ?? null,
      cashCents: cashCents(this.ledger(company).entries()),
      loans: this.loans(company).filter(isOwed)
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
    const company = this.current()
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

  /** What the pilot weighs, for loading aircraft and checking loads from now on. Flights already settled stay as they are. */
  setPilotWeight(pilotLb: number): CompanyOverview {
    const company = this.requireCompany()
    const [lightest, heaviest] = TUNING.settlement.pilotLbRange
    if (!Number.isFinite(pilotLb) || pilotLb < lightest || pilotLb > heaviest) throw new Error(`Enter a pilot weight between ${lightest} and ${heaviest} lb.`)
    this.saveCompany({ ...company, pilotLb: Math.round(pilotLb) })
    return this.overview()!
  }

  /** Company mode was turned on or off: the company's clock runs only while it's on. */
  setRunning(running: boolean): void {
    const company = this.company()
    if (!company) return
    const now = this.now()
    const clock = running ? resumeClock(company.clock, now) : pauseClock(company.clock, now)
    if (clock === company.clock) return
    // Time with the mode off is skipped, so a job in hand is due that much later.
    const skipped = running && company.clock.pausedAt !== null ? Math.max(0, now - company.clock.pausedAt) : 0
    this.transaction(() => {
      this.saveCompany({ ...company, clock })
      if (skipped > 0) {
        const shifted = shiftSchedules({ company, loans: this.loans(company), aircraft: this.aircraft(company), staff: this.staff(company), jobs: this.jobs(company).filter(isOpen) }, skipped)
        for (const loan of shifted.loans) this.saveLoan(company, loan)
        for (const aircraft of shifted.aircraft) this.saveAircraft(company, aircraft)
        for (const pilot of shifted.staff ?? []) this.saveStaff(company, pilot)
        for (const job of shifted.jobs ?? []) this.saveJob(company, job)
      }
    })
  }

  /** Brings the company up to date. The app calls this every minute while Company mode is on. True if anything happened. */
  tick(): boolean {
    if (!this.company()) return false
    this.happened = false
    this.current()
    return this.happened
  }

  private happened = false

  // ---- Fleet ----

  fleet(): FleetView {
    const company = this.current()
    const world = this.requireWorld()
    const hangar = world.airframes()
    const now = this.now()
    const entries = this.ledger(company).entries()
    const fleet = this.fleetOf(company)
    const taken = new Set(fleet.map((aircraft) => aircraft.airframeKey))
    const staff = this.staff(company).filter(isOnStaff)
    const open = this.jobs(company).filter(isOpen)
    return {
      aircraft: fleet.map((aircraft): FleetAircraft => {
        const type = this.typeOf(aircraft)
        const pilot = staff.find((candidate) => candidate.aircraftId === aircraft.id) ?? null
        const away = open.find((job) => job.aircraftId === aircraft.id && job.flownBy !== 'player')
        const flier = away && staff.find((candidate) => candidate.id === away.flownBy)
        const owned = aircraft.ownership.kind !== 'rented'
        const factor = owned ? shopFactor(world.airports.get(aircraft.location), company.homeBase) : null
        const letGo = release(aircraft, type, now)
        const booked = balances(entries, { aircraftId: aircraft.id })
        const sum = (kind: 'revenue' | 'expense') => ACCOUNTS.filter((account) => account.kind === kind).reduce((total, account) => total + (booked.get(account.code) ?? 0), 0)
        return {
          aircraft,
          type,
          airframeName: hangar.find((airframe) => airframe.key === aircraft.airframeKey)?.name ?? null,
          locationName: world.airports.get(aircraft.location)?.name ?? null,
          unavailable: [...(away ? [`${flier?.name ?? 'A pilot'} is flying it to ${away.to}.`] : []), ...whyUnavailable(aircraft, type, company.difficulty, now)],
          pilot: pilot ? { id: pilot.id, name: pilot.name } : null,
          canComeHome: Boolean(pilot && pilot.status === 'available' && aircraft.status === 'available' && aircraft.location && aircraft.location !== company.homeBase),
          hoursToInspection: owned ? hoursToInspection(aircraft, type) : null,
          groundedBelow: owned ? groundedBelow(company.difficulty) : null,
          inspection: factor === null ? null : inspectionQuote(type, factor),
          repair: factor === null ? null : repairQuote(aircraft, type, factor),
          noShop: owned && factor === null ? `The shop is at your home base, ${company.homeBase}, and at any large airport.` : null,
          release: { label: letGo.label, cents: letGo.cents, note: letGo.note },
          bookValueCents: aircraft.ownership.kind === 'owned' ? bookValueCents(aircraft.ownership) : null,
          earnedCents: -sum('revenue'),
          spentCents: sum('expense')
        }
      }),
      types: [...AIRCRAFT_TYPES],
      candidates: hangar
        .filter((airframe) => !taken.has(airframe.key))
        .map((airframe) => ({
          airframeKey: airframe.key,
          name: airframe.name,
          location: airframe.location,
          locationName: airframe.location ? (world.airports.get(airframe.location)?.name ?? null) : null,
          suggestedTypeId: typeForTitle(splitAirframeKey(airframe.key)[0])?.id ?? null
        })),
      cashCents: cashCents(entries)
    }
  }

  /**
   * Adds a company aircraft that the player flies as one of their Hangar aircraft: rented by the hour, leased by the
   * month, or bought outright. What is due now is paid, and the aircraft joins, together or not at all.
   */
  acquireAircraft(key: string | null, typeId: string, how: HowAcquired): FleetView {
    const company = this.current()
    const type = aircraftType(typeId)
    if (!type) throw new Error('Choose what type of aircraft this is.')
    if (how !== 'rented' && how !== 'leased' && how !== 'owned') throw new Error('Choose to rent, lease or buy.')
    // With no Hangar aircraft named, this one is kept for hired pilots: it starts at the home base under a name of the company's.
    const forPilots = key === null
    const airframe = forPilots
      ? { name: `${company.callsign} ${this.aircraft(company).filter((aircraft) => aircraft.airframeKey === null).length + 1}`, location: company.homeBase }
      : this.requireWorld()
          .airframes()
          .find((candidate) => candidate.key === key)
    if (!airframe) throw new Error("That aircraft isn't in your Hangar any more.")
    if (!forPilots && this.fleetOf(company).some((aircraft) => aircraft.airframeKey === key)) throw new Error(`${airframe.name} is already in the fleet.`)
    const id = this.newId()
    const now = this.now()
    const terms = acquire(how, type, id, now)
    const cash = cashCents(this.ledger(company).entries())
    if (terms.costNowCents > cash) throw new Error(`That takes ${formatMoney(terms.costNowCents)} now, and the company has ${formatMoney(cash)}. A loan could cover the difference.`)
    const aircraft: CompanyAircraft = {
      id,
      typeId: type.id,
      airframeKey: key,
      registration: airframe.name,
      ownership: terms.ownership,
      location: airframe.location ?? '',
      hours: 0,
      hoursSinceInspection: 0,
      condition: 100,
      status: 'available',
      assignedTo: null,
      busyUntil: null,
      joinedAt: now
    }
    const ledger = this.ledger(company)
    this.transaction(() => {
      for (const entry of terms.entries) post(ledger, entry, this.newId)
      this.saveAircraft(company, aircraft)
    })
    return this.fleet()
  }

  rentAircraft(key: string, typeId: string): FleetView {
    return this.acquireAircraft(key, typeId, 'rented')
  }

  /** Lets an aircraft go: hands back a rental, ends a lease, or sells one the company owns. It stays in the books. */
  returnAircraft(aircraftId: string): FleetView {
    const company = this.current()
    const aircraft = this.fleetOf(company).find((candidate) => candidate.id === aircraftId)
    if (!aircraft) throw new Error("That aircraft isn't in the fleet.")
    if (this.jobs(company).some((job) => isOpen(job) && job.aircraftId === aircraft.id)) throw new Error('This aircraft has a job in hand. Finish it or give it up first.')
    if (aircraft.status === 'in-maintenance') throw new Error('This aircraft is in the shop. It can go once the work is done.')
    const now = this.now()
    const terms = release(aircraft, this.typeOf(aircraft), now)
    const cash = cashCents(this.ledger(company).entries())
    if (terms.cents < 0 && -terms.cents > cash) throw new Error(`That costs ${formatMoney(-terms.cents)}, and the company has ${formatMoney(cash)}.`)
    const ledger = this.ledger(company)
    this.transaction(() => {
      for (const entry of terms.entries) post(ledger, entry, this.newId)
      this.saveAircraft(company, { ...aircraft, status: 'available', assignedTo: null, returnedAt: now })
      for (const pilot of this.staff(company)) if (pilot.aircraftId === aircraft.id) this.saveStaff(company, { ...pilot, aircraftId: null, nextLookAt: null })
    })
    return this.fleet()
  }

  /** Sends an owned or leased aircraft to the shop where it stands. It is paid for now and back when the work is done. */
  orderMaintenance(aircraftId: string, work: { inspection: boolean; repair: boolean }): FleetView {
    const company = this.current()
    const aircraft = this.fleetOf(company).find((candidate) => candidate.id === aircraftId)
    if (!aircraft) throw new Error("That aircraft isn't in the fleet.")
    if (aircraft.ownership.kind === 'rented') throw new Error('A rented aircraft is looked after by its owner.')
    if (aircraft.status === 'in-maintenance') throw new Error('This aircraft is already in the shop.')
    if (this.jobs(company).some((job) => isOpen(job) && job.aircraftId === aircraft.id)) throw new Error('This aircraft has a job in hand. Finish it or give it up first.')
    const type = this.typeOf(aircraft)
    const factor = shopFactor(this.requireWorld().airports.get(aircraft.location), company.homeBase)
    if (factor === null) throw new Error(`There is no shop where ${aircraft.registration} is. Fly it to ${company.homeBase} or to a large airport.`)
    const inspection = work.inspection ? inspectionQuote(type, factor) : null
    const repair = work.repair ? repairQuote(aircraft, type, factor) : null
    if (!inspection && !repair) throw new Error(work.repair ? "There isn't enough wear to repair." : 'Choose an inspection, a repair or both.')
    const costCents = (inspection?.costCents ?? 0) + (repair?.costCents ?? 0)
    const cash = cashCents(this.ledger(company).entries())
    if (costCents > cash) throw new Error(`That costs ${formatMoney(costCents)}, and the company has ${formatMoney(cash)}.`)
    const now = this.now()
    const name = inspection && repair ? 'inspection and repair' : inspection ? 'inspection' : 'repair'
    const draft: EntryDraft = {
      postedAt: now,
      idempotencyKey: `maintenance:${aircraft.id}:${now}`,
      memo: `${name[0].toUpperCase()}${name.slice(1)} of ${aircraft.registration} at ${aircraft.location}`,
      source: { kind: 'maintenance', aircraftId: aircraft.id },
      lines: [
        { account: ACCOUNT.maintenance, amountCents: costCents, aircraftId: aircraft.id },
        { account: ACCOUNT.cash, amountCents: -costCents, aircraftId: aircraft.id }
      ]
    }
    const ledger = this.ledger(company)
    this.transaction(() => {
      const { entry, posted } = post(ledger, draft, this.newId)
      if (!posted) return
      this.saveAircraft(company, {
        ...aircraft,
        status: 'in-maintenance',
        work: name,
        shop: { orderedAt: now, work: name, entryId: entry.id, costCents, before: { condition: aircraft.condition, hoursSinceInspection: aircraft.hoursSinceInspection } },
        busyUntil: now + ((inspection?.hours ?? 0) + (repair?.hours ?? 0)) * HOUR_MS,
        hoursSinceInspection: inspection ? 0 : aircraft.hoursSinceInspection,
        condition: repair ? 100 : aircraft.condition
      })
    })
    return this.fleet()
  }

  // ---- Loans ----

  loansView(): LoansView {
    const company = this.current()
    const loans = this.loans(company)
    const owned = this.fleetOf(company).reduce((sum, aircraft) => sum + bookValueCents(aircraft.ownership), 0)
    return {
      loans: loans.filter(isOwed),
      availableCents: borrowingRoom(company.difficulty, loans, owned),
      annualRateBps: TUNING.loans.annualRateBps[company.difficulty],
      termsMonths: [...TUNING.loans.termsMonths],
      minimumCents: TUNING.loans.minimumCents,
      cashCents: cashCents(this.ledger(company).entries())
    }
  }

  takeLoan(amountCents: number, termMonths: number): LoansView {
    const company = this.current()
    const view = this.loansView()
    if (!Number.isInteger(amountCents) || amountCents < view.minimumCents) throw new Error(`The smallest loan is ${formatMoney(view.minimumCents)}.`)
    if (amountCents > view.availableCents) throw new Error(`The most the company can borrow now is ${formatMoney(view.availableCents)}.`)
    if (!view.termsMonths.includes(termMonths)) throw new Error('Choose how long to repay it over.')
    const taken = takeLoan({ id: this.newId(), amountCents, termMonths, difficulty: company.difficulty, now: this.now() })
    this.post(taken.entry, () => this.saveLoan(company, taken.loan))
    return this.loansView()
  }

  payOffLoan(loanId: string): LoansView {
    const company = this.current()
    const loan = this.loans(company).find((candidate) => candidate.id === loanId && isOwed(candidate))
    if (!loan) throw new Error("That loan isn't owed any more.")
    const cash = cashCents(this.ledger(company).entries())
    if (loan.balanceCents > cash) throw new Error(`Paying it off takes ${formatMoney(loan.balanceCents)}, and the company has ${formatMoney(cash)}.`)
    const paid = payOff(loan, this.now())
    this.post(paid.entry, () => this.saveLoan(company, paid.loan))
    return this.loansView()
  }

  // ---- Staff ----

  staffView(): StaffView {
    const company = this.current()
    const staff = this.staff(company)
    const fleet = this.fleetOf(company)
    const open = this.jobs(company).filter(isOpen)
    const typeNames = (ids: string[]) => ids.flatMap((id) => aircraftType(id)?.name ?? [])
    const hired = new Set(staff.map((pilot) => pilot.candidateId))
    return {
      pilots: staff.filter(isOnStaff).map((pilot) => {
        const aircraft = fleet.find((candidate) => candidate.id === pilot.aircraftId)
        const job = open.find((candidate) => candidate.flownBy === pilot.id)
        const doing =
          pilot.status === 'flying' && job
            ? job.positioning
              ? `Bringing ${aircraft?.registration ?? 'an aircraft'} to ${job.to}.`
              : `Flying a job from ${job.from} to ${job.to} in ${aircraft?.registration ?? 'an aircraft'}.`
            : pilot.status === 'resting'
              ? 'Resting after a flight.'
              : !aircraft
                ? 'Waiting to be given an aircraft.'
                : pilot.takesJobs
                  ? `Looking for work from ${aircraft.location || 'wherever the aircraft is'}.`
                  : `Standing by with ${aircraft.registration}. Send them on a job from the Jobs page.`
        return { pilot, doing, aircraftName: aircraft?.registration ?? null, typeNames: typeNames(pilot.typeRatings) }
      }),
      candidates: candidates(company.seed, offerRound(this.now()))
        .filter((candidate) => !hired.has(candidate.id))
        .map((candidate) => ({ ...candidate, typeNames: typeNames(candidate.typeRatings) })),
      aircraft: fleet
        .filter((aircraft) => aircraft.airframeKey === null)
        .map((aircraft) => ({
          id: aircraft.id,
          name: aircraft.registration,
          typeId: aircraft.typeId,
          typeName: this.typeOf(aircraft).name,
          pilotId: staff.find((pilot) => isOnStaff(pilot) && pilot.aircraftId === aircraft.id)?.id ?? null
        })),
      cashCents: cashCents(this.ledger(company).entries())
    }
  }

  /** Hires one of this week's candidates. Their pay starts now and is first taken a month from now. */
  hirePilot(candidateId: string): StaffView {
    const company = this.current()
    const candidate = candidates(company.seed, offerRound(this.now())).find((entry) => entry.id === candidateId)
    if (!candidate || this.staff(company).some((pilot) => pilot.candidateId === candidateId)) throw new Error("That pilot isn't looking for work any more.")
    this.saveStaff(company, hire(candidate, this.newId(), company.homeBase, this.now()))
    return this.staffView()
  }

  /** Lets a pilot go, paying them for the part of the month they worked. */
  letPilotGo(pilotId: string): StaffView {
    const company = this.current()
    const pilot = this.requirePilot(company, pilotId)
    if (pilot.status === 'flying') throw new Error(`${pilot.name} is in the air. They can go once they have landed.`)
    const gone = letGo(pilot, this.now())
    const ledger = this.ledger(company)
    this.transaction(() => {
      if (gone.entry) post(ledger, gone.entry, this.newId)
      this.saveStaff(company, gone.pilot)
    })
    return this.staffView()
  }

  /** Gives a pilot an aircraft to fly, or takes it away, and sets whether they find their own work in it. */
  assignPilot(pilotId: string, aircraftId: string | null, takesJobs: boolean): StaffView {
    const company = this.current()
    const pilot = this.requirePilot(company, pilotId)
    if (pilot.status === 'flying' && aircraftId !== pilot.aircraftId) throw new Error(`${pilot.name} is in the air. Change their aircraft once they have landed.`)
    if (aircraftId !== null) {
      const aircraft = this.fleetOf(company).find((candidate) => candidate.id === aircraftId)
      if (!aircraft) throw new Error("That aircraft isn't in the fleet.")
      if (aircraft.airframeKey !== null) throw new Error(`${aircraft.registration} is one you fly yourself. Pilots fly aircraft added for them on the Fleet page.`)
      const type = this.typeOf(aircraft)
      if (!pilot.typeRatings.includes(type.id)) throw new Error(`${pilot.name} isn't rated to fly the ${type.name}.`)
      const other = this.staff(company).find((candidate) => isOnStaff(candidate) && candidate.id !== pilot.id && candidate.aircraftId === aircraftId)
      if (other) throw new Error(`${aircraft.registration} is flown by ${other.name}.`)
    }
    const rule = Boolean(takesJobs) && aircraftId !== null
    this.saveStaff(company, { ...pilot, aircraftId, takesJobs: rule, nextLookAt: rule && pilot.status === 'available' ? this.now() : null })
    this.current()
    return this.staffView()
  }

  /** Has an aircraft's pilot fly it to the home base with nothing on board, even if it is grounded. */
  bringHome(aircraftId: string): FleetView {
    const company = this.current()
    const world = this.requireWorld()
    const aircraft = this.fleetOf(company).find((candidate) => candidate.id === aircraftId)
    if (!aircraft) throw new Error("That aircraft isn't in the fleet.")
    const pilot = this.staff(company).find((candidate) => isOnStaff(candidate) && candidate.aircraftId === aircraft.id)
    if (!pilot) throw new Error(`${aircraft.registration} has no pilot to fly it home.`)
    if (pilot.status !== 'available') throw new Error(`${pilot.name} isn't free to fly yet.`)
    if (aircraft.status !== 'available') throw new Error(`${aircraft.registration} can't leave right now.`)
    const here = world.airports.get(aircraft.location)
    const home = world.airports.get(company.homeBase)
    if (!here || !home || here.ident === home.ident) throw new Error(`${aircraft.registration} is already at ${company.homeBase}.`)
    const now = this.now()
    const out = depart({ job: positioningJob(aircraft, home.ident, distanceNm(here.lat, here.lon, home.lat, home.lon), now), aircraft, type: this.typeOf(aircraft), pilot, at: now, seed: company.seed })
    this.transaction(() => {
      this.saveJob(company, out.job)
      this.saveAircraft(company, out.aircraft)
      this.saveStaff(company, out.pilot)
    })
    return this.fleet()
  }

  private requirePilot(company: Company, pilotId: string): StaffPilot {
    const pilot = this.staff(company).find((candidate) => candidate.id === pilotId && isOnStaff(candidate))
    if (!pilot) throw new Error("That pilot doesn't work for the company any more.")
    return pilot
  }

  // ---- Jobs ----

  jobBoard(): JobBoard {
    let company = this.current()
    if (this.failOverdueJobs(company)) company = this.requireCompany()
    const world = this.requireWorld()
    const now = this.now()
    const jobs = this.jobs(company)
    const fleet = this.fleetOf(company)
    const open = jobs.filter(isOpen)
    const known = new Set(jobs.map((job) => job.id))
    const staff = this.staff(company)
    const name = (ident: string) => world.airports.get(ident)?.name ?? ident
    const show = (job: Job): BoardJob => ({
      job,
      fromName: name(job.from),
      toName: name(job.to),
      blocked: [],
      canFly: [],
      fits: true,
      ...(job.aircraftId ? { aircraftName: this.aircraft(company).find((aircraft) => aircraft.id === job.aircraftId)?.registration } : {}),
      ...(job.flownBy && job.flownBy !== 'player' ? { pilotName: staff.find((pilot) => pilot.id === job.flownBy)?.name } : {})
    })

    const idents = [...new Set([...fleet.map((aircraft) => aircraft.location), company.homeBase].filter((ident) => ident !== ''))]
    return {
      active: open.map(show),
      airports: idents.flatMap((ident) => {
        const airport = world.airports.get(ident)
        if (!airport) return []
        const offers = this.board(company, airport, dayOf(now)).filter((job) => job.expiresAt > now && !known.has(job.id))
        return [{ ident: airport.ident, name: airport.name, jobs: offers.map((job) => ({ ...show(job), ...this.whoCanFly(company, job, fleet, open) })) }]
      }),
      history: jobs
        .filter((job) => !isOpen(job))
        .slice(0, HISTORY_SHOWN)
        .map(show),
      settlements: this.db
        .prepare('SELECT data FROM settlements WHERE company_id = ? ORDER BY at DESC LIMIT ?')
        .all(company.id, SETTLEMENTS_SHOWN)
        .map((row) => JSON.parse(String(row.data)) as FlightSettlement),
      reputation: company.reputation
    }
  }

  /** The job an aircraft has accepted or under way. With no aircraft named, the only job in hand, if there is just one. */
  jobInHand(loadedKey?: string | null): { job: Job; aircraft: CompanyAircraft } | null {
    const company = this.company()
    if (!company) return null
    const open = this.jobs(company).filter((job) => isOpen(job) && job.flownBy === 'player')
    const fleet = this.aircraft(company)
    const pairs = open.flatMap((job) => {
      const aircraft = fleet.find((candidate) => candidate.id === job.aircraftId)
      return aircraft ? [{ job, aircraft }] : []
    })
    if (loadedKey) return pairs.find((pair) => pair.aircraft.airframeKey === loadedKey) ?? (pairs.length === 1 ? pairs[0] : null)
    return pairs.length === 1 ? pairs[0] : null
  }

  /** Takes a job off the board for one of the company's aircraft. The aircraft need only be named when several could take it. */
  acceptJob(jobId: string, aircraftId?: string): JobBoard {
    const company = this.current()
    const world = this.requireWorld()
    const now = this.now()
    const ident = jobId.split('-').slice(0, -2).join('-')
    const airport = world.airports.get(ident)
    const job = airport ? this.board(company, airport, dayOf(now)).find((offer) => offer.id === jobId && offer.expiresAt > now) : undefined
    if (!job || this.jobs(company).some((taken) => taken.id === jobId)) throw new Error("That job isn't on offer any more.")
    const fleet = this.fleetOf(company)
    const { blocked, canFly } = this.whoCanFly(company, job, fleet, this.jobs(company).filter(isOpen))
    if (canFly.length === 0) throw new Error(blocked[0] ?? 'None of your aircraft can take this job.')
    if (aircraftId && !canFly.some((option) => option.aircraftId === aircraftId)) throw new Error("That aircraft can't take this job right now.")
    if (!aircraftId && canFly.length > 1) throw new Error('Choose which aircraft takes this job.')
    const aircraft = fleet.find((candidate) => candidate.id === (aircraftId ?? canFly[0].aircraftId))!
    // An aircraft kept for hired pilots leaves with its pilot straight away.
    const pilot = aircraft.airframeKey === null ? this.staff(company).find((candidate) => isOnStaff(candidate) && candidate.aircraftId === aircraft.id) : undefined
    this.transaction(() => {
      if (pilot) {
        const out = depart({ job, aircraft, type: this.typeOf(aircraft), pilot, at: now, seed: company.seed })
        this.saveJob(company, out.job)
        this.saveAircraft(company, out.aircraft)
        this.saveStaff(company, out.pilot)
      } else {
        this.saveJob(company, { ...job, status: 'accepted', acceptedAt: now, aircraftId: aircraft.id, flownBy: 'player' })
        this.saveAircraft(company, { ...aircraft, status: 'on-job', assignedTo: 'player' })
      }
    })
    return this.jobBoard()
  }

  /** Gives up the job in hand. It costs some reputation and no money. */
  abandonJob(jobId: string): JobBoard {
    const company = this.current()
    const job = this.jobs(company).find((candidate) => candidate.id === jobId && isOpen(candidate))
    if (!job) throw new Error("That job isn't in hand.")
    if (job.flownBy !== 'player') throw new Error('A pilot is already flying this job. It will be finished when they land.')
    this.closeJob(company, { ...job, status: 'abandoned' }, TUNING.settlement.reputation.abandoned)
    return this.jobBoard()
  }

  /**
   * Works out what a finished flight means for the company and books it, all in one go. A flight in an aircraft that
   * isn't the company's, or from before it joined, is none of the company's business and returns null. Calling this
   * again for the same flight changes nothing.
   */
  recordFlight(flight: LogbookFlight, key?: string | null): FlightSettlement | null {
    if (!this.company() || !this.world) return null
    const company = this.current()
    const flown = flight.aircraft ? airframeKey(flight.aircraft.title, flight.aircraft.livery) : key
    const aircraft = flown ? this.fleetOf(company).find((candidate) => candidate.airframeKey === flown) : undefined
    if (!aircraft || !flown || flight.startedAt < aircraft.joinedAt) return null
    if (flight.status === 'in-progress' || (flight.takeoffAt === null && !flight.startedAirborne)) return null
    // A flight cut short by anything but a crash, such as a power cut or the sim closing, is treated as never flown.
    if (flight.status !== 'complete' && flight.extras?.crashedAt === undefined) return null
    const settled = this.db.prepare('SELECT data FROM settlements WHERE company_id = ? AND flight_id = ?').get(company.id, flight.id)
    if (settled) return JSON.parse(String(settled.data)) as FlightSettlement

    // An aircraft that flies before the shop has finished with it never had the work: it is as it was, and the money comes back.
    const shop = aircraft.shop
    const cancelled = shop && (shop.doneAt === undefined ? (flight.endedAt ?? flight.startedAt) > shop.orderedAt : flight.startedAt < shop.doneAt) ? shop : null
    const asFlown = (): CompanyAircraft => {
      if (!cancelled) return aircraft
      const { shop: _shop, work: _work, ...rest } = aircraft
      const inShop = aircraft.status === 'in-maintenance'
      return { ...rest, ...cancelled.before, status: inShop ? 'available' : aircraft.status, busyUntil: inShop ? null : aircraft.busyUntil }
    }

    const world = this.world
    const earlier = world.flightsFor(flown).find((other) => other.id !== flight.id && other.startedAt < flight.startedAt)
    const result = settleFlight({
      flight,
      samples: world.samples(flight.id),
      aircraft: asFlown(),
      type: this.typeOf(aircraft),
      job: this.jobs(company).find((job) => isOpen(job) && job.aircraftId === aircraft.id) ?? null,
      difficulty: company.difficulty,
      pilotLb: company.pilotLb,
      previousFuelEndGal: earlier && earlier.startedAt >= aircraft.joinedAt ? earlier.fuelEndGal : null,
      airportAt: (point) => (point ? world.airports.nearest(point.lat, point.lon, TUNING.settlement.atAirportNm) : null),
      airport: (ident) => world.airports.get(ident)
    })
    const settlement: FlightSettlement = cancelled
      ? {
          ...result.settlement,
          notes: [
            ...result.settlement.notes,
            `${aircraft.registration} flew before its ${cancelled.work} was done, so the work was cancelled and ${formatMoney(cancelled.costCents)} came back. It is as it was before it went in.`
          ]
        }
      : result.settlement
    const ledger = this.ledger(company)
    this.transaction(() => {
      if (cancelled) reverse(ledger, cancelled.entryId, { postedAt: flight.endedAt ?? this.now(), memo: `Cancelled the ${cancelled.work} of ${aircraft.registration}: it flew before the work was done` }, this.newId)
      for (const entry of result.entries) post(ledger, entry, this.newId)
      this.saveAircraft(company, result.aircraft)
      if (result.job) this.saveJob(company, result.job)
      if (result.reputationDelta !== 0) this.saveCompany({ ...company, reputation: clampReputation(company.reputation + result.reputationDelta) })
      this.db
        .prepare('INSERT INTO settlements (company_id, flight_id, at, data) VALUES (?, ?, ?, ?)')
        .run(company.id, flight.id, settlement.at, JSON.stringify(settlement))
    })
    return settlement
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

  /**
   * Which aircraft could take a job right now, and when none can, why not: the reasons for the aircraft best placed
   * to take it, in plain words.
   */
  private whoCanFly(company: Company, job: Job, fleet: CompanyAircraft[], open: Job[]): { blocked: string[]; canFly: { aircraftId: string; name: string; pilotName?: string }[]; fits: boolean } {
    if (fleet.length === 0) return { blocked: ['Rent, lease or buy an aircraft on the Fleet page to take jobs.'], canFly: [], fits: true }
    const airports = this.requireWorld().airports
    const now = this.now()
    const staff = this.staff(company).filter(isOnStaff)
    const reasons = fleet.map((aircraft) => {
      const type = this.typeOf(aircraft)
      const list: string[] = []
      const held = open.find((taken) => taken.aircraftId === aircraft.id)
      const pilot = aircraft.airframeKey === null ? staff.find((candidate) => candidate.aircraftId === aircraft.id) : undefined
      if (held) list.push(held.flownBy === 'player' ? `${aircraft.registration} has a job in hand. Finish it or give it up to take another.` : `${aircraft.registration} is out on a job with a pilot.`)
      else if (aircraft.airframeKey === null && !pilot) list.push(`${aircraft.registration} has no pilot. Give it one on the Staff page.`)
      else if (pilot && pilot.status !== 'available') list.push(`${pilot.name} is resting and can't fly ${aircraft.registration} yet.`)
      list.push(...whyUnavailable(aircraft, type, company.difficulty, now))
      if (aircraft.location !== job.from) {
        list.push(aircraft.location ? `${aircraft.registration} is at ${aircraft.location}, and this job starts at ${job.from}.` : `${aircraft.registration} isn't parked at ${job.from}, where this job starts.`)
      }
      if (company.reputation < job.minReputation) list.push(`Needs a reputation of ${job.minReputation}. Yours is ${company.reputation}.`)
      const problems = fitProblems(job, type, airports.get(job.from), airports.get(job.to))
      list.push(...problems.map((problem) => problem.message))
      return { aircraft, list, fits: problems.length === 0, pilot }
    })
    const canFly = reasons
      .filter((entry) => entry.list.length === 0)
      .map((entry) => ({ aircraftId: entry.aircraft.id, name: entry.aircraft.registration, ...(entry.pilot ? { pilotName: entry.pilot.name } : {}) }))
    const fits = reasons.some((entry) => entry.fits)
    if (canFly.length > 0) return { blocked: [], canFly, fits }
    const there = reasons.find((entry) => entry.aircraft.location === job.from) ?? (fleet.length === 1 ? reasons[0] : null)
    return { blocked: there ? there.list : [`None of your aircraft is at ${job.from}, where this job starts.`], canFly: [], fits }
  }

  /** An airport's offers for one day. Kept once worked out, so the board reads the same all day. */
  private board(company: Company, airport: Airport, day: number): Job[] {
    const kept = this.db.prepare('SELECT data FROM boards WHERE company_id = ? AND ident = ? AND day = ?').get(company.id, airport.ident, day)
    if (kept) return JSON.parse(String(kept.data)) as Job[]
    const jobs = generateJobs({ airport, day, seed: company.seed, airports: this.requireWorld().airports.all, reputation: company.reputation, difficulty: company.difficulty })
    this.transaction(() => {
      this.db.prepare('DELETE FROM boards WHERE company_id = ? AND day < ?').run(company.id, day - KEEP_BOARD_DAYS)
      this.db.prepare('INSERT INTO boards (company_id, ident, day, data) VALUES (?, ?, ?, ?)').run(company.id, airport.ident, day, JSON.stringify(jobs))
    })
    return jobs
  }

  /** A job still unfinished long after it was due has failed. True if any did. */
  private failOverdueJobs(company: Company): boolean {
    const limit = this.now() - TUNING.jobs.failAfterDueHours * HOUR_MS
    // Only jobs the player holds can run out of time. A hired pilot's flight always lands, late or not.
    const overdue = this.jobs(company).filter((job) => isOpen(job) && job.flownBy === 'player' && job.dueBy < limit)
    let current = company
    for (const job of overdue) current = this.closeJob(current, { ...job, status: 'failed' }, TUNING.settlement.reputation.failed)
    return overdue.length > 0
  }

  /** Ends a job without a flight: saves it, frees its aircraft and changes the company's reputation, together. */
  private closeJob(company: Company, job: Job, reputationDelta: number): Company {
    const next = { ...company, reputation: clampReputation(company.reputation + reputationDelta) }
    this.transaction(() => {
      this.saveJob(company, job)
      const aircraft = this.aircraft(company).find((candidate) => candidate.id === job.aircraftId)
      if (aircraft) this.saveAircraft(company, { ...aircraft, status: 'available', assignedTo: null })
      this.saveCompany(next)
    })
    return next
  }

  /** The aircraft the company has now, in the order they joined. */
  private fleetOf(company: Company): CompanyAircraft[] {
    return this.aircraft(company).filter((aircraft) => aircraft.returnedAt === undefined)
  }

  /**
   * Brings the company up to date: whatever fell due since it was last worked out is posted, with the records it
   * changes, in one go. Returns the company as it now stands.
   */
  private current(): Company {
    const company = this.requireCompany()
    const now = this.now()
    if (company.clock.pausedAt !== null || now <= company.clock.settledThrough) return company
    const world = this.world
    const everTaken = new Set(this.jobs(company).map((job) => job.id))
    const result = advance(
      { company, loans: this.loans(company), aircraft: this.aircraft(company), staff: this.staff(company), jobs: this.jobs(company).filter(isOpen) },
      now,
      world && {
        airport: (ident) => world.airports.get(ident),
        offers: (ident, at, asItStands) => {
          const airport = world.airports.get(ident)
          return airport ? this.board(asItStands, airport, dayOf(at)).filter((job) => job.expiresAt > at && !everTaken.has(job.id)) : []
        }
      }
    )
    const ledger = this.ledger(company)
    this.transaction(() => {
      for (const entry of result.entries) post(ledger, entry, this.newId)
      for (const loan of result.state.loans) this.saveLoan(company, loan)
      for (const aircraft of result.state.aircraft) this.saveAircraft(company, aircraft)
      for (const pilot of result.state.staff ?? []) this.saveStaff(company, pilot)
      for (const job of result.state.jobs ?? []) this.saveJob(company, job)
      for (const settlement of result.settlements) {
        this.db
          .prepare('INSERT OR IGNORE INTO settlements (company_id, flight_id, at, data) VALUES (?, ?, ?, ?)')
          .run(company.id, settlement.flightId, settlement.at, JSON.stringify(settlement))
      }
      this.saveCompany(result.state.company)
    })
    if (result.changed) this.happened = true
    return result.state.company
  }

  /** Everyone the company has hired, in the order they joined, including those who have left. */
  private staff(company: Company): StaffPilot[] {
    return this.db
      .prepare('SELECT data FROM staff WHERE company_id = ? ORDER BY rowid')
      .all(company.id)
      .map((row) => JSON.parse(String(row.data)) as StaffPilot)
  }

  private saveStaff(company: Company, pilot: StaffPilot): void {
    this.db
      .prepare('INSERT INTO staff (id, company_id, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
      .run(pilot.id, company.id, JSON.stringify(pilot))
  }

  private saveLoan(company: Company, loan: Loan): void {
    this.db
      .prepare('INSERT INTO loans (id, company_id, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
      .run(loan.id, company.id, JSON.stringify(loan))
  }

  private aircraft(company: Company): CompanyAircraft[] {
    return this.db
      .prepare('SELECT data FROM aircraft WHERE company_id = ? ORDER BY rowid')
      .all(company.id)
      .map((row) => JSON.parse(String(row.data)) as CompanyAircraft)
  }

  private saveAircraft(company: Company, aircraft: CompanyAircraft): void {
    this.db
      .prepare('INSERT INTO aircraft (id, company_id, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
      .run(aircraft.id, company.id, JSON.stringify(aircraft))
  }

  private typeOf(aircraft: CompanyAircraft): AircraftType {
    const type = aircraftType(aircraft.typeId)
    if (!type) throw new Error(`This version of Journeys doesn't know the aircraft type "${aircraft.typeId}".`)
    return type
  }

  /** Every job the company has taken, newest first. Offers nobody took are never stored. */
  private jobs(company: Company): Job[] {
    return this.db
      .prepare('SELECT data FROM jobs WHERE company_id = ? ORDER BY accepted_at DESC, rowid DESC')
      .all(company.id)
      .map((row) => JSON.parse(String(row.data)) as Job)
  }

  private saveJob(company: Company, job: Job): void {
    this.db
      .prepare(
        `INSERT INTO jobs (company_id, id, status, accepted_at, data) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(company_id, id) DO UPDATE SET status = excluded.status, data = excluded.data`
      )
      .run(company.id, job.id, job.status, job.acceptedAt ?? this.now(), JSON.stringify(job))
  }

  private requireWorld(): CompanyWorld {
    if (!this.world) throw new Error('The job board needs the airport list, which is not loaded.')
    return this.world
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
