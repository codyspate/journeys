import { type ReactNode, useEffect, useState } from 'react'
import type { EfbInstallState, RestoreOffer, Settings, UntrackedFlight } from '../shared/airframe'
import type { TopOfDescent } from '../shared/journey'
import type { PhotoSettings } from '../shared/logbook'
import type { LanState } from '../shared/lan'
import type { BackupManifest, UpdateState } from '../shared/types'
import { errorText } from '../renderer/src/errors'
import { restoreSummary } from '../renderer/src/RestoreResult'
import { Card, Empty, feet, num, Picker, Row, Scroll, Stat, Stats, Switch } from './ui'
import './settings.css'

type Part = 'flying' | 'maps' | 'data' | 'about'

const PARTS: { key: Part; label: string }[] = [
  { key: 'flying', label: 'Flying' },
  { key: 'maps', label: 'Maps & photos' },
  { key: 'data', label: 'Data' },
  { key: 'about', label: 'Updates & about' }
]

const plural = (count: number, one: string, many: string) => `${num(count)} ${count === 1 ? one : many}`

const holds = (manifest: BackupManifest) =>
  `${plural(manifest.flights, 'flight', 'flights')}, ${plural(manifest.journeys, 'Journey', 'Journeys')} and ${num(manifest.aircraft)} aircraft${manifest.carrying ? ', plus your passengers and cargo records' : ''}`

/** Where the app stands with updates, kept current while the page is open. */
function useUpdateState(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null)
  useEffect(() => {
    // Optional so a window reloaded during development against an older background process still works.
    void window.journeys.updateState?.().then(setState)
    return window.journeys.onUpdateState?.(setState)
  }, [])
  return state
}

const updateText = (state: UpdateState): string => {
  switch (state.kind) {
    case 'development':
      return 'This is a development copy, so it doesn’t update itself.'
    case 'checking':
      return 'Checking for updates…'
    case 'up-to-date':
      return 'You have the latest version.'
    case 'downloading':
      return `Downloading version ${state.version}…`
    case 'ready':
      return `Version ${state.version} is ready. Restart to update, or it installs when you close Journeys.`
    case 'error':
      return state.message
    case 'available':
      return `Version ${state.version} is out. This copy came from ${state.where} and doesn’t download updates itself: get the new version from the Journeys EFB page there and run it over this one. Your flights and settings stay.`
    default:
      return 'Journeys checks for updates when it starts, and every few hours.'
  }
}

/** A switch with one short line under it saying what it changes. */
function Setting({ label, hint, on, onChange }: { label: string; hint?: ReactNode; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="st-set">
      <Switch label={label} on={on} onChange={onChange} />
      {hint && <p className="st-hint">{hint}</p>}
    </div>
  )
}

/** A few choices side by side, one of them picked. */
function Choice<K extends string>({ label, items, picked, onPick }: { label: string; items: { key: K; label: string }[]; picked: K; onPick: (key: K) => void }) {
  return (
    <div className="st-choice">
      <span className="st-choice-label">{label}</span>
      <div className="st-seg" role="group" aria-label={label}>
        {items.map((item) => (
          <button key={item.key} type="button" className={item.key === picked ? 'on' : undefined} aria-pressed={item.key === picked} onClick={() => onPick(item.key)}>
            {item.label}
          </button>
        ))}
      </div>
    </div>
  )
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="f-field small st-num">
      <span>{label}</span>
      <input type="number" min={0} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  )
}

type Timing = 'minutesBefore' | 'angleDeg' | 'arriveAboveFieldFt'

