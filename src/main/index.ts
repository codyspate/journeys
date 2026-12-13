import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, net, protocol, shell } from 'electron'
import { classifyAircraft } from '../core/aircraftClass'
import { AirframeTracker } from '../core/airframes'
import { airspaceAlong, airspaceIn, type AirspaceRow, alongRoute } from '../core/airspace'
import { type Basemap, basemapIn, type PlaceRow, townsIn } from '../core/basemap'
import { checkDescent, DescentWatcher } from '../core/descent'
import { journeySummary } from '../core/journeySummary'
import { FlightRecorder, hasPosition } from '../core/recorder'
import { DEFAULT_TIMING } from '../core/restore'
import { awayFromHome, FlightGate, type Home } from '../core/tracking'
import { type EfbInstallState, airframeKey, type LiveSim, type RestoreOffer, type Settings, splitAirframeKey, type UntrackedFlight } from '../shared/airframe'
import { type AircraftLoad, type CreateJourneyInput, DEFAULT_DESCENT, type DescentSettings, type JourneySettings, type PlaceKind, type RouteEdit } from '../shared/journey'
import { type AircraftFlight, type Atlas, isUnfinished, type LogbookFlight, type PhotoSettings, SIM_PAUSED_ITSELF, type TelemetrySample } from '../shared/logbook'
import type { BasemapView, Bounds, LegExtras } from '../shared/tabletMap'
import type { VatsimAtAirport, VatsimMapView } from '../shared/vatsim'
import type { RestoreOptions, SimStatus } from '../shared/types'
import { AirframeDatabase } from './airframes'
import { AssistantEndpoint } from './assistant'
import { applyPendingRestore, backupBeforeNewVersion, readBackup, stageRestore, writeBackup } from './backup'
import { checkPayload, loadPayload, whyNotLoad } from '../core/carry/payload'
import { TUNING } from '../core/carry/tuning'
import { CarryService } from './carry'
import { loadFromStations } from '../core/legPlan'
import { registerAirportInfoCalls } from './airportInfo'
import { vatsimAt, vatsimIn } from '../core/vatsim'
import { Navdata } from './navdata'
import { registerScratchpadCalls } from './scratchpad'
import { autoroute, navKey, routeString } from '../core/navdata'
import { AUTOROUTE_MODES, type NavPoint } from '../shared/navdata'
import { registerNavCalls } from './tabletNav'
import { tileMetersPerPixel, tintTerrain } from '../core/terrainTint'
import { carriedPackage, syncEfb } from './efbInstall'
import { LanServer } from './lan'
import { SIM_ORIGIN, TABLET_PORT, TabletServer } from './tablet'
import { VatsimService } from './vatsim'
import { WeatherService } from './weather'
import { payloadPort } from './payload'
import { FlightJournalStore } from './journal'
import { PlaceStore } from './places'
import { JourneyService } from './journeys'
import { Logbook } from './logbook'
import { SimConnection } from './simconnect'
import { SnapshotStore } from './snapshots'
import { editionOf, Updates } from './updates'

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
    // Small enough to tile beside the sim or another add-on, and no smaller than the layout can use.
    minWidth: 420,
    minHeight: 420,
    title: 'Journeys EFB',
    backgroundColor: '#0b1512',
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

  // The calls answered over localhost for the tablet app in the sim. Some are the same ones
  // the window makes, so they are picked up as they are registered below. The server only listens while the player
  // has the tablet app setting on, or with JOURNEYS_TABLET=1 for trying it out.
  const tabletCalls: Record<string, (...args: unknown[]) => unknown> = {}
  registerScratchpadCalls(tabletCalls, app.getPath('userData'))
  let setTabletLink: (on: boolean) => void = () => {}
  {
    const TABLET_CALLS: Record<string, string> = {
      liveSim: 'sim:live',
      listJourneys: 'journeys:list',
      legBrief: 'journeys:brief',
      weatherHere: 'weather:here',
      airportWeather: 'weather:airport',
      getSettings: 'settings:get',
      listAirframes: 'airframes:list',
      cabinReading: 'carry:cabin',
      updateSettings: 'settings:update'
    }
    // The one call that changes anything, and only these settings through it.
    const TABLET_SETTINGS = ['descent', 'weather', 'vatsim']
    const calls = tabletCalls
    const handle = ipcMain.handle.bind(ipcMain)
    ipcMain.handle = (channel, listener) => {
      const name = Object.keys(TABLET_CALLS).find((key) => TABLET_CALLS[key] === channel)
      if (name === 'updateSettings') {
        calls[name] = (changes) => {
          const kept: Record<string, unknown> = {}
          for (const key of TABLET_SETTINGS) if (changes && typeof changes === 'object' && key in changes) kept[key] = (changes as Record<string, unknown>)[key]
          return listener(null as never, kept)
        }
      } else if (name) calls[name] = (...args) => listener(null as never, ...args)
      handle(channel, listener)
    }
    const tablet = new TabletServer(calls, [SIM_ORIGIN, ...(process.env.JOURNEYS_TABLET_ORIGINS ?? '').split(',').filter(Boolean)])
    let listening = false
    setTabletLink = (on) => {
      const wanted = on || process.env.JOURNEYS_TABLET === '1'
      if (wanted === listening) return
      listening = wanted
      if (!wanted) return void tablet.stop()
      tablet.start().then(
        () => console.log(`[tablet] listening on http://127.0.0.1:${TABLET_PORT}`),
        (error) => {
          listening = false
          console.error('[tablet] could not start:', error)
        }
      )
    }
    setTabletLink(false)
    app.on('will-quit', () => tablet.stop())
  }

  const window = createWindow()
  const logbook = new Logbook(join(app.getPath('userData'), 'logbook.db'))
  const recorder = new FlightRecorder(randomUUID)
  ipcMain.handle('logbook:list', () => logbook.listFlights())
  // The logbook for the tablet: the latest flights, each with the airports it began and ended at.
  if (tabletCalls) {
    tabletCalls.tabletFlights = () =>
      logbook.listFlights(40).map((flight) => {
        const at = (point: { lat: number; lon: number } | null) => (point ? (journeys.airports.nearest(point.lat, point.lon, 5)?.ident ?? null) : null)
        return { flight: { ...flight, events: [] }, from: flight.startedAirborne ? null : at(flight.origin), to: at(flight.destination) }
      })
  }
  // Airports for the tablet's map: the ones with the longest runways inside what the map shows.
  if (tabletCalls) {
    tabletCalls.tabletAirportsIn = (asked: unknown, most: unknown) => {
      const box = (asked ?? {}) as Record<string, unknown>
      const [south, west, north, east] = ['south', 'west', 'north', 'east'].map((side) => Number(box[side]))
      if (![south, west, north, east].every(Number.isFinite)) return []
      const inLon = (lon: number) => (west <= east ? lon >= west && lon <= east : lon >= west || lon <= east)
      return journeys.airports.all
        .filter((airport) => airport.lat >= south && airport.lat <= north && inLon(airport.lon))
        .sort((a, b) => b.runwayFt - a.runwayFt)
        .slice(0, Math.max(1, Math.min(80, Number(most) || 30)))
        .map(({ ident, name, lat, lon, runwayFt }) => ({ ident, name, lat, lon, runwayFt }))
    }
  }
  // What the tablet's map draws under and over the route. Each file is read the first time it is wanted.
  if (tabletCalls) {
    const resource = <T>(name: string) => {
      let kept: T | null = null
      return () => (kept ??= JSON.parse(readFileSync(join(app.getAppPath(), 'resources', name), 'utf8')) as T)
    }
    const basemap = resource<Basemap>('basemap.json')
    const places = resource<PlaceRow[]>('places.json')
    const airspace = resource<AirspaceRow[]>('airspace.json')
    const boundsOf = (asked: unknown): Bounds | null => {
      const box = (asked ?? {}) as Record<string, unknown>
      const bounds = { south: Number(box.south), west: Number(box.west), north: Number(box.north), east: Number(box.east) }
      return Object.values(bounds).every(Number.isFinite) ? bounds : null
    }
    const zoomOf = (asked: unknown) => Math.max(0, Math.min(12, Math.round(Number(asked)) || 0))
    tabletCalls.tabletBasemapIn = (asked: unknown, zoom: unknown): BasemapView | null => {
      const bounds = boundsOf(asked)
      return bounds ? { ...basemapIn(basemap(), bounds, zoomOf(zoom)), towns: townsIn(places(), bounds, zoomOf(zoom), 14) } : null
    }
    tabletCalls.tabletAirspaceIn = (asked: unknown, zoom: unknown) => {
      const bounds = boundsOf(asked)
      return bounds ? airspaceIn(airspace(), bounds, zoomOf(zoom)) : []
    }
    // The airspace a leg crosses and the winds along it, for the side view.
    tabletCalls.tabletLegExtras = async (journeyId: unknown, legId: unknown): Promise<LegExtras | null> => {
      const leg = journeys
        .list()
        .find((journey) => journey.id === journeyId)
        ?.legs.find((candidate) => candidate.id === legId)
      if (!leg) return null
      const route = [leg.from, ...(leg.vorRoute ?? []), leg.to]
      const spots = alongRoute(route, Math.max(20, leg.distanceNm / 6))
      const columns = weatherOn() ? await Promise.all(spots.map((spot) => soon(weather.aloft(spot.lat, spot.lon)))) : []
      const winds = spots.flatMap((spot, i) => (columns[i] ? [{ alongNm: spot.alongNm, levels: columns[i]!.levels }] : []))
      return { airspace: airspaceAlong(airspace(), route), winds: winds.length ? winds : null }
    }
    // Map pictures, fetched here so the tablet only ever talks to this computer. Kept in memory for a while.
    const tiles = new Map<string, { at: number; value: Promise<string | null> }>()
    let radarFrame: { at: number; path: Promise<string | null> } | null = null
    const picture = async (url: string): Promise<string | null> => {
      const response = await fetch(url, { signal: AbortSignal.timeout(8000) })
      if (!response.ok) return null
      return `data:image/png;base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`
    }
    // Elevation comes as heights packed into a picture. It is colored and shaded here, so the map only shows it:
    // the sim's tablet browser can't work on a picture's pixels itself.
    const ground = async (zoom: number, column: number, row: number): Promise<string | null> => {
      const response = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${column}/${row}.png`, { signal: AbortSignal.timeout(8000) })
      if (!response.ok) return null
      const heights = nativeImage.createFromBuffer(Buffer.from(await response.arrayBuffer()))
      const { width, height } = heights.getSize()
      if (width === 0 || width !== height) return null
      const pixels = heights.toBitmap()
      tintTerrain(pixels, width, tileMetersPerPixel(zoom, row), 'bgra')
      return `data:image/png;base64,${nativeImage.createFromBitmap(pixels, { width, height }).toPNG().toString('base64')}`
    }
    const latestRadar = () => {
      if (!radarFrame || Date.now() - radarFrame.at > 5 * 60_000) {
        const path = fetch('https://api.rainviewer.com/public/weather-maps.json', { signal: AbortSignal.timeout(8000) })
          .then((response) => response.json() as Promise<{ host?: string; radar?: { past?: { path?: string }[] } }>)
          .then((maps) => (maps.host && maps.radar?.past?.length ? `${maps.host}${maps.radar.past[maps.radar.past.length - 1].path}` : null))
          .catch(() => null)
        radarFrame = { at: Date.now(), path }
      }
      return radarFrame.path
    }
    tabletCalls.tabletTile = (kind: unknown, z: unknown, x: unknown, y: unknown) => {
      const [zoom, column, row] = [z, x, y].map((value) => Math.round(Number(value)))
      const count = Math.pow(2, zoom)
      if (!(zoom >= 0 && zoom <= 12 && column >= 0 && column < count && row >= 0 && row < count)) return null
      if (kind !== 'terrain' && kind !== 'radar') return null
      if (kind === 'radar' && (!weatherOn() || zoom > 7)) return null
      const key = `${kind}/${zoom}/${column}/${row}`
      const known = tiles.get(key)
      if (known && Date.now() - known.at < (kind === 'radar' ? 5 * 60_000 : 24 * 3_600_000)) return known.value
      const value = kind === 'terrain' ? ground(zoom, column, row) : latestRadar().then((frame) => (frame ? picture(`${frame}/256/${zoom}/${column}/${row}/2/1_1.png`) : null))
      const kept = value.catch(() => null)
      if (tiles.size > 600) tiles.clear()
      tiles.set(key, { at: Date.now(), value: kept })
      // A picture that didn't come is asked for again next time.
      void kept.then((got) => got === null && tiles.get(key)?.value === kept && tiles.delete(key))
      return kept
    }
  }
  // The window asks for the same map data the tablet does.
  ipcMain.handle('efb:call', (_event, method: string, args: unknown[]) => {
    const answer = typeof method === 'string' && method.startsWith('tablet') && Object.prototype.hasOwnProperty.call(tabletCalls, method) ? tabletCalls[method] : null
    if (!answer) throw new Error('Journeys does not know that request.')
    return answer(...(Array.isArray(args) ? args : []))
  })
  ipcMain.handle('logbook:delete', (_event, flightId: string) => {
    const flight = logbook.flightsByIds([flightId])[0]
    if (!flight) return
    if (flight.status === 'in-progress') throw new Error("This flight is still being recorded. Delete it once it's finished.")
    // A flight that carried passengers or cargo stays: their fare and the pilot's name are built on it.
    const keep = carryIfAny()?.whyKeepFlight(flightId)
    if (keep) throw new Error(keep)
    // The aircraft's latest flight moved it: without that flight, it's back where it set off from.
    const aircraft = flight.aircraft
    if (aircraft && logbook.flightsFor(aircraft.title, aircraft.livery, 1)[0]?.id === flightId) {
      const key = airframeKey(aircraft.title, aircraft.livery)
      airframes.forgetParkedSince(key, flight.takeoffAt ?? flight.startedAt)
      tracker.forget(key)
    }
    logbook.deleteFlight(flightId)
    journal.forgetFlight(flightId)
    carryIfAny()?.forgetFlight(flightId)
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
  // Real-world weather, fetched only while the setting is on. Each request gives up after a few seconds.
  const weather = new WeatherService(async (url) => {
    const response = await net.fetch(url, { headers: { 'User-Agent': `Journeys/${app.getVersion()} (flight simulator companion app)` }, signal: AbortSignal.timeout(8000) })
    if (!response.ok) throw new Error(`The weather service answered ${response.status}.`)
    // No reports in an area comes back as an empty answer.
    const body = await response.text()
    return body.trim() ? JSON.parse(body) : []
  })
  const weatherOn = () => airframes.settings.weather !== false
  registerNavCalls(tabletCalls, journeys.airports)
  registerAirportInfoCalls(tabletCalls, {
    airports: journeys.airports,
    weather,
    weatherOn,
    simWind: () => {
      const sample = sim.status.connected && lastSample && Date.now() - lastSample.t < 60_000 ? lastSample : null
      return sample ? { fromTrue: sample.windDirTrue, kts: sample.windKts } : null
    }
  })
  // Who is controlling on VATSIM, asked for only while the setting is on. Only the list of who is online and the
  // community's files of airspace outlines are fetched; nothing about the player or the flight is sent.
  const vatsim = new VatsimService(join(app.getPath('userData'), 'vatsim'), (url) =>
    net.fetch(url, { headers: { 'User-Agent': `Journeys/${app.getVersion()} (flight simulator companion app)` }, signal: AbortSignal.timeout(20_000) })
  )
  const vatsimOn = () => airframes.settings.vatsim === true
  tabletCalls.tabletVatsimIn = async (asked: unknown, zoom: unknown): Promise<VatsimMapView> => {
    if (!vatsimOn()) return { state: 'off', areas: [], fields: [] }
    const box = (asked ?? {}) as Record<string, unknown>
    const bounds = { south: Number(box.south), west: Number(box.west), north: Number(box.north), east: Number(box.east) }
    const { state, picture } = await vatsim.picture()
    if (!picture || !Object.values(bounds).every(Number.isFinite)) return { state, areas: [], fields: [] }
    return { state, ...vatsimIn(picture, bounds, Math.max(0, Math.min(12, Math.round(Number(zoom)) || 0))) }
  }
  tabletCalls.tabletVatsimAt = async (asked: unknown): Promise<VatsimAtAirport> => {
    if (!vatsimOn()) return { state: 'off', at: null, stations: [] }
    const airport = typeof asked === 'string' && /^[A-Za-z0-9-]{2,8}$/.test(asked.trim()) ? journeys.airports.get(asked.trim().toUpperCase()) : undefined
    const { state, picture } = await vatsim.picture()
    return { state, at: picture?.at ?? null, stations: picture && airport ? vatsimAt(picture, airport) : [] }
  }
  /** The answer if it comes in time, and null if it is late or fails: weather never holds anything else up. */
  const soon = <T>(work: Promise<T>, ms = 4000): Promise<T | null> => Promise.race([work.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))])
  ipcMain.handle('weather:here', async () => {
    const sample = sim.status.connected && lastSample && Date.now() - lastSample.t < 60_000 ? lastSample : null
    if (!weatherOn() || !sample || sample.lat == null || sample.lon == null) return null
    return weather.near(sample.lat, sample.lon, true)
  })
  ipcMain.handle('weather:airport', async (_event, ident: string) => {
    const airport = journeys.airports.get(String(ident))
    if (!weatherOn() || !airport) return null
    return weather.airport(airport)
  })
  // The one change to a Journey the tablet in the sim can make: the cruise altitude of a leg.
  tabletCalls.tabletSetCruise = (journeyId: unknown, from: unknown, to: unknown, cruiseFt: unknown) => {
    if (typeof journeyId !== 'string' || typeof from !== 'string' || typeof to !== 'string') throw new Error('Journeys does not know that leg.')
    if (cruiseFt !== null && typeof cruiseFt !== 'number') throw new Error('That altitude is not a number.')
    journeys.edit(journeyId, { kind: 'cruise', from, to, cruiseFt })
    return true
  }
  // The flight options for a leg (altitude, speed, fuel, who and what is aboard, departure time). Values are checked
  // and kept in range where they are applied.
  const PLAN_OPTIONS = ['cruiseFt', 'tasKts', 'fuelGal', 'people', 'peopleLb', 'cargoLb', 'departMin', 'aircraft', 'alternate']
  tabletCalls.tabletSetPlan = (journeyId: unknown, from: unknown, to: unknown, changes: unknown) => {
    if (typeof journeyId !== 'string' || typeof from !== 'string' || typeof to !== 'string') throw new Error('Journeys does not know that leg.')
    if (!changes || typeof changes !== 'object') throw new Error('Nothing to change.')
    const known: Record<string, unknown> = {}
    for (const key of PLAN_OPTIONS) if (key in changes) known[key] = (changes as Record<string, unknown>)[key]
    journeys.edit(journeyId, { kind: 'plan', from, to, changes: known })
    return true
  }
  // Airports by ident or name, for the tablet's search fields.
  tabletCalls.tabletAirportSearch = (text: unknown) => (typeof text === 'string' && text.trim().length >= 2 ? journeys.airports.search(text.trim().slice(0, 40)).slice(0, 25) : [])
  // Changes to one leg's own route between its two airports. The stops of a Journey are not changed from here.
  tabletCalls.tabletEditRoute = (journeyId: unknown, edit: unknown) => {
    const kind = edit && typeof edit === 'object' ? (edit as { kind?: unknown }).kind : null
    if (typeof journeyId !== 'string' || typeof kind !== 'string' || kind.indexOf('radio-') !== 0) throw new Error('Journeys does not know that change.')
    journeys.edit(journeyId, edit as RouteEdit)
    return true
  }
  // The sim's own waypoints, stations and airways, read once and kept, and routes worked out over them.
  const navdata = new Navdata(join(app.getPath('userData'), 'navdata'), () => !process.env.JOURNEYS_NO_SIM && sim.status.connected)
  // The screens in the sim are the ones it loaded as it started, so they ask which version the app is at now.
  tabletCalls.tabletVersion = () => app.getVersion()
  tabletCalls.tabletNavdataState = () => navdata.state()
  tabletCalls.tabletAirportFrequencies = (ident: unknown) =>
    typeof ident === 'string' && /^[A-Za-z0-9-]{2,8}$/.test(ident) ? navdata.airportFrequencies(ident.toUpperCase()) : null
  tabletCalls.tabletAutoroute = async (
    journeyId: unknown,
    from: unknown,
    to: unknown,
    mode: unknown
  ): Promise<{ ok: true; route: string; distanceNm: number } | { ok: false; reason: string }> => {
    if (typeof journeyId !== 'string' || typeof from !== 'string' || typeof to !== 'string') throw new Error('Journeys does not know that leg.')
    const choice = AUTOROUTE_MODES.find((candidate) => candidate.mode === mode)
    if (!choice) throw new Error('Journeys does not know that kind of route.')
    const journey = journeys.get(journeyId)
    const leg = journey.legs.find((candidate) => candidate.status === 'planned' && candidate.from.ident === from && candidate.to.ident === to)
    if (!leg) throw new Error(`${from} to ${to} isn't a flight you still have to fly.`)
    if (leg !== journey.legs.find((candidate) => candidate.status === 'planned')) throw new Error('Autoroute works on your next flight. This one comes later.')
    if (choice.mode === 'direct') {
      journeys.edit(journeyId, { kind: 'radio-direct', from, to })
      return { ok: true, route: `${from} ${to}`, distanceNm: leg.distanceNm }
    }
    let data = await navdata.around(leg.from, leg.to)
    if (!navdata.state().listed) {
      if (choice.needsSim) return { ok: false, reason: 'Start the sim once so Journeys can read its waypoints and airways. After that they are kept.' }
      // VOR to VOR can work from the stations Journeys carries itself.
      const points = new Map<string, NavPoint>()
      for (const vor of journeys.vors) {
        const kind = vor.type.indexOf('NDB') === 0 ? 'N' : 'V'
        const key = navKey(kind, vor.ident, vor.country)
        points.set(key, { key, ident: vor.ident, region: vor.country, kind, lat: vor.lat, lon: vor.lon, name: vor.name, freqKhz: vor.freqKhz, magVarDeg: vor.magVarDeg })
      }
      data = { points, links: [], complete: true }
    }
    const found = autoroute(leg.from, leg.to, choice.mode, data.points, data.links, { ndbs: journey.limits.useNdbs })
    if (!found.ok)
      return { ok: false, reason: data.complete ? found.reason : `${found.reason} The sim hasn't handed over every waypoint here yet; with the sim running, try again.` }
    const stations = found.points.map((point) => ({
      ident: point.ident,
      lat: point.lat,
      lon: point.lon,
      fix: {
        name: point.name,
        type: point.kind === 'W' ? ('FIX' as const) : point.kind === 'N' ? ('NDB' as const) : ('VOR' as const),
        freqMhz: (point.freqKhz ?? 0) / 1000,
        magVarDeg: point.magVarDeg,
        ...(point.airway ? { airway: point.airway } : {})
      }
    }))
    journeys.edit(journeyId, { kind: 'radio-set', from, to, stations })
    return { ok: true, route: routeString(from, found.points, to), distanceNm: found.distanceNm }
  }
  // The list of the world's waypoints is read the first time the sim is seen, and again when it is a month old.
  setInterval(() => {
    const state = navdata.state()
    if (sim.status.connected && !process.env.JOURNEYS_NO_SIM && !state.busy && (!state.listed || Date.now() - (state.readAt ?? 0) > 30 * 86_400_000)) void navdata.list(true)
  }, 60_000)
  // What the loaded aircraft holds now: fuel, who and what is in its seats and holds, and its own weights.
  tabletCalls.tabletAircraftLoad = async (): Promise<AircraftLoad | null> => {
    if (!sim.status.connected) return null
    const [stations, weights, limits] = await Promise.all([sim.readPayloadStations(TUNING.payload.maxStations), sim.readWeights(), sim.readWeightLimits()])
    const sample = lastSample && Date.now() - lastSample.t < 60_000 ? lastSample : null
    const fuelGal = sample && Number.isFinite(sample.fuelGal) ? Math.round(sample.fuelGal * 10) / 10 : null
    const fuelLbPerGal = fuelGal && weights.fuelLb ? weights.fuelLb / fuelGal : null
    return {
      aircraftName: tracker.currentKey ? splitAirframeKey(tracker.currentKey)[0] : null,
      fuelGal,
      ...loadFromStations(stations),
      hasStations: stations.length > 0,
      aircraft: weights.emptyLb && fuelLbPerGal ? { emptyLb: weights.emptyLb, maxGrossLb: limits.maxGrossLb ?? 0, fuelLbPerGal } : null
    }
  }
  ipcMain.handle('journeys:brief', async (_event, journeyId: string, legId: string) => {
    // The wind where the aircraft is now, if the sim is running; a rough guide for any leg.
    const sample = sim.status.connected && lastSample && Date.now() - lastSample.t < 60_000 ? lastSample : null
    const wind = sample ? { fromTrue: sample.windDirTrue, kts: sample.windKts } : null
    const leg = weatherOn()
      ? journeys
          .list()
          .find((journey) => journey.id === journeyId)
          ?.legs.find((candidate) => candidate.id === legId)
      : undefined
    if (!leg) return journeys.brief(journeyId, legId, wind)
    // The forecast wind over the middle of the leg, and what each end reports.
    const [aloft, from, to] = await Promise.all([
      soon(weather.aloft((leg.from.lat + leg.to.lat) / 2, (leg.from.lon + leg.to.lon) / 2)),
      soon(weather.airport(leg.from)),
      soon(weather.airport(leg.to))
    ])
    return journeys.brief(journeyId, legId, wind, { aloft, reports: { [leg.from.ident]: from, [leg.to.ident]: to } })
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
  const awayReason = (key: string, lat: number, lon: number) => (airframes.settings.noTeleport ? awayFromHome(homeOf(key), lat, lon) : null)

  let offer: RestoreOffer | null = null
  const tracker = new AirframeTracker(
    sim,
    airframes,
    () => airframes.settings,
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
    () => airframes.settings.noTeleport,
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
  const airportAt = (point: { lat: number; lon: number } | null) => (point ? journeys.airports.nearest(point.lat, point.lon, AT_AIRPORT_NM) : null)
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
    return logbook
      .flightsFor(title, livery)
      .filter(onMaps)
      .map((flight) => withPath(flight, POINTS_PER_AIRCRAFT_FLIGHT))
  })
  ipcMain.handle('logbook:atlas', (): Atlas => {
    const flights = logbook
      .listFlights(ATLAS_FLIGHTS)
      .filter(onMaps)
      .map((flight) => withPath(flight, POINTS_PER_ATLAS_FLIGHT))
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
  ipcMain.handle('airframes:current', () => (sim.status.connected ? tracker.currentKey : null))
  ipcMain.handle('airframes:history', (_event, key: string) => airframes.history(key))
  ipcMain.handle('airframes:save', async (_event, key: string, name: string) => airframes.saveManual(key, await tracker.captureNow(key), name))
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
    editionOf(app.getAppPath()),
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
  // Carrying passengers and cargo keeps everything in its own file, which isn't opened or created until the setting is first turned on.
  let carryService: CarryService | null = null
  const carrying = () => airframes.settings.carry === true
  /** Where an aircraft is: where the Hangar has it parked, or failing that where its last flight ended. */
  const whereIs = (key: string, parked: string | null | undefined): string | null => {
    if (parked) return parked
    const last = logbook.flightsFor(...splitAirframeKey(key), 1)[0]
    return last?.destination ? (journeys.airports.nearest(last.destination.lat, last.destination.lon, AT_AIRPORT_NM)?.ident ?? null) : null
  }
  const carry = () =>
    (carryService ??= new CarryService(join(userData, 'carrying.db'), {
      airports: journeys.airports,
      airframes: () =>
        airframes
          .list()
          .map((airframe) => ({ key: airframe.key, name: airframe.nickname ?? splitAirframeKey(airframe.key)[0], location: whereIs(airframe.key, airframe.location?.ident) })),
      flightsFor: (key) => logbook.flightsFor(...splitAirframeKey(key)),
      samples: (flightId) => logbook.samples(flightId),
      nextStops: () =>
        journeys
          .list()
          .filter((journey) => journey.status === 'active')
          .flatMap((journey) => {
            const leg = journey.legs.find((candidate) => candidate.status === 'planned')
            const ahead = journey.legs.filter((candidate) => candidate.status === 'planned').map((candidate) => candidate.to.ident)
            return leg ? [{ journeyId: journey.id, journeyName: journey.name, from: leg.from.ident, to: leg.to, ahead }] : []
          })
    }))
  /** For things that must hold even with the setting off, once there is anything recorded. */
  const carryIfAny = () => (carrying() || existsSync(join(userData, 'carrying.db')) ? carry() : null)
  const carryChanged = () => !window.isDestroyed() && window.webContents.send('carry:changed')
  app.on('will-quit', () => carryService?.close())
  const loadedKey = () => (sim.status.connected ? tracker.currentKey : null)
  // With the sim running and the aircraft standing on the ground, ask it what that aircraft can carry, now and then.
  let measured = { key: '', at: 0 }
  const measureLoaded = async (): Promise<void> => {
    const key = loadedKey()
    const sample = lastSample && Date.now() - lastSample.t < 10_000 ? lastSample : null
    if (!key || !sample || !sample.onGround || sample.gsKts > TUNING.payload.stoppedKts || (measured.key === key && Date.now() - measured.at < TUNING.capacity.everyMs)) return
    measured = { key, at: Date.now() }
    try {
      const [stations, weights, limits] = await Promise.all([sim.readPayloadStations(TUNING.payload.maxStations), sim.readWeights(), sim.readWeightLimits()])
      // The aircraft may have been changed while the sim was answering.
      if (loadedKey() === key) carry().measure(key, { stations, emptyLb: weights.emptyLb, fuelLb: weights.fuelLb, ...limits })
    } catch {
      // The sim went away mid-read. The last reading stands.
    }
  }
  ipcMain.handle('carry:view', async (_event, key?: string | null) => {
    if (!carrying()) return null
    await measureLoaded()
    return carry().view(key ?? loadedKey())
  })
  ipcMain.handle('carry:books', () => carry().books())
  ipcMain.handle('carry:setType', (_event, key: string, typeId: string) => {
    carry().setAircraftType(String(key), String(typeId))
    return carry().view(key)
  })
  ipcMain.handle('carry:take', (_event, jobId: string, key: string) => {
    carry().take(String(jobId), String(key))
    return carry().view(key)
  })
  ipcMain.handle('carry:letOff', (_event, partyId: string, key?: string | null) => {
    carry().letOff(String(partyId))
    return carry().view(key ?? loadedKey())
  })
  ipcMain.handle('carry:setPilotWeight', (_event, pilotLb: number, key?: string | null) => {
    carry().setPilotWeight(Number(pilotLb))
    return carry().view(key ?? loadedKey())
  })
  ipcMain.handle('carry:account', (_event, flightIds: string[]) => (carrying() ? carry().account(Array.isArray(flightIds) ? flightIds.map(String) : []) : null))
  ipcMain.handle('carry:carriedOn', (_event, flightId: string) => (carrying() ? carry().carriedOn(String(flightId)) : []))
  // Putting the parties with an aircraft into it in the sim, or only reading what is on board.
  const withLoad = async <T>(key: string, work: (load: { passengers: number; cargoLb: number }) => Promise<T>): Promise<T> => {
    const load = carry().loadFor(key)
    if (!load) throw new Error('Nobody is waiting with this aircraft, so there is nothing to load.')
    const sample = sim.status.connected && lastSample && Date.now() - lastSample.t < 10_000 ? lastSample : null
    // Asked of the sim now: the aircraft may have been changed since it was last looked at.
    const loaded = sim.status.connected ? await tracker.confirmAircraft() : null
    const reason = whyNotLoad({
      connected: sim.status.connected,
      loadedKey: loaded,
      aircraftKey: key,
      aircraftName: load.name,
      onGround: sample ? Boolean(sample.onGround) : null,
      gsKts: sample ? sample.gsKts : null
    })
    if (reason) throw new Error(reason)
    return work(load)
  }
  ipcMain.handle('carry:load', (_event, key: string) => withLoad(String(key), (load) => loadPayload(payloadPort(sim), load, undefined, carry().carrier().pilotLb)))
  ipcMain.handle('carry:checkLoad', (_event, key: string) => withLoad(String(key), (load) => checkPayload(payloadPort(sim), load, carry().carrier().pilotLb)))
  // How the people aboard are finding the flight that is going on now.
  ipcMain.handle('carry:cabin', () => {
    if (!carrying()) return null
    const flight = logbook.listFlights(3).find((candidate) => candidate.status === 'in-progress')
    if (!flight) return null
    const origin = flight.startedAirborne || !flight.origin ? null : journeys.airports.nearest(flight.origin.lat, flight.origin.lon, AT_AIRPORT_NM)
    if (flight.startedAirborne) return null
    return carry().cabin(loadedKey(), origin?.ident ?? null, logbook.samples(flight.id), flight.landings, flight.extras?.aircraftClass ?? 'unknown')
  })

  ipcMain.handle('settings:get', () => airframes.settings)
  // The tablet app in the sim: copied there and kept current while its setting is on, and answered while Journeys runs.
  let efbState: EfbInstallState = { state: 'off', folder: null }
  let tabletThisRun: 'installed' | 'updated' | undefined
  const syncTablet = () => {
    const on = airframes.settings.efbInstall !== false
    efbState = on ? syncEfb() : { state: 'off', folder: null }
    if (efbState.state === 'installed' || efbState.state === 'updated') tabletThisRun = efbState.state
    if (on && tabletThisRun) efbState = { ...efbState, thisRun: tabletThisRun }
    if (efbState.state === 'failed') console.error('[tablet] could not copy the tablet app:', efbState.message)
    setTabletLink(on)
    return efbState
  }
  syncTablet()
  ipcMain.handle('efb:installState', () => syncTablet())
  // Other devices on the same network, only while the player has that on. They may make the calls the sim's tablet may.
  // Left by versions that asked other devices for a code.
  rmSync(join(userData, 'network.json'), { force: true })
  const lan = new LanServer(tabletCalls, () => {
    const folder = carriedPackage()
    return folder ? join(folder, 'html_ui', 'efb_ui', 'efb_apps', 'JourneysApp') : null
  })
  const syncLan = () => (airframes.settings.lanAccess === true ? lan.start() : Promise.resolve(lan.stop()))
  void syncLan()
  app.on('will-quit', () => lan.stop())
  ipcMain.handle('lan:state', () => syncLan())
  ipcMain.handle('settings:update', async (_event, changes: Partial<Settings>) => {
    if (changes.descent) checkDescent({ ...airframes.settings.descent, ...changes.descent })
    const settings = airframes.updateSettings(changes)
    if ('shareWithAssistants' in changes) await syncAssistantEndpoint()
    if ('efbInstall' in changes) syncTablet()
    if ('lanAccess' in changes) await syncLan()
    return settings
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
  // Ground track and the sim's clock, read every couple of seconds while the sim is running.
  let nav: { trackTrue: number | null; zuluSec: number | null; localSec: number | null; t: number } | null = null
  setInterval(() => {
    if (!sim.status.connected) return
    sim.readNav().then(
      (read) => (nav = { ...read, t: Date.now() }),
      () => undefined
    )
  }, 2000)
  const minutes = (seconds: number | null | undefined) => (typeof seconds === 'number' ? Math.floor(seconds / 60) % 1440 : null)
  ipcMain.handle('sim:live', (): LiveSim => {
    const fresh = sim.status.connected && nav && Date.now() - nav.t < 10_000 ? nav : null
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
      // Track means nothing while parked or taxiing slowly.
      trackTrue: sample && !sample.onGround && sample.gsKts > 20 ? (fresh?.trackTrue ?? null) : null,
      simLocalMin: minutes(fresh?.localSec),
      simZuluMin: minutes(fresh?.zuluSec),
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
        // What kind of aircraft it is, kept with the flight for later checks. Only carrying passengers and cargo reads it.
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
      // Only with carrying passengers and cargo turned on: what the flight cost and earned, and who it carried.
      if (carrying()) {
        try {
          if (carry().recordFlight(output.flight, tracker.currentKey)) carryChanged()
        } catch (error) {
          console.error('Could not work out the flight for passengers and cargo:', error)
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
