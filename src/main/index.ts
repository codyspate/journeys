import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron'
import { classifyAircraft } from '../core/aircraftClass'
import { AirframeTracker } from '../core/airframes'
import { effectiveSettings } from '../core/company/mode'
import { checkDescent, DescentWatcher } from '../core/descent'
import { journeySummary } from '../core/journeySummary'
import { FlightRecorder, hasPosition } from '../core/recorder'
import { DEFAULT_TIMING } from '../core/restore'
import { awayFromHome, FlightGate, type Home } from '../core/tracking'
import { airframeKey, type LiveSim, type RestoreOffer, type Settings, splitAirframeKey, type UntrackedFlight } from '../shared/airframe'
import type { CompanySetupInput, HowAcquired, Job } from '../shared/company'
import { type Airport, type CreateJourneyInput, DEFAULT_DESCENT, type DescentSettings, type JourneySettings, type PlaceKind, type RouteEdit } from '../shared/journey'
import {
  type AircraftFlight,
  type Atlas,
  isUnfinished,
  type LogbookFlight,
  type PhotoSettings,
  SIM_PAUSED_ITSELF,
  type TelemetrySample
} from '../shared/logbook'
import type { RestoreOptions, SimStatus } from '../shared/types'
import { AirframeDatabase } from './airframes'
import { AssistantEndpoint } from './assistant'
import { applyPendingRestore, backupBeforeNewVersion, readBackup, stageRestore, writeBackup } from './backup'
import { checkPayload, loadPayload, whyNotLoad } from '../core/company/payload'
import { CompanyService } from './company'
import { payloadPort } from './payload'
import { FlightJournalStore } from './journal'
import { PlaceStore } from './places'
import { JourneyService } from './journeys'
import { Logbook } from './logbook'
import { SimConnection } from './simconnect'
import { SnapshotStore } from './snapshots'
import { Updates } from './updates'

// Photos are served to the window from the app's own folder through this scheme.
protocol.registerSchemesAsPrivileged([{ scheme: 'journeys-photo', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }])

const sim = new SimConnection()
/** Screenshot files can take a moment to finish writing after a flight ends. */
const ATTACH_PHOTOS_AFTER_MS = 5000
const IMAGE_FILTER = [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }]
/** Fewer points per flight than the single-flight map, since many are drawn at once. */
const POINTS_PER_AIRCRAFT_FLIGHT = 1500
const POINTS_PER_ATLAS_FLIGHT = 600
const ATLAS_FLIGHTS = 1000
const AT_AIRPORT_NM = 3

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1100,
    height: 780,
    title: 'Journeys',
    backgroundColor: '#0e1420',
    autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, '../preload/index.js') }
  })
  // Web links open in the player's browser, never in a bare app window.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) void window.loadURL(devUrl)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
  return window
}

