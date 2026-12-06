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
