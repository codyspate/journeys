import { useCallback, useEffect, useState } from 'react'
import { airMinutes, blockMinutes, type FlightJournal, type FlightPhoto, type FlightStatus, type LogbookFlight } from '../../shared/logbook'
import { routeLabel } from './aircraftTracks'
import { Atlas } from './Atlas'
import { errorText } from './errors'
import { FlightJournalPanel, Lightbox } from './FlightJournal'
import { FlightMap } from './FlightMap'

const REFRESH_MS = 5000

const STATUS_LABEL: Record<FlightStatus, string> = {
  'in-progress': 'In progress',
  complete: 'Complete',
  'ended-early': 'Ended early',
  interrupted: 'Interrupted'
}

/** Sim time, so a flight flown at 4x shows how long it took in the sim. */
function duration(simMinutes: number | null): string {
  if (simMinutes === null) return '—'
  const minutes = Math.round(simMinutes)
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`
}

function landingSummary(flight: LogbookFlight): string {
  const landing = flight.landings.at(-1)
  if (!landing) return '—'
  const rate = landing.touchdownFpm === null ? '—' : `${Math.round(landing.touchdownFpm)} fpm`
  const bounces = landing.bounces > 0 ? `, ${landing.bounces} bounce${landing.bounces > 1 ? 's' : ''}` : ''
  return `${rate}${bounces}`
}

/** One flight opened from the table: its map, note and photos. */
function FlightDetail({ flight, route, onClose, onDeleted }: { flight: LogbookFlight; route: string | null; onClose: () => void; onDeleted: () => void }) {
  const [photos, setPhotos] = useState<FlightPhoto[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Who this flight carried, when carrying passengers and cargo is on. Empty otherwise.
  const [carried, setCarried] = useState<string[]>([])
  useEffect(() => void window.journeys.carriedOn(flight.id).then(setCarried, () => setCarried([])), [flight.id])
  const remove = () =>
    window.journeys.deleteFlight(flight.id).then(onDeleted, (e) => setError(errorText(e)))
  const loadPhotos = useCallback(() => void window.journeys.flightPhotos?.(flight.id).then(setPhotos), [flight.id])
  useEffect(() => {
    loadPhotos()
    return window.journeys.onPhotosAdded?.((id) => id === flight.id && loadPhotos())
  }, [flight.id, loadPhotos])

  return (
    <div className="flight-detail">
      <div className="side-text">
      <div className="flight-detail-head">
        <h3>{route ?? flight.aircraft?.title ?? 'Unknown aircraft'}</h3>
        <span className="banner-actions">
          {flight.status !== 'in-progress' && (
            <button className="link" onClick={() => setDeleting(true)}>
              Delete flight
            </button>
          )}
          <button className="link" onClick={onClose}>
            Back to all flights
          </button>
        </span>
      </div>
      <p className="muted">
        {route ? `${flight.aircraft?.title ?? 'Unknown aircraft'} · ` : ''}
        {new Date(flight.startedAt).toLocaleString()} · {STATUS_LABEL[flight.status]}
      </p>
      <div className="summary-numbers">
        {[
          [duration(blockMinutes(flight)), 'block'],
          [duration(airMinutes(flight)), 'in the air'],
          [`${flight.distanceNm.toFixed(0)} nm`, 'flown'],
          [`${Math.round(flight.maxAltitudeFt).toLocaleString()} ft`, 'highest'],
          [`${(flight.fuelStartGal - flight.fuelEndGal).toFixed(1)} gal`, 'fuel used'],
          [landingSummary(flight), 'landing']
        ].map(([value, label]) => (
          <span key={label}>
            <strong>{value}</strong>
            <span className="muted">{label}</span>
          </span>
        ))}
      </div>
      {deleting && (
        <div className="save-actions">
          <span>
            Delete this flight? Its track, note and photos go too, and if it was the latest leg of a Journey, the Journey
            picks up again from where the flight started. This can't be undone.
          </span>
          <button onClick={() => void remove()}>Delete</button>
          <button className="link" onClick={() => setDeleting(false)}>
            Keep it
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {carried.map((line, index) => (
        <p key={index} className="muted">
          Carried {line}
        </p>
      ))}
      </div>
      <FlightMap flight={flight} photos={photos} onOpenPhoto={(id) => setOpen(photos.findIndex((p) => p.id === id))} />
      <div className="side-text">
        <FlightJournalPanel flightId={flight.id} photos={photos} onPhotosChanged={loadPhotos} onOpenPhoto={setOpen} />
      </div>
      {open !== null && open >= 0 && <Lightbox photos={photos} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </div>
  )
}

export function Logbook() {
  const [flights, setFlights] = useState<LogbookFlight[] | null>(null)
  const [journals, setJournals] = useState<Record<string, FlightJournal>>({})
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // Where each flight went from and to, for the flights the Atlas knows.
  const [routes, setRoutes] = useState<Record<string, string>>({})
  const selected = flights?.find((flight) => flight.id === selectedId) ?? null

  useEffect(() => {
    const load = () =>
      void window.journeys.listFlights().then((loaded) => {
        setFlights(loaded)
        void window.journeys.flightJournals?.(loaded.map((f) => f.id)).then(setJournals)
        void Promise.resolve()
          .then(() => window.journeys.atlas())
          .then((atlas) => setRoutes(Object.fromEntries(atlas.flights.map((entry) => [entry.flight.id, routeLabel(entry)]))))
          .catch(() => undefined)
      })
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => clearInterval(timer)
  }, [])

  const toggle = (id: string) => setSelectedId((current) => (current === id ? null : id))
  const journalLabel = (id: string) => {
    const entry = journals[id]
    if (!entry) return ''
    const parts = [entry.note ? 'Note' : '', entry.photoCount ? `${entry.photoCount} ${entry.photoCount === 1 ? 'photo' : 'photos'}` : '']
    return parts.filter(Boolean).join(' · ')
  }

  const shortDate = (at: number) => new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

  if (!flights || flights.length === 0) {
    return (
      <section className="logbook">
        <h2>Logbook</h2>
        {flights && <p className="muted">Flights appear here automatically once you start moving.</p>}
      </section>
    )
  }
  return (
    <section className="page-shell">
      <div className="split even">
        <div className="split-main">
          <h2>Logbook</h2>
          <p className="muted logbook-totals">Pick a flight for its own map, notes and photos.</p>
          <div className="flights-wrap">
            <table className="flights">
              <thead>
                <tr>
                  <th>Flight</th>
                  <th>Date</th>
                  <th className="num">In the air</th>
                  <th className="num extra-2">Distance</th>
                  <th className="extra">Landing</th>
                  <th className="extra">Journal</th>
                </tr>
              </thead>
              <tbody>
                {flights.map((flight) => (
                  <tr
                    key={flight.id}
                    className={flight.id === selectedId ? 'selected' : ''}
                    tabIndex={0}
                    aria-selected={flight.id === selectedId}
                    onClick={() => toggle(flight.id)}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggle(flight.id))}
                  >
                    <td>
                      <span className="route">{routes[flight.id] ?? flight.aircraft?.title ?? 'Unknown aircraft'}</span>
                      <span className="muted">
                        {routes[flight.id] ? (flight.aircraft?.title ?? 'Unknown aircraft') : ''}
                        {flight.status !== 'complete' ? `${routes[flight.id] ? ' · ' : ''}${STATUS_LABEL[flight.status]}` : ''}
                      </span>
                    </td>
                    <td>{shortDate(flight.startedAt)}</td>
                    <td className="num">{duration(airMinutes(flight))}</td>
                    <td className="num extra-2">{flight.distanceNm.toFixed(0)} nm</td>
                    <td className="extra">{landingSummary(flight)}</td>
                    <td className="muted extra">{journalLabel(flight.id)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <aside className="split-side">
          {selected ? (
            <FlightDetail
              key={selected.id}
              flight={selected}
              route={routes[selected.id] ?? null}
              onClose={() => setSelectedId(null)}
              onDeleted={() => {
                setFlights((all) => all?.filter((f) => f.id !== selected.id) ?? null)
                setSelectedId(null)
              }}
            />
          ) : (
            <Atlas />
          )}
        </aside>
      </div>
    </section>
  )
}
