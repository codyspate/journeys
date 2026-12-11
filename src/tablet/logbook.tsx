import { type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  airMinutes,
  type Atlas,
  blockMinutes,
  type FlightJournal,
  type FlightPhoto,
  type FlightStatus,
  isRealPosition,
  type LogbookFlight,
  type TrackPoint
} from '../shared/logbook'
import { aircraftTracks, routeLabel } from '../renderer/src/aircraftTracks'
import { errorText } from '../renderer/src/errors'
import { buildTrack, type FlightTrack, METRICS, type TrackMetric } from '../renderer/src/flightTrack'
import { hoursMinutes } from '../renderer/src/homeState'
import { MoveMap } from './map'
import type { PageProps } from './page'
import { Card, Empty, num, Picker, Scroll, Stat, Stats } from './ui'
import './logbook.css'

/**
 * SPIKE. The logbook in the new look: every flight in a list that opens the flight's own track, numbers, note and
 * photos, and an Atlas of everywhere flown. Only in the desktop window, since it changes things.
 */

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

const shortDate = (at: number) => new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
const aircraftName = (flight: LogbookFlight) => flight.aircraft?.title ?? 'Unknown aircraft'
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

function landingRate(flight: LogbookFlight): string {
  const landing = flight.landings[flight.landings.length - 1]
  return !landing || landing.touchdownFpm === null ? '—' : String(Math.round(landing.touchdownFpm))
}

function landingBounces(flight: LogbookFlight): string {
  const landing = flight.landings[flight.landings.length - 1]
  return landing && landing.bounces > 0 ? `, ${plural(landing.bounces, 'bounce', 'bounces')}` : ''
}

const countryName = (code: string) => {
  try {
    return new Intl.DisplayNames(undefined, { type: 'region' }).of(code) ?? code
  } catch {
    return code
  }
}

const PROFILE_W = 600
const PROFILE_H = 120
const PROFILE_UNITS: Record<TrackMetric, string> = { altFt: 'ft', aglFt: 'ft', gsKts: 'kt' }

/**
 * The flight from start to end as a line of altitude, height above ground or groundspeed. Pointing at the line
 * reads all three at that moment. This stands in for the old map's colored track and its hover box.
 */
