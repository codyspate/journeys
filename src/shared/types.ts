import type { LanState } from './lan'
import type { LegBrief } from './brief'
import type { WeatherNear } from './weather'
import type { JourneySummary } from './summary'
import type { Books, CabinReading, CarryView, FlightsAccount, PayloadReport } from './carry'
import type { AirframeRecord, AirframeSave, EfbInstallState, LiveSim, RestoreOffer, Settings, UntrackedFlight } from './airframe'
import type { Airport, CreateJourneyInput, Journey, JourneySettings, Place, PlaceKind, ReachOptions, RouteEdit, TopOfDescent } from './journey'
import type { AircraftFlight, Atlas, FlightJournal, FlightPhoto, LogbookFlight, PhotoSettings, TrackPoint } from './logbook'

/** Where the app stands with updates. `current` is the running version. */
export type UpdateState =
  | { kind: 'development' | 'idle' | 'checking' | 'up-to-date'; current: string }
  | { kind: 'downloading'; current: string; version: string }
  | { kind: 'ready'; current: string; version: string; notes: string | null }
  | { kind: 'error'; current: string; message: string }
  /** A copy that doesn't download updates itself: a newer version is out, to be fetched from where this one came from. */
  | { kind: 'available'; current: string; version: string; where: string; url: string | null }

/** What a backup folder holds, from its description file. */
export interface BackupManifest {
  app: 'Journeys'
  version: number
  createdAt: string
  flights: number
  journeys: number
  aircraft: number
  /** True when the backup holds passengers and cargo records. Missing from backups made before they existed. */
  carrying?: boolean
}

export const CATEGORIES = ['position', 'fuel', 'controls', 'electrical', 'lights', 'custom'] as const
export type Category = (typeof CATEGORIES)[number]

export type RestoreMethod = { kind: 'position' } | { kind: 'set' } | { kind: 'toggle'; event: string; value?: number } | { kind: 'value-event'; event: string }

export interface StateVar {
  id: string
  label: string
  simvar: string
  unit: string
  category: Category
  /** Lower phases are restored first, so power comes up before what depends on it. */
  phase: number
  restore: RestoreMethod
  tolerance: number
  /** Compare with 360 degree wraparound. */
  angular?: boolean
  /** 1-based engine number. Skipped when the aircraft has fewer engines. */
  engine?: number
}

export type StateValues = Record<string, number | null>

export interface AircraftInfo {
  title: string
  livery: string
  atcId: string
}

export interface Snapshot {
  id: string
  name: string
  capturedAt: string
  aircraft: AircraftInfo
  profileId: string
  engineCount: number
  /** False if the aircraft was moving or airborne at capture. */
  parked: boolean
  values: StateValues
}

export type PositionMethod = 'initposition' | 'simvars'

export interface RestoreOptions {
  categories: Category[]
  positionMethod: PositionMethod
}

export type RowStatus = 'restored' | 'mismatch' | 'unavailable' | 'skipped'

export interface ReportRow {
  id: string
  label: string
  category: Category
  target: number | null
  actual: number | null
  status: RowStatus
}

export interface RestoreReport {
  positionMethod: PositionMethod | null
  durationMs: number
  rows: ReportRow[]
  warnings: string[]
}

export interface SimStatus {
  connected: boolean
  simName: string | null
}

