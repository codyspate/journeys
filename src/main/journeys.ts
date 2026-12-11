import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync } from 'node:zlib'
import { AirportIndex, airportsFromRows, type AirportRow } from '../core/airports'
import { applyFlight, createJourney, editRoute, reachOptions, reflow, updateSettings, withoutFlight } from '../core/planner'
import { BurnMeter } from '../core/burn'
import { type BriefSources, legBrief, type Town, type TownRow, townsFromRows } from '../core/legBrief'
import { TerrainGrid } from '../core/terrain'
import { type VorRow, vorsFromRows } from '../core/vor'
import type { DescentTarget } from '../core/descent'
import { type CreateJourneyInput, type Journey, type JourneySettings, NO_LIMITS, type ReachOptions, type RouteEdit, type RouteLimits, type Vor } from '../shared/journey'
import type { LegBrief, Wind } from '../shared/brief'
import type { LogbookFlight, TelemetrySample } from '../shared/logbook'

const REACH_INTERVAL_MS = 10_000

// A Journey is its departure, its stops and its destination. It doesn't work out a route between stops any more:
// waypoints come only from Autoroute or Edit on the next flight. So the old setting for that is always off.
const noRouting = <T extends { limits?: RouteLimits }>(value: T): T => (value.limits ? { ...value, limits: { ...value.limits, vorRoutes: false } } : value)

// Older Journeys have no avoid list or route limits.
const parseJourney = (data: unknown): Journey => {
  const journey = JSON.parse(String(data)) as Partial<Journey>
  return {
    ...journey,
    avoid: journey.avoid ?? [],
    limits: { ...NO_LIMITS, ...journey.limits, vorRoutes: false }
  } as Journey
}

function loadVors(path: string): Vor[] {
  try {
    return vorsFromRows(JSON.parse(readFileSync(path, 'utf8')) as VorRow[])
  } catch (e) {
    console.warn('VOR data unavailable; radio navigation routes are off.', e)
    return []
  }
}

function loadTowns(path: string): Town[] {
  try {
    return townsFromRows(JSON.parse(readFileSync(path, 'utf8')) as TownRow[])
  } catch (e) {
    console.warn('Town data unavailable; nav logs will only use airports as checkpoints.', e)
    return []
  }
}

function loadTerrain(path: string): TerrainGrid | undefined {
  try {
    return TerrainGrid.fromBytes(gunzipSync(readFileSync(path)))
  } catch (e) {
    console.warn('Terrain data unavailable; planning without it.', e)
    return undefined
  }
}

export class JourneyService {
  readonly airports: AirportIndex
  readonly terrain: TerrainGrid | undefined
  readonly vors: Vor[]
  private towns: Town[] | null = null
  private readonly db: DatabaseSync
  private readonly burn = new BurnMeter()
  private lastReachAt = 0

  constructor(
    databasePath: string,
    airportsPath: string,
    terrainPath: string,
    navaidsPath: string,
    private readonly townsPath: string
  ) {
    this.airports = new AirportIndex(airportsFromRows(JSON.parse(readFileSync(airportsPath, 'utf8')) as AirportRow[]))
    this.terrain = loadTerrain(terrainPath)
    this.vors = loadVors(navaidsPath)
    mkdirSync(dirname(databasePath), { recursive: true })
    this.db = new DatabaseSync(databasePath)
    this.db.exec(`
      PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS journeys (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, data TEXT NOT NULL);
    `)
  }

  list(): Journey[] {
    return this.db
      .prepare('SELECT data FROM journeys ORDER BY created_at DESC')
      .all()
      .map((row) => parseJourney(row.data))
  }

  get(id: string): Journey {
    const row = this.db.prepare('SELECT data FROM journeys WHERE id = ?').get(id)
    if (!row) throw new Error('That Journey no longer exists.')
    return parseJourney(row.data)
  }

  private save(journey: Journey): Journey {
    this.db
      .prepare(
        `INSERT INTO journeys (id, created_at, data) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET data = excluded.data`
      )
      .run(journey.id, journey.createdAt, JSON.stringify(journey))
    return journey
  }

