// Carrying passengers and cargo. See docs/PASSENGERS_AND_CARGO.md.
// All money is integer cents in one currency. All times are UTC epoch milliseconds.

/** The one record that says the player has turned carrying on at some point. */
export interface Carrier {
  id: string
  createdAt: number
  /** For all random draws. */
  seed: string
  /** What the player says their pilot weighs, used for every aircraft and flight. Missing means the standard weight. */
  pilotLb?: number
}

// ---- Ledger ----

export type AccountKind = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'

export interface Account {
  code: string
  name: string
  kind: AccountKind
}

export interface JournalEntry {
  id: string
  postedAt: number
  /** Unique per event, so replaying an event never posts twice. */
  idempotencyKey: string
  memo: string
  source: EntrySource
  /** Debits and credits sum to zero. */
  lines: EntryLine[]
  /** The id of the entry this one undoes. Mistakes are reversed, never edited or deleted. */
  reverses?: string
}

export interface EntryLine {
  /** Account code. */
  account: string
  /** Positive is a debit, negative a credit. Never zero. */
  amountCents: number
  /** The Hangar aircraft it was for, by its key. */
  aircraftId?: string
}

export type EntrySource =
  /** A fare. The flight is the last one the party was on. */
  | { kind: 'party'; partyId: string; flightId: string | null }
  /** What a flight cost. */
  | { kind: 'flight'; flightId: string }

// ---- Statements ----

/** One account on a statement, signed the way that statement reads: what there is, what is owed, earned or spent. */
export interface StatementLine {
  code: string
  name: string
  amountCents: number
}

export interface BalanceSheet {
  asOf: number
  assets: StatementLine[]
  liabilities: StatementLine[]
  /** Retained earnings here includes everything earned and spent so far. */
  equity: StatementLine[]
  totalAssetsCents: number
  totalLiabilitiesCents: number
  totalEquityCents: number
}

export interface IncomeStatement {
  /** null means from the first day. */
  from: number | null
  to: number
  revenue: StatementLine[]
  expenses: StatementLine[]
  totalRevenueCents: number
  totalExpensesCents: number
  netIncomeCents: number
}

export interface Books {
  /** The balance of the Cash account. Never stored on its own. It may be below zero. */
  cashCents: number
  balanceSheet: BalanceSheet
  sinceStart: IncomeStatement
  thisMonth: IncomeStatement
  /** Newest first. */
  entries: JournalEntry[]
  accounts: Account[]
}

// ---- Aircraft ----

/** What the app needs to know about a kind of aircraft to say what it can carry. */
export interface AircraftType {
  id: string
  name: string
  /** Text found in the MSFS aircraft titles that count as this type, lower case. */
  titles: string[]
  /** Passenger seats, not counting the pilot. */
  seats: number
  maxPayloadLb: number
  cruiseKts: number
  rangeNm: number
  fuelGph: number
  fuelType: 'avgas' | 'jet-a'
  minRunwayFt: number
  needsHardRunway: boolean
}

/** What the sim said an aircraft can carry, read while it was parked. Either half may be unknown. */
export interface Capacity {
  at: number
  /** Passenger seats, not counting the pilot. null when the payload stations don't say. */
  seats: number | null
  /** Besides the pilot, with the fuel that was on board. null when the sim's weights didn't add up. */
  maxPayloadLb: number | null
}

// ---- Offers ----

export type JobKind = 'passengers' | 'cargo' | 'charter' | 'bush'

export const JOB_KINDS: Record<JobKind, string> = {
  passengers: 'Passengers',
  cargo: 'Cargo',
  charter: 'Charter',
  bush: 'Bush'
}

/** Who is travelling, which decides what they mind about a flight. */
export type TravellerKind = 'regular' | 'nervous' | 'sightseer' | 'connection' | 'medical'
/** What is being shipped, which decides what it minds. */
export type CargoKind = 'general' | 'fragile' | 'perishable' | 'livestock'
export type Nature = TravellerKind | CargoKind

export const NATURES: Record<Nature, string> = {
  regular: 'Travellers',
  nervous: 'Nervous flyers',
  sightseer: 'Sightseers',
  connection: 'A connection to make',
  medical: 'A medical trip',
  general: 'General freight',
  fragile: 'Fragile freight',
  perishable: 'Perishables',
  livestock: 'Live animals'
}

