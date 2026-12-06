import { useCallback, useEffect, useState } from 'react'
import type { Loan, LoansView } from '../../../shared/company'
import { formatMoney, formatRate } from '../../../shared/money'
import { monthlyPayment } from '../../../core/company/loans'
import { errorText } from '../errors'

const day = (time: number) => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function Owed({ loan, onPayOff }: { loan: Loan; onPayOff: () => void }) {
  const left = loan.termMonths - (loan.paymentsMade ?? 0)
  return (
    <div className="card">
      <p className="eyebrow">Loan taken {day(loan.takenAt)}</p>
      <h2>{formatMoney(loan.balanceCents)} still owed</h2>
      <p>
        Of {formatMoney(loan.principalCents)} borrowed at {formatRate(loan.annualRateBps)} a year.
        {loan.monthlyPaymentCents !== undefined && loan.nextPaymentAt !== undefined
          ? ` ${formatMoney(loan.monthlyPaymentCents)} is taken each month, next on ${day(loan.nextPaymentAt)}, with ${left} payment${left === 1 ? '' : 's'} to go.`
          : ''}
      </p>
      <div className="card-actions">
        <button className="secondary" onClick={onPayOff}>
          Pay it off now for {formatMoney(loan.balanceCents)}
        </button>
      </div>
    </div>
  )
}

/** The Loans page: what the company owes, and borrowing more. */
export function Loans({ onChanged }: { onChanged: () => void }) {
  const [view, setView] = useState<LoansView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dollars, setDollars] = useState('')
  const [term, setTerm] = useState<number | null>(null)

  const load = useCallback(() => {
    window.journeys.companyLoans().then(setView, (e) => setError(errorText(e)))
  }, [])
  useEffect(() => {
    load()
    return window.journeys.onCompanyChanged(load)
  }, [load])

  const act = async (work: () => Promise<LoansView>) => {
    setError(null)
    try {
      setView(await work())
      onChanged()
    } catch (e) {
      setError(errorText(e))
    }
  }

  if (!view) return error ? <p className="error" role="alert">{error}</p> : null
  const months = term ?? view.termsMonths[view.termsMonths.length - 1]
  const amountCents = Math.round(Number(dollars) * 100)
  const valid = Number.isFinite(amountCents) && amountCents > 0
  return (
    <div className="loans">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="muted">
        The company has {formatMoney(view.cashCents)}. Payments are taken on their due date whether or not the cash is there, so cash can go
        below zero. Time with Company mode off doesn't count.
      </p>
      {view.loans.length === 0 && <p>The company owes nothing.</p>}
      {view.loans.map((loan) => (
        <Owed key={loan.id} loan={loan} onPayOff={() => void act(() => window.journeys.payOffLoan(loan.id))} />
      ))}

      <section aria-label="Borrow">
        <h3>Borrow</h3>
        <p className="muted">
          {view.availableCents >= view.minimumCents
            ? `The bank will lend up to ${formatMoney(view.availableCents)} more, at ${formatRate(view.annualRateBps)} a year. Owning aircraft raises the limit. The smallest loan is ${formatMoney(view.minimumCents)}.`
            : `The bank won't lend more until some of what is owed is paid back. Owning aircraft raises the limit.`}
        </p>
        <div className="row">
          <label className="field">
            <span>Amount, dollars</span>
            <input type="number" min={view.minimumCents / 100} max={view.availableCents / 100} step={1000} value={dollars} onChange={(e) => setDollars(e.target.value)} />
          </label>
          <label className="field">
            <span>Repay over</span>
            <select value={months} onChange={(e) => setTerm(Number(e.target.value))}>
              {view.termsMonths.map((option) => (
                <option key={option} value={option}>
                  {option} months
                </option>
              ))}
            </select>
          </label>
        </div>
        {valid && (
          <p>
            {formatMoney(monthlyPayment(amountCents, view.annualRateBps, months))} a month for {months} months:{' '}
            {formatMoney(monthlyPayment(amountCents, view.annualRateBps, months) * months - amountCents)} of interest in all.
          </p>
        )}
        <div className="card-actions">
          <button
            disabled={!valid}
            onClick={() =>
              void act(async () => {
                const next = await window.journeys.takeLoan(amountCents, months)
                setDollars('')
                return next
              })
            }
          >
            Take the loan
          </button>
        </div>
      </section>
    </div>
  )
}
