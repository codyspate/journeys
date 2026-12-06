import { useCallback, useEffect, useState } from 'react'
import type { AircraftType, FleetAircraft, FleetView, HowAcquired, MaintenanceQuote, PayloadReport, RentalCandidate } from '../../../shared/company'
import { formatMoney } from '../../../shared/money'
import { leaseMonthlyCents } from '../../../core/company/fleet'
import { TUNING } from '../../../core/company/tuning'
import { errorText } from '../errors'
import { LoadReport } from './Jobs'

const n = (value: number) => value.toLocaleString('en-US')
const day = (time: number) => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function typeFacts(type: AircraftType): string {
  const seats = type.seats === 1 ? '1 passenger seat' : `${type.seats} passenger seats`
  return `${seats}, carries ${n(type.maxPayloadLb)} lb, goes ${n(type.rangeNm)} nm at ${type.cruiseKts} kt, needs ${n(type.minRunwayFt)} ft of ${type.needsHardRunway ? 'paved runway' : 'runway'}`
}

/** One Hangar aircraft the company could take on: say what type it is, then rent, lease or buy. */
function Add({ candidate, types, where, onAdd }: { candidate: RentalCandidate; types: AircraftType[]; where?: string; onAdd: (typeId: string, how: HowAcquired) => void }) {
  const [typeId, setTypeId] = useState(candidate.suggestedTypeId ?? '')
  const type = types.find((entry) => entry.id === typeId)
  return (
    <li>
      <div className="history-line">
        <strong>{candidate.name}</strong>
        <span className="muted">{where ?? (candidate.location ? `Parked at ${candidate.location}` : 'Not parked at an airport Journeys knows')}</span>
      </div>
      <label className="field">
        <span>{where ? 'Type' : 'Fly it as'}</span>
        <select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
          <option value="">Choose a type</option>
          {types.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}: {formatMoney(entry.listPriceCents)}
            </option>
          ))}
        </select>
      </label>
      {type && (
        <>
          <p className="muted">{typeFacts(type)}.</p>
          <div className="card-actions">
            <button onClick={() => onAdd(type.id, 'rented')}>Rent for {formatMoney(type.hourlyRentCents)} an hour</button>
            <button className="secondary" onClick={() => onAdd(type.id, 'leased')}>
              Lease for {formatMoney(leaseMonthlyCents(type))} a month
            </button>
            <button className="secondary" onClick={() => onAdd(type.id, 'owned')}>
              Buy for {formatMoney(type.listPriceCents)}
            </button>
          </div>
        </>
      )}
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

function statusText(entry: FleetAircraft): string {
  const { aircraft } = entry
  if (aircraft.status === 'in-maintenance') return 'In the shop'
  if (aircraft.status === 'on-job') return 'On a job'
  return entry.unavailable.length > 0 ? 'Grounded' : 'Available'
}

/** How the company holds an aircraft and what that costs, in a sentence or two. */
function termsText({ aircraft, type, bookValueCents }: FleetAircraft): string {
  const o = aircraft.ownership
  if (o.kind === 'rented') return `${type.name}, rented at ${formatMoney(o.hourlyCents)} for each hour it flies, from first movement to parked. Sitting on the ground costs nothing.`
  if (o.kind === 'leased') {
    const term = o.endsAt > Date.now() ? `The agreed term runs to ${day(o.endsAt)}.` : 'The agreed term is over, and the lease carries on month to month.'
    return `${type.name}, leased at ${formatMoney(o.monthlyCents)} a month. The next payment is on ${day(o.nextPaymentAt)}. ${term}`
  }
  return `${type.name}, owned. Bought for ${formatMoney(o.priceCents)} on ${day(o.boughtAt)}, and worth ${formatMoney(bookValueCents ?? 0)} in the books.`
}

const quoteText = (quote: MaintenanceQuote) => `${formatMoney(quote.costCents)}, about ${quote.hours} h`

