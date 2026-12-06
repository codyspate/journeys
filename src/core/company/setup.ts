import type { Company, CompanySetupInput, Loan, StartingMoney } from '../../shared/company'
import { DIFFICULTIES } from '../../shared/company'
import { formatMoney } from '../../shared/money'
import { ACCOUNT } from './accounts'
import type { EntryDraft } from './ledger'
import { withSchedule } from './loans'
import { TUNING } from './tuning'

/** What each difficulty starts a company with, for the setup screen. */
export const startingMoney = (): StartingMoney[] =>
  DIFFICULTIES.map(({ id }) => ({ difficulty: id, capitalCents: TUNING.setup.starting[id].capitalCents, loan: TUNING.setup.starting[id].loan }))

/** A callsign to offer from the company's name: its first word, in capitals. */
export function suggestCallsign(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? ''
  return first.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, TUNING.setup.callsignMaxLength)
}

/**
 * Tidies what the player typed, or throws with what to fix. `homeBase` comes back as the airport's own ident,
 * whichever of its codes the player used.
 */
export function checkSetup(input: CompanySetupInput, findAirport: (ident: string) => { ident: string } | undefined): CompanySetupInput {
  const { nameMaxLength, callsignMaxLength } = TUNING.setup
  const name = input.name.trim().replace(/\s+/g, ' ')
  if (!name) throw new Error('Give your company a name.')
  if (name.length > nameMaxLength) throw new Error(`Keep the company name to ${nameMaxLength} characters or fewer.`)
  const callsign = input.callsign.trim().replace(/\s+/g, ' ').toUpperCase()
  if (!callsign) throw new Error('Give your company a callsign, such as the word you would use on the radio.')
  if (callsign.length > callsignMaxLength) throw new Error(`Keep the callsign to ${callsignMaxLength} characters or fewer.`)
  if (!/^[A-Z0-9 ]+$/.test(callsign)) throw new Error('A callsign can use letters, numbers and spaces.')
  if (!input.homeBase.trim()) throw new Error('Choose a home base airport.')
  const airport = findAirport(input.homeBase.trim().toUpperCase())
  if (!airport) throw new Error(`Journeys doesn't know an airport called “${input.homeBase.trim()}”. Pick one from the list as you type.`)
  if (!DIFFICULTIES.some((difficulty) => difficulty.id === input.difficulty)) throw new Error('Choose a difficulty.')
  return { name, callsign, homeBase: airport.ident, difficulty: input.difficulty }
}

export interface NewCompany {
  company: Company
  /** The starting loan, on difficulties that have one. */
  loan: Loan | null
  /** The opening ledger entries, to be posted together with saving the company and its loan. */
  entries: EntryDraft[]
}

/** A new company and its opening books. `input` must already have been through checkSetup. */
export function startCompany(input: CompanySetupInput, now: number, ids: { company: string; seed: string; loan: string }): NewCompany {
  const starting = TUNING.setup.starting[input.difficulty]
  const company: Company = {
    id: ids.company,
    name: input.name,
    callsign: input.callsign,
    homeBase: input.homeBase,
    difficulty: input.difficulty,
    createdAt: now,
    clock: { settledThrough: now, pausedAt: null },
    reputation: TUNING.setup.startingReputation,
    seed: ids.seed
  }
  const entries: EntryDraft[] = [
    {
      postedAt: now,
      idempotencyKey: `setup:${company.id}:capital`,
      memo: `Owner's starting capital of ${formatMoney(starting.capitalCents)}`,
      source: { kind: 'setup' },
      lines: [
        { account: ACCOUNT.cash, amountCents: starting.capitalCents },
        { account: ACCOUNT.ownersCapital, amountCents: -starting.capitalCents }
      ]
    }
  ]
  let loan: Loan | null = null
  if (starting.loan) {
    loan = withSchedule({ id: ids.loan, ...starting.loan, takenAt: now, balanceCents: starting.loan.principalCents }, now)
    entries.push({
      postedAt: now,
      idempotencyKey: `loan:${loan.id}:drawdown`,
      memo: `Starting loan of ${formatMoney(loan.principalCents)}`,
      source: { kind: 'loan', loanId: loan.id },
      lines: [
        { account: ACCOUNT.cash, amountCents: loan.principalCents },
        { account: ACCOUNT.loansPayable, amountCents: -loan.principalCents }
      ]
    })
  }
  return { company, loan, entries }
}