function Profile({ track, startedAt }: { track: FlightTrack; startedAt: number }) {
  const [metric, setMetric] = useState<TrackMetric>('altFt')
  const [at, setAt] = useState<number | null>(null)
  const { points } = track
  // How far through the flight each point is, 0 to 1, by sim time where the track has it.
  const along = useMemo(() => {
    const sim = points.every((point) => point.simSeconds !== null)
    const raw = points.map((point) => (sim ? (point.simSeconds as number) : (point.t - points[0].t) / 1000))
    const span = raw[raw.length - 1] - raw[0] || 1
    return raw.map((value) => (value - raw[0]) / span)
  }, [points])
  const [low, high] = track.domain[metric]
  const path = useMemo(() => {
    const every = Math.max(1, Math.ceil(points.length / PROFILE_W))
    const parts: string[] = []
    points.forEach((point, i) => {
      if (i % every !== 0 && i !== points.length - 1) return
      const y = PROFILE_H - 4 - ((point[metric] - low) / (high - low)) * (PROFILE_H - 8)
      parts.push(`${parts.length ? 'L' : 'M'}${(along[i] * PROFILE_W).toFixed(1)} ${y.toFixed(1)}`)
    })
    return parts.join(' ')
  }, [points, along, metric, low, high])

  const point = (event: ReactMouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width <= 0) return
    const part = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width))
    let best = 0
    for (let i = 1; i < along.length; i++) if (Math.abs(along[i] - part) < Math.abs(along[best] - part)) best = i
    setAt(best)
  }

  const picked = at !== null ? (points[at] ?? null) : null
  const minutesIn = picked ? Math.max(0, Math.round(picked.simSeconds !== null ? picked.simSeconds / 60 : (picked.t - startedAt) / 60000)) : 0
  const unit = PROFILE_UNITS[metric]
  return (
    <Card title="Along the flight" aside={`${num(low)} to ${num(high)} ${unit}`}>
      <div className="lb-seg" role="radiogroup" aria-label="Show along the flight">
        {METRICS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={metric === item.id}
            className={metric === item.id ? 'lb-seg-btn on' : 'lb-seg-btn'}
            onClick={() => setMetric(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <svg
        className="lb-profile"
        viewBox={`0 0 ${PROFILE_W} ${PROFILE_H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${METRICS.find((item) => item.id === metric)?.label ?? ''} from start to end`}
        onMouseMove={point}
        onClick={point}
      >
        <path className="lb-profile-fill" d={`${path} L${PROFILE_W} ${PROFILE_H} L0 ${PROFILE_H} Z`} />
        <path className="lb-profile-line" d={path} />
        {at !== null && <line className="lb-profile-at" x1={along[at] * PROFILE_W} x2={along[at] * PROFILE_W} y1={0} y2={PROFILE_H} />}
      </svg>
      <div className="lb-profile-ends">
        <span>Start</span>
        <span>{picked ? `${new Date(picked.t).toLocaleTimeString()}, ${duration(minutesIn)} in` : 'Point at the line to read that moment'}</span>
        <span>End</span>
      </div>
      <Stats>
        <Stat label="Altitude" value={picked ? num(picked.altFt) : '—'} unit="ft" />
        <Stat label="Height above ground" value={picked ? num(picked.aglFt) : '—'} unit="ft" />
        <Stat label="Groundspeed" value={picked ? num(picked.gsKts) : '—'} unit="kt" />
      </Stats>
    </Card>
  )
}

/** The player's note for a flight, saved when they click away. */
function Note({ flightId }: { flightId: string }) {
  const [text, setText] = useState('')
  const [saved, setSaved] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    void window.journeys.flightNote(flightId).then((note) => {
      if (!current) return
      setText(note)
      setSaved(note)
    })
    return () => {
      current = false
    }
  }, [flightId])

  const save = async () => {
    if (text.trim() === saved) return
    try {
      setSaved(await window.journeys.setFlightNote(flightId, text))
      setFailed(false)
      setStatus('Saved')
    } catch (problem) {
      setFailed(true)
      setStatus(errorText(problem))
    }
  }

  return (
    <Card title="Notes" aside={status && !failed ? status : undefined}>
      <textarea
        className="lb-note"
        rows={4}
        aria-label="Notes"
        placeholder="What happened on this flight? Weather, the view, a landing to remember…"
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setStatus(null)
        }}
        onBlur={() => void save()}
      />
      {status && failed && (
        <p className="f-error" role="alert">
          {status}
        </p>
      )}
    </Card>
  )
}

