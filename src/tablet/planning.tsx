import { type ReactNode, useEffect, useMemo, useState } from 'react'
import type { FlightJournal } from '../shared/logbook'
import type { LiveSim } from '../shared/airframe'
import { type Airport, type Journey, type JourneySettings, type Leg, NO_LIMITS, type Performance, PERFORMANCE_PRESETS, type RouteEdit, type RouteLimits } from '../shared/journey'
import { isVor, routeSegments } from '../shared/vorCourse'
import { errorText } from '../renderer/src/errors'
import { currentJourney, hoursMinutes } from '../renderer/src/homeState'
import { legNotes } from '../renderer/src/legNotes'
import { guidance, pointLabel } from '../renderer/src/VorRouteList'
import { type MapSource, MoveMap } from './map'
import { Places, SummaryCard } from './home'
import { Card, Empty, Scroll, Switch } from './ui'

/**
 * SPIKE. Planning in the new look: your Journeys down the left, and the open one's map, legs and settings beside it.
 * Only in the desktop window for now, since the tablet can't yet ask the desktop app to change a Journey.
 */

export function Field({ label, children, small }: { label: string; children: ReactNode; small?: boolean }) {
  return (
    <label className={small ? 'f-field small' : 'f-field'}>
      <span>{label}</span>
      {children}
    </label>
  )
}

/** A number box. With `optional`, blank means the limit is off. */
function NumberBox({ label, value, onChange, optional }: { label: string; value: number | null; onChange: (value: number | null) => void; optional?: boolean }) {
  return (
    <Field label={label} small>
      <input
        type="number"
        min={0}
        placeholder={optional ? 'Off' : undefined}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value === '' ? (optional ? null : 0) : Number(event.target.value))}
      />
    </Field>
  )
}

