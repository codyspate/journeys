import type { BalanceSheet, EntryLine, EntrySource, IncomeStatement, JournalEntry, StatementLine } from '../../shared/company'
import { ACCOUNT, accountByCode, ACCOUNTS, growsWithDebits } from './accounts'

// The company's books: double-entry and append-only. Every entry's lines sum to zero, an entry is posted at most
// once per idempotency key, and a mistake is undone by posting its reversal. Nothing is ever edited or deleted,
// and no balance is stored: every figure is added up from the entries.

/** An entry that can't go in the books, or a reversal that can't be made. */
export class LedgerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LedgerError'
  }
}

/** An entry before it is posted. */
export interface EntryDraft {
  postedAt: number
  idempotencyKey: string
  memo: string
  source: EntrySource
  lines: EntryLine[]
}

/** Where entries are kept. Entries can be added and read, never changed. */
export interface LedgerStore {
  byId(id: string): JournalEntry | null
  byKey(idempotencyKey: string): JournalEntry | null
  /** The entry that reverses this one, if it has been reversed. */
  reversalOf(id: string): JournalEntry | null
  append(entry: JournalEntry): void
  /** Every entry, in the order posted. */
  entries(): JournalEntry[]
}

export class MemoryLedger implements LedgerStore {
  private readonly posted: JournalEntry[] = []

  byId(id: string): JournalEntry | null {
    return this.posted.find((entry) => entry.id === id) ?? null
  }

  byKey(idempotencyKey: string): JournalEntry | null {
    return this.posted.find((entry) => entry.idempotencyKey === idempotencyKey) ?? null
  }

  reversalOf(id: string): JournalEntry | null {
    return this.posted.find((entry) => entry.reverses === id) ?? null
  }

  append(entry: JournalEntry): void {
    this.posted.push(structuredClone(entry))
  }

  entries(): JournalEntry[] {
    return structuredClone(this.posted)
  }
}

/** Throws a LedgerError unless the entry is fit to post. */
export function checkEntry(draft: EntryDraft): void {
  if (!draft.idempotencyKey.trim()) throw new LedgerError('A ledger entry needs an idempotency key.')
  if (!draft.memo.trim()) throw new LedgerError(`Entry ${draft.idempotencyKey} needs a memo saying what it is for.`)
  if (!Number.isSafeInteger(draft.postedAt)) throw new LedgerError(`Entry ${draft.idempotencyKey} needs a posting time.`)
  if (draft.lines.length < 2) throw new LedgerError(`Entry ${draft.idempotencyKey} needs at least two lines.`)
  let sum = 0
  for (const line of draft.lines) {
    if (!accountByCode(line.account)) throw new LedgerError(`Entry ${draft.idempotencyKey} uses account ${line.account}, which isn't in the chart of accounts.`)
    if (!Number.isSafeInteger(line.amountCents)) {
      throw new LedgerError(`Entry ${draft.idempotencyKey} has an amount of ${line.amountCents} on account ${line.account}. Amounts are whole cents.`)
    }
    if (line.amountCents === 0) throw new LedgerError(`Entry ${draft.idempotencyKey} has a zero line on account ${line.account}.`)
    sum += line.amountCents
  }
  if (sum !== 0) throw new LedgerError(`Entry ${draft.idempotencyKey} doesn't balance: its lines are off by ${sum} cents.`)
}

/**
 * Posts an entry. Posting the same idempotency key again changes nothing and returns the entry already in the
 * books, whatever the new draft says: a business event is recorded once, as it was first worked out.
 */
export function post(store: LedgerStore, draft: EntryDraft, newId: () => string): { entry: JournalEntry; posted: boolean } {
  checkEntry(draft)
  const existing = store.byKey(draft.idempotencyKey)
  if (existing) return { entry: existing, posted: false }
  const entry: JournalEntry = {
    id: newId(),
    postedAt: draft.postedAt,
    idempotencyKey: draft.idempotencyKey,
    memo: draft.memo,
    source: draft.source,
    lines: draft.lines.map((line) => ({ ...line }))
  }
  store.append(entry)
  return { entry, posted: true }
}

export const reversalKey = (entryId: string) => `reversal:${entryId}`

/**
 * Undoes an entry by posting its mirror image. Reversing the same entry again returns the reversal already posted.
 * A reversal can't itself be reversed: to put the amounts back, post a new entry.
 */
