import { type ReactNode, useEffect, useRef, useState } from 'react'
import { cruiseLevels, type FlightRules, rulesOf, windAtLevel } from '../core/cruiseLevels'
import { planOf } from '../core/legPlan'
import { routeString } from '../core/navdata'
import type { LiveSim } from '../shared/airframe'
import type { LegBrief, NavLogRow } from '../shared/brief'
import { type AircraftLoad, type Airport, CRUISE_CHOICE, type Journey, type Leg, type LegPlanOptions, PLAN_LIMITS, type RouteEdit } from '../shared/journey'
import { AUTOROUTE_MODES, type AutorouteMode, type NavdataState } from '../shared/navdata'
import { formatCourse, frequencyLabel, isNdbFix, isVor, type RouteSegment, routeSegments } from '../shared/vorCourse'
import { nextCheckpoint, routeProgress } from '../renderer/src/flightProgress'
import { SendToAvionics } from './avionics'
import { Card, deg, Empty, feet, num, Row, Scroll, Stat, Stats } from './ui'
import './flightplan.css'

/**
 * The Flight Plan page: the route on one line, a row of data fields, the waypoints grouped as Origin,
 * Enroute and Destination, and a bar of tabs along the bottom for Route, PERF, NavLog and Warnings. What can be
 * changed about the flight is offered for the next leg only: its options sit on the PERF tab as cards for
 * Performance, Fuel, Alternate, Payload, Weights and Departure, and fuel and payload can be read from the loaded
 * aircraft. On the Route tab, Edit turns the list into one where the enroute waypoints can be removed, moved and
 * added to, and Autoroute works the route out again: VOR to VOR, over low or high airways, RNAV or direct. A route
 * that follows airways can be read by airway, each one folded into a row, or with every waypoint listed.
 */

type Tab = 'route' | 'perf' | 'navlog' | 'warnings'
type SetCruise = (cruiseFt: number | null) => Promise<unknown>
type PlanChanges = { [K in keyof LegPlanOptions]?: LegPlanOptions[K] | null }
/** Where on the PERF tab a read of the aircraft was asked for, so what was read shows up beside it. */
type SyncAt = 'top' | 'fuel' | 'payload'
interface SyncState {
  at: SyncAt
  busy: 'reading' | 'saving' | null
  load: AircraftLoad | null
  /** The sim wasn't running, so there was nothing to read. */
  none: boolean
  error: string | null
}