  private current(): Journey | null {
    return (
      this.list()
        .filter((j) => j.status === 'active')
        .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0] ?? null
    )
  }

  create(input: CreateJourneyInput): Journey {
    return this.save(createJourney(noRouting(input), this.airports, randomUUID(), Date.now(), this.terrain, this.vors))
  }

  /** Opening also refreshes the plan, so Journeys made before terrain data existed get it. */
  open(id: string): Journey {
    const journey = this.get(id)
    const refreshed = journey.status === 'active' ? reflow(journey, this.airports.all, this.terrain, this.vors) : journey
    return this.save({ ...refreshed, lastOpenedAt: Date.now() })
  }

  updateSettings(id: string, settings: JourneySettings): Journey {
    return this.save(updateSettings(this.get(id), noRouting(settings), this.airports.all, this.terrain, this.vors))
  }

  edit(id: string, edit: RouteEdit): Journey {
    return this.save(editRoute(this.get(id), edit, this.airports, this.terrain, this.vors))
  }

  /** A blank name goes back to the default "KSAN to KBOS" form. */
  rename(id: string, name: string): Journey {
    const journey = this.get(id)
    return this.save({ ...journey, name: name.trim() || `${journey.origin.ident} to ${journey.destination.ident}` })
  }

  /** Flights stay in the logbook; only the plan is removed. */
  delete(id: string): void {
    this.get(id)
    this.db.prepare('DELETE FROM journeys WHERE id = ?').run(id)
  }

  /** Takes a flight deleted from the logbook off every Journey it was a leg of, and returns the Journeys changed. */
  forgetFlight(flightId: string): Journey[] {
    return this.list().flatMap((journey) => {
      const updated = withoutFlight(journey, flightId, this.airports.all, this.terrain, this.vors)
      return updated ? [this.save(updated)] : []
    })
  }

  /** Attaches a finished flight to the current Journey if it departed from where the Journey left off. */
  recordFlight(flight: LogbookFlight): Journey | null {
    const journey = this.current()
    if (!journey) return null
    const updated = applyFlight(journey, flight, this.airports, this.terrain, this.vors)
    return updated ? this.save(updated) : null
  }

  /** A planned leg's kneeboard: terrain profile, cruise altitude, checkpoints and arrival. */
  brief(journeyId: string, legId: string, wind: Wind | null, weather: Pick<BriefSources, 'aloft' | 'reports'> = {}): LegBrief {
    const journey = this.get(journeyId)
    const leg = journey.legs.find((l) => l.id === legId)
    if (!leg) throw new Error('That leg is no longer on the plan.')
    // Only loaded once someone opens a kneeboard.
    this.towns ??= loadTowns(this.townsPath)
    return legBrief(journey, leg, { airports: this.airports.all, vors: this.vors, towns: this.towns, ground: this.terrain, wind, ...weather })
  }

  /** The next stop of the Journey being flown, for the top-of-descent pause. */
  descentTarget(): { target: DescentTarget; journeyId: string } | null {
    const journey = this.current()
    const next = journey?.legs.find((leg) => leg.status === 'planned')
    const airport = next && this.airports.get(next.to.ident)
    if (!journey || !airport) return null
    const { ident, name, lat, lon, elevationFt } = airport
    return { target: { ident, name, lat, lon, elevationFt }, journeyId: journey.id }
  }

  /** Returns fresh reach options every few seconds while airborne. */
  reach(sample: TelemetrySample): ReachOptions | null {
    this.burn.add(sample)

    // Fuel and groundspeed are both in sim time, so the reach stays right at any sim rate.
    if (sample.onGround || sample.pauseFlags || sample.t - this.lastReachAt < REACH_INTERVAL_MS) return null
    this.lastReachAt = sample.t
    const journey = this.current()
    if (!journey) return null

    return reachOptions(
      journey,
      {
        lat: sample.lat,
        lon: sample.lon,
        fuelGal: sample.fuelGal,
        burnGph: this.burn.gallonsPerHour() ?? journey.performance.burnGph,
        gsKts: sample.gsKts
      },
      this.airports.all
    )
  }

  close(): void {
    this.db.close()
  }
}