/** A flight's photos as small pictures to open, with one to add more. Remove asks once more before it goes. */
function Photos({ flightId, photos, onChanged, onOpen }: { flightId: string; photos: FlightPhoto[]; onChanged: () => void; onOpen: (index: number) => void }) {
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const act = async (action: () => Promise<unknown>) => {
    setError(null)
    try {
      await action()
      onChanged()
    } catch (problem) {
      setError(errorText(problem))
    }
  }
  return (
    <Card title="Photos" aside={photos.length > 0 ? String(photos.length) : undefined}>
      {photos.length > 0 && (
        <div className="lb-photos">
          {photos.map((photo, i) => (
            <div key={photo.id} className="lb-photo">
              <button type="button" className="lb-thumb" onClick={() => onOpen(i)} aria-label={`Open photo taken ${new Date(photo.takenAt).toLocaleTimeString()}`}>
                <img src={photo.url} alt="" loading="lazy" />
              </button>
              <span className="lb-photo-time">{new Date(photo.takenAt).toLocaleTimeString()}</span>
              {removing === photo.id ? (
                <div className="lb-links">
                  <button
                    type="button"
                    className="lb-link bad"
                    onClick={() => {
                      setRemoving(null)
                      void act(() => window.journeys.deleteFlightPhoto(photo.id))
                    }}
                  >
                    Remove it
                  </button>
                  <button type="button" className="lb-link" onClick={() => setRemoving(null)}>
                    Keep it
                  </button>
                </div>
              ) : (
                <div className="lb-links">
                  <button type="button" className="lb-link" aria-label="Remove this photo" onClick={() => setRemoving(photo.id)}>
                    Remove
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <button type="button" className="t-action" onClick={() => void act(() => window.journeys.addFlightPhotos(flightId))}>
        Add photos
      </button>
      {error && (
        <p className="f-error" role="alert">
          {error}
        </p>
      )}
    </Card>
  )
}

/** A full-size photo over the page. Escape or Close dismiss it; the arrow keys step through. */
function Lightbox({ photos, index, onIndex, onClose }: { photos: FlightPhoto[]; index: number; onIndex: (index: number) => void; onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null)
  const photo = photos[index]
  useEffect(() => {
    closeButton.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
      if (event.key === 'ArrowRight') onIndex(Math.min(photos.length - 1, index + 1))
      if (event.key === 'ArrowLeft') onIndex(Math.max(0, index - 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, photos.length, onClose, onIndex])
  if (!photo) return null
  return (
    <div className="lb-box" role="dialog" aria-modal="true" aria-label="Photo">
      <div className="lb-box-pic" onClick={onClose}>
        <img src={photo.url} alt={`Taken ${new Date(photo.takenAt).toLocaleString()}`} onClick={(event) => event.stopPropagation()} />
      </div>
      <div className="lb-box-bar">
        <span className="lb-box-when">
          {new Date(photo.takenAt).toLocaleString()}, {index + 1} of {photos.length}
        </span>
        <button type="button" className="lb-link" disabled={index === 0} onClick={() => onIndex(index - 1)}>
          Previous
        </button>
        <button type="button" className="lb-link" disabled={index === photos.length - 1} onClick={() => onIndex(index + 1)}>
          Next
        </button>
        <button type="button" className="lb-box-close" ref={closeButton} onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  )
}

/** One flight opened from the list: its track on the map, then its numbers, what it carried, note and photos. */
function FlightDetail({
  flight,
  route,
  wide,
  source,
  live,
  weather,
  onClose,
  onDeleted
}: PageProps & { flight: LogbookFlight; route: string | null; onClose: () => void; onDeleted: () => void }) {
  const [track, setTrack] = useState<TrackPoint[] | null | 'loading'>('loading')
  const [photos, setPhotos] = useState<FlightPhoto[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Who this flight carried, when carrying passengers and cargo is on. Empty otherwise.
  const [carried, setCarried] = useState<string[]>([])
  useEffect(() => void window.journeys.carriedOn(flight.id).then(setCarried, () => setCarried([])), [flight.id])

  useEffect(() => {
    let current = true
    setTrack('loading')
    void Promise.resolve()
      .then(() => window.journeys.flightTrack(flight.id))
      .then((points) => current && setTrack(points))
      .catch(() => current && setTrack(null))
    return () => {
      current = false
    }
    // The logbook refreshes every few seconds; only a different flight or a new landing needs a new line.
  }, [flight.id, flight.landings.length])

  const loadPhotos = useCallback(() => void window.journeys.flightPhotos?.(flight.id).then(setPhotos), [flight.id])
  useEffect(() => {
    loadPhotos()
    return window.journeys.onPhotosAdded?.((id) => id === flight.id && loadPhotos())
  }, [flight.id, loadPhotos])

  const points = track === 'loading' ? null : track
  const lines = useMemo(() => {
    const usable = (points ?? []).filter((point) => isRealPosition(point.lat, point.lon))
    return usable.length >= 2 ? [usable.map(({ lat, lon }) => ({ lat, lon }))] : []
  }, [points])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const built = useMemo(() => (points ? buildTrack(points, flight.landings) : null), [points, flight.landings.length])
  const closeBox = useCallback(() => setOpen(null), [])

  const remove = () => window.journeys.deleteFlight(flight.id).then(onDeleted, (problem) => setError(errorText(problem)))

  return (
    <div className="lb-detail">
      {!wide && (
        <div className="lb-back">
          <button type="button" className="lb-link" onClick={onClose}>
            Back to all flights
          </button>
        </div>
      )}
      {track !== 'loading' && lines.length === 0 ? (
        <p className="lb-nopath">No recorded path for this flight.</p>
      ) : (
        <div className="lb-map" role="region" aria-label="Map of the selected flight">
          <MoveMap key={flight.id} leg={null} lines={lines} brief={null} live={live} source={source} weather={weather} />
        </div>
      )}
      <div className="lb-info">
        <Scroll resetKey={flight.id}>
          <div className="t-leg">
            <p className="t-leg-sub">
              {STATUS_LABEL[flight.status]}, {new Date(flight.startedAt).toLocaleString()}
            </p>
            <h2>{route ?? aircraftName(flight)}</h2>
            {route && <p className="t-leg-names">{aircraftName(flight)}</p>}
          </div>
          <Card>
            <Stats>
              <Stat label="Block" value={duration(blockMinutes(flight))} />
              <Stat label="In the air" value={duration(airMinutes(flight))} />
              <Stat label="Flown" value={num(flight.distanceNm)} unit="nm" />
              <Stat label="Highest" value={num(flight.maxAltitudeFt)} unit="ft" />
              <Stat label="Fuel used" value={(flight.fuelStartGal - flight.fuelEndGal).toFixed(1)} unit="gal" />
              <Stat label="Landing" value={landingRate(flight)} unit={`fpm${landingBounces(flight)}`} />
            </Stats>
          </Card>
          {carried.length > 0 && (
            <Card title="Passengers and cargo">
              {carried.map((line, index) => (
                <p key={index} className="lb-carried">
                  Carried {line}
                </p>
              ))}
            </Card>
          )}
          {built && <Profile key={flight.id} track={built} startedAt={flight.takeoffAt ?? flight.startedAt} />}
          <Note key={flight.id} flightId={flight.id} />
          <Photos flightId={flight.id} photos={photos} onChanged={loadPhotos} onOpen={setOpen} />
          {flight.status !== 'in-progress' && (
            <div className="lb-delete">
              {deleting ? (
                <>
                  <p className="f-note">
                    Delete this flight? Its track, note and photos go too, and if it was the latest leg of a Journey, the Journey picks up again from where the flight started. This
                    can't be undone.
                  </p>
                  <div className="lb-links">
                    <button type="button" className="lb-link bad" onClick={() => void remove()}>
                      Delete
                    </button>
                    <button type="button" className="lb-link" onClick={() => setDeleting(false)}>
                      Keep it
                    </button>
                  </div>
                </>
              ) : (
                <div className="lb-links">
                  <button type="button" className="lb-link" onClick={() => setDeleting(true)}>
                    Delete flight
                  </button>
                </div>
              )}
              {error && (
                <p className="f-error" role="alert">
                  {error}
                </p>
              )}
            </div>
          )}
        </Scroll>
      </div>
      {open !== null && open >= 0 && <Lightbox photos={photos} index={open} onIndex={setOpen} onClose={closeBox} />}
    </div>
  )
}

/** Every logged flight on one map, with the totals and the airports and countries they've reached. */
function AtlasView({ atlas, source, live, weather }: PageProps & { atlas: Atlas | null }) {
  const tracks = useMemo(() => (atlas ? aircraftTracks(atlas.flights) : null), [atlas])
  const lines = useMemo(
    () =>
      (atlas?.flights ?? [])
        .map(({ track }) => track.filter((point) => isRealPosition(point.lat, point.lon)).map(({ lat, lon }) => ({ lat, lon })))
        .filter((line) => line.length >= 2),
    [atlas]
  )
  if (!atlas || !tracks) {
    return (
      <Scroll>
        <Empty>Getting your flights.</Empty>
      </Scroll>
    )
  }
  if (atlas.flights.length === 0) {
    return (
      <Scroll>
        <Empty>Your flights will draw here as you finish them. Unfinished ones can be shown on maps from Settings.</Empty>
      </Scroll>
    )
  }
  const { totals } = tracks
  return (
    <div className="lb-atlas">
      <div className="lb-map lb-atlas-map" role="region" aria-label="Map of every flight in your logbook">
        <MoveMap leg={null} lines={lines} brief={null} live={live} source={source} weather={weather} />
      </div>
      <div className="lb-atlas-info">
        <Card>
          <Stats>
            <Stat label={totals.flights === 1 ? 'Flight' : 'Flights'} value={num(totals.flights)} />
            <Stat label="In the air" value={hoursMinutes(totals.airMinutes)} />
            <Stat label="Distance" value={num(totals.distanceNm)} unit="nm" />
            <Stat label={totals.landings === 1 ? 'Landing' : 'Landings'} value={num(totals.landings)} />
            <Stat label={atlas.airports.length === 1 ? 'Airport visited' : 'Airports visited'} value={num(atlas.airports.length)} />
            <Stat label={atlas.countries.length === 1 ? 'Country' : 'Countries'} value={num(atlas.countries.length)} />
          </Stats>
        </Card>
        {atlas.countries.length > 0 && (
          <Card title="Countries">
            <p className="lb-carried">{atlas.countries.map(countryName).join(', ')}</p>
          </Card>
        )}
      </div>
    </div>
  )
}

/** Changes only when the Atlas would draw or count differently, so a refresh doesn't move the map. */
const atlasMark = (atlas: Atlas) =>
  `${atlas.flights.map(({ flight, track, fromIdent, toIdent }) => `${flight.id}:${flight.status}:${track.length}:${fromIdent}:${toIdent}`).join('|')}/${atlas.airports.length}`

/** The Logbook page: Flights, a list that opens one flight, and Atlas, everywhere flown on one map. */
export function LogbookScreen(props: PageProps) {
  const { wide } = props
  const [section, setSection] = useState<'flights' | 'atlas'>('flights')
  const [flights, setFlights] = useState<LogbookFlight[] | null>(null)
  const [journals, setJournals] = useState<Record<string, FlightJournal>>({})
  const [atlas, setAtlas] = useState<Atlas | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = flights?.find((flight) => flight.id === selectedId) ?? null

  useEffect(() => {
    let current = true
    const load = () =>
      void window.journeys.listFlights().then((loaded) => {
        if (!current) return
        setFlights(loaded)
        void window.journeys.flightJournals?.(loaded.map((flight) => flight.id)).then((found) => current && setJournals(found))
        void Promise.resolve()
          .then(() => window.journeys.atlas())
          .then((next) => current && setAtlas((before) => (before && atlasMark(before) === atlasMark(next) ? before : next)))
          .catch(() => current && setAtlas((before) => before ?? { flights: [], airports: [], countries: [] }))
      })
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [])

  // Where each flight went from and to, for the flights the Atlas knows.
  const routes = useMemo(() => {
    const known: Record<string, string> = {}
    for (const entry of atlas?.flights ?? []) known[entry.flight.id] = routeLabel(entry).replace(' → ', ' to ')
    return known
  }, [atlas])

  const journalLabel = (id: string) => {
    const entry = journals[id]
    if (!entry) return ''
    return [entry.note ? 'Note' : '', entry.photoCount ? plural(entry.photoCount, 'photo', 'photos') : ''].filter(Boolean).join(', ')
  }

  const list =
    !flights || flights.length === 0 ? (
      <Scroll>
        <Empty>{flights ? 'Flights appear here automatically once you start moving.' : 'Getting your logbook.'}</Empty>
      </Scroll>
    ) : (
      <Scroll>
        <Card title="Flights" aside={String(flights.length)}>
          <div className="t-list">
            {flights.map((flight) => {
              const route = routes[flight.id]
              const journal = journalLabel(flight.id)
              const rate = landingRate(flight)
              return (
                <button
                  key={flight.id}
                  type="button"
                  className={flight.id === selectedId ? 'lb-pick on' : 'lb-pick'}
                  aria-pressed={flight.id === selectedId}
                  onClick={() => setSelectedId((before) => (before === flight.id ? null : flight.id))}
                >
                  <div className={flight.id === selectedId ? 't-item on' : 't-item'}>
                    <div className="t-item-main">
                      <strong>{route ?? aircraftName(flight)}</strong>
                      <span>
                        {shortDate(flight.startedAt)}
                        {route ? `, ${aircraftName(flight)}` : ''}
                      </span>
                      {(flight.status !== 'complete' || journal) && (
                        <span>{[flight.status !== 'complete' ? STATUS_LABEL[flight.status] : '', journal].filter(Boolean).join(', ')}</span>
                      )}
                    </div>
                    <div className="t-item-side">
                      <strong>{duration(airMinutes(flight))}</strong>
                      <span>{num(flight.distanceNm)} nm</span>
                      {rate !== '—' && (
                        <span>
                          {rate} fpm{landingBounces(flight)}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        </Card>
      </Scroll>
    )

  const detail = selected && (
    <FlightDetail
      key={selected.id}
      {...props}
      flight={selected}
      route={routes[selected.id] ?? null}
      onClose={() => setSelectedId(null)}
      onDeleted={() => {
        setFlights((all) => all?.filter((flight) => flight.id !== selected.id) ?? null)
        setSelectedId(null)
      }}
    />
  )

  return (
    <div className={wide ? 'lb wide' : 'lb'}>
      <Picker
        items={[
          { key: 'flights', label: 'Flights' },
          { key: 'atlas', label: 'Atlas' }
        ]}
        picked={section}
        onPick={setSection}
      >
        {section === 'atlas' ? (
          <AtlasView {...props} atlas={atlas} />
        ) : (
          <div className="lb-flights">
            {/* Kept in place while a flight is open in portrait, so Back returns to the same spot in the list. */}
            <div className={!wide && detail ? 'lb-list lb-hidden' : 'lb-list'}>{list}</div>
            {detail ||
              (wide && flights && flights.length > 0 && (
                <div className="lb-none">
                  <Empty>Pick a flight for its own map, notes and photos.</Empty>
                </div>
              ))}
          </div>
        )}
      </Picker>
    </div>
  )
}