const pad = (value: number) => String(value).padStart(2, '0')
/** What went wrong, in the words it was thrown with, without what a call across to the main process puts in front. */
const say = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem)).replace(/^Error invoking remote method '[^']*': /, '').replace(/^Error: /, '')
const toRad = Math.PI / 180
/** Nautical miles between two points, along the great circle. */
const nmBetween = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const h = Math.sin(((b.lat - a.lat) * toRad) / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(((b.lon - a.lon) * toRad) / 2) ** 2
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)))
}
/** Gallons to one decimal place, without a trailing .0. */
const gal = (value: number) => {
  const tenths = Math.round(Math.abs(value) * 10)
  const text = `${num(Math.floor(tenths / 10))}${tenths % 10 ? `.${tenths % 10}` : ''}`
  return value < 0 && tenths > 0 ? `-${text}` : text
}
/** Minutes after midnight as a 24-hour time, 07:05. */
const hhmm = (minutes: number) => {
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`
}
/** A number as it was typed, or null when it isn't one. */
const typed = (text: string): number | null => {
  const clean = text.replace(/[,\s]/g, '')
  return /^(\d+\.?\d*|\.\d+)$/.test(clean) ? Number(clean) : null
}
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

/** The levels worth offering for a flight under the rules chosen: right for its direction, from a little under the terrain floor up. */
function levelsFor(rules: FlightRules, cruise: LegBrief['cruise'], ceilingFt: number | null): number[] {
  const windTop = cruise.winds && cruise.winds.length ? cruise.winds[cruise.winds.length - 1].altitudeFt : 0
  const top = Math.min(CRUISE_CHOICE.highestFt, Math.max(ceilingFt ?? 17500, cruise.lowestFt, cruise.suggestedFt, windTop))
  return cruiseLevels(rules, cruise.eastbound, Math.max(1500, CRUISE_CHOICE.lowestFt, cruise.lowestFt - 4500), top)
}

/**
 * The altitude picker: the planned altitude with a step either way, then the VFR or IFR levels for the flight's
 * direction to tap, each with the forecast wind and ground speed where there is one. Without `onSet` it only shows.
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
  const { lowestFt, highestFt, stepFt } = CRUISE_CHOICE
  const [rules, setRules] = useState<FlightRules>(rulesOf(cruise.plannedFt))
  const levels = levelsFor(rules, cruise, ceilingFt)
  const windAt = (ft: number) => windAtLevel(cruise.winds, ft)
  return (
    <div>
      <div className="fp-alt-rule">
        <span>
          Course {deg(cruise.courseDeg)} {cruise.magnetic ? 'mag' : 'true'}
        </span>
        <span>{cruise.eastbound ? 'East: Odd' : 'West: Even'}</span>
        <span>{rules === 'vfr' ? "Thousands plus 500'" : 'Thousands'}</span>
      </div>
      <div className="fp-rules" role="group" aria-label="Flight rules">
        {(['vfr', 'ifr'] as FlightRules[]).map((choice) => (
          <button key={choice} type="button" className={rules === choice ? 'fp-rule on' : 'fp-rule'} aria-pressed={rules === choice} onClick={() => setRules(choice)}>
            {choice === 'vfr' ? 'VFR' : 'IFR'}
          </button>
        ))}
      </div>
      {onSet && (
        <div className="fp-step-row">
          <button
            type="button"
            className="fp-step"
            aria-label="500 feet lower"
            disabled={busy || cruise.plannedFt - stepFt < lowestFt}
            onClick={() => onSet(cruise.plannedFt - stepFt)}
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
            aria-label="500 feet higher"
            disabled={busy || cruise.plannedFt + stepFt > highestFt}
            onClick={() => onSet(cruise.plannedFt + stepFt)}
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

const EDIT_ICON = 'M4 16.5V20h3.5L18 9.5 14.5 6zM16 4.5L19.5 8l1.2-1.2a1.4 1.4 0 0 0 0-2L19.2 3.3a1.4 1.4 0 0 0-2 0z'
const SYNC_ICON = 'M12 4a8 8 0 0 1 7.4 5H22l-3.5 4L15 9h2.2A6 6 0 0 0 6.3 10.1l-1.9-.7A8 8 0 0 1 12 4zM2 15l3.5-4L9 15H6.8a6 6 0 0 0 10.9-1.1l1.9.7A8 8 0 0 1 4.6 15z'

/**
 * One line of a PERF card: a label, a big value and a short tag. With `onTap` the whole line is a button that
 * opens whatever is given as children under it, which is how an option of the flight is changed in place.
 */
function PlanRow(props: {
  label: string
  sub?: string
  value: string
  unit?: string
  tag?: string
  bad?: boolean
  open?: boolean
  onTap?: () => void
  /** What tapping does, for screen readers: "change" unless said otherwise. */
  verb?: string
  children?: ReactNode
}) {
  const { label, sub, value, unit, tag, bad, open, onTap, verb, children } = props
  const inside = (
    <div className="fp-row-in">
      <div className="fp-row-label">
        {label}
        {sub && <small>{sub}</small>}
      </div>
      <div className="fp-row-value">
        <strong>{value}</strong>
        {unit && <small> {unit}</small>}
        {tag && <em className={bad ? 'fp-tag low' : 'fp-tag'}>{tag}</em>}
      </div>
      <div className="fp-row-edit">
        {onTap && (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d={EDIT_ICON} />
          </svg>
        )}
      </div>
    </div>
  )
  return (
    <div className={`fp-row${bad ? ' bad' : ''}${open ? ' open' : ''}`}>
      {onTap ? (
        <button type="button" className="fp-row-tap" aria-expanded={Boolean(open)} aria-label={`${label} ${value}${unit ? ` ${unit}` : ''}, ${verb ?? 'change'}`} onClick={onTap}>
          {inside}
        </button>
      ) : (
        inside
      )}
      {open && children}
    </div>
  )
}

/** Save and Cancel under an editor, and the way back to Journeys' own value when the option is set. */
function EditorActions(props: { busy: boolean; error: string | null; onSave: () => void; onCancel: () => void; onClear?: () => void; clearLabel?: string }) {
  const { busy, error, onSave, onCancel, onClear, clearLabel } = props
  return (
    <>
      {error && (
        <p className="f-error" role="alert">
          {error}
        </p>
      )}
      <div className="fp-actions">
        <button type="button" className="fp-btn go" disabled={busy} onClick={onSave}>
          {busy ? 'Saving' : 'Save'}
        </button>
        <button type="button" className="fp-btn" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        {onClear && (
          <button type="button" className="fp-btn clear" disabled={busy} onClick={onClear}>
            {clearLabel ?? "Use Journeys' value"}
          </button>
        )}
      </div>
    </>
  )
}

/** Changes one number of the flight: steps down and up either side of a box to type in, then Save or Cancel. */
function NumberEditor(props: {
  label: string
  unit: string
  start: string
  /** The sizes of the step buttons, biggest first. */
  steps: number[]
  min: number
  max: number
  /** Whole numbers only. */
  whole?: boolean
  busy: boolean
  error: string | null
  onSave: (value: number) => void
  onCancel: () => void
  onClear?: () => void
}) {
  const { label, unit, start, steps, min, max, whole, busy, error, onSave, onCancel, onClear } = props
  const [text, setText] = useState(start)
  const [wrong, setWrong] = useState<string | null>(null)
  const value = typed(text)
  const step = (by: number) => {
    const next = Math.max(min, Math.min(max, Math.round(((value ?? 0) + by) * 10) / 10))
    setText(String(whole ? Math.round(next) : next))
    setWrong(null)
  }
  const save = () => {
    if (value === null || value < min || value > max) {
      setWrong(`Enter a number from ${num(min)} to ${num(max)}.`)
      return
    }
    onSave(whole ? Math.round(value) : Math.round(value * 10) / 10)
  }
  const button = (by: number) => (
    <button key={by} type="button" className="fp-step small" aria-label={`${Math.abs(by)} ${unit} ${by < 0 ? 'less' : 'more'}`} disabled={busy} onClick={() => step(by)}>
      {by < 0 ? `-${-by}` : `+${by}`}
    </button>
  )
  return (
    <div className="fp-edit">
      <div className="fp-edit-row">
        {steps.map((size) => button(-size))}
        <div className="fp-edit-box">
          <input
            className="fp-input"
            type="text"
            inputMode="decimal"
            aria-label={`${label}, ${unit}`}
            value={text}
            disabled={busy}
            onChange={(event) => {
              setText(event.target.value)
              setWrong(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') save()
            }}
          />
          <small>{unit}</small>
        </div>
        {steps
          .slice()
          .reverse()
          .map((size) => button(size))}
      </div>
      <EditorActions busy={busy} error={wrong ?? error} onSave={save} onCancel={onCancel} onClear={onClear} />
    </div>
  )
}

/** Changes the departure time: hours and minutes on a 24-hour clock, each with a step either way. */
function TimeEditor(props: { start: number | null; busy: boolean; error: string | null; onSave: (minutes: number) => void; onCancel: () => void; onClear?: () => void }) {
  const { start, busy, error, onSave, onCancel, onClear } = props
  const [hours, setHours] = useState(start === null ? '' : pad(Math.floor(start / 60)))
  const [minutes, setMinutes] = useState(start === null ? '' : pad(start % 60))
  const [wrong, setWrong] = useState<string | null>(null)
  const h = typed(hours)
  const m = typed(minutes)
  const put = (total: number) => {
    const at = ((Math.round(total) % 1440) + 1440) % 1440
    setHours(pad(Math.floor(at / 60)))
    setMinutes(pad(at % 60))
    setWrong(null)
  }
  const step = (by: number) => put((h ?? 0) * 60 + (m ?? 0) + by)
  const now = () => {
    const at = new Date()
    put(at.getHours() * 60 + at.getMinutes())
  }
  const save = () => {
    if (h === null || m === null || h !== Math.round(h) || m !== Math.round(m) || h > 23 || m > 59) {
      setWrong('Enter a time from 00:00 to 23:59.')
      return
    }
    onSave(h * 60 + m)
  }
  const part = (label: string, text: string, set: (text: string) => void, by: number, unit: string) => (
    <div className="fp-time-part">
      <button type="button" className="fp-step small" aria-label={`${by} ${unit} earlier`} disabled={busy} onClick={() => step(-by)}>
        -
      </button>
      <div className="fp-edit-box">
        <input
          className="fp-input"
          type="text"
          inputMode="decimal"
          aria-label={label}
          value={text}
          disabled={busy}
          onChange={(event) => {
            set(event.target.value)
            setWrong(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') save()
          }}
        />
        <small>{label}</small>
      </div>
      <button type="button" className="fp-step small" aria-label={`${by} ${unit} later`} disabled={busy} onClick={() => step(by)}>
        +
      </button>
    </div>
  )
  return (
    <div className="fp-edit">
      <div className="fp-time">
        {part('Hours', hours, setHours, 60, 'minutes')}
        {part('Minutes', minutes, setMinutes, 5, 'minutes')}
      </div>
      <div className="fp-actions">
        <button type="button" className="fp-btn" disabled={busy} onClick={now}>
          Now
        </button>
      </div>
      <EditorActions busy={busy} error={wrong ?? error} onSave={save} onCancel={onCancel} onClear={onClear} clearLabel="No departure time" />
    </div>
  )
}

/** The control that reads fuel, people and cargo from the aircraft the sim has loaded. */
function SyncButton({ small, busy, onTap }: { small?: boolean; busy: boolean; onTap: () => void }) {
  return (
    <button type="button" className={small ? 'fp-sync small' : 'fp-sync'} disabled={busy} onClick={onTap}>
      <div className="fp-sync-in">
        <svg className="fp-sync-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d={SYNC_ICON} />
        </svg>
        Sync from aircraft
      </div>
    </button>
  )
}

/** What a read of the aircraft came back with, to take into the flight's options or leave. */
function SyncPanel({ sync, onUse, onCancel }: { sync: SyncState; onUse: () => void; onCancel: () => void }) {
  const { load } = sync
  if (!load) {
    return (
      <div className="fp-sync-panel" role="status">
        {sync.busy === 'reading' ? (
          <p className="fp-sync-line">Reading the aircraft.</p>
        ) : sync.error ? (
          <p className="f-error" role="alert">
            {sync.error}
          </p>
        ) : (
          <p className="fp-sync-line">Start the sim with your aircraft loaded to read it.</p>
        )}
        {sync.busy === null && (
          <div className="fp-actions">
            <button type="button" className="fp-btn" onClick={onCancel}>
              Close
            </button>
          </div>
        )}
      </div>
    )
  }
  const usable = load.fuelGal !== null || load.hasStations
  return (
    <div className="fp-sync-panel" role="region" aria-label="Read from the aircraft">
      <div className="fp-sync-name">{load.aircraftName ?? 'Aircraft'}</div>
      <PlanRow label="Fuel on Board" value={load.fuelGal === null ? 'Not reported' : gal(load.fuelGal)} unit={load.fuelGal === null ? undefined : 'gal'} />
      {load.hasStations && (
        <>
          <PlanRow label="People" value={String(load.people)} />
          <PlanRow label="People Weight" value={num(load.peopleLb)} unit="lb" />
          <PlanRow label="Cargo" value={num(load.cargoLb)} unit="lb" />
        </>
      )}
      {!load.hasStations && (
        <p className="f-note fp-sync-note">
          {load.fuelGal === null ? "The aircraft didn't report its fuel, seats or holds." : "The aircraft didn't report its seats and holds, so only fuel is used."}
        </p>
      )}
      {sync.error && (
        <p className="f-error" role="alert">
          {sync.error}
        </p>
      )}
      <div className="fp-actions">
        {usable && (
          <button type="button" className="fp-btn go" disabled={sync.busy !== null} onClick={onUse}>
            {sync.busy === 'saving' ? 'Saving' : 'Use these'}
          </button>
        )}
        <button type="button" className="fp-btn" disabled={sync.busy !== null} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

const UP_ICON = 'M12 5l7 8h-4.5v6h-5v-6H5z'
const DOWN_ICON = 'M12 19l-7-8h4.5V5h5v6H19z'
const REMOVE_ICON = 'M6.4 5L12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z'

/** One of the square controls beside a waypoint in edit mode. */
function WaypointButton({ icon, label, bad, disabled, onTap }: { icon: string; label: string; bad?: boolean; disabled: boolean; onTap: () => void }) {
  return (
    <button type="button" className={bad ? 'fp-ed-btn bad' : 'fp-ed-btn'} aria-label={label} title={label} disabled={disabled} onClick={onTap}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={icon} />
      </svg>
    </button>
  )
}

/**
 * The Route tab in edit mode: each enroute waypoint with remove, move up and move down, a row to add one by its
 * ident at a chosen place, and and Direct. The origin and destination are shown but fixed.
 * `onEdit` resolves true when the change was made, so the box typed in can be emptied.
 */
function RouteEditor(props: { leg: Leg; ndbs: boolean; busy: boolean; error: string | null; onEdit: (edit: RouteEdit) => Promise<boolean> }) {
  const { leg, ndbs, busy, error, onEdit } = props
  const [ident, setIdent] = useState('')
  const [place, setPlace] = useState('end')
  const fixes = leg.vorRoute ?? []
  const pair = { from: leg.from.ident, to: leg.to.ident }
  const points = [leg.from, ...fixes, leg.to]
  const typedIdent = ident.trim().toUpperCase()
  const add = () => {
    if (!typedIdent || busy) return
    const at = place === 'best' ? undefined : place === 'end' || Number(place) >= fixes.length ? fixes.length : Number(place)
    onEdit(at === undefined ? { kind: 'radio-add', ...pair, ident: typedIdent } : { kind: 'radio-add', ...pair, ident: typedIdent, at }).then((done) => {
      if (done) setIdent('')
    })
  }
  const fixed = (stop: Leg['from'], nm: number | null) => (
    <div className="fp-ed-row fixed">
      <div className="fp-ed-name">
        <strong>{stop.ident}</strong>
        <small>{stop.name}</small>
      </div>
      {nm !== null && <div className="fp-ed-dis">{Math.round(nm)} nm</div>}
    </div>
  )
  return (
    <div className="fp-ed">
      <div className="fp-group">Origin</div>
      {fixed(leg.from, null)}
      <div className="fp-group">Enroute</div>
      {fixes.length === 0 && (
        <div className="fp-ed-row fixed">
          <div className="fp-ed-name">
            <strong className="fp-ed-muted">Direct</strong>
            <small>No enroute waypoints</small>
          </div>
        </div>
      )}
      {fixes.map((fix, i) => (
        <div key={`${fix.ident}-${fix.lat}-${fix.lon}`} className="fp-ed-row">
          <div className="fp-ed-name">
            <strong>
              {fix.ident} {frequencyLabel(fix)}
              {fix.airway && <em className="fp-tag fp-awy-tag">{fix.airway}</em>}
            </strong>
            <small>{fix.name}</small>
          </div>
          <div className="fp-ed-dis">{Math.round(nmBetween(points[i], fix))} nm</div>
          <WaypointButton icon={UP_ICON} label={`Move ${fix.ident} up`} disabled={busy || i === 0} onTap={() => onEdit({ kind: 'radio-move', ...pair, index: i, offset: -1 })} />
          <WaypointButton
            icon={DOWN_ICON}
            label={`Move ${fix.ident} down`}
            disabled={busy || i === fixes.length - 1}
            onTap={() => onEdit({ kind: 'radio-move', ...pair, index: i, offset: 1 })}
          />
          <WaypointButton icon={REMOVE_ICON} label={`Remove ${fix.ident}`} bad disabled={busy} onTap={() => onEdit({ kind: 'radio-skip', ...pair, index: i })} />
        </div>
      ))}
      <div className="fp-ed-add">
        <div className="fp-ed-add-title">Add waypoint</div>
        <div className="fp-ed-add-row">
          <label className="fp-ed-add-ident">
            <span>Ident</span>
            <input
              className="fp-ed-input"
              type="text"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              maxLength={8}
              placeholder="SLP"
              value={ident}
              disabled={busy}
              onChange={(event) => setIdent(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') add()
              }}
            />
          </label>
          <label className="fp-ed-add-place">
            <span>Insert</span>
            <select
              className="fp-ed-input"
              value={place !== 'end' && place !== 'best' && Number(place) >= fixes.length ? 'end' : place}
              disabled={busy}
              onChange={(event) => setPlace(event.target.value)}
            >
              {fixes.map((fix, i) => (
                <option key={i} value={String(i)}>
                  Before {fix.ident}
                </option>
              ))}
              <option value="end">Before {leg.to.ident}</option>
              <option value="best">Where it adds the least distance</option>
            </select>
          </label>
          <button type="button" className="fp-btn fp-ed-add-go" disabled={busy || !typedIdent} onClick={add}>
            Add
          </button>
        </div>
        <p className="f-note">Waypoints are added by ident from Journeys' radio stations ({ndbs ? 'VORs and NDBs' : 'VORs'}). Autoroute can use the sim's fixes and airways.</p>
      </div>
      <div className="fp-group">Destination</div>
      {fixed(leg.to, nmBetween(points[points.length - 2], leg.to))}
      <div className="fp-ed-foot">
        {error && (
          <p className="f-error" role="alert">
            {error}
          </p>
        )}
        <div className="fp-actions">
          <button type="button" className="fp-btn" disabled={busy || fixes.length === 0} onClick={() => onEdit({ kind: 'radio-direct', ...pair })}>
            Direct
          </button>
        </div>
        <p className="f-note">Origin and destination are changed under Flights &gt; Journeys.</p>
      </div>
    </div>
  )
}

/** What `tabletNavdataState` came back with, when it is what was expected. */
const navdataOf = (answer: unknown): NavdataState | null => {
  const state = answer as Partial<NavdataState> | null
  return state && typeof state === 'object' && typeof state.listed === 'boolean' ? (state as NavdataState) : null
}

/**
 * Autoroute, on the Route tab: the ways a route can be worked out, each a row to tap. While one runs it says what
 * the read of the sim's navigation data is doing; afterwards the new route on one line, or why there isn't one.
 */
function AutoroutePanel(props: {
  call: (method: string, args: unknown[]) => Promise<unknown>
  journeyId: string
  from: string
  to: string
  /** Called after the route was changed, so the Journey is read again. */
  onRouted?: () => Promise<unknown> | void
  onClose: () => void
}) {
  const { journeyId, from, to, onClose } = props
  const [running, setRunning] = useState<AutorouteMode | null>(null)
  const [result, setResult] = useState<{ ok: true; route: string; distanceNm: number | null } | { ok: false; reason: string } | null>(null)
  const [navdata, setNavdata] = useState<NavdataState | null>(null)
  // The latest of what was handed in, so a route that comes back late still reaches the page as it is now.
  const call = useRef(props.call)
  call.current = props.call
  const onRouted = useRef(props.onRouted)
  onRouted.current = props.onRouted
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])

  // What Journeys holds of the sim's navigation data: asked on opening, then about once a second while a route is worked out.
  useEffect(() => {
    const ask = () =>
      call.current('tabletNavdataState', []).then(
        (answer) => {
          const state = navdataOf(answer)
          if (here.current && state) setNavdata(state)
        },
        () => {}
      )
    void ask()
    if (running === null) return undefined
    const timer = setInterval(ask, 1000)
    return () => clearInterval(timer)
  }, [running])

  const run = (mode: AutorouteMode) => {
    if (running !== null) return
    setRunning(mode)
    setResult(null)
    call
      .current('tabletAutoroute', [journeyId, from, to, mode])
      .then(
        (answer): { ok: true; route: string; distanceNm: number | null } | { ok: false; reason: string } => {
          const got = answer as { ok?: unknown; route?: unknown; distanceNm?: unknown; reason?: unknown } | null
          if (got && got.ok === true) {
            return {
              ok: true,
              route: typeof got.route === 'string' ? got.route : '',
              distanceNm: typeof got.distanceNm === 'number' && isFinite(got.distanceNm) ? got.distanceNm : null
            }
          }
          return { ok: false, reason: got && typeof got.reason === 'string' && got.reason ? got.reason : "The route couldn't be worked out." }
        },
        (problem): { ok: false; reason: string } => ({ ok: false, reason: say(problem) })
      )
      .then((outcome) => {
        if (outcome.ok) {
          try {
            const read = onRouted.current ? onRouted.current() : undefined
            if (read && typeof (read as Promise<unknown>).then === 'function') (read as Promise<unknown>).then(undefined, () => {})
          } catch {
            // Reading the Journey again is the shell's to get right; the route itself was changed.
          }
        }
        if (!here.current) return
        setRunning(null)
        setResult(outcome)
      })
  }

  const busy = running !== null && navdata ? navdata.busy : null
  const share = busy && typeof busy.share === 'number' && isFinite(busy.share) ? Math.max(0, Math.min(1, busy.share)) : null
  return (
    <div className="fp-auto" role="region" aria-label="Autoroute">
      <div className="fp-auto-head">
        <div className="fp-auto-title">
          Autoroute {from} to {to}
        </div>
        <button type="button" className="fp-btn fp-auto-close" onClick={onClose}>
          Close
        </button>
      </div>
      {AUTOROUTE_MODES.map((choice) => (
        <button
          key={choice.mode}
          type="button"
          className={running === choice.mode ? 'fp-auto-pick on' : 'fp-auto-pick'}
          disabled={running !== null}
          onClick={() => run(choice.mode)}
        >
          <div className="fp-auto-pick-in">
            <div className="fp-auto-name">
              <strong>{choice.label}</strong>
              <small>{choice.hint}</small>
            </div>
            {running === choice.mode && <em className="fp-tag on">Working</em>}
          </div>
        </button>
      ))}
      {running !== null && (
        <div className="fp-auto-run" role="status">
          <div className="fp-auto-run-title">Working out the route</div>
          {busy && busy.doing && <div className="fp-auto-doing">{busy.doing}</div>}
          {share !== null && (
            <div className="fp-auto-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
              <div className="fp-auto-bar-fill" style={{ width: `${Math.round(share * 100)}%` }} />
            </div>
          )}
        </div>
      )}
      {result && result.ok && (
        <p className="fp-auto-done" role="status">
          <strong>{result.route}</strong>
          {result.distanceNm !== null && <span> {num(result.distanceNm)} nm</span>}
        </p>
      )}
      {result && !result.ok && (
        <p className="f-error fp-auto-fail" role="alert">
          {result.reason}
        </p>
      )}
      {navdata && (
        <p className="f-note fp-auto-note">
          {navdata.listed
            ? `Using the sim's navigation data: ${num(navdata.waypoints)} waypoints, ${num(navdata.stations)} stations.`
            : "Low and high airways and RNAV need the sim's navigation data. Start the sim once and Journeys will read and keep it."}
        </p>
      )}
    </div>
  )
}