/** What each kind minds, in a few words, for the offer list. */
export const NATURE_MINDS: Record<Nature, string> = {
  regular: 'They mind a rough ride and a hard landing.',
  nervous: 'They mind steep turns, bumps and sudden moves more than most.',
  sightseer: "They like it low and unhurried, and don't mind arriving late.",
  connection: 'They mind arriving late more than anything.',
  medical: 'It has to be smooth, and on time.',
  general: "It doesn't mind the ride, short of a very hard landing.",
  fragile: 'It minds bumps, hard braking and the landing.',
  perishable: 'It minds arriving late.',
  livestock: 'They mind a rough ride and a long wait.'
}

/** People or cargo at an airport who want to go somewhere. An offer until taken; kept inside a Party afterwards. */
export interface Job {
  id: string
  kind: JobKind
  from: string
  to: string
  distanceNm: number
  passengers: number
  cargoLb: number
  /** The fare agreed. What is paid is scaled by how the flight went. */
  payCents: number
  postedAt: number
  /** An offer nobody took is gone after this. */
  expiresAt: number
  dueBy: number
  /** How well known the pilot must be at the airport for this offer. 0 for ordinary work. */
  minReputation: number
  nature: Nature
  /** Why they are travelling, or what it is and who it is for. */
  reason: string
  urgent?: boolean
  /** Where they are really heading, when this is a lift part of the way. */
  onwardTo?: string
}

/** One limit an offer runs into with an aircraft, in plain words. */
export interface FitProblem {
  limit: 'seats' | 'payload' | 'range' | 'runway' | 'surface'
  message: string
}

/** One thing that moved a party's comfort on a flight. Negative points are comfort lost. */
export interface ComfortLine {
  code: string
  label: string
  points: number
}

export type PartyStatus =
  /** Taken, and not yet where they are going: waiting at an airport, or aboard. */
  | 'open'
  | 'delivered'
  /** Let off near where they were going, with a way to travel on. */
  | 'let-off'
  /** Let off somewhere else. */
  | 'stranded'
  /** Never flown anywhere: the player changed their mind, or they stopped waiting. */
  | 'gave-up'

/** People or cargo the player has agreed to carry in one of their aircraft. */
export interface Party {
  id: string
  job: Job
  /** The Hangar aircraft they were taken for. */
  airframeKey: string
  acceptedAt: number
  /** The airport they are at now. '' when the aircraft is parked away from any airport Journeys knows. */
  at: string
  /** True once a flight has carried them. */
  flown: boolean
  status: PartyStatus
  /** 0..100. Starts a little short of full and moves with each flight they are on. */
  comfort: number
  /** Everything that has moved it so far, over every flight. */
  comfortLines: ComfortLine[]
  /** The flights that carried them, oldest first. */
  flightIds: string[]
  result?: PartyResult
}

export interface PartyResult {
  at: number
  /** Where they got off. */
  where: string
  fareCents: number
  reputationDelta: number
  /** How the fare was worked out, a line at a time. The amounts add up to the fare. */
  lines: { label: string; amountCents: number }[]
  notes: string[]
}

/** What one finished flight came to: its costs, who was on board and how it went for them, and how it was flown. */
export interface FlightReport {
  flightId: string
  at: number
  airframeKey: string
  from: string | null
  to: string | null
  /** Each cost and fare in plain words, with its amount. Negative is money out. */
  lines: { label: string; amountCents: number }[]
  notes: string[]
  parties: {
    partyId: string
    /** "3 passengers to KSEA". */
    summary: string
    outcome: 'delivered' | 'aboard' | 'not-carried'
    /** Their comfort after this flight. */
    comfort: number
    /** What moved it on this flight. */
    comfortLines: ComfortLine[]
    fareCents?: number
    reputationDelta?: number
    notes: string[]
  }[]
  /** How the flight was flown. Only what applies to the aircraft, and can be told, is counted. */
  procedures: { score: number; lines: { message: string; points: number }[]; notCounted: number } | null
}

