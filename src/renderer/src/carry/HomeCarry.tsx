import { useEffect, useState } from 'react'
import type { CabinReading, CarryView } from '../../../shared/carry'
import { OpenParty, Report } from './Carry'

/** How long a flight's report stays on Home after the flight. */
const REPORT_SHOWN_MS = 30 * 60_000
const CABIN_EVERY_MS = 10_000

/** On Home, only with carrying on: how the cabin is doing in flight, the latest report, and who is with you. */
export function HomeCarry({ onOpen }: { onOpen: () => void }) {
  const [view, setView] = useState<CarryView | null>(null)
  const [cabin, setCabin] = useState<CabinReading | null>(null)

  useEffect(() => {
    const load = () => void window.journeys.carryView().then(setView, () => setView(null))
    load()
    return window.journeys.onCarryChanged(load)
  }, [])
  useEffect(() => {
    const read = () => void window.journeys.cabinReading().then(setCabin, () => setCabin(null))
    read()
    const timer = setInterval(read, CABIN_EVERY_MS)
    return () => clearInterval(timer)
  }, [])

  if (!view) return null
  const latest = view.reports[0]
  const fresh = latest && Date.now() - latest.at < REPORT_SHOWN_MS ? latest : null
  if (view.parties.length === 0 && !fresh && !cabin) return null
  return (
    <section className="home-carry" aria-label="Passengers and cargo">
      {cabin && (
        <div className="card">
          <p className="eyebrow">In the back</p>
          {cabin.parties.map((party) => (
            <p key={party.partyId}>
              <strong>{party.summary}</strong>: <span className={party.comfort < 85 ? 'comfort low' : 'comfort'}>comfort {Math.round(party.comfort)}</span>
              {party.worst ? <span className="muted"> · {party.worst}</span> : null}
            </p>
          ))}
        </div>
      )}
      {fresh && (
        <div className="card">
          <p className="eyebrow">Flight report</p>
          <ul className="ledger">
            <Report report={fresh} />
          </ul>
          <div className="card-actions">
            <button className="secondary" onClick={onOpen}>
              Open Passengers & cargo
            </button>
          </div>
        </div>
      )}
      {!cabin && view.parties.map((entry) => <OpenParty key={entry.party.id} entry={entry} />)}
    </section>
  )
}
