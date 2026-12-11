import { currentReports, currentTafs, nearestReport, nearestTaf, parseAloft, parseReports, parseTafs, searchBox, WEATHER } from '../core/weather'
import type { Taf, TafNear } from '../shared/airportInfo'
import type { AirportWeather, WeatherNear, WindsAloft } from '../shared/weather'

const REPORTS_URL = 'https://aviationweather.gov/api/data/metar'
const TAFS_URL = 'https://aviationweather.gov/api/data/taf'
const ALOFT_URL = 'https://api.open-meteo.com/v1/forecast'
/** Places are rounded to this many degrees before anything is asked, so neighbors share an answer and the exact spot is never sent. */
const CELL_DEG = 0.5

const cell = (value: number, deg: number = CELL_DEG) => Math.round(value / deg) * deg

interface Kept<T> {
  at: number
  value: Promise<T>
}

/**
 * Real-world weather from two public services: airport reports from aviationweather.gov, and winds by height from
 * Open-Meteo. Answers are kept for a few minutes. A failed request throws, and is asked again next time.
 */
export class WeatherService {
  private readonly reports = new Map<string, Kept<AirportWeather[]>>()
  private readonly winds = new Map<string, Kept<WindsAloft | null>>()
  private readonly forecasts = new Map<string, Kept<Taf[]>>()

  constructor(
    private readonly fetchJson: (url: string) => Promise<unknown>,
    private readonly now: () => number = Date.now
  ) {}

  private keep<T>(store: Map<string, Kept<T>>, key: string, ttlMs: number, work: () => Promise<T>): Promise<T> {
    const known = store.get(key)
    if (known && this.now() - known.at < ttlMs) return known.value
    const value = work()
    store.set(key, { at: this.now(), value })
    // A failure isn't kept, so the next look tries again.
    value.catch(() => store.get(key)?.value === value && store.delete(key))
    return value
  }

  /** Every current report around a spot: nearby first, then from further out if there were none. */
  private around(lat: number, lon: number): Promise<AirportWeather[]> {
    const at = { lat: cell(lat), lon: cell(lon) }
    return this.keep(this.reports, `${at.lat},${at.lon}`, WEATHER.reportTtlMs, async () => {
      for (const deg of WEATHER.searchDeg) {
        const box = searchBox(at.lat, at.lon, deg)
        const found = currentReports(parseReports(await this.fetchJson(`${REPORTS_URL}?bbox=${box.south},${box.west},${box.north},${box.east}&format=json`)), this.now())
        if (found.length > 0) return found
      }
      return []
    })
  }

  /** The latest report from the reporting airport closest to a spot. null when none is anywhere near. */
  async near(lat: number, lon: number, needAltimeter = false): Promise<WeatherNear | null> {
    return nearestReport(await this.around(lat, lon), lat, lon, needAltimeter)
  }

  /** An airport's own latest report, or else the one from the closest airport that makes them. */
  async airport(airport: { ident: string; lat: number; lon: number }): Promise<WeatherNear | null> {
    const reports = await this.around(airport.lat, airport.lon)
    const own = reports.find((report) => report.ident === airport.ident)
    return own ? { weather: own, distanceNm: 0 } : nearestReport(reports, airport.lat, airport.lon)
  }

  /**
   * Every current report around the spots given, each airport once: for the weather along a route. Asked for in
   * bigger pieces than a single airport's, so a long route takes few requests. Throws only when nothing came at all.
   */
  async along(spots: { lat: number; lon: number }[]): Promise<AirportWeather[]> {
    const pieces = new Map<string, { lat: number; lon: number }>()
    for (const spot of spots) {
      const at = { lat: cell(spot.lat, WEATHER.routeCellDeg), lon: cell(spot.lon, WEATHER.routeCellDeg) }
      pieces.set(`route:${at.lat},${at.lon}`, at)
    }
    let failure: unknown = null
    const lists = await Promise.all(
      [...pieces].map(([key, at]) =>
        this.keep(this.reports, key, WEATHER.reportTtlMs, async () => {
          const box = searchBox(at.lat, at.lon, WEATHER.routeBoxDeg)
          return currentReports(parseReports(await this.fetchJson(`${REPORTS_URL}?bbox=${box.south},${box.west},${box.north},${box.east}&format=json`)), this.now())
        }).catch((error: unknown) => {
          failure = error
          return null
        })
      )
    )
    if (lists.length > 0 && lists.every((list) => list === null)) throw failure instanceof Error ? failure : new Error('The weather service did not answer.')
    return currentReports(
      lists.flatMap((list) => list ?? []),
      this.now()
    )
  }

  /** An airport's own forecast (TAF), or else the one from the closest airport nearby that has one. null when none does. */
  async taf(airport: { ident: string; lat: number; lon: number }): Promise<TafNear | null> {
    const at = { lat: cell(airport.lat), lon: cell(airport.lon) }
    const tafs = await this.keep(this.forecasts, `${at.lat},${at.lon}`, WEATHER.tafTtlMs, async () => {
      const box = searchBox(at.lat, at.lon, WEATHER.searchDeg[0])
      return currentTafs(parseTafs(await this.fetchJson(`${TAFS_URL}?bbox=${box.south},${box.west},${box.north},${box.east}&format=json`)), this.now())
    })
    return nearestTaf(tafs, airport, WEATHER.tafNearNm)
  }

  /** The forecast wind by height over a spot, for the hour it is now. null when the forecast has nothing usable. */
  aloft(lat: number, lon: number): Promise<WindsAloft | null> {
    const at = { lat: cell(lat), lon: cell(lon) }
    return this.keep(this.winds, `${at.lat},${at.lon}`, WEATHER.aloftTtlMs, async () => {
      const wanted = WEATHER.levelsHpa.flatMap((level) => [`wind_speed_${level}hPa`, `wind_direction_${level}hPa`, `geopotential_height_${level}hPa`]).join(',')
      return parseAloft(
        await this.fetchJson(`${ALOFT_URL}?latitude=${at.lat}&longitude=${at.lon}&hourly=${wanted}&wind_speed_unit=kn&forecast_hours=3&timeformat=unixtime`),
        this.now()
      )
    })
  }
}
