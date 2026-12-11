import { patternAltitudeFt, reportedWind, routeLengthNm, routeWeatherRows, runwaysInWind } from '../core/airportInfo'
import { alongRoute } from '../core/airspace'
import type { AirportInfo, RouteWeather, TafNear } from '../shared/airportInfo'
import type { Wind } from '../shared/brief'
import type { Airport } from '../shared/journey'
import type { AirportWeather, WeatherNear } from '../shared/weather'

/** What the Airport Info calls need from the rest of the main process. */
export interface AirportInfoDeps {
  /** The airport index (`journeys.airports` in index.ts). */
  airports: { get(ident: string): Airport | undefined; search(query: string, limit?: number): Airport[]; nearest(lat: number, lon: number, withinNm: number): Airport | null }
  /** The weather service object (`weather` in index.ts). */
  weather: {
    airport(airport: { ident: string; lat: number; lon: number }): Promise<WeatherNear | null>
    taf(airport: { ident: string; lat: number; lon: number }): Promise<TafNear | null>
    along(spots: { lat: number; lon: number }[]): Promise<AirportWeather[]>
  }
  /** Whether the player has real-world weather turned on (`weatherOn` in index.ts). Nothing is fetched while it is off. */
  weatherOn: () => boolean
  /** The wind at the aircraft now, when the sim is running: used for the runways when no report gives a wind. */
  simWind?: () => Wind | null
  now?: () => number
}

/** How long an answer is kept, so switching tabs or airports and back doesn't ask again. */
const KEEP_MS = 3 * 60_000
/** Weather that hasn't come by now is left out, so the page never waits long. */
const WAIT_MS = 7000
const MOST_KEPT = 60
/** The most points a route may be given with, and the most places along it reports are asked around. */
const MOST_VIA = 40
const MOST_SPOTS = 40
const SPOT_NM = 60
const NEAREST_WITHIN_NM = 150

const IDENT = /^[A-Za-z0-9-]{2,8}$/
const identOf = (value: unknown): string | null => (typeof value === 'string' && IDENT.test(value.trim()) ? value.trim().toUpperCase() : null)
const spotOf = (value: unknown): { lat: number; lon: number } | null => {
  if (!value || typeof value !== 'object') return null
  const { lat, lon } = value as Record<string, unknown>
  return typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null
}

/** The answer, or that it failed or came too late. */
const tried = <T>(work: Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> =>
  Promise.race([
    work.then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const })
    ),
    new Promise<{ ok: false }>((resolve) => setTimeout(() => resolve({ ok: false }), WAIT_MS))
  ])

/**
 * SPIKE. Adds the Airport Info page's calls to the tablet's record of calls:
 *
 * - `tabletAirportInfo(ident)`: everything the page shows for one airport, or null when Journeys doesn't know it.
 * - `tabletRouteWeather(fromIdent, toIdent, via)`: the reports at both ends of a leg and along it. `via` is the
 *   route's points between the ends (`{ lat, lon }` each), in order; null when either end isn't a known airport.
 * - `tabletAirportNear(lat, lon)`: the ident and name of the closest airport to a spot, or null.
 * - `tabletAirportSearch(text)`: airports matching an ident, name or city. Only added when nothing else has.
 *
 * The weather service is only ever asked about areas around airports and along the route. Answers are kept for a
 * few minutes; one where the weather failed to come isn't kept, so the next look tries again.
 */
