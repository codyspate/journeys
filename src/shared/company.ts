// Company mode's data model. See docs/COMPANY_MODE.md §5. Types are added here as each milestone needs them.
// All money is integer cents in one currency. All times are UTC epoch milliseconds.

export type Difficulty = 'relaxed' | 'standard' | 'hard'

export const DIFFICULTIES: { id: Difficulty; label: string }[] = [
  { id: 'relaxed', label: 'Relaxed' },
  { id: 'standard', label: 'Standard' },
  { id: 'hard', label: 'Hard' }
]

export interface Company {
  id: string
  name: string
  callsign: string
  /** Airport ident. */
  homeBase: string
  difficulty: Difficulty
  createdAt: number
  clock: CompanyClock
  /** 0..100 */
  reputation: number
  /** For all random draws. */
  seed: string
  /** What the player says their pilot weighs, used for every aircraft and flight. Missing means the standard weight. */
  pilotLb?: number
}

export interface CompanyClock {
  /** Company time that has been fully worked out. */
  settledThrough: number
  /** Set while Company mode is off. Time between pausedAt and resume is skipped. */
  pausedAt: number | null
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
  /** Unique per business event, so replaying an event never posts twice. */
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
  /** For per-aircraft profit. */
  aircraftId?: string
}

export type EntrySource =
  | { kind: 'job'; jobId: string; flightId: string | null }
  | { kind: 'flight'; flightId: string }
  | { kind: 'purchase' | 'sale' | 'lease' | 'maintenance'; aircraftId: string }
  | { kind: 'salary'; staffId: string }
  | { kind: 'loan'; loanId: string }
  | { kind: 'base'; ident: string }
  | { kind: 'setup' }

export interface Loan {
  id: string
  principalCents: number
  annualRateBps: number
  termMonths: number
  takenAt: number
  /** Worked out by amortization. Each payment posts on its due date when the clock passes it. */
  balanceCents: number
}

// ---- Statements ----

/** One account on a statement, signed the way that statement reads: what the company has, owes, earned or spent. */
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
  /** null means from the company's first day. */
  from: number | null
  to: number
  revenue: StatementLine[]
  expenses: StatementLine[]
  totalRevenueCents: number
  totalExpensesCents: number
  netIncomeCents: number
}

// ---- What the window asks for ----

export interface CompanySetupInput {
  name: string
  callsign: string
  homeBase: string
  difficulty: Difficulty
}

/** What a difficulty preset starts the company with, for the setup screen. */
export interface StartingMoney {
  difficulty: Difficulty
  capitalCents: number
  loan: { principalCents: number; annualRateBps: number; termMonths: number } | null
}

export interface CompanyOverview {
  company: Company
  homeBaseName: string | null
  /** The balance of the Cash account. Never stored on its own. */
  cashCents: number
  loans: Loan[]
}

export interface Books {
  cashCents: number
  balanceSheet: BalanceSheet
  sinceStart: IncomeStatement
  thisMonth: IncomeStatement
  /** Newest first. */
  entries: JournalEntry[]
  accounts: Account[]
}

// ---- Fleet ----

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
  listPriceCents: number
  /** What renting one costs for each hour from start to parked. */
  hourlyRentCents: number
  hourlyMaintenanceCents: number
  inspectionEveryHours: number
}

export type Ownership =
  | { kind: 'owned'; boughtAt: number; priceCents: number }
  | { kind: 'leased'; monthlyCents: number; endsAt: number }
  | { kind: 'rented'; hourlyCents: number }

export interface CompanyAircraft {
  id: string
  typeId: string
  /** Links to the Journeys airframe the player flies. Null for aircraft only AI pilots fly. */
  airframeKey: string | null
  registration: string
  ownership: Ownership
  /** Airport ident, or '' when it isn't at an airport Journeys knows. */
  location: string
  hours: number
  hoursSinceInspection: number
  /** 0..100 */
  condition: number
  status: 'available' | 'on-job' | 'in-maintenance' | 'grounded'
  /** Staff id or 'player'. */
  assignedTo: string | null
  busyUntil: number | null
  joinedAt: number
  /** Set when a rented aircraft was handed back. It stays on record for the books. */
  returnedAt?: number
}

