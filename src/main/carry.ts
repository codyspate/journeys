import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ACCOUNTS } from '../core/carry/accounts'
import { type CapacityReading, capacityFrom, withCapacity } from '../core/carry/capacity'
import { AIRCRAFT_TYPES, aircraftType, typeForTitle } from '../core/carry/catalog'
import { cabinEvents, clampComfort, comfortFor } from '../core/carry/comfort'
import { fitProblems, jobLoadLb } from '../core/carry/fit'
import { dayOf, generateJobs } from '../core/carry/jobs'
import { balanceSheet, cashCents, type EntryDraft, incomeStatement, type LedgerStore, post, reverse } from '../core/carry/ledger'
import { type ReputationEvent, reputationAt } from '../core/carry/reputation'
import { flightCostKeys, letOff, letOffKind, letOffText, partySummary, type ReputationChange, settleFlight } from '../core/carry/settle'
import { TUNING } from '../core/carry/tuning'
import { distanceNm } from '../core/recorder'
import { airframeKey, splitAirframeKey } from '../shared/airframe'
import type {
  AircraftType,
  Books,
  CabinReading,
  Capacity,
  Carrier,
  CarryAircraft,
  CarryView,
  EntryLine,
  FlightReport,
  FlightsAccount,
  Job,
  JournalEntry,
  OfferView,
  Party,
  PartyView
} from '../shared/carry'
import type { Airport } from '../shared/journey'
import type { AircraftClass, LandingRecord, LogbookFlight, TelemetrySample } from '../shared/logbook'

const SCHEMA_VERSION = 1
const ENTRIES_SHOWN = 200
const HISTORY_SHOWN = 30
const REPORTS_SHOWN = 10
const HOUR_MS = 3_600_000
/** Day's offers older than this are cleared out. They can always be worked out again. */
const KEEP_BOARD_DAYS = 2

/** What carrying reads from the rest of Journeys: airports, the Hangar, the logbook and the Journeys. It never writes to them. */
export interface CarryWorld {
  airports: { all: Airport[]; get(ident: string): Airport | undefined; nearest(lat: number, lon: number, withinNm: number): Airport | null }
  /** The aircraft in the Hangar, with where each is parked. */
  airframes(): { key: string; name: string; location: string | null }[]
  /** Every flight in one aircraft, newest first. */
  flightsFor(airframeKey: string): LogbookFlight[]
  samples(flightId: string): TelemetrySample[]
  /** For each Journey still under way: where its next leg starts and goes. */
  /** The next stop of each Journey being flown, with every stop still ahead on it. */
  nextStops(): { journeyId: string; journeyName: string; from: string; to: { ident: string; name: string; lat: number; lon: number }; ahead: string[] }[]
}

const isOpen = (party: Party) => party.status === 'open'

/**
 * The ledger in carrying.db. Entries can only be added: the database itself refuses to change or delete a ledger
 * row, and refuses a second entry with the same idempotency key.
 */
class SqliteLedger implements LedgerStore {
  constructor(private readonly db: DatabaseSync) {}

  byId(id: string): JournalEntry | null {
    return this.read('SELECT * FROM ledger_entries WHERE id = ?', id)[0] ?? null
  }

  byKey(idempotencyKey: string): JournalEntry | null {
    return this.read('SELECT * FROM ledger_entries WHERE idempotency_key = ?', idempotencyKey)[0] ?? null
  }

  reversalOf(id: string): JournalEntry | null {
    return this.read('SELECT * FROM ledger_entries WHERE reverses = ?', id)[0] ?? null
  }

  append(entry: JournalEntry): void {
    this.db
      .prepare('INSERT INTO ledger_entries (id, posted_at, idempotency_key, memo, source, reverses) VALUES (?, ?, ?, ?, ?, ?)')
      .run(entry.id, entry.postedAt, entry.idempotencyKey, entry.memo, JSON.stringify(entry.source), entry.reverses ?? null)
    const insertLine = this.db.prepare('INSERT INTO ledger_lines (entry_id, line, account, amount_cents, aircraft_id) VALUES (?, ?, ?, ?, ?)')
    entry.lines.forEach((line, index) => insertLine.run(entry.id, index, line.account, line.amountCents, line.aircraftId ?? null))
  }

