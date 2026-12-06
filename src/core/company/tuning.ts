import type { Difficulty } from '../../shared/company'

// Every number that shapes the company's money and rules lives in this file, so balancing is done in one place.
// Money is integer cents: 150_000_00 is $150,000.00.

export interface StartingLoanTerms {
  principalCents: number
  annualRateBps: number
  termMonths: number
}

export const TUNING = {
  setup: {
    nameMaxLength: 40,
    callsignMaxLength: 12,
    /** 0..100. A new company is unknown, not disliked. */
    startingReputation: 20,
    /** What the owner puts in on day one, and what the bank lends on top. */
    starting: {
      relaxed: { capitalCents: 150_000_00, loan: null },
      standard: { capitalCents: 75_000_00, loan: null },
      hard: { capitalCents: 20_000_00, loan: { principalCents: 60_000_00, annualRateBps: 800, termMonths: 60 } }
    } satisfies Record<Difficulty, { capitalCents: number; loan: StartingLoanTerms | null }>
  }
} as const
