import { useEffect, useRef, useState } from 'react'
import { bearingShown, bearingTrue, distanceBetweenNm, type LatLon, type NearAirport, variationFrom } from '../core/navTo'
import type { LiveSim } from '../shared/airframe'
import type { Airport, Leg } from '../shared/journey'
import type { DirectTo } from '../shared/tabletMap'
import { frequencyLabel } from '../shared/vorCourse'
import { Card, deg, Empty, num, Scroll } from './ui'
import './nearest.css'

/**
 * The Nearest and Direct To pages: the airports nearest the aircraft, and a place to pick anything to fly
 * straight to. Neither changes the Journey.
 */

type Call = (method: string, args: unknown[]) => Promise<unknown>

/** How often the nearest list may be asked for again, and how far the aircraft has to have moved to ask. */
const REFRESH_MS = 15_000
const REFRESH_NM = 0.5

/** A distance as it is read: a decimal under 10 nm, whole miles past that. */
const miles = (nm: number) => (nm < 10 ? nm.toFixed(1) : String(Math.round(nm)))

/** Where bearings and distances are measured from: the aircraft, or the next leg's departure when the sim gives no position. */
function originOf(live: LiveSim, leg: Leg | null): { point: LatLon | null; aircraft: boolean; name: string } {
  if (live.connected && live.lat !== null && live.lon !== null) return { point: { lat: live.lat, lon: live.lon }, aircraft: true, name: 'the aircraft' }
  if (leg) return { point: { lat: leg.from.lat, lon: leg.from.lon }, aircraft: false, name: leg.from.ident }
  return { point: null, aircraft: false, name: '' }
}

/**
 * The airports nearest a point, asked for again as the point moves, at most every 15 seconds. Between askings the
 * distances and bearings are worked out again here from where the point is now.
 */