  entries(): JournalEntry[] {
    return this.read('SELECT * FROM ledger_entries ORDER BY seq')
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
 * Everything carrying passengers and cargo stores, in its own carrying.db next to the logbook. Nothing here is
 * opened, and the file is not created, until the setting is first turned on.
 */
export class CarryService {
  private readonly db: DatabaseSync
  private readonly ledger: SqliteLedger

  constructor(
    path: string,
    private readonly world: CarryWorld,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = randomUUID
  ) {
    mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 2000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS carrier (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ledger_entries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        posted_at INTEGER NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        memo TEXT NOT NULL,
        source TEXT NOT NULL,
        reverses TEXT UNIQUE REFERENCES ledger_entries(id)
      );
      CREATE TABLE IF NOT EXISTS ledger_lines (
        entry_id TEXT NOT NULL REFERENCES ledger_entries(id),
        line INTEGER NOT NULL,
        account TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents != 0),
        aircraft_id TEXT,
        PRIMARY KEY (entry_id, line)
      );
      CREATE TABLE IF NOT EXISTS aircraft (airframe_key TEXT PRIMARY KEY, type_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS capacity (airframe_key TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS parties (id TEXT PRIMARY KEY, status TEXT NOT NULL, accepted_at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reports (flight_id TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS boards (ident TEXT NOT NULL, day INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (ident, day));
      CREATE TABLE IF NOT EXISTS reputation (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        ident TEXT NOT NULL,
        lat REAL NOT NULL,
        lon REAL NOT NULL,
        delta REAL NOT NULL,
        why TEXT NOT NULL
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
      throw new Error('Your passengers and cargo records were saved by a newer version of Journeys. Update Journeys to open them.')
    }
    if (version < SCHEMA_VERSION) this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    this.ledger = new SqliteLedger(this.db)
  }

  /** The record made the first time carrying is used. Flights before it are none of its business. */
  carrier(): Carrier {
    const row = this.db.prepare('SELECT data FROM carrier ORDER BY created_at LIMIT 1').get()
    if (row) return JSON.parse(String(row.data)) as Carrier
    const carrier: Carrier = { id: this.newId(), createdAt: this.now(), seed: this.newId() }
    this.db.prepare('INSERT INTO carrier (id, created_at, data) VALUES (?, ?, ?)').run(carrier.id, carrier.createdAt, JSON.stringify(carrier))
    return carrier
  }

  /** What the pilot weighs, for loading aircraft and checking loads from now on. Flights already worked out stay as they are. */
  setPilotWeight(pilotLb: number): void {
    const carrier = this.carrier()
    const [lightest, heaviest] = TUNING.settlement.pilotLbRange
    if (!Number.isFinite(pilotLb) || pilotLb < lightest || pilotLb > heaviest) throw new Error(`Enter a pilot weight between ${lightest} and ${heaviest} lb.`)
    this.db.prepare('UPDATE carrier SET data = ? WHERE id = ?').run(JSON.stringify({ ...carrier, pilotLb: Math.round(pilotLb) }), carrier.id)
  }

  /** Says what kind of aircraft a Hangar aircraft is, so the app knows what it can carry. */
  setAircraftType(key: string, typeId: string): void {
    if (!aircraftType(typeId)) throw new Error('Choose what kind of aircraft this is.')
    if (!this.world.airframes().some((airframe) => airframe.key === key)) throw new Error("That aircraft isn't in your Hangar any more.")
    this.db.prepare('INSERT INTO aircraft (airframe_key, type_id) VALUES (?, ?) ON CONFLICT(airframe_key) DO UPDATE SET type_id = excluded.type_id').run(key, typeId)
  }

  /**
   * Keeps what the sim says an aircraft can carry, read with it loaded and parked. A reading that says nothing useful
   * leaves the last one in place. True when what is kept changed.
   */
  measure(key: string, reading: CapacityReading): boolean {
    if (!this.world.airframes().some((airframe) => airframe.key === key)) return false
    const capacity = capacityFrom(reading, this.carrier().pilotLb ?? TUNING.settlement.pilotLb, this.now())
    if (!capacity) return false
    const before = this.capacityOf(key)
    this.db.prepare('INSERT INTO capacity (airframe_key, data) VALUES (?, ?) ON CONFLICT(airframe_key) DO UPDATE SET data = excluded.data').run(key, JSON.stringify(capacity))
    return before?.seats !== capacity.seats || before?.maxPayloadLb !== capacity.maxPayloadLb
  }

  books(): Books {
    const entries = this.ledger.entries()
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

  /** Everything the Passengers and cargo page shows, for one Hangar aircraft: the one named, or the best guess. */
  view(preferredKey?: string | null): CarryView {
    const carrier = this.carrier()
    this.closeOverdue()
    const now = this.now()
    const aircraft = this.aircraft()
    const parties = this.parties()
    const open = parties.filter(isOpen)
    const selected =
      aircraft.find((candidate) => candidate.key === preferredKey) ??
      aircraft.find((candidate) => open.some((party) => party.airframeKey === candidate.key)) ??
      aircraft.find((candidate) => candidate.location !== null) ??
      aircraft[0] ??
      null
    const airport = selected?.location ? this.world.airports.get(selected.location) : undefined
    const type = selected ? this.fitType(selected) : null
    const reputation = airport ? this.reputationAt(airport) : TUNING.reputation.starting
    const next = airport ? (this.world.nextStops().find((stop) => stop.from === airport.ident) ?? null) : null
    const withIt = selected ? open.filter((party) => party.airframeKey === selected.key && party.at === (selected.location ?? '')) : []
    const room = type ? this.room(type, withIt) : null
    const taken = new Set(parties.map((party) => party.id))
    const name = (ident: string) => this.world.airports.get(ident)?.name ?? ident

    const offers: OfferView[] =
      airport && selected
        ? this.board(carrier, airport, dayOf(now), reputation)
            .filter((job) => job.expiresAt > now && !taken.has(job.id))
            .map((job) => {
              const to = this.world.airports.get(job.to)
              const { blocked, fits } = this.whyNot(job, selected, type, airport, to, reputation, room)
              return {
                job,
                fromName: airport.name,
                toName: name(job.to),
                ...(job.onwardTo ? { onwardName: name(job.onwardTo) } : {}),
                blocked,
                fits,
                offRouteNm: next && to ? Math.round(distanceNm(to.lat, to.lon, next.to.lat, next.to.lon)) : null,
                toAt: to ? { lat: to.lat, lon: to.lon } : null
              }
            })
        : []

    return {
      balanceCents: cashCents(this.ledger.entries()),
      pilotLb: carrier.pilotLb ?? TUNING.settlement.pilotLb,
      aircraft,
      types: [...AIRCRAFT_TYPES],
      selected,
      here: airport ? { ident: airport.ident, name: airport.name, reputation, lat: airport.lat, lon: airport.lon } : null,
      nextStop: next ? { ident: next.to.ident, name: next.to.name, journeyId: next.journeyId, journeyName: next.journeyName, lat: next.to.lat, lon: next.to.lon, ahead: next.ahead } : null,
      room,
      parties: open.map((party) => this.show(party, aircraft, now)),
      offers,
      reports: this.db
        .prepare('SELECT data FROM reports ORDER BY at DESC LIMIT ?')
        .all(REPORTS_SHOWN)
        .map((row) => JSON.parse(String(row.data)) as FlightReport),
      history: parties
        .filter((party) => !isOpen(party))
        .sort((a, b) => (b.result?.at ?? 0) - (a.result?.at ?? 0))
        .slice(0, HISTORY_SHOWN)
        .map((party) => this.show(party, aircraft, now))
    }
  }

  /** Agrees to carry what is on offer, in one Hangar aircraft parked where the offer is. */
  take(jobId: string, key: string): void {
    const carrier = this.carrier()
    const now = this.now()
    const aircraft = this.aircraft().find((candidate) => candidate.key === key)
    if (!aircraft) throw new Error("That aircraft isn't in your Hangar any more.")
    const airport = aircraft.location ? this.world.airports.get(aircraft.location) : undefined
    if (!airport) throw new Error(`${aircraft.name} isn't parked at an airport Journeys knows, so there is nobody to take.`)
    const reputation = this.reputationAt(airport)
    const job = this.board(carrier, airport, dayOf(now), reputation).find((offer) => offer.id === jobId && offer.expiresAt > now)
    if (!job || this.db.prepare('SELECT 1 FROM parties WHERE id = ?').get(jobId)) throw new Error("That isn't on offer any more.")
    const type = this.fitType(aircraft)
    const withIt = this.parties().filter((party) => isOpen(party) && party.airframeKey === key && party.at === airport.ident)
    const { blocked } = this.whyNot(job, aircraft, type, airport, this.world.airports.get(job.to), reputation, type ? this.room(type, withIt) : null)
    if (blocked.length > 0) throw new Error(blocked[0])
    this.saveParty({ id: job.id, job, airframeKey: key, acceptedAt: now, at: airport.ident, flown: false, status: 'open', comfort: TUNING.comfort.starting, comfortLines: [], flightIds: [] })
  }

  /** Lets a party off where they are, or gives up on one never flown. What that means is worked out from where they are. */
  letOff(partyId: string): void {
    const party = this.parties().find((candidate) => candidate.id === partyId && isOpen(candidate))
    if (!party) throw new Error("They aren't with you any more.")
    this.finish(party, false)
  }

  /** The load the parties with an aircraft add up to, for putting into the sim. null when nobody is with it. */
  loadFor(key: string): { passengers: number; cargoLb: number; name: string } | null {
    const aircraft = this.aircraft().find((candidate) => candidate.key === key)
    if (!aircraft) return null
    const withIt = this.parties().filter((party) => isOpen(party) && party.airframeKey === key && party.at === (aircraft.location ?? ''))
    if (withIt.length === 0) return null
    return { passengers: withIt.reduce((sum, party) => sum + party.job.passengers, 0), cargoLb: withIt.reduce((sum, party) => sum + party.job.cargoLb, 0), name: aircraft.name }
  }

  /**
   * Works out what a finished flight means and books it, all in one go. A flight still going, one that never took
   * off, a crash, and a flight cut short by anything else are all treated as never flown: null, and nothing changes.
   * Calling this again for the same flight changes nothing.
   */
  recordFlight(flight: LogbookFlight, key?: string | null): FlightReport | null {
    const carrier = this.carrier()
    const flown = flight.aircraft ? airframeKey(flight.aircraft.title, flight.aircraft.livery) : key
    if (!flown || flight.startedAt < carrier.createdAt) return null
    if (flight.status !== 'complete' || (flight.takeoffAt === null && !flight.startedAirborne)) return null
    if (flight.extras?.crashedAt !== undefined) return null
    const settled = this.report(flight.id)
    if (settled) return settled

    const samples = this.world.samples(flight.id)
    // A crash the recorder missed but the samples show is still a crash.
    if (samples.some((sample) => sample.crashed || sample.crashFlag)) return null
    const earlier = this.world.flightsFor(flown).find((other) => other.id !== flight.id && other.startedAt < flight.startedAt)
    const result = settleFlight({
      flight,
      samples,
      airframeKey: flown,
      type: this.typeOf(flown),
      parties: this.parties().filter((party) => isOpen(party) && party.airframeKey === flown),
      pilotLb: carrier.pilotLb,
      previousFuelEndGal: earlier && earlier.startedAt >= carrier.createdAt ? earlier.fuelEndGal : null,
      airportAt: (point) => (point ? this.world.airports.nearest(point.lat, point.lon, TUNING.settlement.atAirportNm) : null)
    })
    this.transaction(() => {
      for (const entry of result.entries) post(this.ledger, entry, this.newId)
      for (const party of result.parties) this.saveParty(party)
      this.remember(result.reputation, result.report.at)
      this.db.prepare('INSERT INTO reports (flight_id, at, data) VALUES (?, ?, ?)').run(flight.id, result.report.at, JSON.stringify(result.report))
    })
    return result.report
  }

  report(flightId: string): FlightReport | null {
    const row = this.db.prepare('SELECT data FROM reports WHERE flight_id = ?').get(flightId)
    return row ? (JSON.parse(String(row.data)) as FlightReport) : null
  }

  /** Why a flight can't be deleted from the logbook, or null when it can: one that carried somebody is part of their story and the books. */
  whyKeepFlight(flightId: string): string | null {
    const carried = this.parties().some((party) => party.flightIds.includes(flightId))
    return carried ? "This flight carried passengers or cargo, so it stays in the logbook: their fare and your name are built on it." : null
  }

  /** A flight was deleted from the logbook: what it cost is put back, by reversal, and its report goes. */
  forgetFlight(flightId: string): void {
    if (this.whyKeepFlight(flightId)) return
    this.transaction(() => {
      for (const key of flightCostKeys(flightId)) {
        const entry = this.ledger.byKey(key)
        if (entry) reverse(this.ledger, entry.id, { postedAt: this.now(), memo: `Flight deleted from the logbook: ${entry.memo}` }, this.newId)
      }
      this.db.prepare('DELETE FROM reports WHERE flight_id = ?').run(flightId)
    })
  }

  /** What a set of flights earned and cost between them, for a Journey. */
  account(flightIds: string[]): FlightsAccount {
    const ids = new Set(flightIds)
    let earnedCents = 0
    let costCents = 0
    const flights = new Set<string>()
    for (const entry of this.ledger.entries()) {
      const flightId = entry.source.flightId
      if (!flightId || !ids.has(flightId)) continue
      flights.add(flightId)
      for (const line of entry.lines) {
        const account = ACCOUNTS.find((candidate) => candidate.code === line.account)
        if (account?.kind === 'revenue') earnedCents -= line.amountCents
        if (account?.kind === 'expense') costCents += line.amountCents
      }
    }
    for (const id of ids) if (this.report(id)) flights.add(id)
    return {
      earnedCents,
      costCents,
      flights: flights.size,
      carried: this.parties()
        .filter((party) => !isOpen(party) && party.flightIds.some((id) => ids.has(id)))
        .map((party) => ({ summary: `${partySummary(party.job)} from ${party.job.from}`, reason: party.job.reason, fareCents: party.result?.fareCents ?? 0, status: party.status }))
    }
  }

  /** Who a flight carried, in a sentence each, for the logbook. */
  carriedOn(flightId: string): string[] {
    return this.parties()
      .filter((party) => party.flightIds.includes(flightId))
      .map((party) => `${partySummary(party.job)} from ${party.job.from}. ${party.job.reason}`)
  }

  /** How the people and cargo aboard are finding a flight that is still going. null when nobody is aboard. */
  cabin(key: string | null, originIdent: string | null, samples: TelemetrySample[], landings: LandingRecord[], aircraftClass: AircraftClass): CabinReading | null {
    if (!key) return null
    const aboard = this.parties().filter((party) => isOpen(party) && party.airframeKey === key && party.at === (originIdent ?? ''))
    if (aboard.length === 0) return null
    const events = cabinEvents(samples, landings, aircraftClass)
    return {
      parties: aboard.map((party) => {
        const felt = comfortFor(events, party.job.nature)
        const worst = [...felt.lines].sort((a, b) => a.points - b.points)[0]
        return { partyId: party.id, summary: partySummary(party.job), comfort: clampComfort(party.comfort + felt.delta), worst: worst && worst.points < 0 ? worst.label : null }
      })
    }
  }

  close(): void {
    this.db.close()
  }

  /** The aircraft's kind, with the seats and load the sim gave where it has been read. null with no kind known. */
  private typeOf(key: string): AircraftType | null {
    const row = this.db.prepare('SELECT type_id FROM aircraft WHERE airframe_key = ?').get(key)
    const type = (row ? aircraftType(String(row.type_id)) : typeForTitle(splitAirframeKey(key)[0])) ?? null
    return type ? withCapacity(type, this.capacityOf(key), type.name) : null
  }

  /** What offers are fitted to: the kind, or failing that what the sim said the aircraft carries. */
  private fitType(aircraft: CarryAircraft): AircraftType | null {
    return withCapacity(aircraft.typeId ? (aircraftType(aircraft.typeId) ?? null) : null, aircraft.capacity, aircraft.name)
  }

  private capacityOf(key: string): Capacity | null {
    const row = this.db.prepare('SELECT data FROM capacity WHERE airframe_key = ?').get(key)
    return row ? (JSON.parse(String(row.data)) as Capacity) : null
  }

  private aircraft(): CarryAircraft[] {
    const chosen = new Map(this.db.prepare('SELECT airframe_key, type_id FROM aircraft').all().map((row) => [String(row.airframe_key), String(row.type_id)]))
    return this.world.airframes().map((airframe) => {
      const own = aircraftType(chosen.get(airframe.key) ?? '')
      const type = own ?? typeForTitle(splitAirframeKey(airframe.key)[0])
      return {
        key: airframe.key,
        name: airframe.name,
        location: airframe.location,
        locationName: airframe.location ? (this.world.airports.get(airframe.location)?.name ?? null) : null,
        typeId: type?.id ?? null,
        typeName: type?.name ?? null,
        typeGuessed: !own && Boolean(type),
        capacity: this.capacityOf(airframe.key)
      }
    })
  }

  private room(type: AircraftType, withIt: Party[]): { seats: number; payloadLb: number } {
    return {
      seats: type.seats - withIt.reduce((sum, party) => sum + party.job.passengers, 0),
      payloadLb: type.maxPayloadLb - withIt.reduce((sum, party) => sum + jobLoadLb(party.job), 0)
    }
  }

  /** Why an offer can't be taken in an aircraft right now, in plain words, and whether the aircraft could carry it at all. */
  private whyNot(job: Job, aircraft: CarryAircraft, type: AircraftType | null, from: Airport, to: Airport | undefined, reputation: number, room: { seats: number; payloadLb: number } | null): { blocked: string[]; fits: boolean } {
    if (!type) return { blocked: [`Say what kind of aircraft ${aircraft.name} is, above, so Journeys knows what it can carry.`], fits: true }
    const n = (value: number) => Math.round(value).toLocaleString('en-US')
    const blocked: string[] = []
    if (reputation < job.minReputation) blocked.push(`This needs someone better known here: ${job.minReputation} out of 100. You are at ${reputation}.`)
    const problems = fitProblems(job, type, from, to)
    blocked.push(...problems.map((problem) => problem.message))
    if (problems.length === 0 && room) {
      if (job.passengers > room.seats) blocked.push(room.seats <= 0 ? 'Every seat is taken by the parties already with you.' : `Only ${room.seats} seat${room.seats === 1 ? ' is' : 's are'} left with the parties already with you.`)
      else if (jobLoadLb(job) > room.payloadLb) blocked.push(`This weighs ${n(jobLoadLb(job))} lb, and ${n(Math.max(0, room.payloadLb))} lb is left with the parties already with you.`)
    }
    return { blocked, fits: problems.length === 0 }
  }

  private show(party: Party, aircraft: CarryAircraft[], now: number): PartyView {
    const name = (ident: string) => this.world.airports.get(ident)?.name ?? ident
    const its = aircraft.find((candidate) => candidate.key === party.airframeKey)
    const to = this.world.airports.get(party.job.to)
    return {
      party,
      toAt: to ? { lat: to.lat, lon: to.lon } : null,
      fromName: name(party.job.from),
      toName: name(party.job.to),
      atName: party.at ? name(party.at) : 'Away from any airport',
      aircraftName: its?.name ?? splitAirframeKey(party.airframeKey)[0],
      withAircraft: Boolean(its) && (its!.location ?? '') === party.at,
      letOff: isOpen(party) ? letOffText(letOffKind(party, this.world.airports.get(party.at), this.world.airports.get(party.job.to), now), party) : null
    }
  }

  private finish(party: Party, gaveUpWaiting: boolean): void {
    const now = this.now()
    const result = letOff(party, this.world.airports.get(party.at), this.world.airports.get(party.job.to), now, gaveUpWaiting)
    this.transaction(() => {
      for (const entry of result.entries) post(this.ledger, entry, this.newId)
      this.saveParty(result.party)
      this.remember(result.reputation, now)
    })
  }

  /** A party still not where they were going long after they needed to be stops waiting, as if let off where they are. */
  private closeOverdue(): void {
    const limit = this.now() - TUNING.jobs.giveUpAfterDueHours * HOUR_MS
    for (const party of this.parties()) if (isOpen(party) && party.job.dueBy < limit) this.finish(party, true)
  }

  private reputationEvents(): ReputationEvent[] {
    return this.db
      .prepare('SELECT at, ident, lat, lon, delta, why FROM reputation ORDER BY seq')
      .all()
      .map((row) => ({ at: Number(row.at), ident: String(row.ident), lat: Number(row.lat), lon: Number(row.lon), delta: Number(row.delta), why: String(row.why) }))
  }

  private reputationAt(airport: Airport): number {
    return reputationAt(this.reputationEvents(), airport)
  }

  private remember(changes: ReputationChange[], at: number): void {
    const insert = this.db.prepare('INSERT INTO reputation (at, ident, lat, lon, delta, why) VALUES (?, ?, ?, ?, ?, ?)')
    for (const change of changes) {
      const airport = this.world.airports.get(change.ident)
      if (airport) insert.run(at, airport.ident, airport.lat, airport.lon, change.delta, change.why)
    }
  }

  /** An airport's offers for one day. Kept once worked out, so the list reads the same all day. */
  private board(carrier: Carrier, airport: Airport, day: number, reputation: number): Job[] {
    const kept = this.db.prepare('SELECT data FROM boards WHERE ident = ? AND day = ?').get(airport.ident, day)
    if (kept) return JSON.parse(String(kept.data)) as Job[]
    const jobs = generateJobs({ airport, day, seed: carrier.seed, airports: this.world.airports.all, reputation })
    this.transaction(() => {
      this.db.prepare('DELETE FROM boards WHERE day < ?').run(day - KEEP_BOARD_DAYS)
      this.db.prepare('INSERT INTO boards (ident, day, data) VALUES (?, ?, ?)').run(airport.ident, day, JSON.stringify(jobs))
    })
    return jobs
  }

  /** Every party ever taken, newest first. Offers nobody took are never stored. */
  private parties(): Party[] {
    return this.db
      .prepare('SELECT data FROM parties ORDER BY accepted_at DESC, rowid DESC')
      .all()
      .map((row) => JSON.parse(String(row.data)) as Party)
  }

  private saveParty(party: Party): void {
    this.db
      .prepare('INSERT INTO parties (id, status, accepted_at, data) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data')
      .run(party.id, party.status, party.acceptedAt, JSON.stringify(party))
  }

  /** Posts an entry on its own. For tests and repairs: everything else posts inside the change it belongs to. */
  post(draft: EntryDraft): { entry: JournalEntry; posted: boolean } {
    return this.transaction(() => post(this.ledger, draft, this.newId))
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
