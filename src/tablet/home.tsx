import { useEffect, useState } from 'react'
import type { AirframeRecord, LiveSim } from '../shared/airframe'
import type { RestoreReport } from '../shared/types'
import { type Journey, type Leg, type Place, PLACE_KINDS, type PlaceKind, type ReachOptions } from '../shared/journey'
import { errorText } from '../renderer/src/errors'
import { aircraftLabels, hoursMinutes, readiness } from '../renderer/src/homeState'
import { useJourneySummary } from '../renderer/src/JourneySummaryCard'
import { restoreSummary } from '../renderer/src/RestoreResult'
import { AirportBox, Field } from './planning'
import { Card, Empty, Row, Stat, Stats } from './ui'

/**
 * SPIKE. What the old Home page said that the new look's flying pages didn't yet: whether you and your aircraft are
 * where the next leg starts, what fuel allows near the end of a leg, your pinned places, and the look back over a
 * finished Journey.
 */

/** Where you are against where the next leg starts, with the aircraft put back there in one tap when it can be. */
export function ReadyCard({ leg, live }: { leg: Leg; live: LiveSim }) {
  const [airframes, setAirframes] = useState<AirframeRecord[]>([])
  const [restoring, setRestoring] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    const load = () => void window.journeys.listAirframes().then((list) => current && setAirframes(list))
    load()
    const timer = setInterval(load, 30_000)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [])
  const labels = aircraftLabels(airframes)
  const named: LiveSim = { ...live, aircraftName: (live.aircraftKey && labels.get(live.aircraftKey)) || live.aircraftName }
  const state = readiness(leg, named, airframes)
  if (state.kind === 'flying') return null
  const start = leg.from.ident
  const parked = (records: AirframeRecord[]) => records.map((record) => labels.get(record.key) ?? record.snapshot.aircraft.title).join(', ')
  const restore = async (key: string) => {
    setRestoring(true)
    setMessage(null)
    try {
      const report: RestoreReport = await window.journeys.restoreAirframe(key, null, null)
      setMessage(restoreSummary(report))
    } catch (problem) {
      setMessage(errorText(problem))
    } finally {
      setRestoring(false)
    }
  }
  return (
    <Card title="Ready to fly" aside={start}>
      {state.kind === 'ready' && <Row label="You" value={`At ${start} in the ${state.aircraftName}`} strong />}
      {state.kind === 'restore' && (
        <>
          <Row label="Aircraft" value={`${state.aircraftName}, parked at ${start}, loaded somewhere else`} />
          <button type="button" className="f-go h-wide" disabled={restoring} onClick={() => void restore(state.aircraftKey)}>
            {restoring ? 'Bringing it back' : `Put it back at ${start}`}
          </button>
        </>
      )}
      {state.kind === 'elsewhere' && (
        <Row label="You" value={`${state.here ? `At ${state.here.ident}` : 'Somewhere else'}${state.aircraftName ? ` in the ${state.aircraftName}` : ''}`} />
      )}
      {state.kind === 'offline' && <Row label="Sim" value={live.connected ? `Load a flight at ${start} to fly it` : `Start the sim at ${start} to fly it`} />}
      {(state.kind === 'elsewhere' || state.kind === 'offline') && state.parkedHere.length > 0 && <Row label={`Parked at ${start}`} value={parked(state.parkedHere)} />}
      {message && <p className="f-note">{message}</p>}
    </Card>
  )
}

/** Near the end of a leg: the fuel you'd land with at the planned stop, and another stop that fuel now allows. */
export function ReachCard({ reach, onAccept }: { reach: ReachOptions; onAccept: (ident: string) => void }) {
  const choice = reach.further ?? reach.closer
  const minutes = (value: number) => String(Math.max(0, Math.round(value)))
  return (
    <Card title="Fuel" aside={reach.canReachPlanned ? undefined : 'Less than your reserve'}>
      <Stats>
        <Stat label={`To ${reach.plannedStop.ident}`} value={String(Math.round(reach.distanceToPlannedNm))} unit="nm" />
        <Stat label="Fuel on arrival" value={minutes(reach.reserveAtPlannedMinutes)} unit="min" />
      </Stats>
      {choice && (
        <>
          <Row label={reach.further ? 'Also in reach' : 'An option'} value={`${choice.stop.ident}, ${choice.stop.name}`} strong />
          <Row label="Away" value={`${Math.round(choice.distanceNm)} nm, landing with ${minutes(choice.reserveMinutes)} min of fuel`} />
          <button type="button" className="f-go h-wide" onClick={() => onAccept(choice.stop.ident)}>
            Make it my next stop
          </button>
        </>
      )}
    </Card>
  )
}

/** Listens for the fuel choices the desktop app works out near the end of a leg. */
export function useReach(on: boolean): ReachOptions | null {
  const [reach, setReach] = useState<ReachOptions | null>(null)
  useEffect(() => (on ? window.journeys.onReach(setReach) : undefined), [on])
  return reach
}

