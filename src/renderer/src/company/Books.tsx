import { useEffect, useState } from 'react'
import type { Books as CompanyBooks, IncomeStatement, JournalEntry, StatementLine } from '../../../shared/company'
import { formatMoney } from '../../../shared/money'
import { errorText } from '../errors'

function Lines({ lines, empty }: { lines: StatementLine[]; empty: string }) {
  if (lines.length === 0) {
    return (
      <tr>
        <td className="muted" colSpan={2}>
          {empty}
        </td>
      </tr>
    )
  }
  return (
    <>
      {lines.map((line) => (
        <tr key={line.code}>
          <td>{line.name}</td>
          <td className="amount">{formatMoney(line.amountCents)}</td>
        </tr>
      ))}
    </>
  )
}

function Total({ label, cents }: { label: string; cents: number }) {
  return (
    <tr className="total">
      <th scope="row">{label}</th>
      <td className="amount">{formatMoney(cents)}</td>
    </tr>
  )
}

function Income({ statement }: { statement: IncomeStatement }) {
  return (
    <table className="books-table">
      <tbody>
        <tr className="group">
          <th colSpan={2}>Earned</th>
        </tr>
        <Lines lines={statement.revenue} empty="Nothing earned yet." />
        <Total label="Total earned" cents={statement.totalRevenueCents} />
        <tr className="group">
          <th colSpan={2}>Spent</th>
        </tr>
        <Lines lines={statement.expenses} empty="Nothing spent yet." />
        <Total label="Total spent" cents={statement.totalExpensesCents} />
        <Total label={statement.netIncomeCents < 0 ? 'Loss' : 'Profit'} cents={statement.netIncomeCents} />
      </tbody>
    </table>
  )
}

function Entry({ entry, accountName }: { entry: JournalEntry; accountName: (code: string) => string }) {
  return (
    <li>
      <div className="history-line">
        <strong>{entry.memo}</strong>
        <span className="muted">{new Date(entry.postedAt).toLocaleString()}</span>
      </div>
      <table className="books-table entry-lines">
        <tbody>
          {entry.lines.map((line, index) => (
            <tr key={index}>
              <td>{accountName(line.account)}</td>
              <td className="amount">{line.amountCents > 0 ? formatMoney(line.amountCents) : ''}</td>
              <td className="amount">{line.amountCents < 0 ? formatMoney(-line.amountCents) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </li>
  )
}

/** The company's books: what it has and owes, what it earned and spent, and every entry behind those numbers. */
export function Books() {
  const [books, setBooks] = useState<CompanyBooks | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [period, setPeriod] = useState<'month' | 'start'>('month')

  useEffect(() => {
    window.journeys.companyBooks().then(setBooks, (e) => setError(errorText(e)))
  }, [])

  if (error) {
    return (
      <p className="error" role="alert">
        {error}
      </p>
    )
  }
  if (!books) return null
  const sheet = books.balanceSheet
  const names = new Map(books.accounts.map((account) => [account.code, account.name]))
  const accountName = (code: string) => names.get(code) ?? code

  return (
    <div className="books">
      <section aria-label="Balance sheet">
        <h3>Balance sheet</h3>
        <p className="muted">Where the company stands right now. What it has always equals what it owes plus what it's worth.</p>
        <table className="books-table">
          <tbody>
            <tr className="group">
              <th colSpan={2}>What the company has</th>
            </tr>
            <Lines lines={sheet.assets} empty="Nothing yet." />
            <Total label="Total assets" cents={sheet.totalAssetsCents} />
            <tr className="group">
              <th colSpan={2}>What it owes</th>
            </tr>
            <Lines lines={sheet.liabilities} empty="No debts." />
            <Total label="Total liabilities" cents={sheet.totalLiabilitiesCents} />
            <tr className="group">
              <th colSpan={2}>What it's worth to you</th>
            </tr>
            <Lines lines={sheet.equity} empty="Nothing yet." />
            <Total label="Total equity" cents={sheet.totalEquityCents} />
            <Total label="Liabilities and equity" cents={sheet.totalLiabilitiesCents + sheet.totalEquityCents} />
          </tbody>
        </table>
      </section>

      <section aria-label="Income statement">
        <div className="history-line">
          <h3>Earned and spent</h3>
          <div className="segmented" role="group" aria-label="Period">
            <button className={period === 'month' ? 'active' : ''} onClick={() => setPeriod('month')}>
              This month
            </button>
            <button className={period === 'start' ? 'active' : ''} onClick={() => setPeriod('start')}>
              Since the start
            </button>
          </div>
        </div>
        <Income statement={period === 'month' ? books.thisMonth : books.sinceStart} />
      </section>

      <section aria-label="Ledger">
        <h3>Ledger</h3>
        <p className="muted">
          Every movement of money, newest first. Each entry takes from one account and gives to another: money in on the left, money out on the
          right. Entries are never changed. A mistake is undone by a new entry that reverses it.
        </p>
        <ul className="ledger">
          {books.entries.map((entry) => (
            <Entry key={entry.id} entry={entry} accountName={accountName} />
          ))}
        </ul>
      </section>
    </div>
  )
}