/** When the descent pause comes and how steep the descent is. Saved together, so a half-typed number is never used. */
function DescentTiming({ settings, onSave }: { settings: Settings; onSave: (changes: Partial<Settings>) => Promise<void> }) {
  const saved = settings.descent
  const [draft, setDraft] = useState(saved)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setDraft(saved), [saved])
  const changed = draft.minutesBefore !== saved.minutesBefore || draft.angleDeg !== saved.angleDeg || draft.arriveAboveFieldFt !== saved.arriveAboveFieldFt
  const set = (key: Timing) => (value: number) => setDraft({ ...draft, [key]: value })
  const save = async () => {
    setError(null)
    try {
      await onSave({ descent: { ...draft, pauseBeforeTod: saved.pauseBeforeTod } })
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <div className="st-timing">
      <Stats>
        <Stat label="Pause before" value={String(saved.minutesBefore)} unit="min" />
        <Stat label="Descent angle" value={`${saved.angleDeg}°`} />
        <Stat label="Level off above field" value={feet(saved.arriveAboveFieldFt)} />
      </Stats>
      <div className="f-row st-fields">
        <NumberField label="Minutes before" value={draft.minutesBefore} onChange={set('minutesBefore')} />
        <NumberField label="Descent angle (°)" value={draft.angleDeg} onChange={set('angleDeg')} />
        <NumberField label="Level off above field (ft)" value={draft.arriveAboveFieldFt} onChange={set('arriveAboveFieldFt')} />
      </div>
      <p className="st-hint">3° is about 300 ft per nautical mile. The defaults are 2 minutes, 3° and 1,500 ft.</p>
      {changed && (
        <div className="st-actions">
          <button type="button" className="st-go" onClick={() => void save()}>
            Save timing
          </button>
          <button type="button" className="st-quiet" onClick={() => setDraft(saved)}>
            Undo changes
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

/** Where screenshots are picked up from after each flight. */
function Screenshots() {
  const [settings, setSettings] = useState<PhotoSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void window.journeys.photoSettings?.().then(setSettings)
  }, [])
  if (!settings) return null
  const update = (changes: Partial<PhotoSettings>) =>
    window.journeys.updatePhotoSettings(changes).then(
      (next) => (setError(null), setSettings(next)),
      (e) => setError(errorText(e))
    )
  const add = async () => {
    try {
      const folder = await window.journeys.choosePhotoFolder()
      if (folder && !settings.folders.includes(folder)) await update({ folders: [...settings.folders, folder] })
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <Card title="Screenshots" aside={plural(settings.folders.length, 'folder', 'folders')}>
      <Setting
        label="Add screenshots taken during a flight to it automatically"
        hint="When a flight ends, images saved in these folders during it are copied into Journeys and pinned on its map."
        on={settings.autoAttach}
        onChange={(on) => void update({ autoAttach: on })}
      />
      {settings.folders.map((folder) => (
        <div className="st-line" key={folder}>
          <span className="st-line-main">{folder}</span>
          <button type="button" className="st-quiet" onClick={() => void update({ folders: settings.folders.filter((f) => f !== folder) })}>
            Remove
          </button>
        </div>
      ))}
      {settings.folders.length === 0 && <p className="st-hint st-none">No folders yet.</p>}
      <div className="st-actions">
        <button type="button" className="st-plain" onClick={() => void add()}>
          Add a folder
        </button>
      </div>
      {error && (
        <p className="f-error" role="alert">
          {error}
        </p>
      )}
    </Card>
  )
}

type Setup = { running: boolean; script: string; node: string; userData: string }

/** Lets AI apps such as Claude Desktop or Claude Code read flights through the Journeys MCP server. Off until the player turns it on. */
function Assistants() {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [setup, setSetup] = useState<Setup | null>(null)
  const [app, setApp] = useState<'desktop' | 'code'>('desktop')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const refresh = async () => {
    const settings = await window.journeys.getSettings()
    setEnabled(settings.shareWithAssistants ?? false)
    setSetup((await window.journeys.assistantSetup?.()) ?? null)
  }
  useEffect(() => {
    void refresh()
  }, [])
  if (enabled === null) return null

  // Journeys' own copy of Electron runs the server as plain Node, so no separate Node install is needed.
  const text = !setup
    ? ''
    : app === 'desktop'
      ? JSON.stringify({ mcpServers: { journeys: { command: setup.node, args: [setup.script], env: { ELECTRON_RUN_AS_NODE: '1' } } } }, null, 2)
      : `claude mcp add journeys --env ELECTRON_RUN_AS_NODE=1 -- "${setup.node}" "${setup.script}"`
  const toggle = async (on: boolean) => {
    setError(null)
    try {
      await window.journeys.updateSettings({ shareWithAssistants: on })
      await refresh()
    } catch (e) {
      setError(errorText(e))
    }
  }
  const copy = async () => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }
  return (
    <Card title="AI assistants" aside={enabled ? (setup?.running ? 'Ready to connect' : 'On') : 'Off'}>
      <Setting
        label="Let AI assistants read your flights"
        hint="AI apps on this computer, such as Claude Desktop or Claude Code, can read where you're flying, your Journeys, logbook, aircraft and places. They can never change anything, and only read while Journeys is open. What you ask, and what the AI reads, go to that AI app's provider."
        on={enabled}
        onChange={(on) => void toggle(on)}
      />
      {enabled && setup && (
        <div className="st-connect">
          <Row label="Sharing" value={setup.running ? 'Journeys is ready for AI apps to connect.' : 'Journeys couldn’t start sharing. Try turning this off and on again.'} />
          <Choice
            label="Connect an AI app"
            items={[
              { key: 'desktop', label: 'Claude Desktop' },
              { key: 'code', label: 'Claude Code' }
            ]}
            picked={app}
            onPick={(key) => (setCopied(false), setApp(key))}
          />
          <p className="st-hint">
            {app === 'desktop' ? 'Add this to claude_desktop_config.json (Settings, Developer, Edit Config).' : 'Run this once in a terminal.'} Add Journeys once, then restart the
            AI app.
          </p>
          <pre className="st-pre">{text}</pre>
          <div className="st-actions">
            <button type="button" className="st-plain" onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="f-error" role="alert">
          {error}
        </p>
      )}
    </Card>
  )
}

/** Back up everything, or bring a backup back. Restoring always asks first and never deletes what's there now. */
function YourData() {
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [candidate, setCandidate] = useState<{ folder: string; manifest: BackupManifest } | null>(null)
  const [restoring, setRestoring] = useState(false)

  useEffect(() => {
    void window.journeys.restoredFrom?.().then((setAside) => {
      if (setAside) setMessage(`Restored from your backup. What you had before is kept in ${setAside}.`)
    })
  }, [])

  const attempt = async (action: () => Promise<void>) => {
    setError(null)
    setMessage(null)
    setBusy(true)
    try {
      await action()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const backUp = () =>
    attempt(async () => {
      const result = await window.journeys.writeBackup()
      if (result) setMessage(`Backed up ${holds(result.manifest)} to ${result.folder}.`)
    })
  const choose = () => attempt(async () => setCandidate(await window.journeys.chooseBackup()))
  const restore = async () => {
    if (!candidate) return
    setRestoring(true)
    setError(null)
    try {
      await window.journeys.restoreBackup(candidate.folder)
      setMessage('Restarting with your backup…')
    } catch (e) {
      setError(errorText(e))
      setRestoring(false)
    }
  }

  return (
    <Card title="Your data" aside="Kept on this computer">
      <p className="st-hint st-lead">A backup copies your logbook, Journeys, aircraft saves, places, notes and photos into one folder you can keep anywhere.</p>
      {!candidate && (
        <div className="st-actions">
          <button type="button" className="st-go" disabled={busy} onClick={() => void backUp()}>
            Back up now
          </button>
          <button type="button" className="st-quiet" disabled={busy} onClick={() => void choose()}>
            Restore from a backup…
          </button>
        </div>
      )}
      {candidate && (
        <div className="st-ask" role="alertdialog" aria-label="Restore this backup?">
          <p className="st-ask-title">
            <strong>Restore the backup from {new Date(candidate.manifest.createdAt).toLocaleString()}?</strong>
          </p>
          <Stats>
            <Stat label="Flights" value={num(candidate.manifest.flights)} />
            <Stat label="Journeys" value={num(candidate.manifest.journeys)} />
            <Stat label="Aircraft" value={num(candidate.manifest.aircraft)} />
          </Stats>
          {candidate.manifest.carrying && <Row label="Passengers and cargo" value="Records included" />}
          <Row label="Folder" value={candidate.folder} />
          <p className="st-hint">Journeys will restart with the backup in place. Everything you have now is moved to a folder named “before restore”, not deleted.</p>
          <div className="st-actions">
            <button type="button" className="st-go" disabled={restoring} onClick={() => void restore()}>
              {restoring ? 'Restarting…' : 'Restore and restart'}
            </button>
            <button type="button" className="st-quiet" disabled={restoring} onClick={() => setCandidate(null)}>
              Keep what I have
            </button>
          </div>
        </div>
      )}
      {message && <p className="st-note">{message}</p>}
      {error && (
        <p className="f-error" role="alert">
          {error}
        </p>
      )}
    </Card>
  )
}

/** The running version and update status, with a check and, once one is downloaded, the restart that installs it. */
function Version() {
  const state = useUpdateState()
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!state) return null
  const check = async () => {
    setChecking(true)
    setError(null)
    try {
      await window.journeys.checkForUpdates()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setChecking(false)
    }
  }
  const install = () => {
    setError(null)
    window.journeys.installUpdate().catch((e) => setError(errorText(e)))
  }
  return (
    <Card title="Version">
      <Stats>
        <Stat label="Journeys" value={state.current} />
        {(state.kind === 'ready' || state.kind === 'downloading') && <Stat label={state.kind === 'ready' ? 'Ready to install' : 'Downloading'} value={state.version} />}
        {state.kind === 'available' && <Stat label={`On ${state.where}`} value={state.version} />}
      </Stats>
      <p className={state.kind === 'error' ? 'f-error' : 'st-hint st-status'}>{updateText(state)}</p>
      {state.kind === 'ready' && (
        <div className="st-actions">
          <button type="button" className="st-go" onClick={install}>
            Restart to update
          </button>
        </div>
      )}
      {state.kind === 'available' && state.url && (
        <div className="st-actions">
          <a className="st-go" href={state.url} target="_blank" rel="noreferrer">
            Open {state.where}
          </a>
        </div>
      )}
      {state.kind !== 'development' && state.kind !== 'ready' && (
        <div className="st-actions">
          <button type="button" className="st-plain" disabled={checking || state.kind === 'checking' || state.kind === 'downloading'} onClick={() => void check()}>
            Check for updates
          </button>
        </div>
      )}
      {error && (
        <p className="f-error" role="alert">
          {error}
        </p>
      )}
    </Card>
  )
}

const Link = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className="st-link" href={href} target="_blank" rel="noreferrer">
    {children}
  </a>
)

/** Who made Journeys, its license, and whose data it draws on. */
function About() {
  return (
    <>
      <Card title="Journeys EFB">
        <p className="st-hint st-lead">
          A free electronic flight bag for flight simulation, with multi-flight Journeys. For flight simulation only. Nothing in Journeys is for planning or flying a real aircraft:
          its charts, airspace, weather and numbers are not checked for real-world use. Copyright © 2026 Cody Spate. Journeys is free software under the GNU General Public License,
          version 3 or later, and comes with no warranty. Source code, the full license and releases are at{' '}
          <Link href="https://github.com/codyspate/journeys">github.com/codyspate/journeys</Link>.
        </p>
      </Card>
      <Card title="Data credits">
        <Row label="Airports, runways, VORs, NDBs" value={<Link href="https://ourairports.com/data/">OurAirports (public domain)</Link>} />
        <Row
          label="Town names for checkpoints"
          value={
            <>
              <Link href="https://www.geonames.org/">GeoNames</Link>, licensed under <Link href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</Link>
            </>
          }
        />
        <Row label="Terrain heights" value="USGS GMTED2010 and Natural Earth (public domain)" />
        <Row label="Map terrain" value={<Link href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Terrain Tiles (Mapzen, on AWS)</Link>} />
        <Row label="Map borders, water, roads" value="Made with Natural Earth (public domain)" />
        <Row label="Airspace" value="openAIP (openaip.net), CC BY-NC 4.0" />
        <Row label="Radar" value={<Link href="https://www.rainviewer.com/">Weather data by RainViewer</Link>} />
        <Row label="Controllers online" value="VATSIM (vatsim.net)" />
        <Row label="Controller airspace" value="VATSpy Data Project and SimAware TRACON Project, CC BY-SA 4.0" />
        <Row label="Airport reports and forecasts" value="Aviation Weather Center (aviationweather.gov)" />
        <Row
          label="Winds aloft"
          value={
            <>
              <Link href="https://open-meteo.com/">Weather data by Open-Meteo.com</Link>, CC BY 4.0
            </>
          }
        />
        <Row label="Waypoints, airways, frequencies" value="Your own copy of Microsoft Flight Simulator 2024" />
        <Row label="Sim connection" value="node-simconnect (LGPL-3.0)" />
        <p className="st-hint">
          Map terrain is drawn from Terrain Tiles, hosted by Mapzen on AWS. ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National
          Science Foundation awards 1043681, 1559691 and 1542736. Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017. Austria terrain data © offene
          Daten Österreichs, Digitales Geländemodell (DGM) Österreich. Canada terrain data contains information licensed under the Open Government Licence, Canada. Europe terrain
          data produced using Copernicus data and information funded by the European Union, EU-DEM layers. Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric
          Administration. Mexico terrain data source: INEGI, Continental relief, 2016. New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New Zealand and
          the New Zealand Government (All rights reserved). Norway terrain data © Kartverket. United Kingdom terrain data © Environment Agency copyright and/or database right 2015.
          All rights reserved. United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey.
        </p>
      </Card>
    </>
  )
}

/** Two columns of cards when the window is wide, one otherwise. */
function Columns({ wide, left, right }: { wide: boolean; left: ReactNode; right: ReactNode }) {
  if (!wide)
    return (
      <>
        {left}
        {right}
      </>
    )
  return (
    <div className="st-cols">
      <div className="st-col">{left}</div>
      <div className="st-col">{right}</div>
    </div>
  )
}

/** Every app-wide setting, your data and updates in one place. Per-Journey options stay with each Journey's route settings. */
const TABLET_STATE: Record<EfbInstallState['state'], string> = {
  off: 'Off',
  installed: 'Installed. Shows after the sim next starts',
  updated: 'Updated. Shows after the sim next starts',
  current: 'Installed and up to date',
  'no-sim': "Couldn't find Microsoft Flight Simulator 2024's Community folder",
  'no-package': "This copy of Journeys doesn't carry the tablet app",
  failed: "Couldn't copy it into the Community folder"
}

/** Journeys on the tablet in the cockpit: put there, kept current as Journeys updates, and answered while Journeys runs. */
function TabletApp({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const [state, setState] = useState<EfbInstallState | null>(null)
  useEffect(() => {
    let current = true
    void window.journeys.efbInstallState().then((found) => current && setState(found))
    return () => {
      current = false
    }
  }, [on])
  return (
    <Card title="Tablet in the sim" aside={on ? 'On' : 'Off'}>
      <Setting
        label="Install Journeys on the sim's tablet"
        hint="Puts the Journeys app on the tablet in your cockpit and replaces it whenever Journeys updates. The tablet shows your flight only while Journeys is running on this computer."
        on={on}
        onChange={onChange}
      />
      {on && state && <Row label="Status" value={TABLET_STATE[state.state]} />}
      {on && state?.folder && <Row label="Folder" value={state.folder} />}
      {on && state?.state === 'failed' && state.message && <p className="st-note">{state.message}</p>}
    </Card>
  )
}

/** Journeys in a browser on a phone or another computer on the same network. */
function OtherDevices({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const [state, setState] = useState<LanState | null>(null)
  useEffect(() => {
    let current = true
    void window.journeys.lanState().then((found) => current && setState(found))
    return () => {
      current = false
    }
  }, [on])
  const [first, ...others] = state?.addresses ?? []
  return (
    <Card title="Other devices" aside={on ? 'On' : 'Off'}>
      <Setting
        label="Open Journeys on other devices on this network"
        hint="Look in on a flight from your phone or another computer: the map, the flight plan and the rest, in a browser. Only on your own network and only while Journeys is running here. There is no code: while this is on, anyone on your network can open Journeys and change what the tablet can change."
        on={on}
        onChange={onChange}
      />
      {on && state?.problem && <p className="st-note">{state.problem}</p>}
      {on && state?.on && !first && <p className="st-note">This computer isn't on a network right now.</p>}
      {on && state?.on && first && <Row label="Open in a browser" value={first.replace('http://', '')} />}
      {on && state?.on && others.length > 0 && (
        <Row label={others.length === 1 ? 'Or, on another network card' : 'Or, on other network cards'} value={others.map((url) => url.replace('http://', '')).join(', ')} />
      )}
      {on && state?.on && <p className="st-hint">Windows may ask once whether to let Journeys through its firewall; choose private networks.</p>}
    </Card>
  )
}

export function SettingsScreen({ wide, onCarryChange }: { wide: boolean; onCarryChange: (on: boolean) => void }) {
  const [part, setPart] = useState<Part>('flying')
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void window.journeys.getSettings().then(setSettings)
    // Just restored from a backup: open where the restore notice is.
    void window.journeys.restoredFrom?.().then((setAside) => setAside && setPart('data'))
  }, [])
  const update = async (changes: Partial<Settings>) => {
    setSettings(await window.journeys.updateSettings(changes))
  }
  /** For switches, which have nowhere of their own to say a change didn't save. */
  const change = (changes: Partial<Settings>, then?: () => void) => {
    setError(null)
    update(changes).then(then, (e) => setError(errorText(e)))
  }
  const failed = error && (
    <p className="f-error" role="alert">
      {error}
    </p>
  )

  return (
    <div className={wide ? 'st-screen st-wide' : 'st-screen'}>
      <Picker items={PARTS} picked={part} onPick={(key) => (setError(null), setPart(key))}>
        <Scroll resetKey={part}>
          {failed}
          {part === 'flying' &&
            (settings ? (
              <Columns
                wide={wide}
                left={
                  <>
                    <Card title="Passengers and cargo" aside={settings.carry === true ? 'On' : 'Off'}>
                      <Setting
                        label="Carry passengers and cargo"
                        hint="Wherever you are parked, see who and what wants to go somewhere, take some along, and be paid by how well you flew them. Nothing here ever stops you flying. Turn it off at any time: everything is kept for when you come back."
                        on={settings.carry === true}
                        onChange={(on) => change({ carry: on }, () => onCarryChange(on))}
                      />
                    </Card>
                    <TabletApp on={settings.efbInstall !== false} onChange={(on) => change({ efbInstall: on })} />
                    <OtherDevices on={settings.lanAccess === true} onChange={(on) => change({ lanAccess: on })} />
                    <Card title="Aircraft">
                      <Setting
                        label="Save aircraft location"
                        hint="Remember where and how you parked each aircraft, and offer to bring it back."
                        on={settings.saveAircraftLocation}
                        onChange={(on) => change({ saveAircraftLocation: on })}
                      />
                      <Setting
                        label="No teleport"
                        hint="Only log a flight when the aircraft takes off from where it last landed. Load it anywhere else and Journeys leaves that flight out until you bring the aircraft back, for example with Restore."
                        on={settings.noTeleport}
                        onChange={(on) => change({ noTeleport: on })}
                      />
                      {!settings.noTeleport && (
                        <p className="st-note" role="note">
                          With this off, every flight is logged wherever it starts, so an aircraft's flight map can jump from place to place instead of drawing one continuous path.
                        </p>
                      )}
                    </Card>
                    <Card title="VATSIM" aside={settings.vatsim === true ? 'On' : 'Off'}>
                      <Setting
                        label="VATSIM mode"
                        hint="For flying on the VATSIM network. The map outlines the airspace that has a controller online right now and marks the airports with one, and an airport's Frequencies tab lists who to call and on what frequency. While this is on, Journeys reads VATSIM's public list of who is online about once a minute. Nothing about you or your flight is sent."
                        on={settings.vatsim === true}
                        onChange={(on) => change({ vatsim: on })}
                      />
                    </Card>
                    <Card title="Weather" aside={settings.weather !== false ? 'Real-world' : 'Off'}>
                      <Setting
                        label="Show real-world weather"
                        hint="The altimeter setting near your aircraft, each airport's latest report, and winds aloft. To fetch it, Journeys sends a rounded position, never your exact one, to aviationweather.gov and Open-Meteo. With this off, nothing is fetched and a flight's headings and times use the wind at your aircraft."
                        on={settings.weather !== false}
                        onChange={(on) => change({ weather: on })}
                      />
                    </Card>
                  </>
                }
                right={
                  <Card title="Top of descent" aside={settings.descent.pauseBeforeTod ? 'Pause on' : 'Pause off'}>
                    <Setting
                      label="Pause the sim before top of descent"
                      hint="While you fly a leg of a Journey, Journeys works out where to start down to the next stop and pauses the sim this long before, once per leg."
                      on={settings.descent.pauseBeforeTod}
                      onChange={(on) => change({ descent: { ...settings.descent, pauseBeforeTod: on } })}
                    />
                    <DescentTiming settings={settings} onSave={update} />
                  </Card>
                }
              />
            ) : (
              <Empty>Getting your settings.</Empty>
            ))}

          {part === 'maps' && (
            <Columns
              wide={wide}
              left={
                settings ? (
                  <Card title="Maps">
                    <Setting
                      label="Show unfinished flights on maps"
                      hint="Draw flights that ended before you landed and parked, such as ones cut off when the sim closed. They're always listed in the Logbook either way."
                      on={settings.showUnfinishedFlights ?? false}
                      onChange={(on) => change({ showUnfinishedFlights: on })}
                    />
                  </Card>
                ) : (
                  <Empty>Getting your settings.</Empty>
                )
              }
              right={<Screenshots />}
            />
          )}

          {part === 'data' && <Columns wide={wide} left={<YourData />} right={<Assistants />} />}

          {part === 'about' && <Columns wide={wide} left={<Version />} right={<About />} />}
        </Scroll>
      </Picker>
    </div>
  )
}

/** One slim bar: what happened, then the one thing to do about it and a way to put it away. */
function Bar({
  tone,
  alert,
  children,
  error,
  action,
  onAction,
  later,
  onLater
}: {
  tone?: 'warn' | 'good'
  alert?: boolean
  children: ReactNode
  error?: string | null
  action?: string
  onAction?: () => void
  later?: string
  onLater?: () => void
}) {
  return (
    <div className={tone ? `st-bar ${tone}` : 'st-bar'} role={alert ? 'alert' : 'status'}>
      <div className="st-bar-text">
        <p>{children}</p>
        {error && <p className="st-bar-error">{error}</p>}
      </div>
      <div className="st-bar-side">
        {action && (
          <button type="button" className="st-go" onClick={onAction}>
            {action}
          </button>
        )}
        {later && (
          <button type="button" className="st-quiet" onClick={onLater}>
            {later}
          </button>
        )}
      </div>
    </div>
  )
}

/** A parked aircraft the sim has just loaded, with the offer to bring it back as it was left, and how that went. */
function OfferNotice() {
  const [offer, setOffer] = useState<RestoreOffer | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  useEffect(() => {
    void window.journeys.getOffer().then(setOffer)
    return window.journeys.onOffer(setOffer)
  }, [])
  const restore = async () => {
    setBusy(true)
    setMessage(null)
    try {
      setMessage(restoreSummary(await window.journeys.acceptOffer()))
    } catch (e) {
      setMessage(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  if (busy) return <Bar>Bringing your aircraft back…</Bar>
  if (offer)
    return (
      <Bar action="Pick up where I left off" onAction={() => void restore()} later="Not this time" onLater={() => void window.journeys.declineOffer()}>
        Your <strong>{offer.title}</strong> is parked{offer.location ? ` at ${offer.location.name} (${offer.location.ident})` : ' where you left it'}, last saved{' '}
        {new Date(offer.savedAt).toLocaleString()}.
      </Bar>
    )
  if (message)
    return (
      <Bar later="Dismiss" onLater={() => setMessage(null)}>
        {message}
      </Bar>
    )
  return null
}

/** Explains why the sim just paused, with the numbers needed to set up the descent. */
function DescentNotice() {
  const [tod, setTod] = useState<TopOfDescent | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Optional so a window reloaded during development against an older background process still works.
  useEffect(() => window.journeys.onDescentPause?.((next) => (setError(null), setTod(next))), [])
  if (!tod) return null
  const resume = () =>
    window.journeys.resumeSim().then(
      () => setTod(null),
      (e) => setError(errorText(e))
    )
  const minutes = Math.max(0, tod.minutesToTod)
  const hundreds = (value: number) => feet(Math.round(value / 100) * 100)
  return (
    <Bar tone="warn" alert error={error} action="Resume flight" onAction={() => void resume()} later="Dismiss" onLater={() => setTod(null)}>
      <strong>Paused for your descent into {tod.ident}.</strong> Top of descent is about {minutes < 1 ? 'less than a minute' : `${Math.round(minutes)} min`} ahead,{' '}
      {Math.round(tod.descentNm)} nm out from {tod.name}. Descend from {hundreds(tod.fromAltFt)} to {hundreds(tod.toAltFt)}.
    </Bar>
  )
}

/** Says plainly when a flight is being left out of the logbook because of No teleport, and how to change that. */
function UntrackedNotice() {
  const [untracked, setUntracked] = useState<UntrackedFlight | null>(null)
  // Optional so a window reloaded during development against an older background process still works.
  useEffect(() => window.journeys.onUntracked?.(setUntracked), [])
  if (!untracked) return null
  return (
    <Bar tone="warn" later="Dismiss" onLater={() => setUntracked(null)}>
      <strong>This flight isn't being logged.</strong> No teleport is on, and {untracked.aircraft} didn't take off from where it last landed. {untracked.reason} Restore it there
      from the Hangar to keep its story going, or turn off No teleport in Settings.
    </Bar>
  )
}

/** Said once, the first time Journeys puts its tablet in the sim: the sim only picks it up as it starts. */
function TabletNotice() {
  const [state, setState] = useState<EfbInstallState | null>(null)
  const [seen, setSeen] = useState(() => {
    try {
      return localStorage.getItem('journeys.tabletNoticeSeen') === '1'
    } catch {
      return false
    }
  })
  useEffect(() => {
    let current = true
    void window.journeys.efbInstallState?.().then((found) => current && setState(found))
    return () => {
      current = false
    }
  }, [])
  if (seen || state?.thisRun !== 'installed') return null
  const close = () => {
    setSeen(true)
    try {
      localStorage.setItem('journeys.tabletNoticeSeen', '1')
    } catch {
      // Without storage it is said again next time, which does no harm.
    }
  }
  return (
    <Bar tone="good" later="Got it" onLater={close}>
      <strong>Journeys EFB is now on the tablet in your cockpit.</strong> The sim finds new tablet apps as it starts, so if it is running, restart it once. You can turn this off in
      Settings.
    </Bar>
  )
}

/** Appears once an update has downloaded. Installing waits for the player, and never interrupts a flight. */
function UpdateNotice() {
  const state = useUpdateState()
  const [error, setError] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  if (state?.kind === 'available' && dismissed !== state.version) {
    const url = state.url
    return (
      <Bar
        tone="good"
        action={url ? `Open ${state.where}` : undefined}
        onAction={url ? () => void window.open(url, '_blank') : undefined}
        later="Later"
        onLater={() => setDismissed(state.version)}
      >
        <strong>Journeys EFB {state.version} is out.</strong> Get it from the Journeys EFB page on {state.where} and run it over this copy. Your flights and settings stay.
      </Bar>
    )
  }
  if (state?.kind !== 'ready' || dismissed === state.version) return null
  const install = () => {
    setError(null)
    window.journeys.installUpdate().catch((e) => setError(errorText(e)))
  }
  return (
    <Bar tone="good" error={error} action="Restart to update" onAction={install} later="Later" onLater={() => setDismissed(state.version)}>
      <strong>Journeys {state.version} is ready.</strong> Restart to update now, or it installs the next time you close Journeys.
    </Bar>
  )
}

/** Said once after a start that put a backup in place, wherever the player is in the app. */
function RestoredNotice() {
  const [setAside, setSetAside] = useState<string | null>(null)
  useEffect(() => {
    void window.journeys.restoredFrom?.().then(setSetAside)
  }, [])
  if (!setAside) return null
  return (
    <Bar tone="good" later="Dismiss" onLater={() => setSetAside(null)}>
      <strong>Restored from your backup.</strong> What you had before is kept in {setAside}.
    </Bar>
  )
}

/** Everything the app has to say whatever page is open, as slim bars under the top bar. Takes no room when there is nothing to say. */
export function Notices() {
  return (
    <div className="st-notices">
      <OfferNotice />
      <DescentNotice />
      <UntrackedNotice />
      <UpdateNotice />
      <TabletNotice />
      <RestoredNotice />
    </div>
  )
}
