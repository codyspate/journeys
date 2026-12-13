import { type ReactNode, useState } from 'react'
import type { LiveSim } from '../shared/airframe'
import type { LegBrief } from '../shared/brief'
import type { CabinReading } from '../shared/carry'
import { CRUISE_CHOICE, type DescentSettings, type Leg } from '../shared/journey'
import type { AirspaceKind, DirectTo, LegExtras } from '../shared/tabletMap'
import { VATSIM_USE } from '../core/vatsim'
import { currentSegment, frequencyLabel, isVor, routeSegments } from '../shared/vorCourse'
import type { WeatherNear } from '../shared/weather'
import { descentAhead, nextCheckpoint, routeProgress } from '../renderer/src/flightProgress'
import { reportedAt, skyText, windText } from '../renderer/src/Weather'
import { bearingShown, bearingTrue, crossTrackNm, crossTrackText, distanceBetweenNm, type LatLon, minutesLater, timeOfDay, variationFrom } from '../core/navTo'
import { type MapHit, type MapSource, MoveMap, Profile } from './map'
import { Action, Card, clock, deg, Empty, feet, Meter, num, Row, Scroll, Stat, Stats, Switch } from './ui'
import './mappage.css'

/**
 * The Map page, laid out as an electronic flight bag's: a navigation bar of six fields across the top, the
 * map with its buttons, and a split screen whose lower pane shows the flight plan, the leg from the side, the next
 * waypoint, or everything else about the flight.
 */

type PaneKey = 'plan' | 'profile' | 'nav' | 'info'
const PANES: { key: PaneKey; label: string }[] = [
  { key: 'plan', label: 'Flight Plan' },
  { key: 'profile', label: 'Profile' },
  { key: 'nav', label: 'Nav' },
  { key: 'info', label: 'Info' }
]

/** What the player picked on this page, kept while the app is open so it survives a visit to another page. */
const kept: { open: boolean | null; pane: PaneKey | null } = { open: null, pane: null }

/** One field of the navigation bar. With onTap it is a button. */
function Field({ label, value, unit, onTap, on }: { label: string; value: string; unit?: string; onTap?: () => void; on?: boolean }) {
  const inside = (
    <>
      <span className="mp-field-label">{label}</span>
      <span className="mp-field-value">
        {value}
        {unit && <small>{unit}</small>}
      </span>
    </>
  )
  if (!onTap) return <div className="mp-field">{inside}</div>
  return (
    <button type="button" className={on ? 'mp-field tap on' : 'mp-field tap'} aria-label={`${label} ${value}${unit ? ` ${unit}` : ''}, change`} aria-expanded={on} onClick={onTap}>
      <div>{inside}</div>
    </button>
  )
}

