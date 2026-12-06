import { useCallback, useEffect, useState } from 'react'
import type { StaffView } from '../../../shared/company'
import { formatMoney } from '../../../shared/money'
import { errorText } from '../errors'

const n = (value: number) => Math.round(value).toLocaleString('en-US')
const time = (at: number) => new Date(at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

/** What a rating lets a pilot fly, without listing every type twice. */
function typesText(names: string[]): string {
  if (names.length <= 4) return names.join(', ')
  return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
}

type Pilot = StaffView['pilots'][number]

function PilotCard({ entry, aircraft, onAssign, onLetGo }: { entry: Pilot; aircraft: StaffView['aircraft']; onAssign: (aircraftId: string | null, takesJobs: boolean) => void; onLetGo: () => void }) {
  const { pilot } = entry
  const [confirming, setConfirming] = useState(false)
  const flying = pilot.status === 'flying'
  // The aircraft this pilot could be given: rated for the type, and not flown by someone else.
  const choices = aircraft.filter((candidate) => pilot.typeRatings.includes(candidate.typeId) && (candidate.pilotId === null || candidate.pilotId === pilot.id))
  return (
    <div className="card">
      <p className="eyebrow">{flying ? 'Flying' : pilot.status === 'resting' ? 'Resting' : 'Available'}</p>
      <h2>{pilot.name}</h2>
      <p>
        {entry.doing}
        {flying ? ` Lands about ${time(pilot.availableAt)}.` : pilot.status === 'resting' ? ` Free again about ${time(pilot.availableAt)}.` : ''}
      </p>
      <p className="muted">
        Rating {pilot.rating} of 5, {n(pilot.hours)} h flown. Paid {formatMoney(pilot.monthlySalaryCents)} a month, next on {day(pilot.nextSalaryAt)}. Flies:{' '}
        {typesText(entry.typeNames)}.
      </p>
      <div className="row">
        <label className="field">
          <span>Aircraft</span>
          <select value={pilot.aircraftId ?? ''} disabled={flying} onChange={(e) => onAssign(e.target.value || null, pilot.takesJobs)}>
            <option value="">None</option>
            {choices.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}: {candidate.typeName}
              </option>
            ))}
          </select>
        </label>
      </div>
      {aircraft.length === 0 && <p className="muted">Pilots fly aircraft added for them. Add one on the Fleet page.</p>}
      {aircraft.length > 0 && choices.length === 0 && <p className="muted">None of the aircraft kept for pilots is free and of a type {pilot.name} can fly.</p>}
      {pilot.aircraftId && (
        <label className="setting">
          <input type="checkbox" checked={pilot.takesJobs} onChange={(e) => onAssign(pilot.aircraftId, e.target.checked)} />
          <span>
            <strong>Finds their own work</strong>
            When free, takes the best-paying job on offer wherever the aircraft is, including while Journeys is closed. With this off, you send
            them on jobs from the Jobs page.
          </span>
        </label>
      )}
      {!confirming && (
        <div className="card-actions">
          <button className="secondary" disabled={flying} onClick={() => setConfirming(true)}>
            Let {pilot.name.split(' ')[0]} go
          </button>
        </div>
      )}
      {confirming && (
        <>
          <p>Let {pilot.name} go? They are paid for the part of this month they have worked.</p>
          <div className="card-actions">
            <button
              onClick={() => {
                setConfirming(false)
                onLetGo()
              }}
            >
              Let them go
            </button>
            <button className="secondary" onClick={() => setConfirming(false)}>
              Keep them
            </button>
          </div>
        </>
      )}
    </div>
  )
}

/** The Staff page: the pilots the company has hired, and this week's people to hire. */
export function Staff({ onChanged }: { onChanged: () => void }) {
  const [view, setView] = useState<StaffView | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    window.journeys.companyStaff().then(setView, (e) => setError(errorText(e)))
  }, [])
  useEffect(() => {
    load()
    return window.journeys.onCompanyChanged(load)
  }, [load])

  const act = async (work: () => Promise<StaffView>) => {
    setError(null)
    try {
      setView(await work())
      onChanged()
    } catch (e) {
      setError(errorText(e))
    }
  }

  if (!view) return error ? <p className="error" role="alert">{error}</p> : null
  return (
    <div className="staff">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="muted">
        Hired pilots fly aircraft the company keeps for them, not the ones in your Hangar. Their flights are worked out from the aircraft's
        speed and fuel burn and charged like yours. A better rating means fewer delays, gentler landings and bigger aircraft.
      </p>
      {view.pilots.length === 0 && <p>The company has no pilots yet.</p>}
      {view.pilots.map((entry) => (
        <PilotCard
          key={entry.pilot.id}
          entry={entry}
          aircraft={view.aircraft}
          onAssign={(aircraftId, takesJobs) => void act(() => window.journeys.assignPilot(entry.pilot.id, aircraftId, takesJobs))}
          onLetGo={() => void act(() => window.journeys.letPilotGo(entry.pilot.id))}
        />
      ))}

      <section aria-label="Pilots looking for work">
        <h3>Pilots looking for work</h3>
        <p className="muted">New people come round each week. Hiring costs nothing up front: pay starts now and is first taken a month from now.</p>
        {view.candidates.length === 0 && <p className="muted">Nobody else is looking this week.</p>}
        <ul className="ledger">
          {view.candidates.map((candidate) => (
            <li key={candidate.id}>
              <div className="history-line">
                <strong>{candidate.name}</strong>
                <span className="tag">Rating {candidate.rating} of 5</span>
                <span className="muted">{n(candidate.hours)} h flown</span>
                <span className="job-pay">{formatMoney(candidate.monthlySalaryCents)} a month</span>
              </div>
              <p className="muted">Flies: {typesText(candidate.typeNames)}.</p>
              <div className="card-actions">
                <button onClick={() => void act(() => window.journeys.hirePilot(candidate.id))}>Hire</button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
