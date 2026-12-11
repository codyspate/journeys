import { useCallback, useEffect, useMemo, useState } from 'react'
import { type AirframeRecord, type AirframeSave, type Settings, splitAirframeKey } from '../shared/airframe'
import { catalogFor, profileById } from '../shared/catalog'
import { type AircraftFlight, airMinutes, isRealPosition } from '../shared/logbook'
import { type Category, CATEGORIES, type RestoreOptions, type RestoreReport, type RowStatus, type Snapshot, type StateVar } from '../shared/types'
import { aircraftTracks, routeLabel } from '../renderer/src/aircraftTracks'
import { errorText } from '../renderer/src/errors'
import { hoursMinutes } from '../renderer/src/homeState'
import { restoreSummary } from '../renderer/src/RestoreResult'
import { MoveMap } from './map'
import type { PageProps } from './page'
import { Card, deg, Empty, feet, num, Row, Scroll, Stat, Stats, Switch } from './ui'
import './hangar.css'

/**
 * SPIKE. The Hangar in the new look: every aircraft Journeys has saved, and for the open one its state, its saves,
 * its flights and a map of where it has been. Only in the desktop window for now.
 */

const REFRESH_MS = 5000
/** A long flight has thousands of recorded points; the map needs far fewer to draw its path. */
const MOST_POINTS = 400

type Section = 'state' | 'saves' | 'flights' | 'map'
type MapProps = Pick<PageProps, 'source' | 'live' | 'weather'>

const SECTIONS: { key: Section; label: string }[] = [
  { key: 'state', label: 'State' },
  { key: 'saves', label: 'Saves' },
  { key: 'flights', label: 'Flights' },
  { key: 'map', label: 'Map' }
]

const CATEGORY_LABEL: Record<Category, string> = {
  position: 'Position',
  fuel: 'Fuel',
  controls: 'Controls',
  electrical: 'Electrical',
  lights: 'Lights',
  custom: 'Wear and aircraft-specific'
}

const STATUS_LABEL: Record<RowStatus, string> = {
  restored: 'Restored',
  mismatch: 'Did not restore',
  unavailable: 'Not available',
  skipped: 'Not touched'
}
const STATUS_ORDER: RowStatus[] = ['mismatch', 'unavailable', 'restored', 'skipped']

function totalFuel(snapshot: Snapshot): number {
  return Object.entries(snapshot.values).reduce((sum, [id, value]) => (id.startsWith('fuel.') && id !== 'fuel.selector1' ? sum + (value ?? 0) : sum), 0)
}

const placeOf = (location: AirframeSave['location']) => (location ? `${location.name} (${location.ident})` : 'Away from an airport')
const nameOf = (record: AirframeRecord) => record.nickname ?? record.snapshot.aircraft.title
const when = (iso: string | number) => new Date(iso).toLocaleString()
const plain = (value: number | null) => (value === null ? '—' : Number(value.toFixed(4)).toString())

/** One saved value the way a pilot would read it: On or Off, gallons, percent, degrees. */
function shown(variable: StateVar, value: number): string {
  switch (variable.unit) {
    case 'Bool':
      return value ? 'On' : 'Off'
    case 'Gallons':
      return `${value.toFixed(1)} gal`
    case 'Percent':
      return `${Math.round(value)}%`
    case 'Radians':
      return `${((value * 180) / Math.PI).toFixed(1)}°`
    case 'Feet':
      return feet(value)
    case 'Degrees':
      return variable.angular ? deg(value) : `${value.toFixed(4)}°`
    default:
      return plain(value)
  }
}

/** A segmented strip: a few choices side by side with the picked one lit. */
function Seg<K extends string>({ items, picked, onPick, label }: { items: { key: K; label: string }[]; picked: K; onPick: (key: K) => void; label: string }) {
  return (
    <nav className="hg-seg" aria-label={label}>
      {items.map((item) => (
        <button key={item.key} type="button" className={item.key === picked ? 'hg-seg-b on' : 'hg-seg-b'} aria-pressed={item.key === picked} onClick={() => onPick(item.key)}>
          {item.label}
        </button>
      ))}
    </nav>
  )
}

