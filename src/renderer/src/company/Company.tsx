import { useEffect, useState } from 'react'
import { type CompanyOverview, DIFFICULTIES } from '../../../shared/company'
import { formatMoney, formatRate } from '../../../shared/money'
import { errorText } from '../errors'
import { Books } from './Books'
import { CompanySetup } from './CompanySetup'

type Section = 'overview' | 'books'
const SECTIONS: { id: Section; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'books', label: 'Books' }
]

function Overview({ overview, onOpenBooks }: { overview: CompanyOverview; onOpenBooks: () => void }) {
  const { company } = overview
  const difficulty = DIFFICULTIES.find((entry) => entry.id === company.difficulty)?.label ?? company.difficulty
  return (
    <>
      <div className="card">
        <p className="eyebrow">Callsign {company.callsign}</p>
        <h2>{company.name}</h2>
        <div className="summary-numbers">
          <span>
            <strong>{formatMoney(overview.cashCents)}</strong>
            <span className="muted">Cash</span>
          </span>
          <span>
            <strong>{company.homeBase}</strong>
            <span className="muted">{overview.homeBaseName ?? 'Home base'}</span>
          </span>
          <span>
            <strong>{difficulty}</strong>
            <span className="muted">Difficulty</span>
          </span>
        </div>
        {overview.loans.map((loan) => (
          <p key={loan.id}>
            You owe {formatMoney(loan.balanceCents)} on a loan at {formatRate(loan.annualRateBps)} a year.
          </p>
        ))}
        <button className="link" onClick={onOpenBooks}>
          See the books
        </button>
      </div>
      <p className="muted">
        Company mode is being built in stages. So far you can start a company and read its books. Jobs, aircraft and staff come next; until
        then nothing is earned or charged.
      </p>
    </>
  )
}

/** The Company tab. Shows setup until there is a company, then the company itself. */
export function Company() {
  const [overview, setOverview] = useState<CompanyOverview | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [section, setSection] = useState<Section>('overview')

  useEffect(() => {
    window.journeys.companyOverview().then(setOverview, (e) => setError(errorText(e)))
  }, [])

  return (
    <section className="logbook company">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {overview === null && <CompanySetup onCreated={setOverview} />}
      {overview && (
        <>
          <nav className="segmented" aria-label="Company sections">
            {SECTIONS.map(({ id, label }) => (
              <button key={id} className={section === id ? 'active' : ''} onClick={() => setSection(id)}>
                {label}
              </button>
            ))}
          </nav>
          {section === 'overview' && <Overview overview={overview} onOpenBooks={() => setSection('books')} />}
          {section === 'books' && <Books />}
        </>
      )}
    </section>
  )
}