export interface JourneysApi {
  /** Where the loaded aircraft is right now. */
  liveSim(): Promise<LiveSim>
  /** Unpauses the sim after the descent pause. */
  resumeSim(): Promise<void>
  onStatus(listener: (status: SimStatus) => void): () => void
  listFlights(): Promise<LogbookFlight[]>
  /** Removes a finished flight, its track, note and photos, and takes it off any Journey it was a leg of. */
  deleteFlight(flightId: string): Promise<void>
  flightTrack(flightId: string): Promise<TrackPoint[]>
  /** Every logged flight, and the airports and countries they reached. */
  atlas(): Promise<Atlas>
  flightNote(flightId: string): Promise<string>
  /** A blank note removes it. Returns the note as saved. */
  setFlightNote(flightId: string, text: string): Promise<string>
  flightPhotos(flightId: string): Promise<FlightPhoto[]>
  flightJournals(flightIds: string[]): Promise<Record<string, FlightJournal>>
  /** Asks the player to pick images, then attaches them. */
  addFlightPhotos(flightId: string): Promise<FlightPhoto[]>
  deleteFlightPhoto(id: string): Promise<void>
  photoSettings(): Promise<PhotoSettings>
  updatePhotoSettings(changes: Partial<PhotoSettings>): Promise<PhotoSettings>
  /** Asks the player to pick a folder. null if they cancel. */
  choosePhotoFolder(): Promise<string | null>
  /** Screenshots were attached to a flight after it ended. */
  onPhotosAdded(listener: (flightId: string) => void): () => void
  searchAirports(query: string): Promise<Airport[]>
  listJourneys(): Promise<Journey[]>
  /** A planned leg's kneeboard, with winds aloft and airport weather when they can be fetched, and the wind at the aircraft now. */
  legBrief(journeyId: string, legId: string): Promise<LegBrief>
  /** The latest report with an altimeter from the airport closest to the aircraft. null with weather off, the sim not running, or none near. */
  weatherHere(): Promise<WeatherNear | null>
  /** An airport's latest weather report, or the closest reporting airport's. null with weather off or none near. */
  airportWeather(ident: string): Promise<WeatherNear | null>
  /** A finished Journey looked back on: totals, highlights and a few lighter comparisons. */
  journeySummary(journeyId: string): Promise<JourneySummary>
  /** Whether AI assistants can connect right now, and what an MCP client needs to start the Journeys server. */
  assistantSetup(): Promise<{ running: boolean; script: string; node: string; userData: string }>
  /** Asks where to save, then writes a dated backup folder there. null if the player cancels. */
  writeBackup(): Promise<{ folder: string; manifest: BackupManifest } | null>
  /** Asks for a backup folder and describes it, without changing anything. */
  chooseBackup(): Promise<{ folder: string; manifest: BackupManifest } | null>
  /** Restarts the app with the backup in place, setting the current data aside. */
  restoreBackup(folder: string): Promise<void>
  updateState(): Promise<UpdateState>
  checkForUpdates(): Promise<UpdateState>
  /** Restarts into a downloaded update. Refused while a flight is being recorded. */
  installUpdate(): Promise<void>
  onUpdateState(listener: (state: UpdateState) => void): () => void
  /** Where the data from before the last restore was set aside, if this start applied one. */
  restoredFrom(): Promise<string | null>
  listPlaces(): Promise<Place[]>
  /** Pins an airport, or changes how an already pinned one is marked. */
  addPlace(ident: string, kind: PlaceKind, note: string): Promise<Place>
  removePlace(id: string): Promise<void>
  createJourney(input: CreateJourneyInput): Promise<Journey>
  openJourney(id: string): Promise<Journey>
  updateJourneySettings(id: string, settings: JourneySettings): Promise<Journey>
  editRoute(id: string, edit: RouteEdit): Promise<Journey>
  renameJourney(id: string, name: string): Promise<Journey>
  deleteJourney(id: string): Promise<void>
  onReach(listener: (reach: ReachOptions) => void): () => void
  onJourneyUpdated(listener: (journey: Journey) => void): () => void
  /** Journeys paused the sim ahead of top of descent. */
  onDescentPause(listener: (tod: TopOfDescent) => void): () => void
  listAirframes(): Promise<AirframeRecord[]>
  renameAirframe(key: string, nickname: string): Promise<AirframeRecord>
  deleteAirframe(key: string): Promise<void>
  /** The key of the aircraft loaded in the sim, if known. */
  loadedAirframe(): Promise<string | null>
  /** Every recorded flight in this aircraft, with its path. */
  airframeFlights(key: string): Promise<AircraftFlight[]>
  airframeHistory(key: string): Promise<AirframeSave[]>
  saveAirframe(key: string, name: string): Promise<AirframeSave>
  /** Restores the aircraft's current save, or one from its history. */
  restoreAirframe(key: string, saveId: string | null, options: RestoreOptions | null): Promise<RestoreReport>
  renameAirframeSave(id: string, name: string): Promise<AirframeSave>
  /** Returns the aircraft as it now stands, or null once it has no saves left. */
  deleteAirframeSave(id: string): Promise<AirframeRecord | null>
  /** Everything the Passengers and cargo page shows, for one Hangar aircraft: the one named, or the one in the sim. null with the setting off. */
  carryView(airframeKey?: string | null): Promise<CarryView | null>
  /** The ledger behind the balance: statements and the latest entries. */
  carryBooks(): Promise<Books>
  /** Says what kind of aircraft a Hangar aircraft is, so the app knows what it can carry. */
  setCarryType(airframeKey: string, typeId: string): Promise<CarryView>
  /** Agrees to carry what is on offer, in a Hangar aircraft parked where the offer is. */
  takeParty(jobId: string, airframeKey: string): Promise<CarryView>
  /** Lets a party off where they are, or gives up on one never flown. */
  letPartyOff(partyId: string, airframeKey?: string | null): Promise<CarryView>
  /** What the pilot weighs, used when loading any aircraft and checking any flight's load. */
  setPilotWeight(pilotLb: number, airframeKey?: string | null): Promise<CarryView>
  /** Sets the loaded aircraft's payload stations to match the parties with it, and reports what the sim reads back. */
  loadParties(airframeKey: string): Promise<PayloadReport>
  /** Reads what is on board and says whether it is enough for the parties with the aircraft. Changes nothing. */
  checkPartyLoad(airframeKey: string): Promise<PayloadReport>
  /** How the people and cargo aboard are finding the flight going on now. null when nobody is aboard. */
  cabinReading(): Promise<CabinReading | null>
  /** What a set of flights earned and cost, for a Journey. null with the setting off. */
  flightsAccount(flightIds: string[]): Promise<FlightsAccount | null>
  /** Who a flight carried, a sentence each. Empty with the setting off. */
  carriedOn(flightId: string): Promise<string[]>
  /** Fires when a flight was worked out, so money, parties and reputation may have changed. */
  onCarryChanged(listener: () => void): () => void
  getSettings(): Promise<Settings>
  updateSettings(changes: Partial<Settings>): Promise<Settings>
  getOffer(): Promise<RestoreOffer | null>
  acceptOffer(): Promise<RestoreReport>
  declineOffer(): Promise<void>
  onOffer(listener: (offer: RestoreOffer | null) => void): () => void
  /** A flight isn't being logged because No teleport is on and the aircraft is elsewhere; null clears it. */
  onUntracked(listener: (untracked: UntrackedFlight | null) => void): () => void
  /** What the shared screens ask for in the window, by the same names the sim's tablet uses. */
  efbCall(method: string, args: unknown[]): Promise<unknown>
  /** The tablet app in the sim: whether it is installed and current. Looks again, and copies it when the setting is on. */
  efbInstallState(): Promise<EfbInstallState>
  /** Journeys on other devices on this network: whether it is listening, where, and the code to give. */
  lanState(): Promise<LanState>
}