/** Finds an airport by ICAO, city or name, with the matches listed under the box to pick from. */
export function AirportBox({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [results, setResults] = useState<Airport[]>([])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open || !value.trim()) return setResults([])
    let current = true
    const timer = setTimeout(() => void window.journeys.searchAirports(value).then((found) => current && setResults(found.slice(0, 6))), 120)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [value, open])
  return (
    <div className="f-airport">
      <Field label={label}>
        <input
          placeholder="ICAO, city or name"
          value={value}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onChange={(event) => {
            setOpen(true)
            onChange(event.target.value)
          }}
        />
      </Field>
      {open && results.length > 0 && !(results.length === 1 && results[0].ident === value.trim().toUpperCase()) && (
        <div className="f-results">
          {results.map((airport) => (
            <button
              key={airport.ident}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onChange(airport.ident)
                setOpen(false)
              }}
            >
              <strong>{airport.ident}</strong>
              <span>
                {airport.name}, {airport.city}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function SettingsFields({ settings, onChange }: { settings: JourneySettings; onChange: (settings: JourneySettings) => void }) {
  const { performance, limits } = settings
  const perf = (key: keyof Performance) => (value: number | null) => onChange({ ...settings, performance: { ...performance, [key]: value ?? 0 } })
  const limit = (key: keyof RouteLimits) => (value: number | null) => onChange({ ...settings, limits: { ...limits, [key]: value } })
  const isPreset = PERFORMANCE_PRESETS.some((preset) => preset.name === performance.name)
  return (
    <>
      <h4 className="f-head">Aircraft</h4>
      <Field label="Starting numbers">
        <select
          value={isPreset ? performance.name : ''}
          onChange={(event) => {
            const preset = PERFORMANCE_PRESETS.find((candidate) => candidate.name === event.target.value)
            if (preset) onChange({ ...settings, performance: preset })
          }}
        >
          {!isPreset && <option value="">{performance.name}</option>}
          {PERFORMANCE_PRESETS.map((preset) => (
            <option key={preset.name}>{preset.name}</option>
          ))}
        </select>
      </Field>
      <div className="f-row">
        <NumberBox label="Cruise (kt)" value={performance.cruiseKts} onChange={perf('cruiseKts')} />
        <NumberBox label="Burn (gal/h)" value={performance.burnGph} onChange={perf('burnGph')} />
        <NumberBox label="Usable fuel (gal)" value={performance.usableFuelGal} onChange={perf('usableFuelGal')} />
        <NumberBox label="Reserve (min)" value={performance.reserveMinutes} onChange={perf('reserveMinutes')} />
        <NumberBox label="Min runway (ft)" value={performance.minRunwayFt} onChange={perf('minRunwayFt')} />
      </div>
      <Switch label="Paved runways only" on={performance.needsHardSurface} onChange={(on) => onChange({ ...settings, performance: { ...performance, needsHardSurface: on } })} />

      <h4 className="f-head">Legs</h4>
      <div className="f-row">
        <NumberBox label="Longest leg (min)" value={settings.maxLegMinutes} onChange={(value) => onChange({ ...settings, maxLegMinutes: value ?? 0 })} />
        <NumberBox label="Longest leg (nm)" value={limits.maxLegNm} onChange={limit('maxLegNm')} optional />
        <NumberBox label="Shortest leg (nm)" value={limits.minLegNm} onChange={limit('minLegNm')} optional />
      </div>

      <h4 className="f-head">Terrain and water</h4>
      <div className="f-row">
        <NumberBox label="Highest you'll fly (ft)" value={limits.maxAltitudeFt} onChange={limit('maxAltitudeFt')} optional />
        <NumberBox
          label="Terrain clearance (ft)"
          value={limits.terrainClearanceFt}
          onChange={(value) => onChange({ ...settings, limits: { ...limits, terrainClearanceFt: value ?? 0 } })}
        />
        <NumberBox label="Highest airport (ft)" value={limits.maxAirportElevationFt} onChange={limit('maxAirportElevationFt')} optional />
        <NumberBox label="Longest water crossing (nm)" value={limits.maxWaterNm} onChange={limit('maxWaterNm')} optional />
      </div>
      <p className="f-note">Blank means off. Limits steer the suggested stops; you can still add any airport yourself.</p>

      <h4 className="f-head">Navigation</h4>
      <Switch label="Plan radio navigation routes (VOR to VOR)" on={limits.vorRoutes} onChange={(on) => onChange({ ...settings, limits: { ...limits, vorRoutes: on } })} />
      {limits.vorRoutes && (
        <>
          <Switch label="Use NDBs too (needs an ADF)" on={limits.useNdbs} onChange={(on) => onChange({ ...settings, limits: { ...limits, useNdbs: on } })} />
          <div className="f-row">
            <NumberBox
              label="Longest gap out of reception (nm)"
              value={limits.maxRadioGapNm}
              onChange={(value) => onChange({ ...settings, limits: { ...limits, maxRadioGapNm: value ?? 0 } })}
            />
          </div>
        </>
      )}
    </>
  )
}

function NewJourney({ onCreated, from = '', to = '', back }: { onCreated: (journey: Journey) => void; from?: string; to?: string; back?: ReactNode }) {
  const [name, setName] = useState('')
  const [origin, setOrigin] = useState(from)
  const [destination, setDestination] = useState(to)
  const [settings, setSettings] = useState<JourneySettings>({ performance: PERFORMANCE_PRESETS[0], maxLegMinutes: 180, limits: NO_LIMITS })
  const [error, setError] = useState<string | null>(null)
  const create = async () => {
    setError(null)
    try {
      onCreated(await window.journeys.createJourney({ name, originIdent: origin, destinationIdent: destination, ...settings }))
    } catch (problem) {
      setError(errorText(problem))
    }
  }
  return (
    <Scroll>
      {back}
      <div className="t-leg">
        <h2>Plan a Journey</h2>
      </div>
      <Card>
        <Field label="Name (optional)">
          <input value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <div className="f-row">
          <AirportBox label="From" value={origin} onChange={setOrigin} />
          <AirportBox label="To" value={destination} onChange={setDestination} />
        </div>
        <SettingsFields settings={settings} onChange={setSettings} />
        <p className="f-note">Starting numbers are estimates. Adjust them to match how you fly. You can change all of this later.</p>
        <button type="button" className="f-go" disabled={!origin || !destination} onClick={() => void create()}>
          Plan it
        </button>
        {error && (
          <p className="f-error" role="alert">
            {error}
          </p>
        )}
      </Card>
    </Scroll>
  )
}

/** A box for one airport with Save and Cancel, for changing a stop or an end of the Journey. */
function ChangeAirport({ label, onSave, onCancel }: { label: string; onSave: (ident: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState('')
  return (
    <div className="f-row f-change">
      <AirportBox label={label} value={value} onChange={setValue} />
      <button type="button" className="f-small" disabled={!value} onClick={() => onSave(value)}>
        Save
      </button>
      <button type="button" className="f-link" onClick={onCancel}>
        Cancel
      </button>
    </div>
  )
}

/** One leg's radio route: each stretch, with a station to leave out, one to add, or the suggestion to go back to. */
function RadioRoute({ leg, onEdit }: { leg: Leg; onEdit: (edit: RouteEdit) => void }) {
  const [ident, setIdent] = useState('')
  const pair = { from: leg.from.ident, to: leg.to.ident }
  const segments = routeSegments(leg)
  const skip = (station: (typeof segments)[number]['from']) => (
    <button type="button" className="f-link" onClick={() => onEdit({ kind: 'radio-skip', ...pair, index: (leg.vorRoute ?? []).findIndex((fix) => fix === station) })}>
      Skip {station.ident}
    </button>
  )
  return (
    <div className="pl-radio">
      {segments.map((segment, i) => (
        <div key={i} className="pl-stretch">
          <span className="pl-stretch-main">
            <strong>
              {pointLabel(segment.from)} to {pointLabel(segment.to)}
            </strong>
            <span>{guidance(segment)}</span>
          </span>
          <span className="pl-stretch-side">
            {Math.round(segment.distanceNm)} nm
            {i === 0 && isVor(segment.from) && skip(segment.from)}
            {isVor(segment.to) && skip(segment.to)}
          </span>
        </div>
      ))}
      <form
        className="f-row f-change"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ident.trim()) return
          onEdit({ kind: 'radio-add', ...pair, ident })
          setIdent('')
        }}
      >
        <Field label="Add a station by its ident" small>
          <input value={ident} placeholder="Such as TMN" onChange={(event) => setIdent(event.target.value.toUpperCase())} />
        </Field>
        <button type="submit" className="f-small" disabled={!ident.trim()}>
          Add
        </button>
        {leg.vorRouteChosen && (
          <button type="button" className="f-link" onClick={() => onEdit({ kind: 'radio-reset', ...pair })}>
            Use the suggested route
          </button>
        )}
      </form>
    </div>
  )
}

function LegCard({
  journey,
  leg,
  index,
  changing,
  onChanging,
  onEdit,
  onBrief,
  journal
}: {
  journey: Journey
  leg: Leg
  index: number
  changing: boolean
  onChanging: (on: boolean) => void
  onEdit: (edit: RouteEdit) => void
  onBrief: (legId: string) => void
  /** The note and photos kept for this leg's flight, once flown. */
  journal?: FlightJournal
}) {
  const [radio, setRadio] = useState(false)
  const editable = journey.status === 'active' && leg.status === 'planned'
  const ident = leg.to.ident
  const isDestination = ident === journey.destination.ident
  const chosenIndex = journey.via.findIndex((stop) => stop.ident === ident)
  const tag = leg.status === 'flown' ? 'Flown' : chosenIndex >= 0 ? 'Your stop' : leg.confidence === 'firm' ? 'Planned' : 'Tentative'
  return (
    <div className={`pl-leg${leg.status === 'flown' ? ' done' : ''}`}>
      <div className="pl-leg-top">
        <span className="pl-leg-main">
          <strong>
            {index + 1}. {leg.from.ident} to {ident}
          </strong>
          <span>{leg.to.name}</span>
        </span>
        <span className="pl-leg-side">
          <strong>
            {Math.round(leg.distanceNm)} nm, {hoursMinutes(leg.minutes)}
          </strong>
          <span>
            {Math.round(leg.fuelGal)} gal, {tag}
          </span>
        </span>
      </div>
      {leg.status === 'planned' &&
        legNotes(leg, journey.limits).map((note) => (
          <p key={note} className="pl-note">
            {note}
          </p>
        ))}
      {journal?.note && <p className="pl-journal">{journal.note}</p>}
      {journal && journal.photoCount > 0 && (
        <p className="f-note">
          {journal.photoCount} {journal.photoCount === 1 ? 'photo' : 'photos'} in the Logbook
        </p>
      )}
      {editable && changing && (
        <ChangeAirport
          label={isDestination ? 'New destination' : `Stop instead of ${ident}`}
          onCancel={() => onChanging(false)}
          onSave={(next) => onEdit(isDestination ? { kind: 'destination', ident: next } : { kind: 'replace', ident, withIdent: next })}
        />
      )}
      {leg.status === 'planned' && !changing && (
        <div className="pl-actions">
          <button type="button" className="f-link" onClick={() => onBrief(leg.id)}>
            Flight plan
          </button>
          {editable && journey.limits.vorRoutes && (
            <button type="button" className="f-link" aria-expanded={radio} onClick={() => setRadio(!radio)}>
              Radio route
            </button>
          )}
          {editable && (
            <button type="button" className="f-link" onClick={() => onChanging(true)}>
              Change
            </button>
          )}
          {editable && !isDestination && (
            <button type="button" className="f-link" onClick={() => onEdit({ kind: 'remove', ident })}>
              Remove
            </button>
          )}
          {editable && chosenIndex > 0 && (
            <button type="button" className="f-link" onClick={() => onEdit({ kind: 'move', ident, offset: -1 })}>
              Earlier
            </button>
          )}
          {editable && chosenIndex >= 0 && chosenIndex < journey.via.length - 1 && (
            <button type="button" className="f-link" onClick={() => onEdit({ kind: 'move', ident, offset: 1 })}>
              Later
            </button>
          )}
        </div>
      )}
      {editable && radio && <RadioRoute leg={leg} onEdit={onEdit} />}
    </div>
  )
}

/** The name with Rename and Delete beside it. Delete asks once more before it goes. */
function Title({ journey, onRename, onDelete }: { journey: Journey; onRename: (name: string) => void; onDelete: () => void }) {
  const [mode, setMode] = useState<'show' | 'rename' | 'delete'>('show')
  const [name, setName] = useState(journey.name)
  if (mode === 'rename') {
    return (
      <form
        className="f-row f-change"
        onSubmit={(event) => {
          event.preventDefault()
          onRename(name)
          setMode('show')
        }}
      >
        <Field label="Name">
          <input autoFocus value={name} placeholder={`${journey.origin.ident} to ${journey.destination.ident}`} onChange={(event) => setName(event.target.value)} />
        </Field>
        <button type="submit" className="f-small">
          Save
        </button>
        <button type="button" className="f-link" onClick={() => setMode('show')}>
          Cancel
        </button>
      </form>
    )
  }
  return (
    <>
      <h2>{journey.name}</h2>
      {mode === 'delete' ? (
        <p className="pl-actions">
          Delete this Journey? Your logbook flights stay.
          <button type="button" className="f-link bad" onClick={onDelete}>
            Delete it
          </button>
          <button type="button" className="f-link" onClick={() => setMode('show')}>
            Keep it
          </button>
        </p>
      ) : (
        <p className="pl-actions">
          <button
            type="button"
            className="f-link"
            onClick={() => {
              setName(journey.name)
              setMode('rename')
            }}
          >
            Rename
          </button>
          <button type="button" className="f-link" onClick={() => setMode('delete')}>
            Delete
          </button>
        </p>
      )}
    </>
  )
}

function RouteSettings({ settings, onApply }: { settings: JourneySettings; onApply: (settings: JourneySettings) => void }) {
  const [draft, setDraft] = useState(settings)
  useEffect(() => setDraft(settings), [settings])
  const changed = JSON.stringify(draft) !== JSON.stringify(settings)
  return (
    <Card title="Route settings">
      <SettingsFields settings={draft} onChange={setDraft} />
      <div className="pl-actions">
        <button type="button" className="f-go" disabled={!changed} onClick={() => onApply(draft)}>
          Re-plan with these
        </button>
        {changed && (
          <button type="button" className="f-link" onClick={() => setDraft(settings)}>
            Undo changes
          </button>
        )}
      </div>
    </Card>
  )
}

export function PlanningPage({
  wide,
  live,
  source,
  weather,
  onChanged,
  onBrief,
  account
}: {
  /** Room for the list, the map and the plan side by side. Otherwise one at a time, portrait. */
  wide: boolean
  live: LiveSim
  source: MapSource
  weather: boolean
  onChanged: () => void
  onBrief: (journeyId: string, legId: string) => void
  /** What the open Journey earned and cost, when passengers and cargo are on. */
  account?: (journey: Journey) => ReactNode
}) {
  const [section, setSection] = useState<'journeys' | 'places'>('journeys')
  // In portrait: the list, or what was picked from it.
  const [view, setView] = useState<'list' | 'detail'>('detail')
  const [prefill, setPrefill] = useState<{ from?: string; to?: string; key: number }>({ key: 0 })
  const [journals, setJournals] = useState<Record<string, FlightJournal>>({})
  const [journeys, setJourneys] = useState<Journey[] | null>(null)
  // null with `fresh` set is the new-Journey form; null without it waits for the list to pick the Journey under way.
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [fresh, setFresh] = useState(false)
  const [changing, setChanging] = useState<string | null>(null)
  const [stop, setStop] = useState('')
  const [error, setError] = useState<string | null>(null)
  // Re-planning a long Journey takes a few seconds, so the page says it is at work.
  const [busy, setBusy] = useState(0)

  const replace = (journey: Journey) =>
    setJourneys((all) => (all?.some((known) => known.id === journey.id) ? all.map((known) => (known.id === journey.id ? journey : known)) : [journey, ...(all ?? [])]))
  useEffect(() => {
    void window.journeys.listJourneys().then((list) => {
      setJourneys(list)
      setSelectedId((current) => current ?? currentJourney(list)?.id ?? list[0]?.id ?? null)
      if (list.length === 0) setFresh(true)
    })
    return window.journeys.onJourneyUpdated(replace)
  }, [])

  const selected = useMemo(() => (fresh ? null : (journeys?.find((journey) => journey.id === selectedId) ?? null)), [journeys, selectedId, fresh])
  const settings = useMemo<JourneySettings | null>(
    () => (selected ? { performance: selected.performance, maxLegMinutes: selected.maxLegMinutes, limits: selected.limits } : null),
    // Rebuilt only when the numbers change, so a draft survives unrelated updates such as a flight landing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selected && JSON.stringify([selected.performance, selected.maxLegMinutes, selected.limits])]
  )

  const run = async (action: () => Promise<Journey>) => {
    setError(null)
    setBusy((n) => n + 1)
    try {
      replace(await action())
      onChanged()
    } catch (problem) {
      setError(errorText(problem))
    } finally {
      setBusy((n) => n - 1)
    }
  }
  const edit = (change: RouteEdit) => {
    if (!selected) return
    const { id } = selected
    setChanging(null)
    void run(() => window.journeys.editRoute(id, change))
  }
  const open = (journey: Journey) => {
    setView('detail')
    setSection('journeys')
    setFresh(false)
    setSelectedId(journey.id)
    setChanging(null)
    void run(() => window.journeys.openJourney(journey.id))
  }

  const flownIds = selected?.legs.flatMap((leg) => (leg.flightId ? [leg.flightId] : [])).join(',') ?? ''
  useEffect(() => {
    if (!flownIds) return setJournals({})
    void window.journeys.flightJournals(flownIds.split(',')).then(setJournals)
  }, [flownIds])
  const here = live.nearAirport?.ident
  const planTo = (to: string) => {
    setPrefill((current) => ({ from: here, to, key: current.key + 1 }))
    setSection('journeys')
    setFresh(true)
    setView('detail')
  }
  const back = wide ? null : (
    <button type="button" className="pl-back" onClick={() => setView('list')}>
      Back to Journeys
    </button>
  )
  const planned = selected?.legs.filter((leg) => leg.status === 'planned') ?? []
  const stops = selected ? [selected.origin, ...selected.legs.map((leg) => leg.to)] : []
  const canChangeOrigin = selected?.status === 'active' && selected.legs.every((leg) => leg.status === 'planned')

  const places = <Places from={here} onPlan={planTo} />
  return (
    <div className={wide ? 'pl' : 'pl narrow'}>
      {(wide || view === 'list') && (
        <div className="pl-list">
          <div className="pl-seg">
            <button type="button" className={section === 'journeys' ? 'on' : undefined} aria-pressed={section === 'journeys'} onClick={() => setSection('journeys')}>
              Journeys
            </button>
            <button type="button" className={section === 'places' ? 'on' : undefined} aria-pressed={section === 'places'} onClick={() => setSection('places')}>
              Places
            </button>
          </div>
          {section === 'journeys' && (
            <button
              type="button"
              className={fresh ? 'pl-new on' : 'pl-new'}
              onClick={() => {
                setPrefill((current) => ({ key: current.key + 1 }))
                setFresh(true)
                setView('detail')
              }}
            >
              New Journey
            </button>
          )}
          <div className="pl-list-scroll">
            {section === 'journeys' &&
              journeys?.map((journey) => (
                <button key={journey.id} type="button" className={journey.id === selected?.id ? 'pl-pick on' : 'pl-pick'} onClick={() => open(journey)}>
                  <strong>{journey.name}</strong>
                  <span>
                    {journey.legs.filter((leg) => leg.status === 'flown').length} of {journey.legs.length} legs flown
                    {journey.status === 'complete' ? ', complete' : ''}
                  </span>
                </button>
              ))}
            {section === 'journeys' && journeys?.length === 0 && <Empty>Nothing planned yet.</Empty>}
            {section === 'places' && !wide && places}
          </div>
        </div>
      )}
      {!(wide || view === 'detail') ? null : section === 'places' && wide ? (
        <Scroll>{places}</Scroll>
      ) : fresh || !selected ? (
        fresh ? (
          <NewJourney
            key={prefill.key}
            from={prefill.from}
            to={prefill.to}
            back={back}
            onCreated={(journey) => {
              replace(journey)
              setFresh(false)
              setSelectedId(journey.id)
              onChanged()
            }}
          />
        ) : (
          <Scroll>
            {back}
            <Empty>Getting your Journeys.</Empty>
          </Scroll>
        )
      ) : (
        <div className="pl-detail">
          <div className="pl-map">
            <MoveMap leg={null} stops={stops} brief={null} live={live} source={source} weather={weather} />
          </div>
          <div className="pl-plan">
            <Scroll>
              {back}
              <div className="t-leg">
                <p className="t-leg-sub">
                  {selected.status === 'complete'
                    ? `Complete, ${selected.legs.length} ${selected.legs.length === 1 ? 'leg' : 'legs'} flown`
                    : `${planned.length} ${planned.length === 1 ? 'leg' : 'legs'} left, ${Math.round(planned.reduce((sum, leg) => sum + leg.distanceNm, 0))} nm, ${hoursMinutes(planned.reduce((sum, leg) => sum + leg.minutes, 0))}`}
                </p>
                <Title
                  key={selected.id}
                  journey={selected}
                  onRename={(name) => void run(() => window.journeys.renameJourney(selected.id, name))}
                  onDelete={() => {
                    const { id } = selected
                    void window.journeys.deleteJourney(id).then(() => {
                      setJourneys((all) => (all ?? []).filter((journey) => journey.id !== id))
                      setSelectedId(null)
                      setFresh(true)
                      onChanged()
                    })
                  }}
                />
                <p className="t-leg-names">{selected.performance.name}, at cruise in still air</p>
              </div>
              {error && (
                <p className="f-error" role="alert">
                  {error}
                </p>
              )}
              {busy > 0 && (
                <p className="pl-busy" role="status">
                  Working out the route.
                </p>
              )}
              {selected.status === 'complete' && <SummaryCard journey={selected} />}
              {account?.(selected)}
              <Card title="Legs">
                {canChangeOrigin && (
                  <div className="pl-leg">
                    <div className="pl-leg-top">
                      <span className="pl-leg-main">
                        <strong>Departing {selected.origin.ident}</strong>
                        <span>{selected.origin.name}</span>
                      </span>
                    </div>
                    {changing === 'origin' ? (
                      <ChangeAirport label="New departure" onCancel={() => setChanging(null)} onSave={(ident) => edit({ kind: 'origin', ident })} />
                    ) : (
                      <div className="pl-actions">
                        <button type="button" className="f-link" onClick={() => setChanging('origin')}>
                          Change
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {selected.legs.map((leg, i) => (
                  <LegCard
                    key={leg.id}
                    journey={selected}
                    leg={leg}
                    index={i}
                    changing={changing === leg.to.ident}
                    onChanging={(on) => setChanging(on ? leg.to.ident : null)}
                    onEdit={edit}
                    onBrief={(legId) => onBrief(selected.id, legId)}
                    journal={leg.flightId ? journals[leg.flightId] : undefined}
                  />
                ))}
                {selected.status === 'active' && (
                  <div className="f-row f-change">
                    <AirportBox label="Add a stop" value={stop} onChange={setStop} />
                    <button
                      type="button"
                      className="f-small"
                      disabled={!stop}
                      onClick={() => {
                        edit({ kind: 'add', ident: stop })
                        setStop('')
                      }}
                    >
                      Add
                    </button>
                    {(selected.via.length > 0 || selected.avoid.length > 0) && (
                      <button type="button" className="f-link" onClick={() => edit({ kind: 'reset' })}>
                        Go back to the suggested route
                      </button>
                    )}
                  </div>
                )}
              </Card>
              {selected.status === 'active' && settings && (
                <RouteSettings key={selected.id} settings={settings} onApply={(next) => void run(() => window.journeys.updateJourneySettings(selected.id, next))} />
              )}
            </Scroll>
          </div>
        </div>
      )}
    </div>
  )
}
