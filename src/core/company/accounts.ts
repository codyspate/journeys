import type { Account, AccountKind } from '../../shared/company'

/** Account codes by name, so no other file spells one out as a bare string. */
export const ACCOUNT = {
  cash: '1000',
  aircraft: '1500',
  accumulatedDepreciation: '1590',
  bases: '1600',
  loansPayable: '2000',
  ownersCapital: '3000',
  retainedEarnings: '3900',
  passengerRevenue: '4000',
  cargoRevenue: '4100',
  charterRevenue: '4200',
  bushRevenue: '4300',
  ferryRevenue: '4400',
  aircraftSaleGainOrLoss: '4900',
  fuel: '5000',
  landingAndParkingFees: '5100',
  maintenance: '5200',
  leasesAndRentals: '5300',
  salaries: '5400',
  interest: '5500',
  depreciation: '5600',
  baseCosts: '5700',
  penalties: '5800'
} as const

/** The chart of accounts. Accumulated depreciation is an asset that carries a credit balance, so it reads as negative. */
export const ACCOUNTS: readonly Account[] = [
  { code: ACCOUNT.cash, name: 'Cash', kind: 'asset' },
  { code: ACCOUNT.aircraft, name: 'Aircraft at cost', kind: 'asset' },
  { code: ACCOUNT.accumulatedDepreciation, name: 'Accumulated depreciation', kind: 'asset' },
  { code: ACCOUNT.bases, name: 'Bases', kind: 'asset' },
  { code: ACCOUNT.loansPayable, name: 'Loans payable', kind: 'liability' },
  { code: ACCOUNT.ownersCapital, name: "Owner's capital", kind: 'equity' },
  { code: ACCOUNT.retainedEarnings, name: 'Retained earnings', kind: 'equity' },
  { code: ACCOUNT.passengerRevenue, name: 'Passenger revenue', kind: 'revenue' },
  { code: ACCOUNT.cargoRevenue, name: 'Cargo revenue', kind: 'revenue' },
  { code: ACCOUNT.charterRevenue, name: 'Charter revenue', kind: 'revenue' },
  { code: ACCOUNT.bushRevenue, name: 'Bush revenue', kind: 'revenue' },
  { code: ACCOUNT.ferryRevenue, name: 'Ferry revenue', kind: 'revenue' },
  { code: ACCOUNT.aircraftSaleGainOrLoss, name: 'Gain or loss on aircraft sale', kind: 'revenue' },
  { code: ACCOUNT.fuel, name: 'Fuel', kind: 'expense' },
  { code: ACCOUNT.landingAndParkingFees, name: 'Landing and parking fees', kind: 'expense' },
  { code: ACCOUNT.maintenance, name: 'Maintenance', kind: 'expense' },
  { code: ACCOUNT.leasesAndRentals, name: 'Leases and rentals', kind: 'expense' },
  { code: ACCOUNT.salaries, name: 'Salaries', kind: 'expense' },
  { code: ACCOUNT.interest, name: 'Interest', kind: 'expense' },
  { code: ACCOUNT.depreciation, name: 'Depreciation', kind: 'expense' },
  { code: ACCOUNT.baseCosts, name: 'Base costs', kind: 'expense' },
  { code: ACCOUNT.penalties, name: 'Penalties', kind: 'expense' }
]

const byCode = new Map(ACCOUNTS.map((account) => [account.code, account]))

export const accountByCode = (code: string): Account | undefined => byCode.get(code)

/** Assets and expenses grow with debits. Everything else grows with credits. */
export const growsWithDebits = (kind: AccountKind) => kind === 'asset' || kind === 'expense'
