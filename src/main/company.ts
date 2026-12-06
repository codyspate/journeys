import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ACCOUNTS } from '../core/company/accounts'
import { AIRCRAFT_TYPES, aircraftType, typeForTitle } from '../core/company/catalog'
import { fitProblems } from '../core/company/fit'
import { dayOf, generateJobs } from '../core/company/jobs'
import { balanceSheet, cashCents, type EntryDraft, incomeStatement, type LedgerStore, post, reverse } from '../core/company/ledger'
import { pauseClock, resumeClock } from '../core/company/mode'
import { settleFlight } from '../core/company/settle'
import { checkSetup, startCompany, startingMoney } from '../core/company/setup'
import { TUNING } from '../core/company/tuning'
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
  FleetView,
  FlightSettlement,
  Job,
  JobBoard,
  JournalEntry,
  Loan,
  StartingMoney
} from '../shared/company'
import type { Airport } from '../shared/journey'
import type { LogbookFlight, TelemetrySample } from '../shared/logbook'

const SCHEMA_VERSION = 2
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
      if (skipped > 0) for (const job of this.jobs(company).filter(isOpen)) this.saveJob(company, { ...job, dueBy: job.dueBy + skipped })
    })
  }

  // ---- Fleet ----

  fleet(): FleetView {
    const company = this.requireCompany()
    const world = this.requireWorld()
    const hangar = world.airframes()
    const fleet = this.aircraft(company).filter((aircraft) => aircraft.returnedAt === undefined)
    const taken = new Set(fleet.map((aircraft) => aircraft.airframeKey))
    return {
      aircraft: fleet.map((aircraft) => ({
        aircraft,
        type: this.typeOf(aircraft),
        airframeName: hangar.find((airframe) => airframe.key === aircraft.airframeKey)?.name ?? null,
        locationName: world.airports.get(aircraft.location)?.name ?? null
      })),
      types: [...AIRCRAFT_TYPES],
      candidates: hangar
        .filter((airframe) => !taken.has(airframe.key))
        .map((airframe) => ({
          airframeKey: airframe.key,
          name: airframe.name,
          location: airframe.location,
          locationName: airframe.location ? (world.airports.get(airframe.location)?.name ?? null) : null,
          suggestedTypeId: typeForTitle(splitAirframeKey(airframe.key)[0])?.id ?? null
        }))
    }
  }

  /** Rents a company aircraft that the player flies as one of their Hangar aircraft. It costs nothing until it flies. */
  rentAircraft(key: string, typeId: string): FleetView {
    const company = this.requireCompany()
    const type = aircraftType(typeId)
    if (!type) throw new Error('Choose what type of aircraft this is.')
    const airframe = this.requireWorld()
      .airframes()
      .find((candidate) => candidate.key === key)
    if (!airframe) throw new Error("That aircraft isn't in your Hangar any more.")
    const current = this.aircraft(company).find((aircraft) => aircraft.returnedAt === undefined)
    if (current) throw new Error(`The company can have one aircraft for now. Hand back ${current.registration} first.`)
    const aircraft: CompanyAircraft = {
      id: this.newId(),
      typeId: type.id,
      airframeKey: key,
      registration: airframe.name,
      ownership: { kind: 'rented', hourlyCents: type.hourlyRentCents },
      location: airframe.location ?? '',
      hours: 0,
      hoursSinceInspection: 0,
      condition: 100,
      status: 'available',
      assignedTo: null,
      busyUntil: null,
      joinedAt: this.now()
    }
    this.saveAircraft(company, aircraft)
    return this.fleet()
  }

  /** Hands a rented aircraft back. Its flights and costs stay in the books. */
  returnAircraft(aircraftId: string): FleetView {
    const company = this.requireCompany()
    const aircraft = this.aircraft(company).find((candidate) => candidate.id === aircraftId && candidate.returnedAt === undefined)
    if (!aircraft) throw new Error("That aircraft isn't in the fleet.")
    if (aircraft.ownership.kind !== 'rented') throw new Error('Only a rented aircraft can be handed back.')
    if (this.jobs(company).some((job) => isOpen(job) && job.aircraftId === aircraft.id)) throw new Error('This aircraft has a job in hand. Finish it or give it up first.')
    this.saveAircraft(company, { ...aircraft, status: 'available', assignedTo: null, returnedAt: this.now() })
    return this.fleet()
  }

  // ---- Jobs ----

  jobBoard(): JobBoard {
    let company = this.requireCompany()
    if (this.failOverdueJobs(company)) company = this.requireCompany()
    const world = this.requireWorld()
    const now = this.now()
    const jobs = this.jobs(company)
    const aircraft = this.activeAircraft(company)
    const open = jobs.find(isOpen) ?? null
    const known = new Set(jobs.map((job) => job.id))
    const name = (ident: string) => world.airports.get(ident)?.name ?? ident
    const show = (job: Job, blocked: string[] = []): BoardJob => ({ job, fromName: name(job.from), toName: name(job.to), blocked })

    const idents = [...new Set([aircraft?.location ?? '', company.homeBase].filter((ident) => ident !== ''))]
    return {
      active: open ? show(open) : null,
      airports: idents.flatMap((ident) => {
        const airport = world.airports.get(ident)
        if (!airport) return []
        const offers = this.board(company, airport, dayOf(now)).filter((job) => job.expiresAt > now && !known.has(job.id))
        return [{ ident: airport.ident, name: airport.name, jobs: offers.map((job) => show(job, this.blocked(company, job, aircraft, open))) }]
      }),
      history: jobs
        .filter((job) => !isOpen(job))
        .slice(0, HISTORY_SHOWN)
        .map((job) => show(job)),
      settlements: this.db
        .prepare('SELECT data FROM settlements WHERE company_id = ? ORDER BY at DESC LIMIT ?')
        .all(company.id, SETTLEMENTS_SHOWN)
        .map((row) => JSON.parse(String(row.data)) as FlightSettlement),
      reputation: company.reputation
    }
  }

  /** The job accepted or under way, with the aircraft it is on. null when there is none. */
  jobInHand(): { job: Job; aircraft: CompanyAircraft } | null {
    const company = this.company()
    if (!company) return null
    const job = this.jobs(company).find(isOpen)
    const aircraft = job && this.aircraft(company).find((candidate) => candidate.id === job.aircraftId)
    return job && aircraft ? { job, aircraft } : null
  }

  /** Takes a job off the board for the company's aircraft. */
  acceptJob(jobId: string): JobBoard {
    const company = this.requireCompany()
    const world = this.requireWorld()
    const now = this.now()
    const ident = jobId.split('-').slice(0, -2).join('-')
    const airport = world.airports.get(ident)
    const job = airport ? this.board(company, airport, dayOf(now)).find((offer) => offer.id === jobId && offer.expiresAt > now) : undefined
    if (!job || this.jobs(company).some((taken) => taken.id === jobId)) throw new Error("That job isn't on offer any more.")
    const aircraft = this.activeAircraft(company)
    const [reason] = this.blocked(company, job, aircraft, this.jobs(company).find(isOpen) ?? null)
    if (reason || !aircraft) throw new Error(reason ?? 'Rent an aircraft first.')
    this.transaction(() => {
      this.saveJob(company, { ...job, status: 'accepted', acceptedAt: now, aircraftId: aircraft.id, flownBy: 'player' })
      this.saveAircraft(company, { ...aircraft, status: 'on-job', assignedTo: 'player' })
    })
    return this.jobBoard()
  }

  /** Gives up the job in hand. It costs some reputation and no money. */
  abandonJob(jobId: string): JobBoard {
    const company = this.requireCompany()
    const job = this.jobs(company).find((candidate) => candidate.id === jobId && isOpen(candidate))
    if (!job) throw new Error("That job isn't in hand.")
    this.closeJob(company, { ...job, status: 'abandoned' }, TUNING.settlement.reputation.abandoned)
    return this.jobBoard()
  }

  /**
   * Works out what a finished flight means for the company and books it, all in one go. A flight in an aircraft that
   * isn't the company's, or from before it joined, is none of the company's business and returns null. Calling this
   * again for the same flight changes nothing.
   */
  recordFlight(flight: LogbookFlight, key?: string | null): FlightSettlement | null {
    const company = this.company()
    if (!company || !this.world) return null
    const flown = flight.aircraft ? airframeKey(flight.aircraft.title, flight.aircraft.livery) : key
    const aircraft = this.activeAircraft(company)
    if (!flown || !aircraft || aircraft.airframeKey !== flown || flight.startedAt < aircraft.joinedAt) return null
    if (flight.status === 'in-progress' || (flight.takeoffAt === null && !flight.startedAirborne)) return null
    const settled = this.db.prepare('SELECT data FROM settlements WHERE company_id = ? AND flight_id = ?').get(company.id, flight.id)
    if (settled) return JSON.parse(String(settled.data)) as FlightSettlement

    const world = this.world
    const earlier = world.flightsFor(flown).find((other) => other.id !== flight.id && other.startedAt < flight.startedAt)
    const result = settleFlight({
      flight,
      samples: world.samples(flight.id),
      aircraft,
      type: this.typeOf(aircraft),
      job: this.jobs(company).find((job) => isOpen(job) && job.aircraftId === aircraft.id) ?? null,
      difficulty: company.difficulty,
      pilotLb: company.pilotLb,
      previousFuelEndGal: earlier && earlier.startedAt >= aircraft.joinedAt ? earlier.fuelEndGal : null,
      airportAt: (point) => (point ? world.airports.nearest(point.lat, point.lon, TUNING.settlement.atAirportNm) : null),
      airport: (ident) => world.airports.get(ident)
    })
    const ledger = this.ledger(company)
    this.transaction(() => {
      for (const entry of result.entries) post(ledger, entry, this.newId)
      this.saveAircraft(company, result.aircraft)
      if (result.job) this.saveJob(company, result.job)
      if (result.reputationDelta !== 0) this.saveCompany({ ...company, reputation: clampReputation(company.reputation + result.reputationDelta) })
      this.db
        .prepare('INSERT INTO settlements (company_id, flight_id, at, data) VALUES (?, ?, ?, ?)')
        .run(company.id, flight.id, result.settlement.at, JSON.stringify(result.settlement))
    })
    return result.settlement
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

  /** Why a job on the board can't be accepted right now. Empty when it can. */
  private blocked(company: Company, job: Job, aircraft: CompanyAircraft | null, open: Job | null): string[] {
    if (!aircraft) return ['Rent an aircraft on the Fleet page to take jobs.']
    const reasons: string[] = []
    if (open) reasons.push('You have a job in hand. Finish it or give it up to take another.')
    if (aircraft.location !== job.from) {
      reasons.push(aircraft.location ? `${aircraft.registration} is at ${aircraft.location}, and this job starts at ${job.from}.` : `${aircraft.registration} isn't parked at ${job.from}, where this job starts.`)
    }
    if (company.reputation < job.minReputation) reasons.push(`Needs a reputation of ${job.minReputation}. Yours is ${company.reputation}.`)
    const airports = this.requireWorld().airports
    reasons.push(...fitProblems(job, this.typeOf(aircraft), airports.get(job.from), airports.get(job.to)).map((problem) => problem.message))
    return reasons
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
    const overdue = this.jobs(company).filter((job) => isOpen(job) && job.dueBy < limit)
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

  /** The aircraft the company has now. One, for now. */
  private activeAircraft(company: Company): CompanyAircraft | null {
    return this.aircraft(company).find((aircraft) => aircraft.returnedAt === undefined) ?? null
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
