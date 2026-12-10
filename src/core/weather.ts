import type { Wind } from '../shared/brief'
import type { AirportWeather, WeatherNear, WindAloft, WindsAloft } from '../shared/weather'
import { distanceNm } from './recorder'

const HPA_PER_INHG = 33.8639
const FT_PER_M = 3.28084
const toRad = Math.PI / 180

/** Every number about weather that is a choice, in one place. */
export const WEATHER = {
  /** The pressure levels asked for, in hPa: roughly 1,000 ft to 18,000 ft. */
  levelsHpa: [975, 950, 925, 900, 850, 800, 700, 600, 500],
  /** A report older than this isn't shown as current. */
  staleMs: 3 * 3_600_000,
  /** Reports are looked for this far around a spot, in degrees, then this much wider if there are none. */
  searchDeg: [1, 3],
  /** How long a report and a wind forecast are kept before asking again. */
  reportTtlMs: 5 * 60_000,
  aloftTtlMs: 30 * 60_000,
  /** A higher cruise is only suggested when it is at least this much faster over the ground. */
  worthClimbingKts: 3,
  /** How far above the lowest clear altitude a cruise is looked for, and no higher than this without a ceiling set. */
  climbSpanFt: 6000,
  highestWithoutCeilingFt: 12_500
} as const

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : typeof value === 'number' ? String(value) : null)

/** Reads the weather service's list of airport reports. Anything that isn't a usable report is left out. */
export function parseReports(data: unknown): AirportWeather[] {
  if (!Array.isArray(data)) return []
  return data.flatMap((entry): AirportWeather[] => {
    if (!entry || typeof entry !== 'object') return []
    const r = entry as Record<string, unknown>
    const ident = text(r.icaoId)
    const lat = num(r.lat)
    const lon = num(r.lon)
    const observed = num(r.obsTime)
    if (!ident || lat === null || lon === null || observed === null) return []
    const altimeterHpa = num(r.altim)
    const kts = num(r.wspd)
    const direction = num(r.wdir)
    const clouds = Array.isArray(r.clouds)
      ? r.clouds.flatMap((layer) => {
          const cover = layer && typeof layer === 'object' ? text((layer as Record<string, unknown>).cover) : null
          return cover ? [{ cover, baseFt: num((layer as Record<string, unknown>).base) }] : []
        })
      : []
    // A clear sky comes with no layers, only an overall cover.
    const overall = text(r.cover)
    if (clouds.length === 0 && overall) clouds.push({ cover: overall, baseFt: null })
    return [
      {
        ident,
        name: (text(r.name) ?? ident).split(',')[0],
        lat,
        lon,
        observedAt: observed * 1000,
        raw: text(r.rawOb) ?? '',
        altimeterHpa,
        altimeterInHg: altimeterHpa === null ? null : altimeterHpa / HPA_PER_INHG,
        wind: kts === null ? null : { fromTrue: direction, kts, gustKts: num(r.wgst) },
        visibilitySm: text(r.visib),
        clouds,
        tempC: num(r.temp),
        dewpointC: num(r.dewp),
        category: text(r.fltCat)
      }
    ]
  })
}

/** The newest report from each airport, leaving out any too old to call current. */
export function currentReports(reports: AirportWeather[], now: number): AirportWeather[] {
  const newest = new Map<string, AirportWeather>()
  for (const report of reports) {
    if (now - report.observedAt > WEATHER.staleMs) continue
    const known = newest.get(report.ident)
    if (!known || report.observedAt > known.observedAt) newest.set(report.ident, report)
  }
  return [...newest.values()]
}

/** The reporting airport closest to a spot. With `needAltimeter`, only reports that give one count. */
export function nearestReport(reports: AirportWeather[], lat: number, lon: number, needAltimeter = false): WeatherNear | null {
  let best: WeatherNear | null = null
  for (const weather of reports) {
    if (needAltimeter && weather.altimeterHpa === null) continue
    const away = distanceNm(lat, lon, weather.lat, weather.lon)
    if (!best || away < best.distanceNm) best = { weather, distanceNm: away }
  }
  return best
}

/** The box of latitude and longitude reports are asked for around a spot. */
export function searchBox(lat: number, lon: number, deg: number): { south: number; west: number; north: number; east: number } {
  // A degree of longitude shrinks toward the poles, so the box is widened to keep it about as wide as it is tall.
  const wide = Math.min(30, deg / Math.max(0.2, Math.cos(lat * toRad)))
  // The service turns away long decimals, and a hundredth of a degree is plenty.
  const tidy = (value: number) => Math.round(value * 100) / 100
  return { south: tidy(Math.max(-90, lat - deg)), west: tidy(Math.max(-180, lon - wide)), north: tidy(Math.min(90, lat + deg)), east: tidy(Math.min(180, lon + wide)) }
}

/**
 * Reads a wind forecast by pressure level into winds by height, for the hour nearest `now`.
 * null when the forecast has nothing usable.
 */
export function parseAloft(data: unknown, now: number): WindsAloft | null {
  const hourly = data && typeof data === 'object' ? (data as Record<string, unknown>).hourly : null
  if (!hourly || typeof hourly !== 'object') return null
  const h = hourly as Record<string, unknown>
  const times = Array.isArray(h.time) ? h.time.map(num) : []
  let hour = -1
  times.forEach((time, i) => {
    if (time !== null && (hour < 0 || Math.abs(time * 1000 - now) < Math.abs(times[hour]! * 1000 - now))) hour = i
  })
  if (hour < 0) return null
  const at = (key: string) => (Array.isArray(h[key]) ? num((h[key] as unknown[])[hour]) : null)
  const levels = WEATHER.levelsHpa.flatMap((level): WindAloft[] => {
    const heightM = at(`geopotential_height_${level}hPa`)
    const kts = at(`wind_speed_${level}hPa`)
    const fromTrue = at(`wind_direction_${level}hPa`)
    return heightM === null || kts === null || fromTrue === null ? [] : [{ altitudeFt: heightM * FT_PER_M, fromTrue, kts }]
  })
  if (levels.length === 0) return null
  return { at: times[hour]! * 1000, levels: levels.sort((a, b) => a.altitudeFt - b.altitudeFt) }
}

/** The wind at one height, blended between the forecast levels either side. Outside them, the nearest level's wind. */
export function windAt(aloft: WindsAloft, altitudeFt: number): Wind {
  const { levels } = aloft
  const above = levels.findIndex((level) => level.altitudeFt >= altitudeFt)
  if (above === 0) return { fromTrue: levels[0].fromTrue, kts: levels[0].kts }
  if (above < 0) return { fromTrue: levels.at(-1)!.fromTrue, kts: levels.at(-1)!.kts }
  const low = levels[above - 1]
  const high = levels[above]
  const share = (altitudeFt - low.altitudeFt) / (high.altitudeFt - low.altitudeFt || 1)
  // Blended as north and east parts, so 350° and 010° meet at north and not at south.
  const part = (level: WindAloft) => ({ n: level.kts * Math.cos(level.fromTrue * toRad), e: level.kts * Math.sin(level.fromTrue * toRad) })
  const a = part(low)
  const b = part(high)
  const n = a.n + (b.n - a.n) * share
  const e = a.e + (b.e - a.e) * share
  return { fromTrue: (Math.atan2(e, n) / toRad + 360) % 360, kts: Math.hypot(n, e) }
}
