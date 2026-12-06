import { useCallback, useEffect, useState } from 'react'
import type { AircraftType, FleetView, PayloadReport, RentalCandidate } from '../../../shared/company'
import { formatMoney } from '../../../shared/money'
import { errorText } from '../errors'
import { LoadReport } from './Jobs'

const n = (value: number) => value.toLocaleString('en-US')

function typeFacts(type: AircraftType): string {
  const seats = type.seats === 1 ? '1 passenger seat' : `${type.seats} passenger seats`
  return `${seats}, carries ${n(type.maxPayloadLb)} lb, goes ${n(type.rangeNm)} nm at ${type.cruiseKts} kt, needs ${n(type.minRunwayFt)} ft of ${type.needsHardRunway ? 'paved runway' : 'runway'}`
}

function Rent({ candidate, types, onRent }: { candidate: RentalCandidate; types: AircraftType[]; onRent: (typeId: string) => void }) {
  const [typeId, setTypeId] = useState(candidate.suggestedTypeId ?? '')
  const type = types.find((entry) => entry.id === typeId)
  return (
    <li>
      <div className="history-line">
        <strong>{candidate.name}</strong>
        <span className="muted">{candidate.location ? `Parked at ${candidate.location}` : 'Not parked at an airport Journeys knows'}</span>
      </div>
      <label className="field">
        <span>Fly it as</span>
        <select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
          <option value="">Choose a type</option>
          {types.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}: {formatMoney(entry.hourlyRentCents)} an hour
            </option>
          ))}
        </select>
      </label>
      {type && <p className="muted">{typeFacts(type)}.</p>}
      <div className="card-actions">
        <button disabled={!type} onClick={() => onRent(typeId)}>
          Rent{type ? ` for ${formatMoney(type.hourlyRentCents)} an hour` : ''}
        </button>
      </div>
    </li>
  )
}

/** Tries a load in whatever aircraft the sim has, to see how that aircraft takes it. Needs no job. */
function TryLoad() {
  const [passengers, setPassengers] = useState('2')
  const [cargo, setCargo] = useState('100')
  const [report, setReport] = useState<PayloadReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (write: boolean) => {
    setError(null)
    setBusy(true)
    try {
      setReport(await window.journeys.tryLoad(Number(passengers), Number(cargo), write))
    } catch (e) {
      setReport(null)
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-label="Try a load">
      <h3>Try a load</h3>
      <p className="muted">
        See how the aircraft in the sim takes a load before you fly a job in it. With it parked, this sets its passenger and cargo weights and
        shows what the sim reads back. It replaces whatever load the aircraft has now, and costs nothing.
      </p>
      <div className="row">
        <label className="field">
          <span>Passengers</span>
          <input type="number" min={0} value={passengers} onChange={(e) => setPassengers(e.target.value)} />
        </label>
        <label className="field">
          <span>Cargo, lb</span>
          <input type="number" min={0} value={cargo} onChange={(e) => setCargo(e.target.value)} />
        </label>
      </div>
      <div className="card-actions">
        <button disabled={busy} onClick={() => void run(true)}>
          Load it
        </button>
        <button className="secondary" disabled={busy} onClick={() => void run(false)}>
          Only read what is on board
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {report && <LoadReport report={report} />}
    </section>
  )
}

/** The Fleet page: the company's aircraft, and renting one from the Hangar. */
export function Fleet({ onChanged }: { onChanged: () => void }) {
  const [fleet, setFleet] = useState<FleetView | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    window.journeys.companyFleet().then(setFleet, (e) => setError(errorText(e)))
  }, [])
  useEffect(() => {
    load()
    return window.journeys.onCompanyChanged(load)
  }, [load])

  const act = async (work: () => Promise<FleetView>) => {
    setError(null)
    try {
      setFleet(await work())
      onChanged()
    } catch (e) {
      setError(errorText(e))
    }
  }

  if (!fleet) return error ? <p className="error" role="alert">{error}</p> : null
  return (
    <div className="fleet">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {fleet.aircraft.map(({ aircraft, type, locationName }) => (
        <div key={aircraft.id} className="card">
          <p className="eyebrow">{aircraft.status === 'on-job' ? 'On a job' : 'Available'}</p>
          <h2>{aircraft.registration}</h2>
          <p>
            {type.name}, rented at {aircraft.ownership.kind === 'rented' ? formatMoney(aircraft.ownership.hourlyCents) : ''} an hour.{' '}
            {aircraft.location ? `At ${aircraft.location}${locationName ? `, ${locationName}` : ''}.` : "Not at an airport Journeys knows."}
          </p>
          <p className="muted">
            {typeFacts(type)}. Flown {aircraft.hours.toFixed(1)} h for the company.
          </p>
          <p className="muted">Rent is charged for each hour it flies, from first movement to parked. Sitting on the ground costs nothing.</p>
          <div className="card-actions">
            <button className="secondary" onClick={() => void act(() => window.journeys.returnAircraft(aircraft.id))}>
              Hand it back
            </button>
          </div>
        </div>
      ))}

      {fleet.aircraft.length === 0 && (
        <section aria-label="Rent an aircraft">
          <h3>Rent an aircraft</h3>
          <p className="muted">
            The company flies one of the aircraft in your Hangar. Pick one, and say what type it is so jobs can be matched to its seats, load, range
            and runway needs. Prices are game prices.
          </p>
          {fleet.candidates.length === 0 && <p>Your Hangar is empty. Fly any aircraft once in the sim and it will appear here.</p>}
          <ul className="ledger">
            {fleet.candidates.map((candidate) => (
              <Rent key={candidate.airframeKey} candidate={candidate} types={fleet.types} onRent={(typeId) => void act(() => window.journeys.rentAircraft(candidate.airframeKey, typeId))} />
            ))}
          </ul>
        </section>
      )}
      <TryLoad />
    </div>
  )
}