function useNearest(call: Call, point: LatLon | null, aircraft: boolean, most: number): { rows: NearAirport[] | null; failed: boolean } {
  const [found, setFound] = useState<NearAirport[] | null>(null)
  const [failed, setFailed] = useState(false)
  const latest = useRef({ call, point })
  latest.current = { call, point }
  const has = point !== null
  useEffect(() => {
    if (!has) {
      setFound(null)
      return
    }
    let current = true
    let asked: LatLon | null = null
    const ask = () => {
      const at = latest.current.point
      if (!at || (asked && distanceBetweenNm(asked, at) < REFRESH_NM)) return
      asked = at
      latest.current.call('tabletNearest', [at.lat, at.lon, most]).then(
        (rows) => {
          if (!current) return
          setFound(Array.isArray(rows) ? (rows as NearAirport[]) : [])
          setFailed(false)
        },
        () => {
          asked = null
          if (current) setFailed(true)
        }
      )
    }
    ask()
    const timer = setInterval(ask, REFRESH_MS)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [has, aircraft, most])
  const rows =
    found && point
      ? found.map((row) => ({ ...row, distanceNm: distanceBetweenNm(point, row), bearingTrue: bearingTrue(point, row) })).sort((a, b) => a.distanceNm - b.distanceNm)
      : found
  return { rows, failed }
}

/** The top of a page: its name, what it is measured from, and the way back. */
function Head({ title, note, onClose }: { title: string; note: string; onClose: () => void }) {
  return (
    <div className="nr-head">
      <div className="nr-head-main">
        <h2>{title}</h2>
        <span>{note}</span>
      </div>
      <button type="button" className="nr-quiet" onClick={onClose}>
        Close
      </button>
    </div>
  )
}

/**
 * Nearest: the airports nearest the aircraft, nearest first, or nearest the departure while the sim isn't running.
 * A tap on one offers Direct To and Airport Info.
 */
export function NearestScreen({
  call,
  live,
  leg,
  onDirect,
  onAirportInfo,
  onClose
}: {
  call: Call
  live: LiveSim
  leg: Leg | null
  onDirect: (to: DirectTo | null) => void
  onAirportInfo?: (ident: string) => void
  onClose: () => void
}) {
  const origin = originOf(live, leg)
  const { rows, failed } = useNearest(call, origin.point, origin.aircraft, 25)
  const [picked, setPicked] = useState<string | null>(null)
  const variation = origin.point ? variationFrom(origin.point, leg?.vorRoute) : null
  const note = !origin.point ? 'Airports' : origin.aircraft ? 'Airports nearest the aircraft' : `Airports nearest ${origin.name}, the departure. The sim is not running.`
  return (
    <div className="nr">
      <Head title="Nearest" note={note} onClose={onClose} />
      <Scroll>
        {!origin.point ? (
          <Empty>Shows once the sim is running or a Journey has a next flight.</Empty>
        ) : !rows ? (
          <Empty>{failed ? 'The nearest airports did not come. Journeys will ask again.' : 'Finding the nearest airports.'}</Empty>
        ) : rows.length === 0 ? (
          <Empty>No airports found.</Empty>
        ) : (
          <div className="t-table nr-table">
            <div className="t-tr head">
              <span className="c-name">Airport</span>
              <span>BRG °{variation === null ? 'T' : 'M'}</span>
              <span>DIST</span>
              <span className="nr-rwy">Runway</span>
            </div>
            {rows.map((row) => {
              const on = picked === row.ident
              return (
                <div key={row.ident} className={on ? 'nr-entry on' : 'nr-entry'}>
                  <button type="button" className="nr-row" aria-expanded={on} onClick={() => setPicked(on ? null : row.ident)}>
                    <div className="t-tr">
                      <span className="c-name">
                        <strong>{row.ident}</strong>
                        <small>{row.name}</small>
                      </span>
                      <span>{deg(bearingShown(row.bearingTrue, variation).deg)}</span>
                      <span>{miles(row.distanceNm)} nm</span>
                      <span className="nr-rwy">
                        {row.runwayFt > 0 ? `${num(row.runwayFt)} ft` : ''}
                        {row.runwayFt > 0 && <small>{row.hardSurface ? 'Hard' : 'Soft'}</small>}
                      </span>
                    </div>
                  </button>
                  {on && (
                    <div className="nr-actions">
                      <button
                        type="button"
                        className="nr-go"
                        onClick={() => {
                          onDirect({ ident: row.ident, name: row.name, lat: row.lat, lon: row.lon })
                          onClose()
                        }}
                      >
                        Direct To
                      </button>
                      {onAirportInfo && (
                        <button type="button" className="nr-quiet" onClick={() => onAirportInfo(row.ident)}>
                          Airport Info
                        </button>
                      )}
                      <span className="nr-elev">Elevation {num(row.elevationFt)} ft</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </Scroll>
    </div>
  )
}

/** A place that can be flown straight to, on one of the Direct To page's lists. */
interface Waypoint {
  key: string
  ident: string
  name: string
  /** What kind of place it is, or how to tune it. */
  note: string
  lat: number
  lon: number
}

/** One list on the Direct To page. The picked row opens to its bearing and distance and the button that activates it. */
function Waypoints({
  rows,
  picked,
  onPick,
  origin,
  variation,
  onActivate
}: {
  rows: Waypoint[]
  picked: string | null
  onPick: (key: string | null) => void
  origin: LatLon | null
  variation: number | null
  onActivate: (to: DirectTo) => void
}) {
  return (
    <div className="nr-list">
      {rows.map((row) => {
        const on = picked === row.key
        const bearing = origin ? bearingShown(bearingTrue(origin, row), variation) : null
        return (
          <div key={row.key} className={on ? 'nr-entry on' : 'nr-entry'}>
            <button type="button" className="nr-row" aria-expanded={on} onClick={() => onPick(on ? null : row.key)}>
              <div className="nr-way">
                <strong>{row.ident}</strong>
                <span>{row.name}</span>
                <em>{row.note}</em>
              </div>
            </button>
            {on && (
              <div className="nr-actions">
                {bearing && origin && (
                  <>
                    <div className="nr-stat">
                      <span>BRG</span>
                      <strong>
                        {deg(bearing.deg)}
                        <small>{bearing.ref}</small>
                      </strong>
                    </div>
                    <div className="nr-stat">
                      <span>DIST</span>
                      <strong>
                        {miles(distanceBetweenNm(origin, row))}
                        <small>nm</small>
                      </strong>
                    </div>
                  </>
                )}
                <button type="button" className="nr-go last" onClick={() => onActivate({ ident: row.ident, name: row.name, lat: row.lat, lon: row.lon })}>
                  Activate
                </button>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/**
 * Direct To: find a place by ident or name, or take one from the flight plan or the nearest airports, and activate
 * it. The map then draws a line to it and the navigation bar reads to it; the Journey's route stays as it is.
 */
export function DirectToScreen({
  call,
  live,
  leg,
  direct,
  onDirect,
  onClose
}: {
  call: Call
  live: LiveSim
  leg: Leg | null
  direct: DirectTo | null
  onDirect: (to: DirectTo | null) => void
  onClose: () => void
}) {
  const origin = originOf(live, leg)
  const near = useNearest(call, origin.point, origin.aircraft, 8)
  const [text, setText] = useState('')
  const [results, setResults] = useState<Airport[] | null>(null)
  const [searchFailed, setSearchFailed] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const asking = useRef(call)
  asking.current = call
  const query = text.trim()
  useEffect(() => {
    if (query.length < 2) {
      setResults(null)
      setSearchFailed(false)
      return
    }
    let current = true
    const timer = setTimeout(() => {
      asking.current('tabletAirportSearch', [query]).then(
        (found) => {
          if (!current) return
          setResults(Array.isArray(found) ? (found as Airport[]) : [])
          setSearchFailed(false)
        },
        () => {
          if (!current) return
          setResults([])
          setSearchFailed(true)
        }
      )
    }, 300)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [query])

  const variation = origin.point ? variationFrom(origin.point, leg?.vorRoute) : null
  const activate = (to: DirectTo) => {
    onDirect(to)
    onClose()
  }
  const found: Waypoint[] = (results ?? []).map((airport) => ({
    key: `search:${airport.ident}`,
    ident: airport.ident,
    name: airport.name,
    note: airport.city || 'Airport',
    lat: airport.lat,
    lon: airport.lon
  }))
  const plan: Waypoint[] = leg
    ? [
        { key: 'plan:from', ident: leg.from.ident, name: leg.from.name, note: 'Departure', lat: leg.from.lat, lon: leg.from.lon },
        ...(leg.vorRoute ?? []).map((fix, i) => ({
          key: `plan:${i}:${fix.ident}`,
          ident: fix.ident,
          name: fix.name,
          note: `${fix.type} ${frequencyLabel(fix)}`,
          lat: fix.lat,
          lon: fix.lon
        })),
        { key: 'plan:to', ident: leg.to.ident, name: leg.to.name, note: 'Destination', lat: leg.to.lat, lon: leg.to.lon }
      ]
    : []
  const nearest: Waypoint[] = (near.rows ?? []).map((row) => ({
    key: `near:${row.ident}`,
    ident: row.ident,
    name: row.name,
    note: `${miles(row.distanceNm)} nm`,
    lat: row.lat,
    lon: row.lon
  }))
  const lists = { picked, onPick: setPicked, origin: origin.point, variation, onActivate: activate }
  const from = !origin.point ? 'Pick a place to fly straight to' : origin.aircraft ? 'BRG and DIST from the aircraft' : `BRG and DIST from ${origin.name}, the departure`

  return (
    <div className="nr">
      <Head title="Direct To" note={from} onClose={onClose} />
      {direct && (
        <div className="nr-active">
          <div className="nr-active-name">
            <span>Active</span>
            <strong>{direct.ident}</strong>
            <em>{direct.name}</em>
          </div>
          <button type="button" className="nr-quiet" onClick={() => onDirect(null)}>
            Cancel Direct To
          </button>
        </div>
      )}
      <div className="nr-search">
        <label className="f-field">
          <span>Search</span>
          <input value={text} placeholder="Ident or name" autoCapitalize="characters" autoCorrect="off" spellCheck={false} onChange={(event) => setText(event.target.value)} />
        </label>
        {text !== '' && (
          <button type="button" className="nr-quiet" onClick={() => setText('')}>
            Clear
          </button>
        )}
      </div>
      <Scroll>
        {query.length >= 2 && (
          <Card title="Search results">
            {results === null ? (
              <Empty>Searching.</Empty>
            ) : found.length === 0 ? (
              <Empty>{searchFailed ? 'The search did not answer.' : `No airport matches "${query}".`}</Empty>
            ) : (
              <Waypoints rows={found} {...lists} />
            )}
          </Card>
        )}
        <Card title="Flight plan" aside={leg ? `${leg.from.ident} to ${leg.to.ident}` : undefined}>
          {plan.length ? <Waypoints rows={plan} {...lists} /> : <Empty>No flight planned.</Empty>}
        </Card>
        <Card title="Nearest" aside={origin.point ? (origin.aircraft ? 'to the aircraft' : `to ${origin.name}`) : undefined}>
          {!origin.point ? (
            <Empty>Shows once the sim is running or a Journey has a next flight.</Empty>
          ) : !near.rows ? (
            <Empty>{near.failed ? 'The nearest airports did not come.' : 'Finding the nearest airports.'}</Empty>
          ) : nearest.length === 0 ? (
            <Empty>No airports found.</Empty>
          ) : (
            <Waypoints rows={nearest} {...lists} />
          )}
        </Card>
      </Scroll>
    </div>
  )
}