export function reverse(
  store: LedgerStore,
  entryId: string,
  details: { postedAt: number; memo?: string },
  newId: () => string
): { entry: JournalEntry; posted: boolean } {
  const original = store.byId(entryId)
  if (!original) throw new LedgerError(`There is no entry ${entryId} to reverse.`)
  if (original.reverses) throw new LedgerError(`Entry ${entryId} is itself a reversal. Post a new entry instead of reversing it.`)
  const existing = store.reversalOf(entryId)
  if (existing) return { entry: existing, posted: false }
  const draft: EntryDraft = {
    postedAt: details.postedAt,
    idempotencyKey: reversalKey(entryId),
    memo: details.memo?.trim() || `Reversal: ${original.memo}`,
    source: original.source,
    lines: original.lines.map((line) => ({ ...line, amountCents: -line.amountCents }))
  }
  checkEntry(draft)
  const entry: JournalEntry = { id: newId(), ...draft, reverses: entryId }
  store.append(entry)
  return { entry, posted: true }
}

export interface BalanceFilter {
  /** Only entries posted at or after this time. */
  from?: number
  /** Only entries posted at or before this time. */
  through?: number
  /** Only lines tagged with this aircraft. */
  aircraftId?: string
}

/** Each account's balance in cents, debits positive. Accounts with no lines are left out. */
export function balances(entries: Iterable<JournalEntry>, filter: BalanceFilter = {}): Map<string, number> {
  const totals = new Map<string, number>()
  for (const entry of entries) {
    if (filter.from !== undefined && entry.postedAt < filter.from) continue
    if (filter.through !== undefined && entry.postedAt > filter.through) continue
    for (const line of entry.lines) {
      if (filter.aircraftId !== undefined && line.aircraftId !== filter.aircraftId) continue
      totals.set(line.account, (totals.get(line.account) ?? 0) + line.amountCents)
    }
  }
  return totals
}

/** One account's balance, signed the natural way for its kind: positive cash is money in the bank, a positive loan is money owed. */
export function balanceOf(entries: Iterable<JournalEntry>, code: string, filter: BalanceFilter = {}): number {
  const account = accountByCode(code)
  if (!account) throw new LedgerError(`Account ${code} isn't in the chart of accounts.`)
  const raw = balances(entries, filter).get(code) ?? 0
  return growsWithDebits(account.kind) ? raw : negate(raw)
}

/** The company's cash is the balance of the Cash account, and nothing else. */
export const cashCents = (entries: Iterable<JournalEntry>, through?: number): number => balanceOf(entries, ACCOUNT.cash, { through })

/** Flips a sign without ever producing -0. */
const negate = (cents: number) => (cents === 0 ? 0 : -cents)

const sum = (lines: StatementLine[]) => lines.reduce((total, line) => total + line.amountCents, 0)

function linesOf(totals: Map<string, number>, kind: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'): StatementLine[] {
  return ACCOUNTS.filter((account) => account.kind === kind && (totals.get(account.code) ?? 0) !== 0).map((account) => ({
    code: account.code,
    name: account.name,
    amountCents: growsWithDebits(kind) ? totals.get(account.code)! : negate(totals.get(account.code)!)
  }))
}

/** What was earned and spent between two times. Leave out `from` for everything since the company started. */
export function incomeStatement(entries: Iterable<JournalEntry>, period: { from?: number; to: number }): IncomeStatement {
  const totals = balances(entries, { from: period.from, through: period.to })
  const revenue = linesOf(totals, 'revenue')
  const expenses = linesOf(totals, 'expense')
  const totalRevenueCents = sum(revenue)
  const totalExpensesCents = sum(expenses)
  return {
    from: period.from ?? null,
    to: period.to,
    revenue,
    expenses,
    totalRevenueCents,
    totalExpensesCents,
    netIncomeCents: totalRevenueCents - totalExpensesCents
  }
}

/**
 * What the company has and owes at a moment. Revenue and expenses are never closed out with entries of their own:
 * everything earned and spent so far is shown inside Retained earnings. Because every entry balances, assets always
 * equal liabilities plus equity.
 */
export function balanceSheet(entries: Iterable<JournalEntry>, asOf: number): BalanceSheet {
  const all = [...entries]
  const totals = balances(all, { through: asOf })
  const assets = linesOf(totals, 'asset')
  const liabilities = linesOf(totals, 'liability')
  const earned = incomeStatement(all, { to: asOf }).netIncomeCents
  const retained = negate(totals.get(ACCOUNT.retainedEarnings) ?? 0) + earned
  const equity = linesOf(totals, 'equity').filter((line) => line.code !== ACCOUNT.retainedEarnings)
  if (retained !== 0) equity.push({ code: ACCOUNT.retainedEarnings, name: accountByCode(ACCOUNT.retainedEarnings)!.name, amountCents: retained })
  return {
    asOf,
    assets,
    liabilities,
    equity,
    totalAssetsCents: sum(assets),
    totalLiabilitiesCents: sum(liabilities),
    totalEquityCents: sum(equity)
  }
}
