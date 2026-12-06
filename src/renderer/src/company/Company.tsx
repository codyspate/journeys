import { useCallback, useEffect, useState } from 'react'
import { type CompanyOverview, DIFFICULTIES } from '../../../shared/company'
import { formatMoney, formatRate } from '../../../shared/money'
import { TUNING } from '../../../core/company/tuning'
import { errorText } from '../errors'
import { Books } from './Books'
import { CompanySetup } from './CompanySetup'
import { Fleet } from './Fleet'
import { Jobs } from './Jobs'
import { Loans } from './Loans'
import { Staff } from './Staff'

type Section = 'overview' | 'jobs' | 'fleet' | 'staff' | 'loans' | 'books'
const SECTIONS: { id: Section; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'fleet', label: 'Fleet' },
  { id: 'staff', label: 'Staff' },
  { id: 'loans', label: 'Loans' },
  { id: 'books', label: 'Books' }
]

/** The pilot's weight: one number, used for every aircraft and flight. */
function PilotWeight({ overview, onSaved }: { overview: CompanyOverview; onSaved: (next: CompanyOverview) => void }) {
  const current = overview.company.pilotLb ?? TUNING.settlement.pilotLb
  const [value, setValue] = useState(String(current))
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setError(null)
    try {
      onSaved(await window.journeys.setPilotWeight(Number(value)))
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <div className="card">
      <h2>Pilot weight</h2>
      <p className="muted">
        What you weigh as the pilot, in every aircraft. Loading an aircraft sets the pilot's seat to this, and a job's load is whatever is on
        board besides fuel and this weight.
      </p>
      <div className="row">
        <label className="field">
          <span>Pounds</span>
          <input type="number" min={TUNING.settlement.pilotLbRange[0]} max={TUNING.settlement.pilotLbRange[1]} value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
      </div>
      <div className="card-actions">
        <button disabled={Number(value) === current} onClick={() => void save()}>
          Save
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

function Overview({ overview, onOpen, onSaved }: { overview: CompanyOverview; onOpen: (section: Section) => void; onSaved: (next: CompanyOverview) => void }) {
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
            You owe {formatMoney(loan.balanceCents)} on a loan at {formatRate(loan.annualRateBps)} a year
            {loan.monthlyPaymentCents !== undefined ? `, paid at ${formatMoney(loan.monthlyPaymentCents)} a month` : ''}.
          </p>
        ))}
        <div className="summary-numbers">
          <span>
            <strong>{company.reputation}</strong>
            <span className="muted">Reputation, out of 100</span>
          </span>
        </div>
        <div className="card-actions">
          <button onClick={() => onOpen('jobs')}>See the jobs</button>
          <button className="secondary" onClick={() => onOpen('fleet')}>
            Fleet
          </button>
          <button className="secondary" onClick={() => onOpen('staff')}>
            Staff
          </button>
          <button className="secondary" onClick={() => onOpen('loans')}>
            Loans
          </button>
          <button className="secondary" onClick={() => onOpen('books')}>
            Books
          </button>
        </div>
      </div>
      <PilotWeight overview={overview} onSaved={onSaved} />
      <p className="muted">
        Company mode is being built in stages. So far you can rent, lease and buy aircraft, borrow, take jobs and fly them yourself, and
        hire pilots who fly jobs for you in aircraft kept for them. Each flight is charged for fuel, landing and rental or upkeep, and a
        finished job pays out. Leases, loans, pay and the shop run on real time while Company mode is on. Bases come next.
      </p>
    </>
  )
}

/** The Company tab. Shows setup until there is a company, then the company itself. */
export function Company() {
  const [overview, setOverview] = useState<CompanyOverview | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [section, setSection] = useState<Section>('overview')

  const load = useCallback(() => {
    window.journeys.companyOverview().then(setOverview, (e) => setError(errorText(e)))
  }, [])
  useEffect(() => {
    load()
    return window.journeys.onCompanyChanged(load)
  }, [load])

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
          {section === 'overview' && <Overview overview={overview} onOpen={setSection} onSaved={setOverview} />}
          {section === 'jobs' && <Jobs onChanged={load} />}
          {section === 'fleet' && <Fleet onChanged={load} />}
          {section === 'staff' && <Staff onChanged={load} />}
          {section === 'loans' && <Loans onChanged={load} />}
          {section === 'books' && <Books />}
        </>
      )}
    </section>
  )
}
