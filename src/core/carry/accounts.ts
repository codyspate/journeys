import type { Account, AccountKind } from '../../shared/carry'

/** Account codes by name, so no other file spells one out as a bare string. */
export const ACCOUNT = {
  cash: '1000',
  retainedEarnings: '3900',
  passengerRevenue: '4000',
  cargoRevenue: '4100',
  charterRevenue: '4200',
  bushRevenue: '4300',
  fuel: '5000',
  landingFees: '5100'
} as const

/** The chart of accounts. Cash may carry a credit balance: money never stops a flight, so it can read below zero. */
export const ACCOUNTS: readonly Account[] = [
  { code: ACCOUNT.cash, name: 'Cash', kind: 'asset' },
  { code: ACCOUNT.retainedEarnings, name: 'Earned so far', kind: 'equity' },
  { code: ACCOUNT.passengerRevenue, name: 'Passenger fares', kind: 'revenue' },
  { code: ACCOUNT.cargoRevenue, name: 'Cargo fares', kind: 'revenue' },
  { code: ACCOUNT.charterRevenue, name: 'Charter fares', kind: 'revenue' },
  { code: ACCOUNT.bushRevenue, name: 'Bush fares', kind: 'revenue' },
  { code: ACCOUNT.fuel, name: 'Fuel', kind: 'expense' },
  { code: ACCOUNT.landingFees, name: 'Landing fees', kind: 'expense' }
]

const byCode = new Map(ACCOUNTS.map((account) => [account.code, account]))

export const accountByCode = (code: string): Account | undefined => byCode.get(code)

/** Assets and expenses grow with debits. Everything else grows with credits. */
export const growsWithDebits = (kind: AccountKind) => kind === 'asset' || kind === 'expense'
