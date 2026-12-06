import { useEffect, useState } from 'react'
import { suggestCallsign } from '../../../core/company/setup'
import { TUNING } from '../../../core/company/tuning'
import { type CompanyOverview, DIFFICULTIES, type Difficulty, type StartingMoney } from '../../../shared/company'
import { formatMoney, formatRate } from '../../../shared/money'
import { errorText } from '../errors'
import { AirportInput } from '../Journeys'

function startingText(money: StartingMoney): string {
  if (!money.loan) return `Start with ${formatMoney(money.capitalCents)} in the bank and no debt.`
  const years = money.loan.termMonths / 12
  return `Start with ${formatMoney(money.capitalCents)} of your own and a ${formatMoney(money.loan.principalCents)} loan at ${formatRate(money.loan.annualRateBps)} a year, to repay over ${years} ${years === 1 ? 'year' : 'years'}.`
}

/** Shown the first time Company mode is turned on: name the company, pick a home and a difficulty. */
export function CompanySetup({ onCreated }: { onCreated: (overview: CompanyOverview) => void }) {
  const [name, setName] = useState('')
  // Follows the name until the player types a callsign of their own.
  const [callsign, setCallsign] = useState<string | null>(null)
  const [homeBase, setHomeBase] = useState('')
  const [difficulty, setDifficulty] = useState<Difficulty>('standard')
  const [money, setMoney] = useState<StartingMoney[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void window.journeys.companyStartingMoney().then(setMoney)
    // Offer the airport the aircraft is sitting at, if the sim is running.
    void window.journeys.liveSim().then((live) => live.nearAirport && setHomeBase((current) => current || live.nearAirport!.ident))
  }, [])

  const create = async () => {
    setError(null)
    setBusy(true)
    try {
      onCreated(await window.journeys.setUpCompany({ name, callsign: callsign ?? suggestCallsign(name), homeBase, difficulty }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="new-journey company-setup">
      <h2>Start your company</h2>
      <p className="muted">
        Company mode gives you a business to run: money in the bank, and books that record every dollar in and out. Your logbook, aircraft and
        Journeys stay exactly as they are.
      </p>
      <label className="field">
        <span>Company name</span>
        <input value={name} maxLength={TUNING.setup.nameMaxLength} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>Callsign</span>
        <input value={callsign ?? suggestCallsign(name)} maxLength={TUNING.setup.callsignMaxLength} onChange={(e) => setCallsign(e.target.value.toUpperCase())} />
      </label>
      <AirportInput label="Home base" value={homeBase} onChange={setHomeBase} />

      <fieldset className="difficulty">
        <legend>Difficulty</legend>
        {DIFFICULTIES.map(({ id, label }) => {
          const starting = money.find((entry) => entry.difficulty === id)
          return (
            <label key={id} className="setting">
              <input type="radio" name="difficulty" checked={difficulty === id} onChange={() => setDifficulty(id)} />
              <span>
                <strong>{label}</strong>
                {starting && <span className="muted">{startingText(starting)}</span>}
              </span>
            </label>
          )
        })}
      </fieldset>

      <button disabled={busy} onClick={() => void create()}>
        Start the company
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