/** Rename and Delete for an aircraft or a save, and Restore where it is offered. Restore and Delete ask once more first. */
function Controls({
  name,
  placeholder,
  deleteQuestion,
  onRename,
  onDelete,
  restore
}: {
  name: string
  placeholder?: string
  deleteQuestion: string
  onRename: (name: string) => Promise<void>
  onDelete: () => Promise<void>
  restore?: { question: string; label: string; ready: boolean; onRestore: () => void }
}) {
  const [mode, setMode] = useState<'idle' | 'rename' | 'delete' | 'restore'>('idle')
  const [draft, setDraft] = useState(name)
  const [error, setError] = useState<string | null>(null)

  const attempt = async (action: () => Promise<void>) => {
    setError(null)
    try {
      await action()
      setMode('idle')
    } catch (problem) {
      setError(errorText(problem))
    }
  }

  return (
    <div className="hg-controls">
      {mode === 'idle' && (
        <div className="hg-links">
          {restore && (
            <button type="button" className="hg-link" disabled={!restore.ready} onClick={() => setMode('restore')}>
              {restore.label}
            </button>
          )}
          <button
            type="button"
            className="hg-link"
            onClick={() => {
              setDraft(name)
              setMode('rename')
            }}
          >
            Rename
          </button>
          <button type="button" className="hg-link" onClick={() => setMode('delete')}>
            Delete
          </button>
        </div>
      )}

      {mode === 'rename' && (
        <form
          className="f-row hg-form"
          onSubmit={(event) => {
            event.preventDefault()
            void attempt(() => onRename(draft))
          }}
        >
          <label className="f-field hg-field">
            <span>New name</span>
            <input
              autoFocus
              placeholder={placeholder}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => event.key === 'Escape' && setMode('idle')}
            />
          </label>
          <button type="submit" className="hg-go">
            Save
          </button>
          <button type="button" className="hg-link" onClick={() => setMode('idle')}>
            Cancel
          </button>
        </form>
      )}

      {mode === 'delete' && (
        <div className="hg-ask">
          <p>{deleteQuestion}</p>
          <button type="button" className="hg-link bad" onClick={() => void attempt(onDelete)}>
            Delete
          </button>
          <button type="button" className="hg-link" onClick={() => setMode('idle')}>
            Keep it
          </button>
        </div>
      )}

      {mode === 'restore' && restore && (
        <div className="hg-ask">
          <p>{restore.question}</p>
          <button
            type="button"
            className="hg-link"
            disabled={!restore.ready}
            onClick={() => {
              setMode('idle')
              restore.onRestore()
            }}
          >
            Restore
          </button>
          <button type="button" className="hg-link" onClick={() => setMode('idle')}>
            Not now
          </button>
        </div>
      )}

      {error && (
        <p className="f-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

/** How a restore went: one line, with every item in a table behind Details. */
function Outcome({ report, onDismiss }: { report: RestoreReport; onDismiss: () => void }) {
  const [details, setDetails] = useState(false)
  const rows = useMemo(
    () => report.rows.filter((row) => !(row.target === null && row.actual === null)).sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)),
    [report]
  )
  return (
    <div className="hg-outcome" role="status">
      <p>
        {restoreSummary(report)} <span className="hg-dim">{(report.durationMs / 1000).toFixed(1)}s</span>
      </p>
      {report.warnings.map((warning) => (
        <p key={warning} className="hg-warning">
          {warning}
        </p>
      ))}
      <div className="hg-links">
        <button type="button" className="hg-link" aria-expanded={details} onClick={() => setDetails(!details)}>
          {details ? 'Hide details' : 'Details'}
        </button>
        <button type="button" className="hg-link" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
      {details && (
        <div className="hg-report">
          <div className="hg-tr head">
            <span className="hg-td-name">Item</span>
            <span>Saved</span>
            <span>Now</span>
            <span className="hg-td-result">Result</span>
          </div>
          {rows.map((row) => (
            <div key={row.id} className={`hg-tr ${row.status}`}>
              <span className="hg-td-name">{row.label}</span>
              <span>{plain(row.target)}</span>
              <span>{plain(row.actual)}</span>
              <span className="hg-td-result">{STATUS_LABEL[row.status]}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Everything in a save, group by group: tanks, controls, switches, lights and anything the aircraft keeps of its own. */
function SavedValues({ snapshot }: { snapshot: Snapshot }) {
  const profile = profileById(snapshot.profileId)
  const groups = useMemo(() => {
    const catalog = catalogFor(profile)
    return CATEGORIES.map((category) => ({
      category,
      rows: catalog
        .filter((variable) => variable.category === category && !(variable.engine && variable.engine > snapshot.engineCount))
        .map((variable) => ({ variable, value: snapshot.values[variable.id] ?? null }))
        // A tank reading zero is nearly always one this aircraft doesn't have.
        .filter((row): row is { variable: StateVar; value: number } => row.value !== null && !(row.variable.unit === 'Gallons' && row.value === 0))
    })).filter((group) => group.rows.length > 0)
  }, [profile, snapshot])
  return (
    <Card title="Saved state" aside={profile.name}>
      {groups.length === 0 && <Empty>Nothing was read from this aircraft.</Empty>}
      {groups.map((group) => (
        <div key={group.category} className="hg-group">
          <h4 className="f-head">{CATEGORY_LABEL[group.category]}</h4>
          {group.rows.map(({ variable, value }) => (
            <Row key={variable.id} label={variable.label} value={shown(variable, value)} />
          ))}
        </div>
      ))}
    </Card>
  )
}

/** What a restore brings back and how the aircraft is moved, folded away until asked for. */
function RestoreChoices({ options, onChange }: { options: RestoreOptions; onChange: (options: RestoreOptions) => void }) {
  const [open, setOpen] = useState(false)
  const toggle = (category: Category) =>
    onChange({ ...options, categories: options.categories.includes(category) ? options.categories.filter((c) => c !== category) : [...options.categories, category] })
  const method = options.positionMethod === 'initposition' ? 'Initial Position' : 'Position variables'
  return (
    <Card title="Restore options" aside={`${options.categories.length} of ${CATEGORIES.length} groups, ${method}`}>
      {open && (
        <>
          <h4 className="f-head">What to restore</h4>
          {CATEGORIES.map((category) => (
            <Switch key={category} label={CATEGORY_LABEL[category]} on={options.categories.includes(category)} onChange={() => toggle(category)} />
          ))}
          <h4 className="f-head">How to move the aircraft</h4>
          <Seg
            label="How to move the aircraft"
            items={[
              { key: 'initposition', label: 'Initial Position' },
              { key: 'simvars', label: 'Position variables' }
            ]}
            picked={options.positionMethod}
            onPick={(positionMethod) => onChange({ ...options, positionMethod })}
          />
        </>
      )}
      <div className="hg-links">
        <button type="button" className="hg-link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Done' : 'Change'}
        </button>
      </div>
    </Card>
  )
}

/** One aircraft, opened: its name, a strip of sections, and the picked section below. */
function Detail({
  record,
  loaded,
  wide,
  map,
  onBack,
  onChanged,
  onDeleted
}: {
  record: AirframeRecord
  loaded: boolean
  wide: boolean
  map: MapProps
  onBack: () => void
  onChanged: (record: AirframeRecord) => void
  onDeleted: () => void
}) {
  const [section, setSection] = useState<Section>('state')
  const [busy, setBusy] = useState<'save' | 'restore' | null>(null)
  const [report, setReport] = useState<RestoreReport | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saveName, setSaveName] = useState('')
  const [saves, setSaves] = useState<AirframeSave[] | null>(null)
  const [savesVersion, setSavesVersion] = useState(0)
  const [flights, setFlights] = useState<AircraftFlight[] | null>(null)
  const [flightId, setFlightId] = useState<string | null>(null)
  const [options, setOptions] = useState<RestoreOptions>(() => ({ categories: profileById(record.snapshot.profileId).restore, positionMethod: 'initposition' }))

  useEffect(() => {
    let current = true
    void window.journeys.airframeHistory(record.key).then((found) => current && setSaves(found))
    return () => {
      current = false
    }
  }, [record.key, savesVersion])

  // Every flight's path is a lot to fetch, so it waits until Flights or Map is opened.
  const wantFlights = section === 'flights' || section === 'map'
  useEffect(() => {
    if (!wantFlights) return
    let current = true
    void Promise.resolve()
      .then(() => window.journeys.airframeFlights(record.key))
      .then((found) => current && setFlights(found))
      .catch(() => current && setFlights([]))
    return () => {
      current = false
    }
  }, [record.key, wantFlights])

  const act = async (kind: 'save' | 'restore', action: () => Promise<void>) => {
    setBusy(kind)
    setError(null)
    setMessage(null)
    setReport(null)
    try {
      await action()
    } catch (problem) {
      setError(errorText(problem))
    } finally {
      setBusy(null)
    }
  }

  const save = () =>
    act('save', async () => {
      const saved = await window.journeys.saveAirframe(record.key, saveName.trim())
      onChanged({ ...record, snapshot: saved.snapshot, location: saved.location })
      setMessage(`Saved as “${saved.name}”. You can rename it in Saves.`)
      setSaveName('')
      setSavesVersion((v) => v + 1)
    })

  const restore = (saveId: string | null) =>
    act('restore', async () => {
      setReport(await window.journeys.restoreAirframe(record.key, saveId, options))
    })

  const { snapshot } = record
  const ready = loaded && busy === null
  const restoring =
    options.categories.length === CATEGORIES.length ? 'everything' : options.categories.map((category) => CATEGORY_LABEL[category].toLowerCase()).join(', ') || 'nothing'

  const totals = useMemo(() => (flights ? aircraftTracks(flights).totals : null), [flights])
  const picked = flights?.find((entry) => entry.flight.id === flightId) ?? null
  const lines = useMemo(
    () =>
      (flights ?? [])
        .filter((entry) => !flightId || entry.flight.id === flightId)
        .map((entry) => {
          const points = entry.track.filter((point) => isRealPosition(point.lat, point.lon))
          const step = Math.max(1, Math.ceil(points.length / MOST_POINTS))
          return points.filter((_, i) => i % step === 0 || i === points.length - 1).map((point) => ({ lat: point.lat, lon: point.lon }))
        })
        .filter((line) => line.length > 1),
    [flights, flightId]
  )
  const lat = snapshot.values['position.latitude']
  const lon = snapshot.values['position.longitude']
  const parkedAt = lat != null && lon != null && isRealPosition(lat, lon) ? [{ lat, lon, ident: record.location?.ident ?? 'Parked' }] : undefined

  return (
    <div className="hg-detail">
      <div className="hg-head">
        {!wide && (
          <button type="button" className="hg-back" onClick={onBack}>
            Back
          </button>
        )}
        <div className="t-leg hg-title">
          <p className="t-leg-sub">{loaded ? 'In the sim now' : 'Parked'}</p>
          <h2>{nameOf(record)}</h2>
          <p className="t-leg-names">{[record.nickname ? snapshot.aircraft.title : '', snapshot.aircraft.livery, snapshot.aircraft.atcId].filter(Boolean).join(', ')}</p>
        </div>
      </div>
      <Seg label="Sections" items={SECTIONS} picked={section} onPick={setSection} />

      {(busy || message || error || report) && (
        <div className="hg-status">
          {busy && (
            <p className="hg-busy" role="status">
              {busy === 'save' ? 'Saving…' : 'Restoring…'}
            </p>
          )}
          {message && (
            <p className="hg-message" role="status">
              {message}
            </p>
          )}
          {error && (
            <p className="f-error" role="alert">
              {error}
            </p>
          )}
          {report && <Outcome report={report} onDismiss={() => setReport(null)} />}
        </div>
      )}

      {section === 'state' && (
        <div className="hg-body">
          <Scroll resetKey={record.key}>
            <Card>
              <Stats>
                <Stat label="Parked at" value={record.location?.ident ?? 'Away'} />
                <Stat label="Fuel" value={totalFuel(snapshot).toFixed(1)} unit="gal" />
                <Stat label="Saves" value={saves ? String(saves.length) : '—'} />
              </Stats>
              <Row label="Where" value={placeOf(record.location)} />
              <Row label="Last saved" value={`${when(snapshot.capturedAt)}${snapshot.parked ? '' : ', not parked'}`} />
            </Card>

            <Card title="Save and restore">
              <div className="f-row hg-form">
                <label className="f-field hg-field">
                  <span>Name for the save (optional)</span>
                  <input value={saveName} onChange={(event) => setSaveName(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && ready && void save()} />
                </label>
                <button type="button" className="hg-go" disabled={!ready} onClick={() => void save()}>
                  {busy === 'save' ? 'Saving…' : 'Save now'}
                </button>
              </div>
              {!loaded && <p className="f-note">Load this aircraft in the sim to save or restore it.</p>}
              <Controls
                name={record.nickname ?? ''}
                placeholder={snapshot.aircraft.title}
                deleteQuestion="Forget this aircraft and all of its saves?"
                onRename={async (nickname) => onChanged(await window.journeys.renameAirframe(record.key, nickname))}
                onDelete={async () => {
                  await window.journeys.deleteAirframe(record.key)
                  onDeleted()
                }}
                restore={{
                  label: busy === 'restore' ? 'Restoring…' : 'Restore',
                  question: `Restore the latest save into the sim? It brings back ${restoring}.`,
                  ready,
                  onRestore: () => void restore(null)
                }}
              />
            </Card>

            <SavedValues snapshot={snapshot} />
          </Scroll>
        </div>
      )}

      {section === 'saves' && (
        <div className="hg-body">
          <Scroll resetKey={record.key}>
            <RestoreChoices options={options} onChange={setOptions} />
            <Card title="Saves" aside={saves ? String(saves.length) : undefined}>
              {!loaded && <p className="f-note">Load this aircraft in the sim to save or restore it.</p>}
              {!saves ? (
                <Empty>Getting its saves.</Empty>
              ) : saves.length === 0 ? (
                <Empty>No earlier saves yet.</Empty>
              ) : (
                saves.map((entry) => (
                  <div key={entry.id} className="hg-save">
                    <div className="hg-save-top">
                      <div className="hg-save-main">
                        <strong>{entry.name}</strong>
                        <span>{placeOf(entry.location)}</span>
                        <span>{when(entry.snapshot.capturedAt)}</span>
                      </div>
                      <div className="hg-save-side">
                        <strong>{totalFuel(entry.snapshot).toFixed(1)} gal</strong>
                        <span>
                          {entry.kind === 'manual' ? 'Saved' : 'Parked'}
                          {entry.snapshot.parked ? '' : ', not parked'}
                        </span>
                      </div>
                    </div>
                    <Controls
                      name={entry.name}
                      deleteQuestion="Delete this save?"
                      onRename={async (name) => {
                        const renamed = await window.journeys.renameAirframeSave(entry.id, name)
                        setSaves((all) => all?.map((known) => (known.id === renamed.id ? renamed : known)) ?? null)
                      }}
                      onDelete={async () => {
                        // Deleting the newest save moves the aircraft back to the one before; null when none are left.
                        const current = await window.journeys.deleteAirframeSave(entry.id)
                        setSaves((all) => all?.filter((known) => known.id !== entry.id) ?? null)
                        if (!current) onDeleted()
                        else if (current.snapshot.capturedAt !== snapshot.capturedAt) onChanged(current)
                      }}
                      restore={{
                        label: 'Restore',
                        question: `Restore “${entry.name}” into the sim? It brings back ${restoring}.`,
                        ready,
                        onRestore: () => void restore(entry.id)
                      }}
                    />
                  </div>
                ))
              )}
            </Card>
          </Scroll>
        </div>
      )}

      {section === 'flights' && (
        <div className="hg-body">
          <Scroll resetKey={record.key}>
            {!flights ? (
              <Empty>Getting its flights.</Empty>
            ) : flights.length === 0 ? (
              <Empty>No finished flights in this aircraft yet. Unfinished ones can be shown on maps from Settings.</Empty>
            ) : (
              <>
                {totals && (
                  <Card>
                    <Stats>
                      <Stat label={totals.flights === 1 ? 'Flight' : 'Flights'} value={num(totals.flights)} />
                      <Stat label="In the air" value={hoursMinutes(totals.airMinutes)} />
                      <Stat label="Distance" value={num(totals.distanceNm)} unit="nm" />
                      <Stat label={totals.landings === 1 ? 'Landing' : 'Landings'} value={num(totals.landings)} />
                    </Stats>
                  </Card>
                )}
                <Card title="Flights" aside="Pick one to see it on the map">
                  {flights.map((entry) => {
                    const minutes = airMinutes(entry.flight)
                    const id = entry.flight.id
                    return (
                      <button
                        key={id}
                        type="button"
                        className={id === flightId ? 'hg-pick on' : 'hg-pick'}
                        aria-pressed={id === flightId}
                        onClick={() => {
                          setFlightId(id)
                          setSection('map')
                        }}
                      >
                        <div className="hg-pick-in">
                          <div className="hg-pick-main">
                            <strong>{routeLabel(entry)}</strong>
                            <span>{new Date(entry.flight.startedAt).toLocaleDateString()}</span>
                          </div>
                          <div className="hg-pick-side">
                            <strong>{minutes === null ? '—' : hoursMinutes(minutes)}</strong>
                            <span>{Math.round(entry.flight.distanceNm)} nm</span>
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </Card>
              </>
            )}
          </Scroll>
        </div>
      )}

      {section === 'map' && (
        <div className="hg-mapcol">
          <div className="hg-mapbar">
            <div className="hg-mapbar-main">
              <strong>
                {picked
                  ? routeLabel(picked)
                  : !flights
                    ? 'Getting its flights'
                    : lines.length > 0
                      ? `${lines.length} ${lines.length === 1 ? 'flight' : 'flights'}`
                      : placeOf(record.location)}
              </strong>
              <span>
                {picked
                  ? when(picked.flight.startedAt)
                  : flights && lines.length === 0
                    ? 'No finished flights in this aircraft yet. Unfinished ones can be shown on maps from Settings.'
                    : `Parked at ${record.location?.ident ?? 'no airport'}`}
              </span>
            </div>
            {picked && (
              <button type="button" className="hg-link" onClick={() => setFlightId(null)}>
                Show every flight
              </button>
            )}
          </div>
          <div className="hg-map" role="region" aria-label="Map of every flight in this aircraft">
            <MoveMap
              key={`${record.key}:${flightId ?? 'all'}:${lines.length}`}
              leg={null}
              stops={lines.length === 0 ? parkedAt : undefined}
              lines={lines}
              brief={null}
              live={map.live}
              source={map.source}
              weather={map.weather}
            />
          </div>
        </div>
      )}
    </div>
  )
}

/** The aircraft in the sim before it has ever been saved. */
function NotYetSaved({ loadedKey, onSaved }: { loadedKey: string; onSaved: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [title, livery] = splitAirframeKey(loadedKey)
  return (
    <Card title="In the sim now" aside="Not in your hangar yet">
      <div className="hg-pick-main">
        <strong>{title}</strong>
        {livery && <span>{livery}</span>}
      </div>
      <p className="f-note">It's added automatically once you park it.</p>
      <button
        type="button"
        className="hg-go"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          setError(null)
          try {
            await window.journeys.saveAirframe(loadedKey, '')
            onSaved()
          } catch (problem) {
            setError(errorText(problem))
          } finally {
            setBusy(false)
          }
        }}
      >
        {busy ? 'Saving…' : 'Save it now'}
      </button>
      {error && (
        <p className="f-error" role="alert">
          {error}
        </p>
      )}
    </Card>
  )
}

/** The Hangar page: the list of aircraft, and the open one beside it when wide or in its place when not. */
export function HangarScreen({ wide, source, live, weather }: PageProps) {
  const [airframes, setAirframes] = useState<AirframeRecord[] | null>(null)
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [openKey, setOpenKey] = useState<string | null>(null)

  const load = useCallback(() => {
    void window.journeys.listAirframes().then(setAirframes)
    void window.journeys.loadedAirframe().then(setLoadedKey)
  }, [])

  useEffect(() => {
    load()
    void window.journeys.getSettings().then(setSettings)
    const timer = setInterval(load, REFRESH_MS)
    const offStatus = window.journeys.onStatus(load)
    return () => {
      clearInterval(timer)
      offStatus()
    }
  }, [load])

  const known = (key: string | null) => airframes?.find((record) => record.key === key) ?? null
  // Side by side there is always room for one, so the aircraft in the sim (or the first) opens by itself.
  const open = known(openKey) ?? (wide ? (known(loadedKey) ?? airframes?.[0] ?? null) : null)
  const loadedIsNew = airframes !== null && loadedKey !== null && !known(loadedKey)

  const list = (
    <div className={wide ? 'hg-list wide' : 'hg-list'}>
      <Scroll>
        <div className="t-leg">
          <h2>Hangar</h2>
          {airframes && airframes.length > 0 && !known(loadedKey) && <p className="t-leg-names">Load an aircraft in the sim to save or restore it.</p>}
        </div>
        {loadedIsNew && loadedKey && <NotYetSaved loadedKey={loadedKey} onSaved={load} />}
        <Card title="Aircraft" aside={airframes ? String(airframes.length) : undefined}>
          {!airframes ? (
            <Empty>Getting your hangar.</Empty>
          ) : airframes.length === 0 ? (
            <Empty>Park an aircraft and it will appear here.</Empty>
          ) : (
            airframes.map((record) => (
              <button
                key={record.key}
                type="button"
                className={record.key === open?.key ? 'hg-pick on' : 'hg-pick'}
                aria-pressed={record.key === open?.key}
                onClick={() => setOpenKey(record.key)}
              >
                <div className="hg-pick-in">
                  <div className="hg-pick-main">
                    <strong>{nameOf(record)}</strong>
                    <span>{[record.nickname ? record.snapshot.aircraft.title : '', record.snapshot.aircraft.livery].filter(Boolean).join(', ')}</span>
                    {record.key === loadedKey && <span className="hg-tag">In the sim now</span>}
                  </div>
                  <div className="hg-pick-side">
                    <strong>{record.location?.ident ?? 'Away'}</strong>
                    <span>{totalFuel(record.snapshot).toFixed(1)} gal</span>
                    <span>{new Date(record.snapshot.capturedAt).toLocaleDateString()}</span>
                  </div>
                </div>
              </button>
            ))
          )}
        </Card>
        {settings && (
          <Card title="Rules" aside="Change them in Settings">
            <Row label="Saving aircraft location" value={settings.saveAircraftLocation ? 'On' : 'Off'} />
            <Row label="No teleport" value={settings.noTeleport ? 'On' : 'Off'} />
          </Card>
        )}
      </Scroll>
    </div>
  )

  const detail = open && (
    <Detail
      key={open.key}
      record={open}
      loaded={open.key === loadedKey}
      wide={wide}
      map={{ source, live, weather }}
      onBack={() => setOpenKey(null)}
      onChanged={(changed) => setAirframes((all) => all?.map((record) => (record.key === changed.key ? changed : record)) ?? null)}
      onDeleted={() => {
        setAirframes((all) => all?.filter((record) => record.key !== open.key) ?? null)
        setOpenKey(null)
      }}
    />
  )

  if (!wide) return <div className="hg">{detail || list}</div>
  return (
    <div className="hg">
      {list}
      {detail || (
        <div className="hg-detail">
          <div className="hg-body">
            <Scroll>
              <Empty>{airframes ? 'Park an aircraft and it will appear here.' : 'Getting your hangar.'}</Empty>
            </Scroll>
          </div>
        </div>
      )}
    </div>
  )
}
