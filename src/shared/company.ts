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
  | { kind: 'purchase' | 'sale' | 'lease' | 'maintenance' | 'depreciation'; aircraftId: string }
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
  /** The same every month, except the last, which clears what is left. Missing on loans from before repayments existed. */
  monthlyPaymentCents?: number
  /** When the next payment is taken. Moves later by any time Company mode is off. */
  nextPaymentAt?: number
  paymentsMade?: number
  paidOffAt?: number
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
  | {
      kind: 'owned'
      boughtAt: number
      priceCents: number
      /** How much of the price has been written off so far, a month at a time. */
      depreciatedCents: number
      nextDepreciationAt: number
    }
  | {
      kind: 'leased'
      monthlyCents: number
      /** The end of the term agreed. The lease carries on month to month after it; ending it sooner costs a fee. */
      endsAt: number
      nextPaymentAt: number
      paymentsMade: number
    }
  | { kind: 'rented'; hourlyCents: number }

export type HowAcquired = Ownership['kind']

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
  /** What the shop is doing while it is in maintenance. */
  work?: 'inspection' | 'repair' | 'inspection and repair'
  /** The latest visit to the shop, kept so a flight that began before the work was done can cancel it. */
  shop?: {
    orderedAt: number
    /** Set once the work is finished. */
    doneAt?: number
    work: 'inspection' | 'repair' | 'inspection and repair'
    /** The ledger entry that paid for it, reversed if the work is cancelled. */
    entryId: string
    costCents: number
    /** How the aircraft stood before it went in. */
    before: { condition: number; hoursSinceInspection: number }
  }
  joinedAt: number
  /** Set when the aircraft left the fleet: handed back, lease ended, or sold. It stays on record for the books. */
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
  /** For a job a hired pilot is flying: when they left and when they land. */
  departedAt?: number
  arrivesAt?: number
  /** A flight with nothing on board and no pay, to bring an aircraft home. */
  positioning?: boolean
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
  /** The hired pilot who flew it. Missing when the player did. */
  flownBy?: string
}

// ---- Staff ----

export interface StaffPilot {
  id: string
  /** The offer they were hired from, so the same person isn't offered again. */
  candidateId: string
  name: string
  homeBase: string
  /** 1..5. Sets which types they can fly and how well they fly them. */
  rating: number
  /** Catalog type ids. */
  typeRatings: string[]
  hours: number
  monthlySalaryCents: number
  hiredAt: number
  status: 'available' | 'flying' | 'resting'
  availableAt: number
  nextSalaryAt: number
  salariesPaid: number
  /** The company aircraft they fly, if they have been given one. */
  aircraftId: string | null
  /** The standing rule: when free, take the best job on offer wherever their aircraft is. */
  takesJobs: boolean
  /** When they next look for work under the standing rule. */
  nextLookAt: number | null
  /** Set when they left the company. They stay on record for the books. */
  leftAt?: number
}

/** Someone the company could hire this week. */
export interface PilotCandidate {
  id: string
  name: string
  rating: number
  typeRatings: string[]
  hours: number
  monthlySalaryCents: number
}

export interface StaffView {
  pilots: {
    pilot: StaffPilot
    /** What they are doing right now, in plain words. */
    doing: string
    aircraftName: string | null
    typeNames: string[]
  }[]
  candidates: (PilotCandidate & { typeNames: string[] })[]
  /** The aircraft kept for hired pilots, with who flies each. */
  aircraft: { id: string; name: string; typeId: string; typeName: string; pilotId: string | null }[]
  cashCents: number
}

// ---- What the window asks for: jobs and fleet ----

/** What a visit to the shop would cost and how long it would take. */
export interface MaintenanceQuote {
  costCents: number
  hours: number
}

export interface FleetAircraft {
  aircraft: CompanyAircraft
  type: AircraftType
  /** The player's name for the linked airframe, or its title. */
  airframeName: string | null
  locationName: string | null
  /** Why it can't take jobs right now, in plain words. Empty when it can. */
  unavailable: string[]
  /** Hours left before its next inspection is due. Negative when overdue. null for a rented aircraft. */
  hoursToInspection: number | null
  /** Below this condition it is grounded. null for a rented aircraft. */
  groundedBelow: number | null
  /** What the shop offers where it is now. Both null where there is no shop, and for a rented aircraft. */
  inspection: MaintenanceQuote | null
  repair: MaintenanceQuote | null
  /** Why the shop can't take it here, when it can't. */
  noShop: string | null
  /** What letting it go would bring in (positive) or cost (negative), and what that is called. */
  release: { label: string; cents: number; note: string }
  /** For an owned aircraft: what the books say it is worth. */
  bookValueCents: number | null
  /** The hired pilot who flies it, for an aircraft kept for pilots. */
  pilot: { id: string; name: string } | null
  /** True when its pilot could fly it home empty from where it is. */
  canComeHome: boolean
  /** Everything booked against this aircraft so far. */
  earnedCents: number
  spentCents: number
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
  cashCents: number
}

/** What the company owes and what more it could borrow. */
export interface LoansView {
  loans: Loan[]
  /** The most that can still be borrowed. */
  availableCents: number
  annualRateBps: number
  termsMonths: number[]
  minimumCents: number
  cashCents: number
}

export interface BoardJob {
  job: Job
  fromName: string
  toName: string
  /** Why it can't be accepted right now, in plain words. Empty when it can. */
  blocked: string[]
  /** The aircraft that could take it right now. One with a pilot named is flown by that pilot, not the player. */
  canFly: { aircraftId: string; name: string; pilotName?: string }[]
  /** Whether any of the company's aircraft could carry it at all: seats, load, range and runways. True with no aircraft. */
  fits: boolean
  /** For a job in hand: the aircraft it is on. */
  aircraftName?: string
  /** For a job a hired pilot flies or flew: their name. */
  pilotName?: string
}

export interface JobBoard {
  /** The jobs accepted or under way, one per aircraft at most. */
  active: BoardJob[]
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