// ---- Jobs ----

export type JobKind = 'passengers' | 'cargo' | 'charter' | 'bush' | 'ferry'

export const JOB_KINDS: Record<JobKind, string> = {
  passengers: 'Passengers',
  cargo: 'Cargo',
  charter: 'Charter',
  bush: 'Bush',
  ferry: 'Ferry'
}

export type JobStatus = 'offered' | 'accepted' | 'in-progress' | 'completed' | 'failed' | 'expired' | 'abandoned'

export interface Job {
  id: string
  kind: JobKind
  from: string
  to: string
  distanceNm: number
  passengers: number
  cargoLb: number
  payCents: number
  postedAt: number
  /** An offer nobody accepted is gone after this. */
  expiresAt: number
  dueBy: number
  minReputation: number
  status: JobStatus
  acceptedAt?: number
  aircraftId?: string
  /** 'player' or a staff id. */
  flownBy?: 'player' | string
  /** The flight that completed it. */
  flightId?: string
  result?: JobResult
}

export interface JobResult {
  completedAt: number
  onTime: boolean
  payoutCents: number
  bonusCents: number
  penaltyCents: number
  reputationDelta: number
  /** Plain words: "Landed 22 minutes late", "Smooth landing: +2% bonus". */
  notes: string[]
}

/** One limit a job runs into with an aircraft, in plain words. */
export interface FitProblem {
  limit: 'seats' | 'payload' | 'range' | 'runway' | 'surface'
  message: string
}

/** What the company made of one finished flight: every charge, and what it meant for the job in hand. */
export interface FlightSettlement {
  flightId: string
  at: number
  aircraftId: string
  /** Each charge and payment in plain words, with its amount. Negative is money out. */
  lines: { label: string; amountCents: number }[]
  /** The job this flight was for, if any, and what happened to it. */
  jobId: string | null
  jobOutcome: 'completed' | 'continues' | 'not-counted' | null
  notes: string[]
}

// ---- What the window asks for: jobs and fleet ----

export interface FleetAircraft {
  aircraft: CompanyAircraft
  type: AircraftType
  /** The player's name for the linked airframe, or its title. */
  airframeName: string | null
  locationName: string | null
}

/** A Hangar aircraft the company could rent a copy of, with the catalog type its title suggests. */
export interface RentalCandidate {
  airframeKey: string
  name: string
  location: string | null
  locationName: string | null
  suggestedTypeId: string | null
}

export interface FleetView {
  aircraft: FleetAircraft[]
  types: AircraftType[]
  candidates: RentalCandidate[]
}

export interface BoardJob {
  job: Job
  fromName: string
  toName: string
  /** Why it can't be accepted right now, in plain words. Empty when it can. */
  blocked: string[]
}

export interface JobBoard {
  /** The job accepted or under way, if any. */
  active: BoardJob | null
  /** One list per airport the company has a reason to look at. */
  airports: { ident: string; name: string; jobs: BoardJob[] }[]
  /** Finished, failed and abandoned jobs, newest first. */
  history: BoardJob[]
  /** The latest flights the company settled, newest first. */
  settlements: FlightSettlement[]
  reputation: number
}

// ---- Loading a job into the aircraft ----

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

/** What happened when a job's load was put into the aircraft, or checked, station by station. */
export interface PayloadReport {
  /** True if weights were written. False for a check that only read them. */
  wrote: boolean
  rows: PayloadRow[]
  /** What the job needs on board besides fuel and the pilot. */
  neededLb: number
  /** What is on board besides fuel and the pilot, or null when the sim didn't give the weights. */
  carriedLb: number | null
  /** Whether the flight would pass the load check as the aircraft stands. null when that can't be told. */
  enough: boolean | null
  /** One plain sentence on where things stand, then anything else worth knowing. */
  summary: string
  notes: string[]
}