export function registerAirportInfoCalls(tabletCalls: Record<string, (...args: unknown[]) => unknown>, deps: AirportInfoDeps): void {
  const now = deps.now ?? Date.now
  const kept = new Map<string, { at: number; value: Promise<{ weatherState: string } | null> }>()
  const keep = <T extends { weatherState: string } | null>(key: string, work: () => Promise<T>): Promise<T> => {
    const known = kept.get(key)
    if (known && now() - known.at < KEEP_MS) return known.value as Promise<T>
    const value = work()
    if (kept.size >= MOST_KEPT) kept.clear()
    kept.set(key, { at: now(), value })
    const drop = () => kept.get(key)?.value === value && kept.delete(key)
    value.then((answer) => answer?.weatherState === 'failed' && drop(), drop)
    return value
  }

  tabletCalls.tabletAirportInfo = (asked: unknown): Promise<AirportInfo | null> => {
    const ident = identOf(asked)
    const airport = ident ? deps.airports.get(ident) : undefined
    if (!airport) return Promise.resolve(null)
    const on = deps.weatherOn()
    return keep(`info:${airport.ident}:${on}`, async (): Promise<AirportInfo> => {
      const [report, taf] = on ? await Promise.all([tried(deps.weather.airport(airport)), tried(deps.weather.taf(airport))]) : [null, null]
      const weather = report?.ok ? report.value : null
      const fromReport = reportedWind(weather)
      const wind = fromReport ?? deps.simWind?.() ?? null
      return {
        airport,
        patternAltitudeFt: patternAltitudeFt(airport.elevationFt),
        ...runwaysInWind(airport, wind),
        windFrom: fromReport ? 'report' : wind ? 'sim' : null,
        weather,
        taf: taf?.ok ? taf.value : null,
        // The forecast is an extra: only the report failing counts as the weather not coming.
        weatherState: !on ? 'off' : report?.ok ? 'ok' : 'failed',
        at: now()
      }
    })
  }

  tabletCalls.tabletRouteWeather = (fromAsked: unknown, toAsked: unknown, viaAsked: unknown): Promise<RouteWeather | null> => {
    const fromIdent = identOf(fromAsked)
    const toIdent = identOf(toAsked)
    const from = fromIdent ? deps.airports.get(fromIdent) : undefined
    const to = toIdent ? deps.airports.get(toIdent) : undefined
    if (!from || !to) return Promise.resolve(null)
    if (viaAsked != null && !Array.isArray(viaAsked)) throw new Error('The route is not a list of points.')
    const via = ((viaAsked as unknown[] | null) ?? []).slice(0, MOST_VIA).flatMap((point) => {
      const spot = spotOf(point)
      return spot ? [spot] : []
    })
    const route = [{ lat: from.lat, lon: from.lon }, ...via, { lat: to.lat, lon: to.lon }]
    const on = deps.weatherOn()
    const key = `route:${from.ident}:${to.ident}:${via.map((spot) => `${spot.lat.toFixed(2)},${spot.lon.toFixed(2)}`).join(';')}:${on}`
    return keep(key, async (): Promise<RouteWeather> => {
      const spots = alongRoute(route, Math.max(SPOT_NM, routeLengthNm(route) / MOST_SPOTS))
      const [depart, arrive, along] = on
        ? await Promise.all([tried(deps.weather.airport(from)), tried(deps.weather.airport(to)), tried(deps.weather.along(spots))])
        : [null, null, null]
      const rows = routeWeatherRows(
        { ident: from.ident, name: from.name, report: depart?.ok ? depart.value : null },
        { ident: to.ident, name: to.name, report: arrive?.ok ? arrive.value : null },
        route,
        along?.ok ? along.value : [],
        (ident) => deps.airports.get(ident)?.ident === ident
      )
      // Any part missing is said, since the table would otherwise look complete.
      return { ...rows, weatherState: !on ? 'off' : depart?.ok && arrive?.ok && along?.ok ? 'ok' : 'failed', at: now() }
    })
  }

  tabletCalls.tabletAirportNear = (lat: unknown, lon: unknown): { ident: string; name: string } | null => {
    const spot = spotOf({ lat, lon })
    const airport = spot ? deps.airports.nearest(spot.lat, spot.lon, NEAREST_WITHIN_NM) : null
    return airport ? { ident: airport.ident, name: airport.name } : null
  }

  tabletCalls.tabletAirportSearch ??= (asked: unknown): Airport[] => (typeof asked === 'string' && asked.trim().length >= 2 ? deps.airports.search(asked.slice(0, 60), 12) : [])
}
