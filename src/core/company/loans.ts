import type { Difficulty, Loan } from '../../shared/company'
import { formatMoney } from '../../shared/money'
import { ACCOUNT } from './accounts'
import type { EntryDraft } from './ledger'
import { TUNING } from './tuning'

/** The level monthly payment that clears a loan over its term, in whole cents. */
export function monthlyPayment(principalCents: number, annualRateBps: number, termMonths: number): number {
  const rate = annualRateBps / 10_000 / 12
  if (rate === 0) return Math.ceil(principalCents / termMonths)
  return Math.ceil((principalCents * rate) / (1 - (1 + rate) ** -termMonths))
}

/** A loan as it stands once repayments exist. Loans saved before then get their payment and first due date here. */
export function withSchedule(loan: Loan, now: number): Loan {
  if (loan.monthlyPaymentCents !== undefined && loan.nextPaymentAt !== undefined) return loan
  return {
    ...loan,
    monthlyPaymentCents: monthlyPayment(loan.principalCents, loan.annualRateBps, loan.termMonths),
    nextPaymentAt: now + TUNING.clock.monthMs,
    paymentsMade: loan.paymentsMade ?? 0
  }
}

export const isOwed = (loan: Loan) => loan.balanceCents > 0 && loan.paidOffAt === undefined

/** How the next payment splits: a month's interest on what is owed, and the rest off the balance. The last one clears it. */
export function nextPayment(loan: Loan): { interestCents: number; principalCents: number } {
  const interestCents = Math.round((loan.balanceCents * loan.annualRateBps) / 10_000 / 12)
  const payment = loan.monthlyPaymentCents ?? monthlyPayment(loan.principalCents, loan.annualRateBps, loan.termMonths)
  const lastOne = (loan.paymentsMade ?? 0) + 1 >= loan.termMonths
  const principalCents = lastOne ? loan.balanceCents : Math.min(loan.balanceCents, Math.max(0, payment - interestCents))
  return { interestCents, principalCents }
}

/** Takes the payment due: the entry to post and the loan afterwards. */
export function payInstalment(loan: Loan, at: number): { loan: Loan; entry: EntryDraft } {
  const { interestCents, principalCents } = nextPayment(loan)
  const made = (loan.paymentsMade ?? 0) + 1
  const balanceCents = loan.balanceCents - principalCents
  return {
    loan: {
      ...loan,
      balanceCents,
      paymentsMade: made,
      nextPaymentAt: (loan.nextPaymentAt ?? at) + TUNING.clock.monthMs,
      ...(balanceCents === 0 ? { paidOffAt: at } : {})
    },
    entry: {
      postedAt: at,
      idempotencyKey: `loan:${loan.id}:payment:${made}`,
      memo: `Loan payment ${made} of ${loan.termMonths}`,
      source: { kind: 'loan', loanId: loan.id },
      lines: [
        ...(principalCents > 0 ? [{ account: ACCOUNT.loansPayable, amountCents: principalCents }] : []),
        ...(interestCents > 0 ? [{ account: ACCOUNT.interest, amountCents: interestCents }] : []),
        { account: ACCOUNT.cash, amountCents: -(principalCents + interestCents) }
      ]
    }
  }
}

/** How much more the company may borrow: a limit by difficulty plus a share of what it owns, less what it owes. */
export function borrowingRoom(difficulty: Difficulty, loans: Loan[], ownedBookValueCents: number): number {
  const limit = TUNING.loans.baseLimitCents[difficulty] + Math.floor(ownedBookValueCents * TUNING.loans.limitShareOfFleet)
  const owed = loans.filter(isOwed).reduce((sum, loan) => sum + loan.balanceCents, 0)
  return Math.max(0, limit - owed)
}

/** A new loan and the entry that puts the money in the bank. */
export function takeLoan(input: { id: string; amountCents: number; termMonths: number; difficulty: Difficulty; now: number }): { loan: Loan; entry: EntryDraft } {
  const annualRateBps = TUNING.loans.annualRateBps[input.difficulty]
  const loan: Loan = {
    id: input.id,
    principalCents: input.amountCents,
    annualRateBps,
    termMonths: input.termMonths,
    takenAt: input.now,
    balanceCents: input.amountCents,
    monthlyPaymentCents: monthlyPayment(input.amountCents, annualRateBps, input.termMonths),
    nextPaymentAt: input.now + TUNING.clock.monthMs,
    paymentsMade: 0
  }
  return {
    loan,
    entry: {
      postedAt: input.now,
      idempotencyKey: `loan:${loan.id}:drawdown`,
      memo: `Loan of ${formatMoney(input.amountCents)}`,
      source: { kind: 'loan', loanId: loan.id },
      lines: [
        { account: ACCOUNT.cash, amountCents: input.amountCents },
        { account: ACCOUNT.loansPayable, amountCents: -input.amountCents }
      ]
    }
  }
}

/** Pays off all that is left at once. No interest is charged for the part-month. */
export function payOff(loan: Loan, at: number): { loan: Loan; entry: EntryDraft } {
  return {
    loan: { ...loan, balanceCents: 0, paidOffAt: at },
    entry: {
      postedAt: at,
      idempotencyKey: `loan:${loan.id}:payoff`,
      memo: 'Loan paid off early',
      source: { kind: 'loan', loanId: loan.id },
      lines: [
        { account: ACCOUNT.loansPayable, amountCents: loan.balanceCents },
        { account: ACCOUNT.cash, amountCents: -loan.balanceCents }
      ]
    }
  }
}