void app.whenReady().then(() => {
  ipcMain.handle('status:get', () => sim.status)

  // A restore chosen last time is swapped in before anything opens the database.
  const userData = app.getPath('userData')
  let restoredFrom: string | null = null
  try {
    restoredFrom = applyPendingRestore(userData)
  } catch (error) {
    console.error('Could not restore the backup:', error)
  }
  // A new version's first start: keep a copy of everything before it changes anything.
  try {
    const saved = backupBeforeNewVersion(userData, app.getVersion())
    if (saved) console.log('Backed up before this new version:', saved)
  } catch (error) {
    console.error('Could not back up before the new version:', error)
  }

  const window = createWindow()
  const logbook = new Logbook(join(app.getPath('userData'), 'logbook.db'))
  const recorder = new FlightRecorder(randomUUID)
  ipcMain.handle('logbook:list', () => logbook.listFlights())
  ipcMain.handle('logbook:delete', (_event, flightId: string) => {
    const flight = logbook.flightsByIds([flightId])[0]
    if (!flight) return
    if (flight.status === 'in-progress') throw new Error("This flight is still being recorded. Delete it once it's finished.")
    // Company mode only: the company's books are built on finished flights, so they stay.
    if (inCompanyMode() && flight.status === 'complete') throw new Error("Finished flights can't be deleted in Company mode, because the company's books are built on them.")
    // The aircraft's latest flight moved it: without that flight, it's back where it set off from.
    const aircraft = flight.aircraft
    if (aircraft && logbook.flightsFor(aircraft.title, aircraft.livery, 1)[0]?.id === flightId) {
      const key = airframeKey(aircraft.title, aircraft.livery)
      airframes.forgetParkedSince(key, flight.takeoffAt ?? flight.startedAt)
      tracker.forget(key)
    }
    logbook.deleteFlight(flightId)
    journal.forgetFlight(flightId)
    for (const journey of journeys.forgetFlight(flightId)) if (!window.isDestroyed()) window.webContents.send('journey:updated', journey)
  })
  ipcMain.handle('logbook:track', (_event, flightId: string) => logbook.track(flightId))

  const journal = new FlightJournalStore(join(app.getPath('userData'), 'logbook.db'), join(app.getPath('userData'), 'photos'))
  protocol.handle('journeys-photo', (request) => {
    const file = journal.photoFile(new URL(request.url).pathname.replace(/^\//, ''))
    return file ? net.fetch(pathToFileURL(file).toString()) : new Response('Not found', { status: 404 })
  })
  ipcMain.handle('journal:note', (_event, flightId: string) => journal.note(flightId))
  ipcMain.handle('journal:setNote', (_event, flightId: string, text: string) => journal.setNote(flightId, text))
  ipcMain.handle('journal:photos', (_event, flightId: string) => journal.photos(flightId))
  ipcMain.handle('journal:journals', (_event, flightIds: string[]) => journal.journals(flightIds))
  ipcMain.handle('journal:addPhotos', async (_event, flightId: string) => {
    const picked = await dialog.showOpenDialog(window, { title: 'Add photos to this flight', properties: ['openFile', 'multiSelections'], filters: IMAGE_FILTER })
    return picked.canceled ? [] : journal.addPhotos(flightId, picked.filePaths)
  })
  ipcMain.handle('journal:deletePhoto', (_event, id: string) => journal.deletePhoto(id))
  ipcMain.handle('journal:photoSettings', () => journal.photoSettings)
  ipcMain.handle('journal:updatePhotoSettings', (_event, changes: Partial<PhotoSettings>) => journal.updatePhotoSettings(changes))
  ipcMain.handle('journal:chooseFolder', async () => {
    const picked = await dialog.showOpenDialog(window, { title: 'Choose a screenshot folder', properties: ['openDirectory'] })
    return picked.canceled ? null : picked.filePaths[0]
  })
  /** After a logged flight ends, picks up the screenshots taken during it. */
  const attachScreenshots = (flight: LogbookFlight) =>
    setTimeout(() => {
      try {
        const added = journal.attachScreenshotsFrom(flight)
        if (added.length > 0 && !window.isDestroyed()) window.webContents.send('journal:photosAdded', flight.id)
      } catch (error) {
        console.error('Could not attach screenshots:', error)
      }
    }, ATTACH_PHOTOS_AFTER_MS)

  const journeys = new JourneyService(
    join(app.getPath('userData'), 'logbook.db'),
    join(app.getAppPath(), 'resources/airports.json'),
    join(app.getAppPath(), 'resources/terrain.bin.gz'),
    join(app.getAppPath(), 'resources/navaids.json'),
    join(app.getAppPath(), 'resources/places.json')
  )
  ipcMain.handle('airports:search', (_event, query: string) => journeys.airports.search(query))
  // The map only needs where airports are and what they're like, not every runway.
  let airportList: Omit<Airport, 'runways'>[] | null = null
  ipcMain.handle('airports:all', () => (airportList ??= journeys.airports.all.map(({ runways: _runways, ...airport }) => airport)))
  ipcMain.handle('journeys:brief', (_event, journeyId: string, legId: string) => {
    // The wind where the aircraft is now, if the sim is running; a rough guide for any leg.
    const sample = sim.status.connected && lastSample && Date.now() - lastSample.t < 60_000 ? lastSample : null
    const wind = sample ? { fromTrue: sample.windDirTrue, kts: sample.windKts } : null
    return journeys.brief(journeyId, legId, wind)
  })
  ipcMain.handle('journeys:summary', (_event, journeyId: string) => {
    const journey = journeys.get(journeyId)
    const ids = journey.legs.flatMap((leg) => (leg.flightId ? [leg.flightId] : []))
    return journeySummary(journey, {
      flights: new Map(logbook.flightsByIds(ids).map((flight) => [flight.id, flight])),
      countryOf: (ident) => journeys.airports.get(ident)?.country ?? null,
      journals: journal.journals(ids)
    })
  })
  ipcMain.handle('journeys:list', () => journeys.list())
  ipcMain.handle('journeys:create', (_event, input: CreateJourneyInput) => journeys.create(input))
  ipcMain.handle('journeys:open', (_event, id: string) => journeys.open(id))
  ipcMain.handle('journeys:settings', (_event, id: string, settings: JourneySettings) => journeys.updateSettings(id, settings))
  ipcMain.handle('terrain:available', () => journeys.terrain !== undefined)
  ipcMain.handle('journeys:edit', (_event, id: string, edit: RouteEdit) => journeys.edit(id, edit))
  ipcMain.handle('journeys:rename', (_event, id: string, name: string) => journeys.rename(id, name))
  ipcMain.handle('journeys:delete', (_event, id: string) => journeys.delete(id))

  const places = new PlaceStore(join(app.getPath('userData'), 'logbook.db'), journeys.airports)
  ipcMain.handle('places:list', () => places.list())
  ipcMain.handle('places:add', (_event, ident: string, kind: PlaceKind, note: string) => places.add(ident, kind, note))
  ipcMain.handle('places:remove', (_event, id: string) => places.remove(id))

  const airframes = new AirframeDatabase(join(app.getPath('userData'), 'logbook.db'), journeys.airports)
  // The descent pause used to be kept per Journey. Carry over the one from the Journey being flown.
  if (!airframes.hadDescentSetting) {
    const kept = journeys.list().find((journey) => journey.status === 'active') as { descent?: Partial<DescentSettings> } | undefined
    airframes.updateSettings({ descent: { ...DEFAULT_DESCENT, ...kept?.descent } })
  }

  /** Where an aircraft really is: its parked save or where its last logged flight landed, whichever is newer. */
  const homeOf = (key: string): Home | null => {
    const candidates: (Home & { at: number })[] = []
    const record = airframes.get(key)
    const lat = record?.snapshot.values['position.latitude']
    const lon = record?.snapshot.values['position.longitude']
    if (record && lat != null && lon != null) candidates.push({ lat, lon, location: record.location, at: Date.parse(record.snapshot.capturedAt) })
    const [title, livery] = splitAirframeKey(key)
    const landed = logbook.flightsFor(title, livery, 20).find((flight) => flight.landings.length > 0 && flight.destination)
    if (landed?.destination) {
      const airport = journeys.airports.nearest(landed.destination.lat, landed.destination.lon, AT_AIRPORT_NM)
      candidates.push({
        ...landed.destination,
        location: airport ? { ident: airport.ident, name: airport.name } : null,
        at: landed.endedAt ?? landed.landedAt ?? landed.startedAt
      })
    }
    return candidates.sort((a, b) => b.at - a.at)[0] ?? null
  }
  /** The settings in force. The same as the stored ones in Journeys mode; Company mode forces two of them on. */
  const settings = () => effectiveSettings(airframes.settings)
  const awayReason = (key: string, lat: number, lon: number) =>
    settings().noTeleport ? awayFromHome(homeOf(key), lat, lon) : null

  let offer: RestoreOffer | null = null
  const tracker = new AirframeTracker(
    sim,
    airframes,
    settings,
    (next) => {
      offer = next
      if (window.isDestroyed()) return
      window.webContents.send('offer:changed', next)
      if (next) window.flashFrame(true)
    },
    DEFAULT_TIMING,
    awayReason
  )
  const gate = new FlightGate(
    () => settings().noTeleport,
    (sample) => {
      const key = tracker.currentKey
      return key ? awayReason(key, sample.lat, sample.lon) : null
    }
  )
  ipcMain.handle('airframes:list', () => airframes.list())
  ipcMain.handle('airframes:rename', (_event, key: string, nickname: string) => airframes.rename(key, nickname))
  ipcMain.handle('airframes:delete', (_event, key: string) => {
    airframes.delete(key)
    tracker.forget(key)
  })
  const airportAt = (point: { lat: number; lon: number } | null) =>
    point ? journeys.airports.nearest(point.lat, point.lon, AT_AIRPORT_NM) : null
  const withPath = (flight: LogbookFlight, points: number): AircraftFlight => ({
    flight,
    fromIdent: flight.startedAirborne ? null : (airportAt(flight.origin)?.ident ?? null),
    toIdent: flight.landings.length > 0 ? (airportAt(flight.destination)?.ident ?? null) : null,
    track: logbook.track(flight.id, points)
  })
  /** Maps leave out flights that didn't finish, unless the player asked to see them. */
  const onMaps = (flight: LogbookFlight) => airframes.settings.showUnfinishedFlights || !isUnfinished(flight)
  ipcMain.handle('airframes:flights', (_event, key: string): AircraftFlight[] => {
    const [title, livery] = splitAirframeKey(key)
    return logbook.flightsFor(title, livery).filter(onMaps).map((flight) => withPath(flight, POINTS_PER_AIRCRAFT_FLIGHT))
  })
  ipcMain.handle('logbook:atlas', (): Atlas => {
    const flights = logbook.listFlights(ATLAS_FLIGHTS).filter(onMaps).map((flight) => withPath(flight, POINTS_PER_ATLAS_FLIGHT))
    // Every airport landed at or departed from, and the countries they're in.
    const visited = new Map<string, { ident: string; name: string; country: string }>()
    for (const { flight } of flights) {
      const ends = [flight.startedAirborne ? null : flight.origin, ...flight.landings.map((l) => ({ lat: l.lat, lon: l.lon }))]
      for (const end of ends) {
        const airport = airportAt(end)
        if (airport) visited.set(airport.ident, { ident: airport.ident, name: airport.name, country: airport.country })
      }
    }
    return { flights, airports: [...visited.values()], countries: [...new Set([...visited.values()].map((a) => a.country))].sort() }
  })
  ipcMain.handle('airframes:current',() => (sim.status.connected ? tracker.currentKey : null))
  ipcMain.handle('airframes:history', (_event, key: string) => airframes.history(key))
  ipcMain.handle('airframes:save', async (_event, key: string, name: string) =>
    airframes.saveManual(key, await tracker.captureNow(key), name)
  )
  ipcMain.handle('airframes:restore', (_event, key: string, saveId: string | null, options: RestoreOptions | null) => {
    const snapshot = saveId ? airframes.getSave(saveId).snapshot : airframes.get(key)?.snapshot
    if (!snapshot) throw new Error('That aircraft has no saved state yet.')
    return tracker.restoreNow(key, snapshot, options ?? undefined)
  })
  ipcMain.handle('airframes:renameSave', (_event, id: string, name: string) => airframes.renameSave(id, name))
  ipcMain.handle('airframes:deleteSave', (_event, id: string) => {
    const { key, wasCurrent, record } = airframes.deleteSave(id)
    // Otherwise the next automatic save, with the aircraft still sitting there, would bring it straight back.
    if (wasCurrent) tracker.forget(key)
    return record
  })

  ipcMain.handle('backup:write', async () => {
    const picked = await dialog.showOpenDialog(window, { title: 'Choose where to save the backup', properties: ['openDirectory', 'createDirectory'] })
    if (picked.canceled) return null
    return writeBackup(userData, picked.filePaths[0])
  })
  ipcMain.handle('backup:choose', async () => {
    const picked = await dialog.showOpenDialog(window, { title: 'Choose a Journeys backup folder', properties: ['openDirectory'] })
    if (picked.canceled) return null
    return { folder: picked.filePaths[0], manifest: readBackup(picked.filePaths[0]) }
  })
  ipcMain.handle('backup:restore', (_event, folder: string) => {
    if (logbook.listFlights(10).some((flight) => flight.status === 'in-progress')) {
      throw new Error('A flight is being recorded right now. Finish it, then restore.')
    }
    stageRestore(userData, folder)
    // Give the window time to show what's happening, then start again with the backup in place.
    setTimeout(() => {
      app.relaunch()
      app.exit(0)
    }, 1500)
  })
  ipcMain.handle('backup:restoredFrom', () => restoredFrom)

  const updates = new Updates(
    () => logbook.listFlights(10).some((flight) => flight.status === 'in-progress'),
    (state) => !window.isDestroyed() && window.webContents.send('update:changed', state)
  )
  ipcMain.handle('update:get', () => updates.current)
  ipcMain.handle('update:check', () => updates.check())
  ipcMain.handle('update:install', () => updates.install())
  updates.start()

  // The Restore lab is gone; its saves live on in each aircraft's history.
  void new SnapshotStore(join(app.getPath('userData'), 'snapshots'))
    .list()
    .then((snapshots) => airframes.importLabSaves(snapshots))
    .catch((error) => console.error('Could not import Restore lab saves:', error))
  // Company mode keeps everything in its own file, which isn't opened or created until the mode is first turned on.
  let companyService: CompanyService | null = null
  const company = () =>
    (companyService ??= new CompanyService(join(userData, 'company.db'), journeys.airports, undefined, undefined, {
      airports: journeys.airports,
      airframes: () => airframes.list().map((airframe) => ({ key: airframe.key, name: airframe.nickname ?? splitAirframeKey(airframe.key)[0], location: airframe.location?.ident ?? null })),
      flightsFor: (key) => logbook.flightsFor(...splitAirframeKey(key)),
      samples: (flightId) => logbook.samples(flightId)
    }))
  const companyChanged = () => !window.isDestroyed() && window.webContents.send('company:changed')
  const inCompanyMode = () => airframes.settings.mode === 'company'
  // The company's clock only runs while Company mode is on. This also puts it right after a restored backup.
  if (inCompanyMode()) {
    try {
      company().setRunning(true)
    } catch (error) {
      console.error('Could not open the company:', error)
    }
  }
  // Payments, write-downs and the shop come round as company time passes, so the company is brought up to date each minute.
  const companyTick = setInterval(() => {
    if (!inCompanyMode()) return
    try {
      if (company().tick()) companyChanged()
    } catch (error) {
      console.error('Could not bring the company up to date:', error)
    }
  }, 60_000)
  app.on('will-quit', () => {
    clearInterval(companyTick)
    companyService?.close()
  })
  ipcMain.handle('company:startingMoney', () => company().startingMoney())
  ipcMain.handle('company:overview', () => (inCompanyMode() ? company().overview() : null))
  ipcMain.handle('company:setup', (_event, input: CompanySetupInput) => company().setup(input))
  ipcMain.handle('company:books', () => company().books())
  ipcMain.handle('company:fleet', () => company().fleet())
  ipcMain.handle('company:acquire', (_event, key: string | null, typeId: string, how: HowAcquired) => company().acquireAircraft(key ?? null, typeId, how))
  ipcMain.handle('company:staff', () => company().staffView())
  ipcMain.handle('company:hirePilot', (_event, candidateId: string) => company().hirePilot(candidateId))
  ipcMain.handle('company:letPilotGo', (_event, pilotId: string) => company().letPilotGo(pilotId))
  ipcMain.handle('company:assignPilot', (_event, pilotId: string, aircraftId: string | null, takesJobs: boolean) => company().assignPilot(pilotId, aircraftId ?? null, Boolean(takesJobs)))
  ipcMain.handle('company:bringHome', (_event, aircraftId: string) => company().bringHome(aircraftId))
  ipcMain.handle('company:maintenance', (_event, aircraftId: string, work: { inspection: boolean; repair: boolean }) =>
    company().orderMaintenance(aircraftId, { inspection: Boolean(work?.inspection), repair: Boolean(work?.repair) })
  )
  ipcMain.handle('company:loans', () => company().loansView())
  ipcMain.handle('company:takeLoan', (_event, amountCents: number, termMonths: number) => company().takeLoan(Number(amountCents), Number(termMonths)))
  ipcMain.handle('company:payOffLoan', (_event, loanId: string) => company().payOffLoan(loanId))
  ipcMain.handle('company:return', (_event, aircraftId: string) => company().returnAircraft(aircraftId))
  ipcMain.handle('company:jobs', () => (inCompanyMode() && company().company() ? company().jobBoard() : null))
  ipcMain.handle('company:acceptJob', (_event, jobId: string, aircraftId?: string) => company().acceptJob(jobId, aircraftId))
  ipcMain.handle('company:abandonJob', (_event, jobId: string) => company().abandonJob(jobId))
  // Putting the job in hand into the aircraft in the sim, or only reading what is on board.
  const withJobAircraft = <T>(work: (job: Job) => Promise<T>): Promise<T> => {
    const inHand = company().jobInHand(sim.status.connected ? tracker.currentKey : null)
    if (!inHand) throw new Error(company().jobBoard().active.length > 1 ? "The aircraft in the sim isn't one with a job in hand. Load the aircraft the job is on." : 'There is no job in hand to load.')
    const sample = sim.status.connected && lastSample && Date.now() - lastSample.t < 10_000 ? lastSample : null
    const reason = whyNotLoad({
      connected: sim.status.connected,
      loadedKey: sim.status.connected ? tracker.currentKey : null,
      aircraftKey: inHand.aircraft.airframeKey,
      aircraftName: inHand.aircraft.registration,
      onGround: sample ? Boolean(sample.onGround) : null,
      gsKts: sample ? sample.gsKts : null
    })
    if (reason) throw new Error(reason)
    return work(inHand.job)
  }
  // Trying a load in whatever aircraft the sim has, for checking how an aircraft takes payload writes. No job needed.
  ipcMain.handle('company:tryLoad', (_event, passengers: number, cargoLb: number, write: boolean) => {
    const load = { passengers: Math.max(0, Math.round(Number(passengers) || 0)), cargoLb: Math.max(0, Math.round(Number(cargoLb) || 0)) }
    const sample = sim.status.connected && lastSample && Date.now() - lastSample.t < 10_000 ? lastSample : null
    const key = sim.status.connected ? tracker.currentKey : null
    const reason = whyNotLoad({ connected: sim.status.connected, loadedKey: key, aircraftKey: key, aircraftName: 'an aircraft', onGround: sample ? Boolean(sample.onGround) : null, gsKts: sample ? sample.gsKts : null })
    if (reason) throw new Error(reason)
    const pilotLb = company().company()?.pilotLb
    return write ? loadPayload(payloadPort(sim), load, undefined, pilotLb) : checkPayload(payloadPort(sim), load, pilotLb)
  })
  ipcMain.handle('company:loadJob', () => withJobAircraft((job) => loadPayload(payloadPort(sim), job, undefined, company().company()?.pilotLb)))
  ipcMain.handle('company:checkLoad', () => withJobAircraft((job) => checkPayload(payloadPort(sim), job, company().company()?.pilotLb)))
  ipcMain.handle('company:setPilotWeight', (_event, pilotLb: number) => company().setPilotWeight(Number(pilotLb)))

  ipcMain.handle('settings:get', () => settings())
  ipcMain.handle('settings:update', async (_event, changes: Partial<Settings>) => {
    if (changes.descent) checkDescent({ ...airframes.settings.descent, ...changes.descent })
    if (changes.mode !== undefined && changes.mode !== 'journeys' && changes.mode !== 'company') throw new Error('Choose Journeys mode or Company mode.')
    const wasCompanyMode = inCompanyMode()
    airframes.updateSettings(changes)
    if ('shareWithAssistants' in changes) await syncAssistantEndpoint()
    // Leaving Company mode pauses the company's clock, and coming back starts it again. A company that was never
    // set up, in a file that was never created, is left that way.
    if (inCompanyMode() !== wasCompanyMode && (inCompanyMode() || companyService)) {
      try {
        company().setRunning(inCompanyMode())
      } catch (error) {
        console.error('Could not update the company clock:', error)
      }
    }
    return settings()
  })

  // Read-only access for AI assistants through the Journeys MCP server, only while the player allows it.
  const assistant = new AssistantEndpoint(userData, {
    connected: () => sim.status.connected,
    lastSample: () => lastSample,
    aircraftName: () => {
      const key = tracker.currentKey
      return key ? (airframes.get(key)?.nickname ?? splitAirframeKey(key)[0]) : null
    },
    airports: journeys.airports,
    journeys: () => journeys.list(),
    flights: (limit) => logbook.listFlights(limit),
    journals: (ids) => journal.journals(ids),
    airframes: () => airframes.list(),
    places: () => places.list()
  })
  const syncAssistantEndpoint = async () => {
    try {
      if (airframes.settings.shareWithAssistants) await assistant.start()
      else assistant.stop()
    } catch (error) {
      console.error('Could not start the assistant endpoint:', error)
    }
  }
  void syncAssistantEndpoint()
  app.on('will-quit', () => assistant.stop())
  ipcMain.handle('assistant:setup', () => ({
    running: assistant.running,
    // Installed: the bundled server shipped beside the app. In development: the source file.
    script: app.isPackaged ? join(process.resourcesPath, 'mcp', 'journeys-mcp.mjs') : join(app.getAppPath(), 'mcp', 'journeys-mcp.mjs'),
    node: process.execPath,
    userData
  }))
  ipcMain.handle('offer:get', () => offer)
  ipcMain.handle('offer:accept', () => tracker.accept())
  ipcMain.handle('offer:decline', () => tracker.decline())

  let lastSample: TelemetrySample | null = null
  ipcMain.handle('sim:live', (): LiveSim => {
    const key = sim.status.connected ? tracker.currentKey : null
    const sample = sim.status.connected && lastSample && hasPosition(lastSample) ? lastSample : null
    const airport = sample ? journeys.airports.nearest(sample.lat, sample.lon, AT_AIRPORT_NM) : null
    return {
      connected: sim.status.connected,
      aircraftKey: key,
      aircraftName: key ? (airframes.get(key)?.nickname ?? splitAirframeKey(key)[0]) : null,
      lat: sample?.lat ?? null,
      lon: sample?.lon ?? null,
      onGround: sample ? Boolean(sample.onGround) : null,
      nearAirport: airport ? { ident: airport.ident, name: airport.name } : null,
      headingTrue: sample?.headingTrue ?? null,
      altFt: sample?.altFt ?? null,
      gsKts: sample?.gsKts ?? null,
      paused: Boolean(sample?.pauseFlags),
      flightId: logbook.listFlights(3).find((flight) => flight.status === 'in-progress')?.id ?? null
    }
  })

  /** Undoes the descent pause, and any Esc-style pause an older version left behind. */
  ipcMain.handle('sim:resume', () => {
    sim.fireEvent('PAUSE_SET', 0)
    sim.fireEvent('PAUSE_OFF')
  })

  const descent = new DescentWatcher()
  sim.on('telemetry', (sample: TelemetrySample) => {
    lastSample = sample
    tracker.ingest(sample)
    const next = sample.onGround ? null : journeys.descentTarget()
    const tod = descent.ingest(sample, next?.target ?? null, airframes.settings.descent)
    if (tod) {
      try {
        // PAUSE_SET is the sim's plain simulation pause. PAUSE_ON is an Esc-style pause without the menu: only Esc
        // undid it, and the aircraft came back with no speed and dead controls.
        sim.fireEvent('PAUSE_SET', 1)
      } catch (error) {
        console.error('Could not pause the sim:', error)
      }
      if (!window.isDestroyed()) {
        window.webContents.send('descent:paused', tod)
        window.flashFrame(true)
      }
    }
    const reach = journeys.reach(sample)
    if (reach && !window.isDestroyed()) window.webContents.send('journey:reach', reach)

    const output = recorder.ingest(sample)
    const decision = gate.decide(output, sample)
    if (!decision.persist) {
      // No teleport is on and this aircraft took off somewhere it isn't: the flight is left out entirely.
      if (decision.untrackedReason && !window.isDestroyed()) {
        const key = tracker.currentKey
        const aircraft = key ? (airframes.get(key)?.nickname ?? splitAirframeKey(key)[0]) : 'This aircraft'
        const untracked: UntrackedFlight = { aircraft, reason: decision.untrackedReason }
        window.webContents.send('tracking:untracked', untracked)
      }
      return
    }
    if (output.kind === 'sample' && output.started && !window.isDestroyed()) window.webContents.send('tracking:untracked', null)
    if (output.kind === 'sample') {
      logbook.saveFlight(output.flight)
      // While the sim has paused itself it repeats frozen values; keeping them would only pad the flight's times.
      if (!((sample.pauseFlags ?? 0) & SIM_PAUSED_ITSELF)) logbook.addSample(output.flight.id, sample)
      if (output.started) {
        void sim
          .readAircraft()
          .then((aircraft) => {
            output.flight.aircraft = aircraft
            logbook.saveFlight(output.flight)
          })
          .catch(() => {})
        // What kind of aircraft it is, kept with the flight for later checks. Journeys mode never reads it.
        void sim
          .readAircraftKind()
          .then((kind) => {
            output.flight.extras = {
              ...output.flight.extras,
              aircraftClass: classifyAircraft(kind.engineType, kind.category),
              ...(kind.emptyWeightLb === null ? {} : { emptyWeightLb: kind.emptyWeightLb })
            }
          })
          .catch(() => {})
      }
    } else if (output.kind === 'finished') {
      if (output.flight.status === 'complete') logbook.saveFlight(output.flight)
      else logbook.saveInterrupted(output.flight)
      attachScreenshots(output.flight)
      const updated = journeys.recordFlight(output.flight)
      if (updated && !window.isDestroyed()) window.webContents.send('journey:updated', updated)
      // Company mode only: what the flight cost and earned. Never called in Journeys mode.
      if (inCompanyMode()) {
        try {
          if (company().recordFlight(output.flight, tracker.currentKey)) companyChanged()
        } catch (error) {
          console.error('Could not settle the flight for the company:', error)
        }
      }
    } else if (output.kind === 'discarded') {
      logbook.deleteFlight(output.flightId)
      journal.forgetFlight(output.flightId)
    }
  })

  sim.on('status', (status: SimStatus) => {
    if (!status.connected) {
      tracker.reset()
      const interrupted = recorder.interrupt()
      if (interrupted && !gate.isIgnoring(interrupted.id)) logbook.saveInterrupted(interrupted)
    }
    if (!window.isDestroyed()) window.webContents.send('status:changed', status)
  })
  // Test runs set this so a second copy of the app never reads from, or pauses, a sim someone is flying.
  if (!process.env.JOURNEYS_NO_SIM) sim.start()
})

app.on('window-all-closed', () => {
  sim.stop()
  app.quit()
})