function AircraftCard({ entry, onRelease, onShop, onHome }: { entry: FleetAircraft; onRelease: () => void; onShop: (work: { inspection: boolean; repair: boolean }) => void; onHome: () => void }) {
  const { aircraft, type, locationName, release } = entry
  const [confirming, setConfirming] = useState(false)
  const kept = aircraft.ownership.kind !== 'rented'
  const inShop = aircraft.status === 'in-maintenance'
  const releaseLabel = release.cents > 0 ? `${release.label} for ${formatMoney(release.cents)}` : release.cents < 0 ? `${release.label}: costs ${formatMoney(-release.cents)}` : release.label
  return (
    <div className="card">
      <p className="eyebrow">{statusText(entry)}</p>
      <h2>{aircraft.registration}</h2>
      <p>
        {termsText(entry)} {aircraft.location ? `At ${aircraft.location}${locationName ? `, ${locationName}` : ''}.` : 'Not at an airport Journeys knows.'}
      </p>
      <p className="muted">
        {typeFacts(type)}. Flown {aircraft.hours.toFixed(1)} h for the company.
      </p>
      {aircraft.airframeKey === null && (
        <p className="muted">{entry.pilot ? `Kept for your pilots, and flown by ${entry.pilot.name}.` : 'Kept for your pilots. Give it a pilot on the Staff page.'}</p>
      )}
      {entry.canComeHome && (
        <div className="card-actions">
          <button className="secondary" onClick={onHome}>
            Have {entry.pilot?.name ?? 'its pilot'} bring it home
          </button>
        </div>
      )}
      {kept && entry.hoursToInspection !== null && entry.groundedBelow !== null && (
        <div className="summary-numbers">
          <span>
            <strong>{Math.floor(aircraft.condition)}%</strong>
            <span className="muted">Condition. Grounded below {entry.groundedBelow}%</span>
          </span>
          <span>
            <strong>{entry.hoursToInspection > 0 ? `${entry.hoursToInspection.toFixed(1)} h` : 'Due now'}</strong>
            <span className="muted">Until its next inspection</span>
          </span>
          <span>
            <strong>{formatMoney(entry.earnedCents - entry.spentCents)}</strong>
            <span className="muted">
              Earned {formatMoney(entry.earnedCents)}, cost {formatMoney(entry.spentCents)}
            </span>
          </span>
        </div>
      )}
      {!kept && (entry.earnedCents !== 0 || entry.spentCents !== 0) && (
        <p className="muted">
          Earned {formatMoney(entry.earnedCents)} and cost {formatMoney(entry.spentCents)} so far.
        </p>
      )}
      {entry.unavailable.map((reason, index) => (
        <p key={index}>{reason}</p>
      ))}
      {kept && !inShop && (
        <>
          {entry.noShop && <p className="muted">{entry.noShop}</p>}
          {entry.inspection && (
            <p className="muted">
              The shop here can take it now. It is paid for when it goes in, and the aircraft can't take jobs until the work is done.
              {type.hourlyMaintenanceCents > 0 ? ` Day-to-day upkeep is charged at ${formatMoney(type.hourlyMaintenanceCents)} for each hour it flies.` : ''}
            </p>
          )}
          <div className="card-actions">
            {entry.inspection && (
              <button className="secondary" onClick={() => onShop({ inspection: true, repair: false })}>
                Inspection: {quoteText(entry.inspection)}
              </button>
            )}
            {entry.repair && (
              <button className="secondary" onClick={() => onShop({ inspection: false, repair: true })}>
                Repair to 100%: {quoteText(entry.repair)}
              </button>
            )}
            {entry.inspection && entry.repair && (
              <button className="secondary" onClick={() => onShop({ inspection: true, repair: true })}>
                Both: {formatMoney(entry.inspection.costCents + entry.repair.costCents)}, about {entry.inspection.hours + entry.repair.hours} h
              </button>
            )}
          </div>
        </>
      )}
      {!confirming && !inShop && (
        <div className="card-actions">
          <button className="secondary" onClick={() => (aircraft.ownership.kind === 'rented' ? onRelease() : setConfirming(true))}>
            {releaseLabel}
          </button>
        </div>
      )}
      {confirming && (
        <>
          <p>
            {releaseLabel}? {release.note} It stays in your Hangar either way.
          </p>
          <div className="card-actions">
            <button
              onClick={() => {
                setConfirming(false)
                onRelease()
              }}
            >
              {release.label}
            </button>
            <button className="secondary" onClick={() => setConfirming(false)}>
              Keep it
            </button>
          </div>
        </>
      )}
    </div>
  )
}

/** The Fleet page: the company's aircraft, the shop, and taking on more aircraft from the Hangar. */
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
      {fleet.aircraft.map((entry) => (
        <AircraftCard
          key={entry.aircraft.id}
          entry={entry}
          onRelease={() => void act(() => window.journeys.returnAircraft(entry.aircraft.id))}
          onShop={(work) => void act(() => window.journeys.orderMaintenance(entry.aircraft.id, work))}
          onHome={() => void act(() => window.journeys.bringHome(entry.aircraft.id))}
        />
      ))}

      <section aria-label="Add an aircraft">
        <h3>Add an aircraft</h3>
        <p className="muted">
          The company flies aircraft from your Hangar. Pick one, and say what type it is so jobs can be matched to its seats, load, range and
          runway needs. Renting costs nothing until it flies. A lease is paid each month for at least {TUNING.fleet.leaseTermMonths} months,
          and buying takes the whole price now; leased and bought aircraft wear with use and need the shop. The company has{' '}
          {formatMoney(fleet.cashCents)}. Prices are game prices.
        </p>
        {fleet.candidates.length === 0 && (
          <p>{fleet.aircraft.length === 0 ? 'Your Hangar is empty. Fly any aircraft once in the sim and it will appear here.' : 'Every aircraft in your Hangar is in the fleet. Fly another in the sim and it will appear here.'}</p>
        )}
        <ul className="ledger">
          {fleet.candidates.map((candidate) => (
            <Add key={candidate.airframeKey} candidate={candidate} types={fleet.types} onAdd={(typeId, how) => void act(() => window.journeys.acquireAircraft(candidate.airframeKey, typeId, how))} />
          ))}
          <Add
            key={`pilots-${fleet.aircraft.length}`}
            candidate={{ airframeKey: '', name: 'An aircraft for your pilots', location: null, locationName: null, suggestedTypeId: null }}
            where="Not in your Hangar. It starts at your home base, and hired pilots fly it"
            types={fleet.types}
            onAdd={(typeId, how) => void act(() => window.journeys.acquireAircraft(null, typeId, how))}
          />
        </ul>
      </section>
      <TryLoad />
    </div>
  )
}