// ---- What the window asks for ----

export interface CarryAircraft {
  key: string
  name: string
  /** Airport ident where it is parked, or null when that isn't known. */
  location: string | null
  locationName: string | null
  typeId: string | null
  typeName: string | null
  /** True when the type was worked out from the aircraft's title, not chosen by the player. */
  typeGuessed: boolean
  /** Seats and load as read from the sim, used in place of the kind's. null until the aircraft has been read. */
  capacity: Capacity | null
}

export interface OfferView {
  job: Job
  fromName: string
  toName: string
  onwardName?: string
  /** Why it can't be taken right now, in plain words. Empty when it can. */
  blocked: string[]
  /** Whether this aircraft could carry it at all: seats, load, range and runways. */
  fits: boolean
  /** How far where they are going is from the next stop of the player's Journey. null with no Journey from here. */
  offRouteNm: number | null
  /** Where they are going, for the map. null when Journeys doesn't know the airport. */
  toAt: { lat: number; lon: number } | null
}

export interface PartyView {
  party: Party
  fromName: string
  toName: string
  atName: string
  aircraftName: string
  /** Where they are going, for the map. */
  toAt: { lat: number; lon: number } | null
  /** True when they are where their aircraft is, so its next flight carries them. */
  withAircraft: boolean
  /** What letting them off where they are now would mean. null once they are no longer open. */
  letOff: { label: string; text: string } | null
}

export interface CarryView {
  /** May be below zero. */
  balanceCents: number
  pilotLb: number
  aircraft: CarryAircraft[]
  types: AircraftType[]
  /** The aircraft the rest of this is about. null with an empty Hangar. */
  selected: CarryAircraft | null
  /** Where that aircraft is, and how well the player is known there, 0..100. */
  here: { ident: string; name: string; reputation: number; lat: number; lon: number } | null
  /** The next stop of the player's Journey from here, for comparing offers against. */
  /** `ahead` is every stop still to come on that Journey, in order. */
  nextStop: { ident: string; name: string; journeyId: string; journeyName: string; lat: number; lon: number; ahead: string[] } | null
  /** Seats and pounds still free in the selected aircraft, after the parties with it. null when its type isn't known. */
  room: { seats: number; payloadLb: number } | null
  /** Everyone taken and not yet finished with, in any aircraft. */
  parties: PartyView[]
  /** Today's offers where the selected aircraft is. */
  offers: OfferView[]
  /** The latest flights, newest first. */
  reports: FlightReport[]
  /** Parties finished with, newest first. */
  history: PartyView[]
}

/** What the people aboard make of the flight so far. */
export interface CabinReading {
  parties: { partyId: string; summary: string; comfort: number; worst: string | null }[]
}

/** What a set of flights earned and cost, for a Journey. */
export interface FlightsAccount {
  earnedCents: number
  costCents: number
  /** How many of the flights were recorded with carrying on. */
  flights: number
  /** Parties delivered or let off on these flights. */
  carried: { summary: string; reason: string; fareCents: number; status: PartyStatus }[]
}

// ---- Loading the aircraft ----

/** One payload station as the sim reports it. Stations are numbered from 1. */
export interface PayloadStation {
  index: number
  name: string
  weightLb: number
}

export interface PayloadRow {
  index: number
  name: string
  /** What was there before. */
  beforeLb: number
  /** What was asked for. null when the station was only read. */
  targetLb: number | null
  /** What the sim reads back. null when it gave nothing. */
  actualLb: number | null
  status: 'set' | 'unchanged' | 'mismatch' | 'unavailable' | 'read'
}

/** What happened when a load was put into the aircraft, or checked, station by station. */
export interface PayloadReport {
  /** True if weights were written. False for a check that only read them. */
  wrote: boolean
  rows: PayloadRow[]
  /** What should be on board besides fuel and the pilot. */
  neededLb: number
  /** What is on board besides fuel and the pilot, or null when the sim didn't give the weights. */
  carriedLb: number | null
  /** Whether the flight would pass the load check as the aircraft stands. null when that can't be told. */
  enough: boolean | null
  /** One plain sentence on where things stand, then anything else worth knowing. */
  summary: string
  notes: string[]
}