/** Your pinned airports: home field, places you've been and places to go, each one tap from a new Journey there. */
export function Places({ from, onPlan }: { from: string | undefined; onPlan: (to: string) => void }) {
  const [places, setPlaces] = useState<Place[] | null>(null)
  const [ident, setIdent] = useState('')
  const [kind, setKind] = useState<PlaceKind>('want')
  const [error, setError] = useState<string | null>(null)
  const load = () => void window.journeys.listPlaces().then(setPlaces)
  useEffect(load, [])
  const label = (id: PlaceKind) => PLACE_KINDS.find((entry) => entry.id === id)!.label
  return (
    <>
      <Card title="Your places">
        {places?.length === 0 && <Empty>Nothing pinned yet.</Empty>}
        {places?.map((place) => (
          <div key={place.id} className="h-place">
            <span className="h-place-main">
              <strong>{place.ident}</strong>
              <span>
                {place.name}
                {place.city ? `, ${place.city}` : ''}
              </span>
            </span>
            <span className={`h-tag ${place.kind}`}>{label(place.kind)}</span>
            {place.ident !== from && (
              <button type="button" className="f-link" onClick={() => onPlan(place.ident)}>
                Plan a Journey here
              </button>
            )}
            <button type="button" className="f-link" aria-label={`Remove ${place.ident} from your places`} onClick={() => void window.journeys.removePlace(place.id).then(load)}>
              Remove
            </button>
          </div>
        ))}
      </Card>
      <Card title="Pin an airport">
        <form
          className="f-row"
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            window.journeys.addPlace(ident, kind, '').then(
              () => {
                setIdent('')
                load()
              },
              (problem) => setError(errorText(problem))
            )
          }}
        >
          <AirportBox label="Airport" value={ident} onChange={setIdent} />
          <Field label="As" small>
            <select value={kind} onChange={(event) => setKind(event.target.value as PlaceKind)}>
              {PLACE_KINDS.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
          </Field>
          <button type="submit" className="f-small" disabled={!ident.trim()}>
            Pin it
          </button>
        </form>
        {error && (
          <p className="f-error" role="alert">
            {error}
          </p>
        )}
      </Card>
    </>
  )
}

const dayOf = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

/** The look back over a finished Journey: the big numbers, the highlights and a few facts. */
export function SummaryCard({ journey }: { journey: Journey }) {
  const s = useJourneySummary(journey)
  if (!s) return null
  const span =
    s.startedAt !== null && s.finishedAt !== null
      ? dayOf(s.startedAt) === dayOf(s.finishedAt)
        ? dayOf(s.startedAt)
        : `${dayOf(s.startedAt)} to ${dayOf(s.finishedAt)}`
      : undefined
  const memories = [s.photos > 0 && `${s.photos} ${s.photos === 1 ? 'photo' : 'photos'}`, s.notes > 0 && `${s.notes} ${s.notes === 1 ? 'note' : 'notes'}`]
    .filter(Boolean)
    .join(', ')
  return (
    <Card title="Journey complete" aside={span}>
      <p className="h-summary-title">{s.title}</p>
      <Stats>
        <Stat label="Flown" value={s.distanceNm.toLocaleString()} unit="nm" />
        <Stat label={s.legs === 1 ? 'Leg' : 'Legs'} value={String(s.legs)} />
        <Stat label="In the air" value={hoursMinutes(s.airMinutes)} />
        <Stat label="Burned" value={s.fuelGal.toLocaleString()} unit="gal" />
        <Stat label="Airports" value={String(s.airports)} />
        {s.countries.length > 0 && <Stat label={s.countries.length === 1 ? 'Country' : 'Countries'} value={String(s.countries.length)} />}
      </Stats>
      {s.softest && <Row label="Softest landing" value={`${s.softest.touchdownFpm} fpm at ${s.softest.ident}`} />}
      {s.firmest && <Row label="Firmest landing" value={`${s.firmest.touchdownFpm} fpm at ${s.firmest.ident}`} />}
      {s.longestLeg && <Row label="Longest leg" value={`${s.longestLeg.from} to ${s.longestLeg.to}, ${s.longestLeg.distanceNm} nm`} />}
      {s.shortestLeg && <Row label="Shortest hop" value={`${s.shortestLeg.from} to ${s.shortestLeg.to}, ${s.shortestLeg.distanceNm} nm`} />}
      {s.highestFt !== null && <Row label="Highest" value={`${s.highestFt.toLocaleString()} ft`} />}
      {s.maxG !== null && <Row label="Most g" value={`${s.maxG.toFixed(2)} g`} />}
      {s.aircraft.length > 0 && <Row label={s.aircraft.length === 1 ? 'Aircraft' : 'Aircraft flown'} value={s.aircraft.join(', ')} />}
      {memories && <Row label="Memories" value={memories} />}
      {s.stallWarnings > 0 && <Row label="Stall horns" value={`${s.stallWarnings}. We won't tell anyone.`} />}
      {s.funFacts.map((fact) => (
        <p key={fact} className="f-note">
          {fact}
        </p>
      ))}
    </Card>
  )
}