/** The planned cruise altitude, to step up or down by 500 ft or hand back to Journeys' suggestion. Sits over the map. */
function CruisePanel({ cruise, onSet, onClose }: { cruise: LegBrief['cruise']; onSet: (cruiseFt: number | null) => Promise<unknown>; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (cruiseFt: number | null) => {
    setBusy(true)
    setError(null)
    onSet(cruiseFt)
      .catch((problem) => setError(problem instanceof Error ? problem.message : String(problem)))
      .then(() => setBusy(false))
  }
  const { lowestFt, highestFt, stepFt } = CRUISE_CHOICE
  return (
    <div className="mp-cruise" role="dialog" aria-label="Cruise altitude">
      <div className="mp-cruise-head">
        <strong>Cruise altitude</strong>
        <span>{busy ? 'Saving' : cruise.chosen ? 'Yours' : 'Suggested'}</span>
      </div>
      <div className="mp-cruise-row">
        <button
          type="button"
          className="mp-step"
          aria-label="500 feet lower"
          disabled={busy || cruise.plannedFt - stepFt < lowestFt}
          onClick={() => set(cruise.plannedFt - stepFt)}
        >
          -
        </button>
        <div className="mp-cruise-value">
          <strong>{num(cruise.plannedFt)}</strong>
          <span>ft</span>
        </div>
        <button
          type="button"
          className="mp-step"
          aria-label="500 feet higher"
          disabled={busy || cruise.plannedFt + stepFt > highestFt}
          onClick={() => set(cruise.plannedFt + stepFt)}
        >
          +
        </button>
      </div>
      {cruise.plannedFt < cruise.lowestFt && <p className="f-note">Below {feet(cruise.lowestFt)}, the lowest level that clears the ground by your margin.</p>}
      {error && (
        <p className="f-error" role="alert">
          {error}
        </p>
      )}
      <div className="mp-cruise-foot">
        {cruise.chosen && (
          <button type="button" className="mp-text" disabled={busy} onClick={() => set(null)}>
            Use the suggested {feet(cruise.suggestedFt)}
          </button>
        )}
        <button type="button" className="mp-text done" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  )
}

const AIRSPACE: Record<AirspaceKind, string> = {
  A: 'Class A',
  B: 'Class B',
  C: 'Class C',
  D: 'Class D',
  R: 'Restricted',
  P: 'Prohibited',
  Q: 'Danger',
  M: 'Military operations',
  Z: 'Radio or transponder zone'
}

/** What a thing on the map is called on the sheet: its ident, or for airspace its class. */
const hitTitle = (hit: MapHit) => (hit.kind === 'airspace' ? AIRSPACE[hit.cls] : hit.ident)
const hitType = (hit: MapHit) => (hit.kind === 'airport' ? 'Airport' : hit.kind === 'navaid' ? hit.type : hit.kind === 'atc' ? 'VATSIM' : 'Airspace')
/** A distance as it is read: a decimal under 10 nm, whole miles past that. */
const miles = (nm: number) => (nm < 10 ? nm.toFixed(1) : String(Math.round(nm)))

/**
 * The details of what was tapped on the map, over the bottom of it. With several things under the tap it lists
 * them first, to choose one.
 */
function PickSheet({
  hits,
  chosen,
  onChoose,
  origin,
  originName,
  variationAt,
  routeIdents,
  onDirect,
  onAirportInfo,
  onAddToRoute,
  onClose
}: {
  hits: MapHit[]
  chosen: MapHit | null
  onChoose: (hit: MapHit | null) => void
  /** Where bearing and distance are measured from, and what to call it. */
  origin: LatLon | null
  originName: string
  variationAt: (point: LatLon) => number | null
  /** Idents already on the route, which Add to route isn't offered for. */
  routeIdents: string[]
  onDirect?: (to: DirectTo) => void
  onAirportInfo?: (ident: string) => void
  onAddToRoute?: (ident: string) => void
  onClose: () => void
}) {
  if (!chosen) {
    return (
      <div className="mp-sheet" role="dialog" aria-label="On the map here">
        <div className="mp-sheet-head">
          <div className="mp-sheet-title">
            <strong>{hits.length} here</strong>
            <span>Choose one</span>
          </div>
          <button type="button" className="mp-quiet" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="mp-sheet-list">
          {hits.map((hit, i) => (
            <button key={`${hit.kind}-${hit.ident}-${i}`} type="button" className="mp-sheet-pick" onClick={() => onChoose(hit)}>
              <div>
                <strong>{hitTitle(hit)}</strong>
                <span>{hit.name}</span>
                <em>
                  {hit.kind === 'airspace'
                    ? `${hit.floorFt <= 0 ? 'Surface' : feet(hit.floorFt)} to ${feet(hit.ceilingFt)}`
                    : hit.kind === 'atc'
                      ? `VATSIM, ${hit.stations.length} online`
                      : hitType(hit)}
                </em>
              </div>
            </button>
          ))}
        </div>
      </div>
    )
  }
  const place = chosen.kind === 'airspace' || chosen.kind === 'atc' ? null : chosen
  const bearing = origin ? bearingShown(bearingTrue(origin, chosen), variationAt(origin)) : null
  const nm = origin ? distanceBetweenNm(origin, chosen) : null
  return (
    <div className="mp-sheet" role="dialog" aria-label={`${hitTitle(chosen)} ${chosen.name}`}>
      <div className="mp-sheet-head">
        <div className="mp-sheet-title">
          <strong>{hitTitle(chosen)}</strong>
          <span>{hitType(chosen)}</span>
        </div>
        {hits.length > 1 && (
          <button type="button" className="mp-quiet" onClick={() => onChoose(null)}>
            All {hits.length} here
          </button>
        )}
      </div>
      <p className="mp-sheet-name">{chosen.name}</p>
      <div className="mp-sheet-stats">
        {bearing && nm !== null && (
          <>
            <div className="mp-sheet-stat">
              <span>BRG</span>
              <strong>
                {deg(bearing.deg)}
                <small>{bearing.ref}</small>
              </strong>
            </div>
            <div className="mp-sheet-stat">
              <span>DIST</span>
              <strong>
                {miles(nm)}
                <small>nm</small>
              </strong>
            </div>
          </>
        )}
        {chosen.kind === 'airport' && chosen.elevationFt !== null && (
          <div className="mp-sheet-stat">
            <span>Elevation</span>
            <strong>
              {num(chosen.elevationFt)}
              <small>ft</small>
            </strong>
          </div>
        )}
        {chosen.kind === 'airport' && chosen.runwayFt !== null && (
          <div className="mp-sheet-stat">
            <span>Longest runway</span>
            <strong>
              {num(chosen.runwayFt)}
              <small>ft{chosen.hardSurface === null ? '' : chosen.hardSurface ? ' hard' : ' soft'}</small>
            </strong>
          </div>
        )}
        {chosen.kind === 'navaid' && (
          <div className="mp-sheet-stat">
            <span>Frequency</span>
            <strong>{chosen.frequency}</strong>
          </div>
        )}
        {chosen.kind === 'airspace' && (
          <>
            <div className="mp-sheet-stat">
              <span>Floor</span>
              <strong>{chosen.floorFt <= 0 ? 'Surface' : feet(chosen.floorFt)}</strong>
            </div>
            <div className="mp-sheet-stat">
              <span>Ceiling</span>
              <strong>{feet(chosen.ceilingFt)}</strong>
            </div>
          </>
        )}
      </div>
      {chosen.kind === 'atc' && (
        <div className="ai-freqs mp-atc">
          {chosen.stations.map((station) => (
            <div key={station.callsign} className="ai-freq">
              <strong className="ai-freq-use">{VATSIM_USE[station.use]}</strong>
              <span className="ai-freq-name">
                {station.callsign}
                {station.code ? `, information ${station.code}` : ''}
              </span>
              <strong className="ai-freq-mhz">{station.mhz.toFixed(3)}</strong>
            </div>
          ))}
        </div>
      )}
      {bearing && (
        <p className="mp-sheet-from">
          BRG and DIST from {originName}
          {chosen.kind === 'airspace' || (chosen.kind === 'atc' && chosen.over === 'area') ? ' to the spot tapped' : ''}
          {bearing.ref === 'T' ? ', true' : ''}
        </p>
      )}
      <div className="mp-sheet-actions">
        {place && onDirect && (
          <button type="button" className="mp-go" onClick={() => onDirect({ ident: place.ident, name: place.name, lat: place.lat, lon: place.lon })}>
            Direct To
          </button>
        )}
        {chosen.kind === 'airport' && onAirportInfo && (
          <button type="button" className="mp-quiet" onClick={() => onAirportInfo(chosen.ident)}>
            Airport Info
          </button>
        )}
        {chosen.kind === 'airport' && onAddToRoute && routeIdents.indexOf(chosen.ident) < 0 && (
          <button type="button" className="mp-quiet" onClick={() => onAddToRoute(chosen.ident)}>
            Add to route
          </button>
        )}
        <button type="button" className="mp-quiet last" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  )
}

/** One line of the Flight Plan pane: a point on the route and the stretch that leads to it. */
interface PlanRow {
  ident: string
  name: string
  frequency: string | null
  dtk: number | null
  nm: number | null
  minutes: number | null
  totalNm: number
}

/** The leg's route points in order: the departure, each radio station, the arrival. Checkpoint towns are left to the Flight Plan page. */
function planRows(leg: Leg, brief: LegBrief | null): PlanRow[] {
  const rows: PlanRow[] = [{ ident: leg.from.ident, name: leg.from.name, frequency: null, dtk: null, nm: null, minutes: null, totalNm: 0 }]
  if (!brief) {
    rows.push({ ident: leg.to.ident, name: leg.to.name, frequency: null, dtk: null, nm: leg.distanceNm, minutes: leg.minutes, totalNm: leg.distanceNm })
    return rows
  }
  let lastNm = 0
  let lastMinutes = 0
  for (const row of brief.navLog) {
    if (row.kind !== 'vor' && row.kind !== 'ndb' && row.kind !== 'arrival') continue
    rows.push({
      ident: row.ident ?? (row.kind === 'arrival' ? leg.to.ident : row.name),
      name: row.name,
      frequency: row.frequency,
      dtk: row.courseDeg,
      nm: row.totalNm - lastNm,
      minutes: row.totalMinutes - lastMinutes,
      totalNm: row.totalNm
    })
    lastNm = row.totalNm
    lastMinutes = row.totalMinutes
  }
  return rows
}

/**
 * The page to plan and fly from. The map is always the top pane (the left one in a wide window); the button at the
 * bottom center of the map opens or closes the other pane, and the strip on that pane's top edge picks what it shows.
 */
export function MapScreen({
  leg,
  live,
  brief,
  descent,
  onPause,
  here,
  onRefreshWeather,
  cabin,
  source,
  weather,
  vatsim = false,
  extras,
  wide = false,
  above,
  onCruise,
  onOpenPlan,
  direct = null,
  onDirect,
  onAirportInfo,
  onAddToRoute
}: {
  leg: Leg | null
  live: LiveSim
  brief: LegBrief | null
  descent: DescentSettings | null
  onPause: (on: boolean) => void
  here: WeatherNear | null
  onRefreshWeather: () => void
  cabin: CabinReading | null
  source: MapSource
  /** Real-world weather is on, so radar and winds can show. */
  weather: boolean
  /** VATSIM mode is on, so the map shows who is controlling. */
  vatsim?: boolean
  extras: LegExtras | null
  /** A wide window: the map on the left, the other pane down the right. */
  wide?: boolean
  /** Cards to show first in the Info pane. */
  above?: ReactNode
  /** Sets the leg's cruise altitude; null goes back to what Journeys suggests. */
  onCruise?: (cruiseFt: number | null) => Promise<unknown>
  /** Opens the Flight Plan page. */
  onOpenPlan?: () => void
  /** The place being flown straight to, if any. The Journey and its route are not changed by it. */
  direct?: DirectTo | null
  /** Starts a Direct To, or with null cancels it. Without it the page offers no Direct To. */
  onDirect?: (to: DirectTo | null) => void
  /** Opens an airport's page. */
  onAirportInfo?: (ident: string) => void
  /** Adds an airport to the route being planned. */
  onAddToRoute?: (ident: string) => void
}) {
  const [open, setOpenState] = useState(() => kept.open ?? true)
  const [picked, setPicked] = useState<PaneKey | null>(() => kept.pane)
  const [cruiseOpen, setCruiseOpen] = useState(false)
  const [hits, setHits] = useState<MapHit[]>([])
  const [chosen, setChosen] = useState<MapHit | null>(null)
  const closeSheet = () => {
    setHits([])
    setChosen(null)
  }

  const airborne = live.connected && live.onGround === false
  const flying = live.connected && (live.onGround === false || live.flightId !== null)
  const progress = leg && flying && live.lat !== null && live.lon !== null ? routeProgress(leg, { lat: live.lat, lon: live.lon }) : null
  const gs = live.gsKts ?? 0
  const next = brief && progress ? nextCheckpoint(brief.navLog, progress.alongNm) : null
  // Before takeoff the line shows the first waypoint, as planned.
  const upcoming = next ?? (brief && !progress && brief.navLog.length ? { row: brief.navLog[0], index: 0, inNm: brief.navLog[0].totalNm } : null)
  const after = upcoming && brief ? (brief.navLog[upcoming.index + 1] ?? null) : null
  const tod = progress && descent && live.altFt != null && brief?.arrival ? descentAhead(live.altFt, live.gsKts, progress.toGoNm, brief.arrival.elevationFt, descent) : null
  const descending = tod !== null && live.altFt != null && live.altFt > tod.levelOffFt + 200
  const segments = leg?.vorRoute?.length ? routeSegments(leg) : []
  const onSegment = leg && progress && segments.length ? currentSegment(leg, progress.alongNm) : null
  const stretch = onSegment !== null ? segments[onSegment] : null
  const station = stretch && isVor(stretch.to) ? stretch.to : null
  const stationInNm = stretch && progress && onSegment !== null ? segments.slice(0, onSegment + 1).reduce((sum, segment) => sum + segment.distanceNm, 0) - progress.alongNm : null
  // In flight, the ground that matters is what is still ahead.
  const ahead = brief && progress ? brief.profile.filter((point) => point.alongNm >= progress.alongNm - 2) : []
  const highestFt = brief ? (ahead.length ? Math.max(...ahead.map((point) => point.groundFt)) : brief.cruise.highestGroundFt) : null
  const overFt = brief && highestFt !== null ? (progress && live.altFt != null ? live.altFt : brief.cruise.plannedFt) - highestFt : null

  // Until the player picks a pane: the leg from the side on the ground, the next waypoint in the air.
  const pane: PaneKey = picked ?? (airborne ? 'nav' : 'profile')
  const setOpen = (on: boolean) => {
    kept.open = on
    setOpenState(on)
  }
  const pick = (key: PaneKey) => {
    kept.pane = key
    setPicked(key)
  }
  // Bearings and distances are from the aircraft, or from the departure when the sim gives no position.
  const position: LatLon | null = live.connected && live.lat !== null && live.lon !== null ? { lat: live.lat, lon: live.lon } : null
  const origin: LatLon | null = position ?? leg?.from ?? null
  const originName = position ? 'the aircraft' : leg ? leg.from.ident : ''
  const variationAt = (point: LatLon) => variationFrom(point, leg?.vorRoute)
  const xtk = leg && position && airborne ? crossTrackNm([leg.from, ...(leg.vorRoute ?? []), leg.to], position) : null
  const canCruise = onCruise !== undefined && brief !== null
  const toggleCruise = canCruise ? () => setCruiseOpen(!cruiseOpen) : undefined
  const none = '--'

  // The way the aircraft is moving over the ground, or where it points when the sim doesn't say.
  const trackField =
    live.trackTrue != null ? (
      <Field label="TRK" value={deg(live.trackTrue)} unit="T" />
    ) : (
      <Field label="HDG" value={live.headingTrue == null ? none : deg(live.headingTrue)} unit={live.headingTrue == null ? undefined : 'T'} />
    )
  const xtkText = xtk !== null ? crossTrackText(xtk).split(' ') : null

  let bar: ReactNode
  if (direct) {
    const bearing = origin ? bearingShown(bearingTrue(origin, direct), variationAt(origin)) : null
    const nm = origin ? distanceBetweenNm(origin, direct) : null
    // In the air the time is at the speed over the ground now; before that, at the planned cruise speed.
    const speed = airborne && gs > 30 ? gs : !airborne && brief ? brief.plan.tasKts : null
    const ete = nm !== null && speed ? (nm / speed) * 60 : null
    const today = new Date()
    const nowMin = live.simLocalMin ?? today.getHours() * 60 + today.getMinutes()
    bar = (
      <>
        {airborne && <Field label="GS" value={String(Math.round(gs))} unit="kt" />}
        {airborne && <Field label="ALT" value={live.altFt == null ? none : num(live.altFt)} unit={live.altFt == null ? undefined : 'ft'} />}
        {airborne && trackField}
        <Field label="BRG" value={bearing ? deg(bearing.deg) : none} unit={bearing ? bearing.ref : undefined} />
        <Field label="DIST" value={nm !== null ? miles(nm) : none} unit={nm !== null ? 'nm' : undefined} />
        <Field label="ETE" value={ete !== null ? clock(ete) : none} />
        <Field label="ETA" value={ete !== null ? timeOfDay(minutesLater(nowMin, ete)) : none} unit={ete !== null ? 'LCL' : undefined} />
      </>
    )
  } else if (airborne && progress) {
    bar = (
      <>
        <Field label="GS" value={String(Math.round(gs))} unit="kt" />
        <Field label="ALT" value={live.altFt == null ? none : num(live.altFt)} unit={live.altFt == null ? undefined : 'ft'} />
        {trackField}
        <Field label="XTK" value={xtkText ? xtkText[0] : none} unit={xtkText ? xtkText.slice(1).join(' ') : undefined} />
        <Field label="DIS (dest)" value={String(Math.round(progress.toGoNm))} unit="nm" />
        <Field label="ETE (dest)" value={gs > 30 ? clock((progress.toGoNm / gs) * 60) : none} />
        <Field label={next ? `DTK ${next.row.ident ?? next.row.name}` : 'DTK'} value={next ? deg(next.row.courseDeg) : none} />
      </>
    )
  } else {
    bar = (
      <>
        <Field label="DIST" value={leg ? String(Math.round(leg.distanceNm)) : none} unit={leg ? 'nm' : undefined} />
        <Field label="ETE" value={leg ? clock(leg.minutes) : none} />
        <Field label="Flight Fuel" value={leg ? String(Math.round(leg.fuelGal)) : none} unit={leg ? 'gal' : undefined} />
        <Field label="ALT" value={brief ? num(brief.cruise.plannedFt) : none} unit={brief ? 'ft' : undefined} onTap={toggleCruise} on={cruiseOpen} />
        <Field label="DTK" value={brief ? deg(brief.cruise.courseDeg) : none} />
        <Field label="Highest Terrain" value={brief ? num(brief.cruise.highestGroundFt) : none} unit={brief ? 'ft' : undefined} />
      </>
    )
  }

  const cruiseButton = brief && (
    <button type="button" className={cruiseOpen ? 'mp-alt on' : 'mp-alt'} disabled={!canCruise} aria-expanded={cruiseOpen} onClick={toggleCruise}>
      <div>
        <span>Planned ALT</span>
        <strong>{feet(brief.cruise.plannedFt)}</strong>
        {canCruise && <em>Change</em>}
      </div>
    </button>
  )

  const mapPane = (
    <div className="mp-map">
      <MoveMap
        leg={leg}
        brief={brief}
        live={live}
        source={source}
        weather={weather}
        vatsim={vatsim}
        efb
        onPick={(found) => {
          setHits(found)
          setChosen(found.length === 1 ? found[0] : null)
          if (found.length) setCruiseOpen(false)
        }}
        direct={direct}
        marked={chosen && chosen.kind !== 'airspace' && !(chosen.kind === 'atc' && chosen.over === 'area') ? chosen : null}
        ruler
        cruiseKts={brief ? brief.plan.tasKts : null}
        turns
      />
      <div className="m-chips">
        {station && stretch && (
          <div className="m-chip">
            <strong>
              {station.ident} {frequencyLabel(station)}
            </strong>
            <span>
              {stretch.inboundCourse !== null ? `${deg(stretch.inboundCourse)} in` : ''}
              {stationInNm !== null ? `${stretch.inboundCourse !== null ? ', ' : ''}${Math.round(Math.max(0, stationInNm))} nm` : ''}
            </span>
          </div>
        )}
        {descending && tod && (
          <div className="m-chip">
            <strong>{tod.toTodNm <= 0 ? 'Descend now' : `Descend in ${Math.round(tod.toTodNm)} nm`}</strong>
            <span>
              {tod.minutes !== null && tod.toTodNm > 0 ? `${clock(tod.minutes)}, ` : ''}
              to {feet(tod.levelOffFt)}
            </span>
          </div>
        )}
      </div>
      {cruiseOpen && brief && onCruise && <CruisePanel cruise={brief.cruise} onSet={onCruise} onClose={() => setCruiseOpen(false)} />}
      <button
        type="button"
        className={open ? 'mp-split-toggle on' : 'mp-split-toggle'}
        aria-label={open ? 'Close the split screen' : 'Open the split screen'}
        aria-pressed={open}
        onClick={() => setOpen(!open)}
      >
        <svg viewBox="0 0 32 24" aria-hidden="true">
          <rect x="3" y="3" width="26" height="18" rx="3" className="mp-line" />
          {wide ? <path d="M19 3v18" className="mp-line" /> : <path d="M3 13h26" className="mp-line" />}
          {wide ? <path d={open ? 'M22 9l3 3-3 3z' : 'M26 9l-3 3 3 3z'} /> : <path d={open ? 'M13 15.5h6l-3 3.5z' : 'M13 19h6l-3-3.5z'} />}
        </svg>
      </button>
      {hits.length > 0 && (
        <PickSheet
          hits={hits}
          chosen={chosen}
          onChoose={setChosen}
          origin={origin}
          originName={originName}
          variationAt={variationAt}
          routeIdents={leg ? [leg.from.ident, ...(leg.vorRoute ?? []).map((fix) => fix.ident), leg.to.ident] : []}
          onDirect={
            onDirect
              ? (to) => {
                  onDirect(to)
                  closeSheet()
                }
              : undefined
          }
          onAirportInfo={onAirportInfo}
          onAddToRoute={
            onAddToRoute
              ? (ident) => {
                  onAddToRoute(ident)
                  closeSheet()
                }
              : undefined
          }
          onClose={closeSheet}
        />
      )}
    </div>
  )

  const rows = leg ? planRows(leg, brief) : []
  const found = progress ? rows.findIndex((row, i) => i > 0 && row.totalNm > progress.alongNm + 0.5) : -1
  const active = progress ? (found < 0 ? rows.length - 1 : found) : -1
  const planPane = (
    <Scroll>
      {leg ? (
        <div className="t-table">
          <div className="t-tr head">
            <span className="c-name">Waypoint</span>
            <span>DTK</span>
            <span>DIST</span>
            <span>ETE</span>
          </div>
          {rows.map((row, i) => {
            const isActive = i === active && progress !== null
            const toGoNm = isActive ? Math.max(0, row.totalNm - progress.alongNm) : null
            return (
              <div key={`${row.ident}-${i}`} className={isActive ? 't-tr on' : active >= 0 && i < active ? 't-tr done' : 't-tr'}>
                <span className="c-name">
                  <strong>{row.ident}</strong>
                  <small>
                    {row.name}
                    {row.frequency ? `, ${row.frequency}` : ''}
                  </small>
                </span>
                <span className={isActive ? 'c-big' : undefined}>{row.dtk !== null ? deg(row.dtk) : ''}</span>
                <span>{toGoNm !== null ? `${Math.round(toGoNm)} nm` : row.nm !== null ? `${Math.round(row.nm)} nm` : ''}</span>
                <span>{toGoNm !== null ? (gs > 30 ? clock((toGoNm / gs) * 60) : '') : row.minutes !== null ? clock(row.minutes) : ''}</span>
              </div>
            )
          })}
          <div className="t-tr total">
            <span className="c-name">
              <strong>{progress ? 'To destination' : 'Total'}</strong>
            </span>
            <span />
            <span>{Math.round(progress ? progress.toGoNm : leg.distanceNm)} nm</span>
            <span>{progress ? (gs > 30 ? clock((progress.toGoNm / gs) * 60) : '') : clock(leg.minutes)}</span>
          </div>
        </div>
      ) : (
        <Empty>No flight planned.</Empty>
      )}
      {cruiseButton && <div className="mp-plan-alt">{cruiseButton}</div>}
      {onOpenPlan && <Action label="Open Flight Plan" onClick={onOpenPlan} />}
    </Scroll>
  )

  const profilePane = (
    <div className="mp-profile">
      <div className="mp-facts">
        {highestFt !== null && (
          <div className="p-fact">
            <span>{ahead.length ? 'Highest ahead' : 'Highest'}</span>
            <strong>{feet(highestFt)}</strong>
          </div>
        )}
        {overFt !== null && (
          <div className="p-fact">
            <span>Clearance</span>
            <strong className={overFt < 1000 ? 'low' : undefined}>{feet(overFt)}</strong>
          </div>
        )}
        {cruiseButton}
      </div>
      <div className="mp-profile-view">
        {leg && brief ? (
          <Profile leg={leg} brief={brief} descent={descent} aircraft={progress && live.altFt != null ? { alongNm: progress.alongNm, altFt: live.altFt } : null} extras={extras} />
        ) : (
          <Empty>{leg ? 'Getting the flight.' : 'No flight planned.'}</Empty>
        )}
      </div>
    </div>
  )

  const navPane = (
    <Scroll>
      {upcoming ? (
        <div className="t-table mp-nav">
          <div className="t-tr head">
            <span className="c-name">{progress ? 'Next waypoint' : 'First waypoint'}</span>
            <span>DTK</span>
            <span>HDG</span>
            <span>Freq</span>
            <span>DIST</span>
            <span>ETE</span>
          </div>
          <div className="t-tr on">
            <span className="c-name">
              <strong>{upcoming.row.ident ?? upcoming.row.name}</strong>
              {upcoming.row.ident && <small>{upcoming.row.name}</small>}
            </span>
            <span className="c-big">{deg(upcoming.row.courseDeg)}</span>
            <span>{upcoming.row.headingDeg !== null ? deg(upcoming.row.headingDeg) : ''}</span>
            <span>{upcoming.row.frequency ?? ''}</span>
            <span>{Math.round(upcoming.inNm)} nm</span>
            <span>{progress ? (gs > 30 ? clock((upcoming.inNm / gs) * 60) : '') : clock(upcoming.row.legMinutes)}</span>
          </div>
          {after && (
            <div className="t-tr then">
              <span className="c-name">
                <strong>Then {after.ident ?? after.name}</strong>
              </span>
              <span>{deg(after.courseDeg)}</span>
              <span>{after.headingDeg !== null ? deg(after.headingDeg) : ''}</span>
              <span>{after.frequency ?? ''}</span>
              <span>{Math.round(after.legNm)} nm</span>
              <span>{clock(after.legMinutes)}</span>
            </div>
          )}
        </div>
      ) : (
        <Empty>{leg ? (brief ? 'No waypoint ahead.' : 'Getting the flight.') : 'No flight planned.'}</Empty>
      )}
      {leg && (
        <Card title="Destination" aside={leg.to.ident}>
          <Stats>
            <Stat label="DIST" value={String(Math.round(progress ? progress.toGoNm : leg.distanceNm))} unit="nm" />
            <Stat label="ETE" value={progress ? (gs > 30 ? clock((progress.toGoNm / gs) * 60) : none) : clock(leg.minutes)} />
            {progress && <Stat label="GS" value={String(Math.round(gs))} unit="kt" />}
          </Stats>
        </Card>
      )}
      {descent && leg && (
        <Card title="Top of descent" aside={tod ? `${descent.angleDeg}° to ${feet(tod.levelOffFt)}` : undefined}>
          {descending && tod && (
            <Stats>
              <Stat label="Starts in" value={tod.toTodNm <= 0 ? 'Now' : String(Math.round(tod.toTodNm))} unit={tod.toTodNm <= 0 ? undefined : 'nm'} />
              {tod.minutes !== null && tod.toTodNm > 0 && <Stat label="Time" value={clock(tod.minutes)} />}
            </Stats>
          )}
          <Switch label={`Pause the sim ${descent.minutesBefore} min before`} on={descent.pauseBeforeTod} onChange={onPause} />
        </Card>
      )}
    </Scroll>
  )

  const infoPane = (
    <Scroll>
      {above}
      <Card title="Weather here" aside={here ? `${here.weather.ident}${here.distanceNm >= 0.5 ? `, ${Math.round(here.distanceNm)} nm away` : ''}` : undefined}>
        {here ? (
          <>
            <Stats>
              <Stat label="Altimeter" value={here.weather.altimeterInHg === null ? 'None' : here.weather.altimeterInHg.toFixed(2)} unit="inHg" />
              <Stat label="Altimeter" value={here.weather.altimeterHpa === null ? 'None' : String(Math.round(here.weather.altimeterHpa))} unit="hPa" />
              {here.weather.category && <Stat label="Conditions" value={here.weather.category} />}
            </Stats>
            <Row label="Wind" value={windText(here.weather)} />
            <Row label="Sky" value={skyText(here.weather)} />
            <Row label="Reported" value={reportedAt(here.weather)} />
          </>
        ) : (
          <Empty>{live.connected ? 'No report nearby.' : 'Shows once the sim is running.'}</Empty>
        )}
        {live.connected && <Action label="Refresh" onClick={onRefreshWeather} />}
      </Card>
      {cabin && cabin.parties.length > 0 && (
        <Card title="Aboard">
          <div className="t-list">
            {cabin.parties.map((party) => (
              <div key={party.partyId} className="t-item">
                <div className="t-item-main">
                  <strong>{party.summary}</strong>
                  {party.worst && <span>{party.worst}</span>}
                </div>
                <div className="t-item-side">
                  <Meter value={party.comfort} />
                  <span>comfort {Math.round(party.comfort)}</span>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </Scroll>
  )

  return (
    <div className={wide ? 'mp wide' : 'mp'}>
      <div className={airborne && (direct || progress) ? 'mp-bar seven' : 'mp-bar'}>{bar}</div>
      {direct && (
        <div className="mp-direct-bar">
          <div className="mp-direct-name">
            <span>Direct To</span>
            <strong>{direct.ident}</strong>
            <em>{direct.name}</em>
          </div>
          {onDirect && (
            <button type="button" className="mp-quiet" onClick={() => onDirect(null)}>
              Cancel Direct To
            </button>
          )}
        </div>
      )}
      <div className="mp-split">
        {mapPane}
        {open && (
          <div className="mp-pane">
            <nav className="mp-pick" aria-label="Split screen">
              {PANES.map((item) => (
                <button key={item.key} type="button" className={item.key === pane ? 'on' : undefined} aria-pressed={item.key === pane} onClick={() => pick(item.key)}>
                  {item.label}
                </button>
              ))}
            </nav>
            <div className="mp-pane-body">{pane === 'plan' ? planPane : pane === 'profile' ? profilePane : pane === 'nav' ? navPane : infoPane}</div>
          </div>
        )}
      </div>
    </div>
  )
}
