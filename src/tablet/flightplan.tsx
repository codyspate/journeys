import { type ReactNode, useState } from 'react'
import type { LiveSim } from '../shared/airframe'
import type { LegBrief, NavLogRow } from '../shared/brief'
import { CRUISE_CHOICE, type Journey, type Leg } from '../shared/journey'
import { formatCourse, isNdbFix, isVor, type RouteSegment, routeSegments } from '../shared/vorCourse'
import { nextCheckpoint, routeProgress } from '../renderer/src/flightProgress'
import { SendToAvionics } from './avionics'
import { Card, deg, Empty, feet, num, Row, Scroll, Stat, Stats } from './ui'
import './flightplan.css'

/**
 * SPIKE. The Flight Plan page: the route on one line, a row of data fields, the waypoints grouped as Origin,
 * Enroute and Destination, and a bar of tabs along the bottom for Route, PERF, NavLog and Warnings. What can be
 * changed about the flight is offered for the next leg only.
 */

type Tab = 'route' | 'perf' | 'navlog' | 'warnings'
type SetCruise = (cruiseFt: number | null) => Promise<unknown>

const pad = (value: number) => String(value).padStart(2, '0')
/** Minutes as h:mm, rounded first so 59.6 minutes reads 1:00. */
const hmm = (minutes: number) => {
  const total = Math.max(0, Math.round(minutes))
  return `${Math.floor(total / 60)}:${pad(total % 60)}`
}
/** The time on this device's clock so many minutes from now. */
const clockIn = (minutes: number) => {
  const at = new Date(Date.now() + minutes * 60000)
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`
}
const place = (row: NavLogRow) => (row.ident ? `${row.ident}${row.frequency ? ` ${row.frequency}` : ''}` : row.name)
const windLine = (wind: { fromTrue: number; kts: number }) => (wind.kts < 1 ? 'Calm' : `${deg(wind.fromTrue)} true at ${Math.round(wind.kts)} kt`)

/** What to track on a stretch of a radio route: a radial or bearing out of one station, the course in to the next. */
function guidance(segment: RouteSegment): string {
  const parts: string[] = []
  if (segment.outboundRadial !== null && isVor(segment.from)) {
    const course = formatCourse(segment.outboundRadial)
    parts.push(isNdbFix(segment.from) ? `out on ${course}` : `out on R-${course.slice(0, 3)}`)
  }
  if (segment.inboundCourse !== null) parts.push(`in on ${formatCourse(segment.inboundCourse)}`)
  return parts.join(', ')
}

const TAB_ICONS: Record<Tab, string> = {
  route: 'M5 3a3 3 0 0 1 1 5.8v6.4A3 3 0 1 1 4 15.2V8.8A3 3 0 0 1 5 3zm14 0a3 3 0 0 1 1 5.8V21h-2V8.8A3 3 0 0 1 19 3zm-8 2h3v2h-3zm0 6h3v2h-3zm0 6h3v2h-3z',
  perf: 'M12 4a10 10 0 0 1 10 10v4H2v-4A10 10 0 0 1 12 4zm0 2a8 8 0 0 0-8 8v2h16v-2a8 8 0 0 0-8-8zm4.6 2.6l1.4 1.4-4.2 4.6a2 2 0 1 1-1.6-1.4z',
  navlog: 'M4 4h16v16H4zm2 2v3h4V6zm6 0v3h6V6zM6 11v3h4v-3zm6 0v3h6v-3zm-6 5v2h4v-2zm6 0v2h6v-2z',
  warnings: 'M12 2.5l10.5 18.5h-21zm0 4L4.9 19h14.2zM11 10h2v5h-2zm0 6h2v2h-2z'
}

const TAB_LABELS: Record<Tab, string> = { route: 'Route', perf: 'PERF', navlog: 'NavLog', warnings: 'Warnings' }

/** One of the data fields across the top. With `onTap` it is a button that opens its picker. */
function Field({ label, value, unit, sub, onTap, on }: { label: string; value: string; unit?: string; sub?: string; onTap?: () => void; on?: boolean }) {
  const inside = (
    <div className="fp-field-in">
      <div className="fp-field-label">
        {label}
        {onTap && (
          <svg className="fp-field-edit" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 16.5V20h3.5L18 9.5 14.5 6zM16 4.5L19.5 8l1.2-1.2a1.4 1.4 0 0 0 0-2L19.2 3.3a1.4 1.4 0 0 0-2 0z" />
          </svg>
        )}
      </div>
      <div className="fp-field-value">
        {value}
        {unit && <small> {unit}</small>}
      </div>
      {sub && <div className="fp-field-sub">{sub}</div>}
    </div>
  )
  if (onTap) {
    return (
      <button
        type="button"
        className={on ? 'fp-field tap on' : 'fp-field tap'}
        aria-label={`${label} ${value}${unit ? ` ${unit}` : ''}, change`}
        aria-expanded={on}
        onClick={onTap}
      >
        {inside}
      </button>
    )
  }
  return <div className="fp-field">{inside}</div>
}

/** The VFR levels worth offering for a leg: right for its direction, from a little under the terrain floor up. */
function vfrLevels(cruise: LegBrief['cruise'], ceilingFt: number | null): number[] {
  const fits = (ft: number) => (Math.round((ft - 500) / 1000) % 2 === 1) === cruise.eastbound
  const windTop = cruise.winds && cruise.winds.length ? cruise.winds[cruise.winds.length - 1].altitudeFt : 0
  const top = Math.min(CRUISE_CHOICE.highestFt, Math.max(ceilingFt ?? 17500, cruise.lowestFt, cruise.suggestedFt, windTop))
  let from = Math.max(1500, CRUISE_CHOICE.lowestFt, Math.ceil((cruise.lowestFt - 4000 - 500) / 1000) * 1000 + 500)
  if (!fits(from)) from += 1000
  const levels: number[] = []
  for (let ft = from; ft <= top; ft += 2000) levels.push(ft)
  return levels
}

/**
 * The altitude picker: the planned altitude with a step either way, then the VFR levels for the leg's direction
 * to tap, each with the forecast wind and ground speed where there is one. Without `onSet` it only shows.
 */
function AltitudePicker({
  cruise,
  ceilingFt,
  onSet,
  busy,
  error
}: {
  cruise: LegBrief['cruise']
  ceilingFt: number | null
  onSet?: (cruiseFt: number | null) => void
  busy: boolean
  error: string | null
}) {
  const { lowestFt, highestFt } = CRUISE_CHOICE
  const levels = vfrLevels(cruise, ceilingFt)
  const windAt = (ft: number) => (cruise.winds ? cruise.winds.find((option) => option.altitudeFt === ft) : undefined)
  return (
    <div className="fp-alt">
      <div className="fp-alt-rule">
        <span>
          Course {deg(cruise.courseDeg)} {cruise.magnetic ? 'mag' : 'true'}
        </span>
        <span>{cruise.eastbound ? 'East: Odd' : 'West: Even'}</span>
        <span>VFR: 500'</span>
      </div>
      {onSet && (
        <div className="fp-step-row">
          <button
            type="button"
            className="fp-step"
            aria-label="1,000 feet lower"
            disabled={busy || cruise.plannedFt - 1000 < lowestFt}
            onClick={() => onSet(cruise.plannedFt - 1000)}
          >
            -
          </button>
          <div className="fp-step-value">
            <strong>{num(cruise.plannedFt)}</strong>
            <small> ft</small>
            <div className="fp-step-tag">{busy ? 'Setting' : cruise.chosen ? 'Yours' : 'Suggested'}</div>
          </div>
          <button
            type="button"
            className="fp-step"
            aria-label="1,000 feet higher"
            disabled={busy || cruise.plannedFt + 1000 > highestFt}
            onClick={() => onSet(cruise.plannedFt + 1000)}
          >
            +
          </button>
        </div>
      )}
      {error && (
        <p className="f-error" role="alert">
          {error}
        </p>
      )}
      {cruise.plannedFt < cruise.lowestFt && <p className="f-note">Below {feet(cruise.lowestFt)}, the lowest level that clears the ground by your margin.</p>}
      {onSet && cruise.chosen && (
        <button type="button" className="fp-suggest" disabled={busy} onClick={() => onSet(null)}>
          Use the suggested {feet(cruise.suggestedFt)}
        </button>
      )}
      <div className="fp-levels">
        <div className="fp-level head">
          <div className="fp-level-in">
            <div className="fp-level-alt">ALT</div>
            <div className="fp-level-wind">{cruise.winds ? 'Wind, forecast' : 'Wind'}</div>
            <div className="fp-level-gs">GS</div>
          </div>
        </div>
        {levels.map((ft) => {
          const wind = windAt(ft)
          const planned = ft === cruise.plannedFt
          const inside = (
            <div className="fp-level-in">
              <div className="fp-level-alt">
                <strong>{num(ft)}</strong>
                {planned && <em className="fp-tag on">Planned</em>}
                {ft === cruise.suggestedFt && <em className="fp-tag">Suggested</em>}
                {ft < cruise.lowestFt && <em className="fp-tag low">Below terrain clearance</em>}
              </div>
              <div className="fp-level-wind">{wind ? windLine(wind) : ''}</div>
              <div className="fp-level-gs">{wind ? `${Math.round(wind.gsKts)} kt` : ''}</div>
            </div>
          )
          return onSet ? (
            <button key={ft} type="button" className={planned ? 'fp-level on' : 'fp-level'} aria-pressed={planned} disabled={busy} onClick={() => onSet(ft)}>
              {inside}
            </button>
          ) : (
            <div key={ft} className={planned ? 'fp-level on' : 'fp-level'}>
              {inside}
            </div>
          )
        })}
      </div>
      {!cruise.winds && <p className="f-note">No winds forecast.</p>}
      {cruise.heldByCeiling && <Row label="Held under your ceiling" value={feet(ceilingFt ?? 0)} />}
    </div>
  )
}

/** One option of the flight that can be set for the next leg. More are added to the list in FlightPlanScreen. */
interface FlightOption {
  key: string
  label: string
  value: string
  tag?: string
  editor: ReactNode
}

function Options({ options, editable, isNext }: { options: FlightOption[]; editable: boolean; isNext: boolean }) {
  return (
    <Card title="Flight options" aside={editable ? 'This leg' : 'Read only'}>
      {!isNext && <p className="f-note">Options are set when this is the next leg.</p>}
      {options.map((option) => (
        <div key={option.key} className="fp-opt">
          <div className="fp-opt-head">
            <span className="fp-opt-label">{option.label}</span>
            <strong>{option.value}</strong>
            {option.tag && <em className="fp-tag">{option.tag}</em>}
          </div>
          {option.editor}
        </div>
      ))}
    </Card>
  )
}

/** The Flight Plan page for one leg of the Journey. */
export function FlightPlanScreen(props: {
  wide: boolean
  journey: Journey
  leg: Leg
  live: LiveSim
  brief: LegBrief | null
  isNext: boolean
  /** Sets this leg's cruise altitude, or with null goes back to the suggestion. Missing where it can't be changed. */
  onCruise?: SetCruise
}) {
  const { wide, journey, leg, live, brief, isNext, onCruise } = props
  const [tab, setTab] = useState<Tab>('route')
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const perf = journey.performance
  const editable = isNext && leg.status === 'planned' && Boolean(onCruise)
  const setCruise =
    editable && onCruise
      ? (cruiseFt: number | null) => {
          setBusy(true)
          setError(null)
          onCruise(cruiseFt)
            .catch((problem) => setError(problem instanceof Error ? problem.message : String(problem)))
            .then(() => setBusy(false))
        }
      : undefined

  const flying = isNext && live.connected && live.onGround === false && live.lat !== null && live.lon !== null
  const progress = flying ? routeProgress(leg, { lat: live.lat!, lon: live.lon! }) : null
  const gs = live.gsKts ?? 0
  const moving = gs > 30
  const number = journey.legs.findIndex((other) => other.id === leg.id) + 1
  const segments = leg.vorRoute && leg.vorRoute.length ? routeSegments(leg) : []
  const routeLine = [leg.from.ident, ...(leg.vorRoute ?? []).map((fix) => fix.ident), leg.to.ident].join(' ')
  const cruise = brief ? brief.cruise : null
  const navLog = brief ? brief.navLog : []
  const last = navLog.length ? navLog[navLog.length - 1] : null

  // The wind along the route, from what it does to the planned time: more than the cruise speed is a tailwind.
  const plannedGs = last && last.totalMinutes > 0 ? (last.totalNm / last.totalMinutes) * 60 : null
  const alongKts = brief && brief.wind && brief.wind.kts >= 1 && plannedGs !== null ? plannedGs - perf.cruiseKts : null
  const alongText =
    alongKts === null ? undefined : Math.abs(alongKts) < 0.5 ? 'No head or tail wind' : `${Math.round(Math.abs(alongKts))} kt ${alongKts > 0 ? 'tailwind' : 'headwind'}`
  const etaMinutes = progress ? (moving ? (progress.toGoNm / gs) * 60 : null) : leg.minutes
  const arrivalFuel = perf.usableFuelGal - leg.fuelGal
  const reserveGal = (perf.reserveMinutes / 60) * perf.burnGph

  const openPicker = () => setPicking((open) => !open)
  const pick = (next: Tab) => {
    setPicking(false)
    setTab(next)
  }

  const head = (
    <div className="fp-head">
      <div className="fp-route">
        <div className="fp-route-line">{routeLine}</div>
        <div className="fp-route-sub">
          {isNext ? 'Next leg' : 'Leg'} {number} of {journey.legs.length}
        </div>
      </div>
      <div className={flying ? 'fp-mode nav' : 'fp-mode'}>{flying ? 'Navigating' : 'Planning'}</div>
    </div>
  )

  const fields = (
    <div className="fp-fields">
      <Field label="DIS" value={String(Math.round(leg.distanceNm))} unit="nm" />
      <Field label="Flight Fuel" value={String(Math.round(leg.fuelGal))} unit="gal" />
      <Field label="ETE" value={hmm(leg.minutes)} sub={alongText} />
      <Field
        label="ETA"
        value={etaMinutes === null ? 'None' : clockIn(etaMinutes)}
        sub={etaMinutes === null ? undefined : progress ? 'Your clock, at this speed' : 'Your clock, leaving now'}
      />
      <Field label="Aircraft" value={perf.name} sub={`${Math.round(perf.cruiseKts)} kt, ${perf.burnGph} gph`} />
      <Field
        label="Altitude"
        value={cruise ? num(cruise.plannedFt) : 'None'}
        unit={cruise ? 'ft' : undefined}
        sub={cruise ? (busy ? 'Setting' : cruise.chosen ? 'Yours' : 'Suggested') : undefined}
        onTap={cruise && setCruise ? openPicker : undefined}
        on={picking}
      />
    </div>
  )

  const tabs: Tab[] = wide ? ['perf', 'navlog', 'warnings'] : ['route', 'perf', 'navlog', 'warnings']
  const shown: Tab = wide && tab === 'route' ? 'perf' : tab
  const bar = (
    <nav className="fp-tabs" aria-label="Flight plan">
      {tabs.map((key) => (
        <button key={key} type="button" className={!picking && key === shown ? 'on' : undefined} aria-pressed={!picking && key === shown} onClick={() => pick(key)}>
          <div className="fp-tab-in">
            <svg className="fp-tab-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d={TAB_ICONS[key]} fillRule="evenodd" />
            </svg>
            {TAB_LABELS[key]}
          </div>
        </button>
      ))}
    </nav>
  )

  if (!brief || !cruise) {
    return (
      <div className={wide ? 'fp-page wide' : 'fp-page'}>
        {head}
        {fields}
        {!isNext && <p className="fp-readonly">Options are set when this is the next leg.</p>}
        <div className="fp-body">
          <Scroll resetKey={leg.id}>
            <Empty>Getting the leg.</Empty>
          </Scroll>
        </div>
        {bar}
      </div>
    )
  }

  const ceilingFt = journey.limits.maxAltitudeFt
  const next = progress ? nextCheckpoint(navLog, progress.alongNm) : null
  const nextIndex = progress ? (next ? next.index : navLog.length) : null

  // The route's own points: the stations and the arrival, each with the stretch flown to reach it.
  const stops = navLog
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row.kind === 'vor' || row.kind === 'ndb' || row.kind === 'arrival')
    .map(({ row, index }, i, all) => {
      const before = i > 0 ? all[i - 1].row : null
      const segment = segments.find((candidate) => candidate.to.ident === row.ident && Math.abs(candidate.to.lat - row.lat) < 0.02 && Math.abs(candidate.to.lon - row.lon) < 0.02)
      return { row, index, legNm: row.totalNm - (before ? before.totalNm : 0), segment: segment ?? null }
    })
  const activeStop = progress ? stops.findIndex(({ row }) => row.totalNm > progress.alongNm + 0.5) : -1
  const allDone = progress !== null && activeStop < 0
  const enroute = stops.filter(({ row }) => row.kind !== 'arrival')
  const arrival = stops.find(({ row }) => row.kind === 'arrival') ?? null

  const stopRow = (stop: (typeof stops)[number], altFt: number | null) => {
    const i = stops.indexOf(stop)
    const active = progress !== null && i === activeStop
    const done = progress !== null && (allDone || i < activeStop)
    const toGoNm = progress ? Math.max(0, stop.row.totalNm - progress.alongNm) : null
    const how = stop.segment ? guidance(stop.segment) : ''
    return (
      <div key={stop.index} className={`t-tr${done ? ' done' : ''}${active ? ' on' : ''}`}>
        <span className="c-name">
          <strong>{place(stop.row)}</strong>
          <small>
            {stop.row.name}
            {how ? `, ${how}` : ''}
          </small>
        </span>
        <span>{altFt === null ? '' : num(altFt)}</span>
        <span className={active ? 'c-big' : undefined}>{deg(stop.row.courseDeg)}</span>
        <span>{active && toGoNm !== null ? `${Math.round(toGoNm)} nm` : Math.round(stop.legNm)}</span>
        <span>{done ? '' : toGoNm !== null ? (moving ? hmm((toGoNm / gs) * 60) : '') : hmm(stop.row.totalMinutes)}</span>
      </div>
    )
  }

  const routeList = (
    <>
      <div className="t-table">
        <div className="t-tr head">
          <span className="c-name">Waypoint</span>
          <span>ALT</span>
          <span>DTK</span>
          <span>DIS LEG</span>
          <span>ETE TO</span>
        </div>
        <div className="fp-group">Origin</div>
        <div className={progress ? 't-tr done' : 't-tr'}>
          <span className="c-name">
            <strong>{leg.from.ident}</strong>
            <small>{leg.from.name}</small>
          </span>
          <span>{brief.departure ? num(brief.departure.elevationFt) : ''}</span>
          <span />
          <span />
          <span />
        </div>
        <div className="fp-group">Enroute</div>
        {enroute.length > 0 ? (
          enroute.map((stop) => stopRow(stop, cruise.plannedFt))
        ) : (
          <div className="t-tr fp-direct">
            <span className="c-name">
              <strong>Direct</strong>
              <small>
                {deg(cruise.courseDeg)} {cruise.magnetic ? 'mag' : 'true'}
              </small>
            </span>
            <span>{num(cruise.plannedFt)}</span>
            <span />
            <span />
            <span />
          </div>
        )}
        <div className="fp-group">Destination</div>
        {arrival ? (
          stopRow(arrival, brief.arrival ? brief.arrival.elevationFt : null)
        ) : (
          <div className="t-tr">
            <span className="c-name">
              <strong>{leg.to.ident}</strong>
              <small>{leg.to.name}</small>
            </span>
            <span>{brief.arrival ? num(brief.arrival.elevationFt) : ''}</span>
            <span>{deg(cruise.courseDeg)}</span>
            <span>{Math.round(leg.distanceNm)}</span>
            <span>{hmm(leg.minutes)}</span>
          </div>
        )}
      </div>
      {leg.status === 'planned' && <SendToAvionics leg={leg} cruiseFt={cruise.plannedFt} />}
    </>
  )

  const picker = <AltitudePicker cruise={cruise} ceilingFt={ceilingFt} onSet={setCruise} busy={busy} error={error} />
  // Speed, fuel on board and departure time join this list when Journeys keeps them for a leg.
  const options: FlightOption[] = [{ key: 'altitude', label: 'Altitude', value: feet(cruise.plannedFt), tag: cruise.chosen ? 'Yours' : 'Suggested', editor: picker }]

  const perfPane = (
    <>
      <Card title="Aircraft" aside={perf.name}>
        <Stats>
          <Stat label="Cruise TAS" value={String(Math.round(perf.cruiseKts))} unit="kt" />
          <Stat label="Cruise Burn Rate" value={String(perf.burnGph)} unit="gph" />
          <Stat label="Usable Fuel" value={String(Math.round(perf.usableFuelGal))} unit="gal" />
          <Stat label="Reserve" value={String(Math.round(perf.reserveMinutes))} unit="min" />
          <Stat label="Reserve Fuel" value={String(Math.round(reserveGal))} unit="gal" />
        </Stats>
        <p className="f-note fp-after">Set in the Journey's route settings.</p>
      </Card>
      <Card title="Fuel" aside="From full tanks">
        <Stats>
          <Stat label="Flight Fuel" value={String(Math.round(leg.fuelGal))} unit="gal" />
          <Stat label="Fuel at Arrival" value={String(Math.round(arrivalFuel))} unit="gal" />
          <Stat label="Over Reserve" value={String(Math.round(arrivalFuel - reserveGal))} unit="gal" />
        </Stats>
      </Card>
      <Card title="Wind" aside={brief.windFrom === 'aloft' ? 'Winds aloft forecast' : brief.windFrom === 'sim' ? 'From the sim' : undefined}>
        <Row label="Wind used" value={brief.wind ? windLine(brief.wind) : 'None, planned in still air'} strong />
        <Row
          label="Source"
          value={
            brief.windFrom === 'aloft'
              ? 'Winds aloft forecast at cruise'
              : brief.windFrom === 'sim'
                ? 'The wind at the aircraft now, from the sim'
                : 'No wind is known for this leg'
          }
        />
        {alongText && <Row label="Along the route" value={alongText} />}
        {plannedGs !== null && <Row label="GS, planned" value={`${Math.round(plannedGs)} kt`} />}
        <Row label="Course" value={`${deg(cruise.courseDeg)} ${cruise.magnetic ? 'mag' : 'true'}`} />
      </Card>
      <Options options={options} editable={Boolean(setCruise)} isNext={isNext} />
    </>
  )

  const navLogPane = (
    <div className="t-table">
      <div className="t-tr head">
        <span className="c-name">Waypoint</span>
        <span>DTK</span>
        <span>HDG</span>
        <span>DIS</span>
        <span>ETE</span>
        <span>FUEL</span>
      </div>
      <div className={nextIndex !== null ? 't-tr done' : 't-tr'}>
        <span className="c-name">
          <strong>{leg.from.ident}</strong>
          <small>{leg.from.name}</small>
        </span>
        <span />
        <span />
        <span />
        <span />
        <span />
      </div>
      {navLog.map((row, i) => (
        <div key={i} className={`t-tr${nextIndex !== null && i < nextIndex ? ' done' : ''}${i === nextIndex ? ' on' : ''}`}>
          <span className="c-name">
            <strong>{place(row)}</strong>
            {row.ident && <small>{row.name}</small>}
          </span>
          <span>{deg(row.courseDeg)}</span>
          <span>{row.headingDeg !== null ? deg(row.headingDeg) : ''}</span>
          <span>{Math.round(row.legNm)}</span>
          <span>{hmm(row.legMinutes)}</span>
          <span>{Math.round(row.fuelUsedGal)}</span>
        </div>
      ))}
      {last && (
        <div className="t-tr total">
          <span className="c-name">Total</span>
          <span />
          <span />
          <span>{Math.round(last.totalNm)}</span>
          <span>{hmm(last.totalMinutes)}</span>
          <span>{Math.round(last.fuelUsedGal)}</span>
        </div>
      )}
    </div>
  )

  const clearanceFt = cruise.plannedFt - cruise.highestGroundFt
  const flags: { key: string; title: string; detail: string; value: string }[] = []
  if (cruise.plannedFt < cruise.lowestFt) {
    flags.push({
      key: 'low',
      title: 'Below terrain clearance',
      detail: `${feet(cruise.lowestFt)} is the lowest level that clears the ground by your margin`,
      value: feet(cruise.plannedFt)
    })
  }
  if (cruise.heldByCeiling) {
    flags.push({ key: 'held', title: 'Held under your ceiling', detail: "The suggested altitude doesn't clear the ground by your margin", value: feet(ceilingFt ?? 0) })
  }
  if (leg.aboveCeiling) {
    flags.push({
      key: 'ceiling',
      title: 'Above ceiling',
      detail: 'Terrain comes within your clearance of the highest altitude you fly',
      value: ceilingFt === null ? '' : feet(ceilingFt)
    })
  }
  if (leg.beyondRange) {
    flags.push({
      key: 'range',
      title: 'Beyond range',
      detail: 'Longer than the aircraft flies with its reserve',
      value: `${Math.round(leg.fuelGal)} of ${Math.round(perf.usableFuelGal)} gal`
    })
  }
  if (leg.beyondSession) {
    flags.push({ key: 'session', title: 'Beyond session', detail: 'Longer than your preferred session', value: `${hmm(leg.minutes)} of ${hmm(journey.maxLegMinutes)}` })
  }
  if (leg.overWater) {
    flags.push({
      key: 'water',
      title: 'Over water',
      detail: 'Crosses more water than your limit',
      value: leg.longestWaterNm != null ? `${Math.round(leg.longestWaterNm)} nm` : ''
    })
  }
  if (leg.belowMinimum) {
    flags.push({ key: 'short', title: 'Short leg', detail: 'Shorter than your shortest leg', value: `${Math.round(leg.distanceNm)} nm` })
  }

  const warningsPane = (
    <>
      <Card title="Terrain">
        <Stats>
          <Stat label="Highest Terrain" value={num(cruise.highestGroundFt)} unit="ft" />
          <Stat label="Clearance" value={num(clearanceFt)} unit="ft" />
          <Stat label="Planned Altitude" value={num(cruise.plannedFt)} unit="ft" />
        </Stats>
        <div className="fp-after">
          <Row label="Your clearance margin" value={feet(journey.limits.terrainClearanceFt)} />
          {leg.longestWaterNm != null && leg.longestWaterNm >= 0.5 && <Row label="Longest stretch over water" value={`${Math.round(leg.longestWaterNm)} nm`} />}
        </div>
      </Card>
      <Card title="Warnings" aside={flags.length ? String(flags.length) : undefined}>
        {flags.length === 0 ? (
          <p className="fp-none">No warnings for this leg.</p>
        ) : (
          <div className="t-list">
            {flags.map((flag) => (
              <div key={flag.key} className="t-item fp-flag">
                <div className="t-item-main">
                  <strong>{flag.title}</strong>
                  <span>{flag.detail}</span>
                </div>
                <div className="t-item-side">
                  <strong>{flag.value}</strong>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </>
  )

  const pickerPane = (
    <div className="fp-panel" role="region" aria-label="Altitude">
      <div className="fp-panel-head">
        <h3>Altitude</h3>
        <button type="button" className="fp-done" onClick={() => setPicking(false)}>
          Done
        </button>
      </div>
      {picker}
    </div>
  )

  const body = picking ? pickerPane : shown === 'route' ? routeList : shown === 'perf' ? perfPane : shown === 'navlog' ? navLogPane : warningsPane
  const bodyKey = `${leg.id}-${picking ? 'altitude' : shown}`
  const note = !isNext ? <p className="fp-readonly">Options are set when this is the next leg.</p> : null

  if (wide) {
    return (
      <div className="fp-page wide">
        {head}
        {fields}
        {note}
        <div className="fp-split">
          <div className="fp-left">
            <Scroll resetKey={leg.id}>{routeList}</Scroll>
          </div>
          <div className="fp-right">
            <div className="fp-body">
              <Scroll resetKey={bodyKey}>{body}</Scroll>
            </div>
            {bar}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="fp-page">
      {head}
      {fields}
      {note}
      <div className="fp-body">
        <Scroll resetKey={bodyKey}>{body}</Scroll>
      </div>
      {bar}
    </div>
  )
}