/** Whether something a search came back with can be used as an airport. */
const isAirport = (item: unknown): item is Airport => {
  const a = item as Partial<Airport> | null
  return (
    Boolean(a) &&
    typeof a === 'object' &&
    typeof a!.ident === 'string' &&
    a!.ident !== '' &&
    typeof a!.lat === 'number' &&
    typeof a!.lon === 'number' &&
    isFinite(a!.lat) &&
    isFinite(a!.lon)
  )
}

/** Finds an alternate: type an ident or a name, then tap one of the airports found. */
function AlternateSearch(props: {
  call: (method: string, args: unknown[]) => Promise<unknown>
  /** The destination, which distances are from and which isn't offered as its own alternate. */
  to: Leg['to']
  busy: boolean
  error: string | null
  onPick: (airport: Airport) => void
  onCancel: () => void
}) {
  const { call, to, busy, error, onPick, onCancel } = props
  const [text, setText] = useState('')
  const [found, setFound] = useState<Airport[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const asked = useRef(0)
  // The latest call is kept to one side, so a search under way isn't started again each time the page is redrawn.
  const callNow = useRef(call)
  callNow.current = call
  const wanted = text.trim()
  useEffect(() => {
    const mine = ++asked.current
    if (wanted.length < 2) {
      setFound(null)
      setSearching(false)
      setProblem(null)
      return undefined
    }
    setSearching(true)
    // A short wait, so a search isn't made for every letter typed.
    const timer = setTimeout(() => {
      callNow.current('tabletAirportSearch', [wanted]).then(
        (result) => {
          if (asked.current !== mine) return
          setSearching(false)
          setProblem(null)
          setFound(
            (Array.isArray(result) ? result : [])
              .filter(isAirport)
              .filter((airport) => airport.ident !== to.ident)
              .slice(0, 12)
          )
        },
        (failure) => {
          if (asked.current !== mine) return
          setSearching(false)
          setFound(null)
          setProblem(say(failure))
        }
      )
    }, 300)
    return () => clearTimeout(timer)
  }, [wanted, to.ident])
  return (
    <div className="fp-altn-search" role="region" aria-label="Choose an alternate">
      <label className="fp-altn-box">
        <span>Ident or name</span>
        <input
          className="fp-ed-input"
          type="text"
          autoCorrect="off"
          spellCheck={false}
          maxLength={60}
          placeholder="KSAT or San Antonio"
          value={text}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {wanted.length < 2 ? (
        <p className="f-note">Type at least two letters.</p>
      ) : searching && !found ? (
        <p className="f-note" role="status">
          Searching.
        </p>
      ) : problem ? (
        <p className="f-error" role="alert">
          {problem}
        </p>
      ) : found && found.length === 0 ? (
        <p className="f-note" role="status">
          No airport found for {wanted}.
        </p>
      ) : null}
      {found && found.length > 0 && (
        <div className="fp-altn-list">
          {found.map((airport) => (
            <button key={airport.ident} type="button" className="fp-altn-pick" disabled={busy} onClick={() => onPick(airport)}>
              <div className="fp-altn-pick-in">
                <div className="fp-altn-pick-name">
                  <strong>{airport.ident}</strong>
                  <small>{[airport.name, airport.city].filter(Boolean).join(', ')}</small>
                </div>
                <div className="fp-altn-pick-dis">
                  {Math.round(nmBetween(to, airport))} nm<small>from {to.ident}</small>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
      {error && (
        <p className="f-error" role="alert">
          {error}
        </p>
      )}
      <div className="fp-actions">
        <button type="button" className="fp-btn" disabled={busy} onClick={onCancel}>
          {busy ? 'Saving' : 'Cancel'}
        </button>
      </div>
    </div>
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
  /** Saves some of this leg's flight options; a null clears that option back to Journeys' own value. */
  onPlan?: (changes: PlanChanges) => Promise<unknown>
  /** Reads what the sim's loaded aircraft holds now. Resolves null when the sim isn't running. */
  onReadAircraft?: () => Promise<AircraftLoad | null>
  /** Changes this leg's route. Only the `radio-*` kinds are sent. Missing where the route can't be changed. */
  onEdit?: (edit: RouteEdit) => Promise<unknown>
  /** A named call to the main process, used to search airports for an alternate and to autoroute. */
  call?: (method: string, args: unknown[]) => Promise<unknown>
  /** Called after Autoroute changed this leg's route, so the shell reads the Journey again. */
  onRouted?: () => Promise<unknown> | void
}) {
  const { wide, journey, leg, live, brief, isNext, onCruise, onPlan, onReadAircraft, onEdit, call, onRouted } = props
  const [tab, setTab] = useState<Tab>('route')
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [planError, setPlanError] = useState<string | null>(null)
  const [sync, setSync] = useState<SyncState | null>(null)
  const [routeEditing, setRouteEditing] = useState(false)
  const [routeBusy, setRouteBusy] = useState(false)
  const [routeError, setRouteError] = useState<string | null>(null)
  const [autorouting, setAutorouting] = useState(false)
  /** How the Route tab lists a route with airways. Until one is chosen, by airway. */
  const [routeView, setRouteView] = useState<'airway' | 'all' | null>(null)
  /** The airways opened or closed by hand on the Route tab, by where each starts. */
  const [openRuns, setOpenRuns] = useState<Record<string, boolean>>({})

  // Anything half done belongs to the leg it was started on.
  const legNow = useRef(leg.id)
  legNow.current = leg.id
  const [shownLeg, setShownLeg] = useState(leg.id)
  if (shownLeg !== leg.id) {
    setShownLeg(leg.id)
    setEditing(null)
    setPlanError(null)
    setSync(null)
    setRouteEditing(false)
    setRouteBusy(false)
    setRouteError(null)
    setAutorouting(false)
    setOpenRuns({})
  }

  const perf = journey.performance
  const open = isNext && leg.status === 'planned'
  const cruiseSetter: SetCruise | undefined = onCruise ?? (onPlan ? (cruiseFt) => onPlan({ cruiseFt }) : undefined)
  const setCruise =
    open && cruiseSetter
      ? (cruiseFt: number | null) => {
          setBusy(true)
          setError(null)
          cruiseSetter(cruiseFt)
            .catch((problem) => setError(say(problem)))
            .then(() => setBusy(false))
        }
      : undefined
  const savePlan =
    open && onPlan
      ? (changes: PlanChanges) => {
          const forLeg = leg.id
          setSaving(true)
          setPlanError(null)
          onPlan(changes).then(
            () => {
              setSaving(false)
              if (legNow.current === forLeg) setEditing(null)
            },
            (problem) => {
              setSaving(false)
              if (legNow.current === forLeg) setPlanError(say(problem))
            }
          )
        }
      : undefined
  const editRouteNow =
    open && onEdit
      ? (edit: RouteEdit): Promise<boolean> => {
          const forLeg = leg.id
          setRouteBusy(true)
          setRouteError(null)
          return onEdit(edit).then(
            () => {
              if (legNow.current === forLeg) setRouteBusy(false)
              return true
            },
            (problem) => {
              if (legNow.current === forLeg) {
                setRouteBusy(false)
                setRouteError(say(problem))
              }
              return false
            }
          )
        }
      : undefined
  const readAircraft =
    open && onPlan && onReadAircraft
      ? (at: SyncAt) => {
          const forLeg = leg.id
          setEditing(null)
          setSync({ at, busy: 'reading', load: null, none: false, error: null })
          onReadAircraft().then(
            (load) => {
              if (legNow.current === forLeg) setSync({ at, busy: null, load, none: load === null, error: null })
            },
            (problem) => {
              if (legNow.current === forLeg) setSync({ at, busy: null, load: null, none: false, error: say(problem) })
            }
          )
        }
      : undefined
  const useLoad = () => {
    if (!sync || !sync.load || !onPlan) return
    const { load } = sync
    const forLeg = leg.id
    const changes: PlanChanges = {}
    if (load.fuelGal !== null) changes.fuelGal = load.fuelGal
    if (load.hasStations) {
      changes.people = load.people
      changes.peopleLb = load.peopleLb
      changes.cargoLb = load.cargoLb
      if (load.aircraft) changes.aircraft = load.aircraft
    }
    setSync({ ...sync, busy: 'saving', error: null })
    onPlan(changes).then(
      () => {
        if (legNow.current === forLeg) setSync(null)
      },
      (problem) => {
        if (legNow.current === forLeg) setSync({ ...sync, busy: null, error: say(problem) })
      }
    )
  }
  const toggle = (key: string) => {
    setPlanError(null)
    setEditing((now) => (now === key ? null : key))
  }

  const flying = isNext && live.connected && live.onGround === false && live.lat !== null && live.lon !== null
  const progress = flying ? routeProgress(leg, { lat: live.lat!, lon: live.lon! }) : null
  const gs = live.gsKts ?? 0
  const moving = gs > 30
  const number = journey.legs.findIndex((other) => other.id === leg.id) + 1
  const segments = leg.vorRoute && leg.vorRoute.length ? routeSegments(leg) : []
  const routeLine = routeString(leg.from.ident, leg.vorRoute ?? [], leg.to.ident)
  const cruise = brief ? brief.cruise : null
  const navLog = brief ? brief.navLog : []
  const last = navLog.length ? navLog[navLog.length - 1] : null

  // The wind along the route, from what it does to the planned time: more than the cruise speed is a tailwind.
  const plannedGs = last && last.totalMinutes > 0 ? (last.totalNm / last.totalMinutes) * 60 : null
  const figs = brief ? brief.plan : null
  const tasKts = figs ? figs.tasKts : perf.cruiseKts
  const flightMinutes = figs ? figs.flightMinutes : leg.minutes
  const flightFuelGal = figs ? figs.flightFuelGal : leg.fuelGal
  const alongKts = brief && brief.wind && brief.wind.kts >= 1 && plannedGs !== null ? plannedGs - tasKts : null
  const alongText =
    alongKts === null ? undefined : Math.abs(alongKts) < 0.5 ? 'No head or tail wind' : `${Math.round(Math.abs(alongKts))} kt ${alongKts > 0 ? 'tailwind' : 'headwind'}`
  const etaMinutes = progress ? (moving ? (progress.toGoNm / gs) * 60 : null) : flightMinutes
  // Before the flight, a departure time the player set gives the arrival; in the air it is worked out from here.
  const setEta = !progress && figs && figs.departMin !== null && figs.arriveMin !== null ? { depart: figs.departMin, arrive: figs.arriveMin } : null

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
          {isNext ? 'Next flight' : 'Flight'} {number} of {journey.legs.length}
        </div>
      </div>
      <div className={flying ? 'fp-mode nav' : 'fp-mode'}>{flying ? 'Navigating' : 'Planning'}</div>
    </div>
  )

  const fields = (
    <div className="fp-fields">
      <Field label="DIST" value={String(Math.round(leg.distanceNm))} unit="nm" />
      <Field label="Flight Fuel" value={String(Math.round(flightFuelGal))} unit="gal" sub={figs && figs.fuelChosen ? `${gal(figs.fuelAtArrivalGal)} gal at arrival` : undefined} />
      <Field label="ETE" value={hmm(flightMinutes)} sub={alongText} />
      {setEta ? (
        <Field label="ETA" value={hhmm(setEta.arrive)} sub={`Leaving at ${hhmm(setEta.depart)}`} />
      ) : (
        <Field
          label="ETA"
          value={etaMinutes === null ? 'None' : clockIn(etaMinutes)}
          sub={etaMinutes === null ? undefined : progress ? 'Your clock, at this speed' : 'Your clock, leaving now'}
        />
      )}
      <Field label="Aircraft" value={perf.name} sub={`${Math.round(tasKts)} kt TAS${figs && figs.tasChosen ? ', yours' : ''}, ${figs ? figs.burnGph : perf.burnGph} gph`} />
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

  if (!brief || !cruise || !figs) {
    return (
      <div className={wide ? 'fp-page wide' : 'fp-page'}>
        {head}
        {fields}
        {!isNext && <p className="fp-readonly">Options are set when this is the next flight.</p>}
        <div className="fp-body">
          <Scroll resetKey={leg.id}>
            <Empty>Getting the flight.</Empty>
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
      const fix =
        row.kind === 'arrival'
          ? undefined
          : (leg.vorRoute ?? []).find((point) => point.ident === row.ident && Math.abs(point.lat - row.lat) < 0.02 && Math.abs(point.lon - row.lon) < 0.02)
      return { row, index, legNm: row.totalNm - (before ? before.totalNm : 0), segment: segment ?? null, airway: (fix && fix.airway) || null }
    })
  const activeStop = progress ? stops.findIndex(({ row }) => row.totalNm > progress.alongNm + 0.5) : -1
  const allDone = progress !== null && activeStop < 0
  const enroute = stops.filter(({ row }) => row.kind !== 'arrival')
  const arrival = stops.find(({ row }) => row.kind === 'arrival') ?? null

  // Each run of two or more points reached on one airway can be folded into a single row.
  type StopAt = (typeof stops)[number]
  interface AirwayRun {
    key: string
    airway: string
    /** The point the airway is joined at. */
    entry: string
    stops: StopAt[]
  }
  const routeItems: ({ run: AirwayRun; stop: null } | { run: null; stop: StopAt })[] = []
  enroute.forEach((stop, i) => {
    const lastItem = routeItems.length ? routeItems[routeItems.length - 1] : null
    if (stop.airway && lastItem && lastItem.run && lastItem.run.airway === stop.airway) {
      lastItem.run.stops.push(stop)
    } else if (stop.airway && i + 1 < enroute.length && enroute[i + 1].airway === stop.airway) {
      const entry = i > 0 ? enroute[i - 1].row.ident : null
      routeItems.push({ run: { key: `${stop.airway}-${i}`, airway: stop.airway, entry: entry ?? leg.from.ident, stops: [stop] }, stop: null })
    } else {
      routeItems.push({ run: null, stop })
    }
  })
  const foldable = routeItems.some((item) => item.run !== null)
  const byAirway = foldable && (routeView ?? 'airway') === 'airway'

  const stopRow = (stop: StopAt, altFt: number | null, inRun?: boolean) => {
    const i = stops.indexOf(stop)
    const active = progress !== null && i === activeStop
    const done = progress !== null && (allDone || i < activeStop)
    const toGoNm = progress ? Math.max(0, stop.row.totalNm - progress.alongNm) : null
    const how = stop.segment ? guidance(stop.segment) : ''
    return (
      <div key={stop.index} className={`t-tr${done ? ' done' : ''}${active ? ' on' : ''}${inRun ? ' fp-awy-in' : ''}`}>
        <span className="c-name">
          <strong>
            {place(stop.row)}
            {stop.airway && !inRun && <em className="fp-tag fp-awy-tag">{stop.airway}</em>}
          </strong>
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

  /** An airway folded into one row: where it is joined and left, how many points, and the distance and time along it. */
  const runRows = (run: AirwayRun) => {
    const first = stops.indexOf(run.stops[0])
    const exit = run.stops[run.stops.length - 1]
    const lastAt = stops.indexOf(exit)
    const active = progress !== null && activeStop >= first && activeStop <= lastAt
    const done = progress !== null && (allDone || lastAt < activeStop)
    // The airway being flown opens by itself, so the next waypoint shows; a tap still closes it.
    const opened = run.key in openRuns ? openRuns[run.key] : active
    const runNm = run.stops.reduce((sum, stop) => sum + stop.legNm, 0)
    const runMinutes = exit.row.totalMinutes - (first > 0 ? stops[first - 1].row.totalMinutes : 0)
    const toGoNm = progress ? Math.max(0, exit.row.totalNm - progress.alongNm) : null
    return [
      <button
        key={run.key}
        type="button"
        className="fp-awy-row"
        aria-expanded={opened}
        aria-label={`${run.airway}, ${run.entry} to ${exit.row.ident}, ${run.stops.length} waypoints, ${opened ? 'hide them' : 'show them'}`}
        onClick={() => setOpenRuns((now) => ({ ...now, [run.key]: !opened }))}
      >
        <div className={`t-tr${done ? ' done' : ''}${active && !opened ? ' on' : ''}`}>
          <span className="c-name">
            <strong>
              <svg className={opened ? 'fp-awy-chev open' : 'fp-awy-chev'} viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 5l8 7-8 7z" />
              </svg>
              {run.airway}
              <em className="fp-tag">{run.stops.length} waypoints</em>
            </strong>
            <small>
              {run.entry} to {exit.row.ident}, {hmm(runMinutes)}
            </small>
          </span>
          <span>{num(cruise.plannedFt)}</span>
          <span />
          <span>{Math.round(runNm)}</span>
          <span>{done ? '' : toGoNm !== null ? (moving ? hmm((toGoNm / gs) * 60) : '') : hmm(exit.row.totalMinutes)}</span>
        </div>
      </button>,
      ...(opened ? run.stops.map((stop) => stopRow(stop, cruise.plannedFt, true)) : [])
    ]
  }

  const hasWaypoints = Boolean(leg.vorRoute && leg.vorRoute.length)
  const canAutoroute = open && Boolean(call)
  const routeBar =
    editRouteNow || canAutoroute ? (
      <div className="fp-route-bar">
        <div className="fp-route-bar-text" role="status">
          {routeEditing ? (routeBusy ? 'Saving the route' : 'Editing the route') : hasWaypoints ? 'Your route' : 'Direct'}
        </div>
        {canAutoroute && (
          <button
            type="button"
            className="fp-btn fp-route-edit"
            aria-pressed={autorouting}
            onClick={() => {
              setRouteError(null)
              setRouteEditing(false)
              setAutorouting((on) => !on)
            }}
          >
            Autoroute
          </button>
        )}
        {editRouteNow && (
          <button
            type="button"
            className="fp-btn fp-route-edit"
            aria-pressed={routeEditing}
            onClick={() => {
              setRouteError(null)
              setAutorouting(false)
              setRouteEditing((on) => !on)
            }}
          >
            {routeEditing ? 'Done' : 'Edit'}
          </button>
        )}
      </div>
    ) : null
  const autoPanel =
    autorouting && canAutoroute && call ? (
      <AutoroutePanel
        key={leg.id}
        call={call}
        journeyId={journey.id}
        from={leg.from.ident}
        to={leg.to.ident}
        onRouted={() => {
          setOpenRuns({})
          return onRouted ? onRouted() : undefined
        }}
        onClose={() => setAutorouting(false)}
      />
    ) : null
  const viewBar = foldable ? (
    <div className="fp-view" role="group" aria-label="How the route is listed">
      <button type="button" className={byAirway ? 'fp-view-pick on' : 'fp-view-pick'} aria-pressed={byAirway} onClick={() => setRouteView('airway')}>
        By airway
      </button>
      <button type="button" className={byAirway ? 'fp-view-pick' : 'fp-view-pick on'} aria-pressed={!byAirway} onClick={() => setRouteView('all')}>
        All waypoints
      </button>
    </div>
  ) : null

  const routeList =
    routeEditing && editRouteNow ? (
      <>
        {routeBar}
        <RouteEditor leg={leg} ndbs={journey.limits.useNdbs} busy={routeBusy} error={routeError} onEdit={editRouteNow} />
      </>
    ) : (
      <>
        {routeBar}
        {autoPanel}
        {viewBar}
        <div className="t-table">
          <div className="t-tr head">
            <span className="c-name">Waypoint</span>
            <span>ALT</span>
            <span>DTK</span>
            <span>DIST LEG</span>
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
            routeItems.map((item) =>
              item.run && byAirway ? runRows(item.run) : item.run ? item.run.stops.map((stop) => stopRow(stop, cruise.plannedFt)) : stopRow(item.stop, cruise.plannedFt)
            )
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

  // The flight's options, on the PERF tab. Each is changed in place, for the next leg only.
  const stored = planOf(journey, leg)
  const overReserveGal = figs.fuelAtArrivalGal - figs.reserveGal
  const marginLb = figs.rampLb !== null && figs.maxGrossLb !== null ? figs.maxGrossLb - figs.rampLb : null
  const cardAside = savePlan ? 'This flight' : 'Read only'
  const altn = figs.alternate
  const numberRow = (o: {
    key: string
    option: 'tasKts' | 'fuelGal' | 'people' | 'peopleLb' | 'cargoLb'
    label: string
    sub?: string
    value: string
    unit?: string
    tag?: string
    start: string
    steps: number[]
    min: number
    max: number
    whole?: boolean
    /** The player set this one, so it can be cleared. */
    set: boolean
  }) => (
    <PlanRow label={o.label} sub={o.sub} value={o.value} unit={o.unit} tag={o.tag} open={editing === o.key} onTap={savePlan ? () => toggle(o.key) : undefined}>
      {savePlan && (
        <NumberEditor
          label={o.label}
          unit={o.unit ?? 'people'}
          start={o.start}
          steps={o.steps}
          min={o.min}
          max={o.max}
          whole={o.whole}
          busy={saving}
          error={planError}
          onSave={(value) => savePlan({ [o.option]: value } as PlanChanges)}
          onCancel={() => toggle(o.key)}
          onClear={o.set ? () => savePlan({ [o.option]: null } as PlanChanges) : undefined}
        />
      )}
    </PlanRow>
  )
  const syncing = sync !== null && sync.busy !== null
  const syncAt = (at: SyncAt) => (sync && sync.at === at ? <SyncPanel sync={sync} onUse={useLoad} onCancel={() => setSync(null)} /> : null)

  const perfPane = (
    <>
      {readAircraft && (
        <div className="fp-sync-top">
          <SyncButton busy={syncing} onTap={() => readAircraft('top')} />
          {syncAt('top')}
        </div>
      )}
      <Card title="Performance" aside={perf.name}>
        {numberRow({
          key: 'tas',
          option: 'tasKts',
          label: 'Cruise TAS',
          value: String(Math.round(figs.tasKts)),
          unit: 'kt',
          tag: figs.tasChosen ? 'Yours' : undefined,
          start: String(Math.round(figs.tasKts)),
          steps: [5],
          min: PLAN_LIMITS.tasKts[0],
          max: PLAN_LIMITS.tasKts[1],
          whole: true,
          set: figs.tasChosen
        })}
        <PlanRow label="Cruise Burn Rate" value={String(figs.burnGph)} unit="gph" />
        <PlanRow
          label="Altitude"
          value={num(cruise.plannedFt)}
          unit="ft"
          tag={busy ? 'Setting' : cruise.chosen ? 'Yours' : 'Suggested'}
          open={editing === 'altitude'}
          onTap={() => toggle('altitude')}
          verb={setCruise ? 'change' : 'show levels'}
        >
          <div className="fp-edit">{picker}</div>
        </PlanRow>
        <p className="f-note fp-after">The aircraft's usual speed, burn rate, tanks and reserve are set in the Journey's route settings.</p>
      </Card>
      <Card title="Fuel" aside={cardAside}>
        {numberRow({
          key: 'fuel',
          option: 'fuelGal',
          label: 'Fuel on Board',
          sub: figs.fuelChosen && figs.fuelOnBoardGal > perf.usableFuelGal + 0.05 ? `More than the ${gal(perf.usableFuelGal)} gal usable` : undefined,
          value: gal(figs.fuelOnBoardGal),
          unit: 'gal',
          tag: figs.fuelChosen ? 'Yours' : 'Full tanks',
          start: String(Math.round(figs.fuelOnBoardGal * 10) / 10),
          steps: [5, 1],
          min: 0,
          max: PLAN_LIMITS.fuelGal,
          set: figs.fuelChosen
        })}
        <PlanRow label="Flight Fuel" value={gal(figs.flightFuelGal)} unit="gal" />
        {altn && <PlanRow label="Alternate Fuel" sub={`${altn.ident}, ${Math.round(altn.distanceNm)} nm on`} value={gal(altn.fuelGal)} unit="gal" />}
        <PlanRow label="Reserve" sub={`${Math.round(perf.reserveMinutes)} min`} value={gal(figs.reserveGal)} unit="gal" />
        <PlanRow label="Fuel at Arrival" value={gal(figs.fuelAtArrivalGal)} unit="gal" bad={figs.belowReserve} />
        <PlanRow label="Over Reserve" value={gal(overReserveGal)} unit="gal" bad={figs.belowReserve} tag={figs.belowReserve ? 'Below reserve' : undefined} />
        <PlanRow label="Usable Fuel" sub="Full tanks" value={gal(perf.usableFuelGal)} unit="gal" />
        {readAircraft && (
          <div className="fp-after">
            <SyncButton small busy={syncing} onTap={() => readAircraft('fuel')} />
            {syncAt('fuel')}
          </div>
        )}
      </Card>
      <Card title="Alternate" aside={cardAside}>
        <PlanRow label="Alternate" sub={altn ? altn.name : undefined} value={altn ? altn.ident : 'None'} />
        {altn && (
          <>
            <PlanRow label="DIST" sub={`From ${leg.to.ident}`} value={String(Math.round(altn.distanceNm))} unit="nm" />
            <PlanRow label="ETE" sub={`At ${Math.round(figs.tasKts)} kt, still air`} value={hmm(altn.minutes)} />
            <PlanRow label="Fuel to Alternate" value={gal(altn.fuelGal)} unit="gal" />
            <PlanRow
              label="Fuel at Alternate"
              value={gal(altn.fuelAtAlternateGal)}
              unit="gal"
              bad={figs.alternateBelowReserve}
              tag={figs.alternateBelowReserve ? 'Below reserve' : undefined}
            />
          </>
        )}
        {savePlan && editing !== 'alternate' && (
          <>
            {editing === 'alternate-clear' && planError && (
              <p className="f-error" role="alert">
                {planError}
              </p>
            )}
            <div className="fp-actions">
              {call && (
                <button type="button" className="fp-btn" disabled={saving} onClick={() => toggle('alternate')}>
                  {altn ? 'Change' : 'Choose'}
                </button>
              )}
              {altn && (
                <button
                  type="button"
                  className="fp-btn"
                  disabled={saving}
                  onClick={() => {
                    setEditing('alternate-clear')
                    savePlan({ alternate: null })
                  }}
                >
                  No alternate
                </button>
              )}
            </div>
          </>
        )}
        {savePlan && call && editing === 'alternate' && (
          <AlternateSearch
            call={call}
            to={leg.to}
            busy={saving}
            error={planError}
            onPick={({ ident, name, lat, lon }) => savePlan({ alternate: { ident, name, lat, lon } })}
            onCancel={() => toggle('alternate')}
          />
        )}
      </Card>
      <Card title="Payload" aside={cardAside}>
        {numberRow({
          key: 'people',
          option: 'people',
          label: 'People',
          sub: 'The pilot included',
          value: figs.people === null ? 'Not set' : String(figs.people),
          start: figs.people === null ? '1' : String(figs.people),
          steps: [1],
          min: 0,
          max: PLAN_LIMITS.people,
          whole: true,
          set: figs.people !== null
        })}
        {numberRow({
          key: 'peopleLb',
          option: 'peopleLb',
          label: 'People Weight',
          value: figs.peopleLb === null ? 'Not set' : num(figs.peopleLb),
          unit: 'lb',
          start: figs.peopleLb === null ? '' : String(figs.peopleLb),
          steps: [10],
          min: 0,
          max: PLAN_LIMITS.weightLb,
          whole: true,
          set: figs.peopleLb !== null
        })}
        {numberRow({
          key: 'cargo',
          option: 'cargoLb',
          label: 'Cargo',
          value: figs.cargoLb === null ? 'Not set' : num(figs.cargoLb),
          unit: 'lb',
          start: figs.cargoLb === null ? '' : String(figs.cargoLb),
          steps: [10],
          min: 0,
          max: PLAN_LIMITS.weightLb,
          whole: true,
          set: figs.cargoLb !== null
        })}
        <PlanRow label="Payload" value={figs.payloadLb === null ? 'Not set' : num(figs.payloadLb)} unit={figs.payloadLb === null ? undefined : 'lb'} />
        {readAircraft && (
          <div className="fp-after">
            <SyncButton small busy={syncing} onTap={() => readAircraft('payload')} />
            {syncAt('payload')}
          </div>
        )}
      </Card>
      <Card title="Weights" aside={figs.rampLb !== null ? (figs.overMaxGross ? 'Over max gross' : undefined) : undefined}>
        {figs.rampLb !== null ? (
          <>
            {stored && stored.aircraft && <PlanRow label="Empty Weight" value={num(stored.aircraft.emptyLb)} unit="lb" />}
            <PlanRow label="Ramp Weight" value={num(figs.rampLb)} unit="lb" bad={figs.overMaxGross} />
            {figs.landingLb !== null && <PlanRow label="Landing Weight" value={num(figs.landingLb)} unit="lb" />}
            {figs.maxGrossLb !== null && <PlanRow label="Max Gross Weight" value={num(figs.maxGrossLb)} unit="lb" />}
            {marginLb !== null && <PlanRow label="Margin" value={num(marginLb)} unit="lb" bad={figs.overMaxGross} tag={figs.overMaxGross ? 'Over max gross' : undefined} />}
          </>
        ) : (
          <p className="fp-none">Weights appear after syncing from the aircraft.</p>
        )}
      </Card>
      <Card title="Departure" aside={cardAside}>
        <PlanRow
          label="Departure Time"
          sub="Your clock, 24-hour"
          value={figs.departMin === null ? 'Not set' : hhmm(figs.departMin)}
          open={editing === 'depart'}
          onTap={savePlan ? () => toggle('depart') : undefined}
        >
          {savePlan && (
            <TimeEditor
              start={figs.departMin}
              busy={saving}
              error={planError}
              onSave={(departMin) => savePlan({ departMin })}
              onCancel={() => toggle('depart')}
              onClear={figs.departMin !== null ? () => savePlan({ departMin: null }) : undefined}
            />
          )}
        </PlanRow>
        <PlanRow label="ETE" value={hmm(figs.flightMinutes)} />
        {figs.arriveMin !== null ? (
          <PlanRow label="ETA" sub={figs.departMin !== null ? `Leaving at ${hhmm(figs.departMin)}` : undefined} value={hhmm(figs.arriveMin)} />
        ) : (
          <PlanRow label="ETA" sub="Leaving now" value={clockIn(figs.flightMinutes)} />
        )}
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
                : 'No wind is known for this flight'
          }
        />
        {alongText && <Row label="Along the route" value={alongText} />}
        {plannedGs !== null && <Row label="GS, planned" value={`${Math.round(plannedGs)} kt`} />}
        <Row label="Course" value={`${deg(cruise.courseDeg)} ${cruise.magnetic ? 'mag' : 'true'}`} />
      </Card>
    </>
  )

  const navLogPane = (
    <div className="t-table">
      <div className="t-tr head">
        <span className="c-name">Waypoint</span>
        <span>DTK</span>
        <span>HDG</span>
        <span>DIST</span>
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
  if (figs.belowReserve) {
    flags.push({
      key: 'reserve',
      title: 'Below reserve',
      detail: `Fuel at arrival is ${gal(figs.fuelAtArrivalGal)} gal, under the ${gal(figs.reserveGal)} gal reserve`,
      value: `${gal(overReserveGal)} gal`
    })
  }
  if (altn && figs.alternateBelowReserve) {
    flags.push({
      key: 'alternate',
      title: 'Alternate below reserve',
      detail: `Fuel at ${altn.ident} is ${gal(altn.fuelAtAlternateGal)} gal, under the ${gal(figs.reserveGal)} gal reserve`,
      value: `${gal(altn.fuelAtAlternateGal - figs.reserveGal)} gal`
    })
  }
  if (figs.overMaxGross && figs.rampLb !== null && figs.maxGrossLb !== null) {
    flags.push({
      key: 'gross',
      title: 'Over max gross weight',
      detail: `Ramp weight is ${num(figs.rampLb)} lb, over the aircraft's ${num(figs.maxGrossLb)} lb`,
      value: `${num(figs.rampLb - figs.maxGrossLb)} lb over`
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
    flags.push({ key: 'short', title: 'Short flight', detail: 'Shorter than your shortest leg', value: `${Math.round(leg.distanceNm)} nm` })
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
          <p className="fp-none">No warnings for this flight.</p>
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
  const note = !isNext ? <p className="fp-readonly">Options are set when this is the next flight.</p> : null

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
