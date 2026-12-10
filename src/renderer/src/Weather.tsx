import { useEffect, useState } from 'react'
import type { AirportWeather, WeatherNear } from '../../shared/weather'

const COVER: Record<string, string> = { FEW: 'few', SCT: 'scattered', BKN: 'broken', OVC: 'overcast', OVX: 'sky hidden' }
const CLEAR = ['CLR', 'SKC', 'CAVOK', 'NSC', 'NCD']
const pad = (value: number) => String(value).padStart(2, '0')
const degrees = (value: number) => `${String(Math.round(value) % 360 || 360).padStart(3, '0')}°`

/** Both units, since which one a cockpit uses depends on the aircraft. */
export function altimeterText(weather: AirportWeather): string | null {
  if (weather.altimeterInHg === null || weather.altimeterHpa === null) return null
  return `${weather.altimeterInHg.toFixed(2)} inHg · ${Math.round(weather.altimeterHpa)} hPa`
}

export function reportedAt(weather: AirportWeather, now = Date.now()): string {
  const at = new Date(weather.observedAt)
  const minutes = Math.max(0, Math.round((now - weather.observedAt) / 60_000))
  const ago = minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ${minutes % 60} min ago`
  return `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC, ${ago}`
}

export function windText(weather: AirportWeather): string {
  const wind = weather.wind
  if (!wind) return 'Not reported'
  if (wind.kts < 1) return 'Calm'
  const gust = wind.gustKts ? `, gusting ${Math.round(wind.gustKts)} kt` : ''
  return `${wind.fromTrue === null ? 'Variable' : degrees(wind.fromTrue)} at ${Math.round(wind.kts)} kt${gust}`
}

export function skyText(weather: AirportWeather): string {
  const layers = weather.clouds.filter((layer) => !CLEAR.includes(layer.cover))
  if (layers.length === 0) return weather.clouds.length > 0 ? 'Clear' : 'Not reported'
  const text = layers.map((layer) => `${COVER[layer.cover] ?? layer.cover}${layer.baseFt === null ? '' : ` ${layer.baseFt.toLocaleString('en-US')} ft`}`).join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Whose report this is, when it isn't the airport's own. */
export function fromText(near: WeatherNear, ident?: string): string | null {
  if (near.distanceNm < 0.5 || near.weather.ident === ident) return null
  return `${ident ?? 'This airport'} doesn't report weather. This is from ${near.weather.ident} ${near.weather.name}, ${Math.round(near.distanceNm)} nm away.`
}

export const WEATHER_NOTE = 'Real-world weather. It matches the sim when the sim uses live weather.'

/** One airport's latest report, laid out to be read at a glance. */
export function WeatherReport({ near, ident, compact = false }: { near: WeatherNear; ident?: string; compact?: boolean }) {
  const { weather } = near
  const from = fromText(near, ident)
  return (
    <div className="weather-report">
      {from && <p className="muted">{from}</p>}
      <dl className="weather-facts">
        <dt>Altimeter</dt>
        <dd>
          <strong>{altimeterText(weather) ?? 'Not reported'}</strong>
        </dd>
        <dt>Wind</dt>
        <dd>{windText(weather)}</dd>
        <dt>Visibility</dt>
        <dd>{weather.visibilitySm ? `${weather.visibilitySm} sm` : 'Not reported'}</dd>
        <dt>Sky</dt>
        <dd>{skyText(weather)}</dd>
        {weather.tempC !== null && (
          <>
            <dt>Temperature</dt>
            <dd>
              {Math.round(weather.tempC)} °C{weather.dewpointC !== null ? `, dew point ${Math.round(weather.dewpointC)} °C` : ''}
            </dd>
          </>
        )}
      </dl>
      {!compact && weather.raw && <p className="weather-raw">{weather.raw}</p>}
      <p className="muted weather-when">
        Reported {reportedAt(weather)}
        {weather.category ? ` · ${weather.category}` : ''}. {WEATHER_NOTE}
      </p>
    </div>
  )
}

type Loaded = { state: 'loading' } | { state: 'none' } | { state: 'failed' } | { state: 'ready'; near: WeatherNear }

/** Fetches an airport's weather when shown. For anywhere an airport has been picked, such as a map popup. */
export function AirportWeather({ ident, compact = false }: { ident: string; compact?: boolean }) {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  useEffect(() => {
    let current = true
    setLoaded({ state: 'loading' })
    window.journeys.airportWeather(ident).then(
      (near) => current && setLoaded(near ? { state: 'ready', near } : { state: 'none' }),
      () => current && setLoaded({ state: 'failed' })
    )
    return () => {
      current = false
    }
  }, [ident])
  if (loaded.state === 'loading') return <p className="muted">Getting the weather…</p>
  if (loaded.state === 'failed') return <p className="muted">The weather couldn't be fetched. Check your internet connection.</p>
  if (loaded.state === 'none') return <p className="muted">No airport near {ident} is reporting weather, or weather is turned off in Settings.</p>
  return <WeatherReport near={loaded.near} ident={ident} compact={compact} />
}

/** The altimeter setting where the aircraft is, from the closest airport that reports one. Nothing when there is none. */
export function AltimeterHere({ connected }: { connected: boolean }) {
  const [near, setNear] = useState<WeatherNear | null>(null)
  useEffect(() => {
    if (!connected) return setNear(null)
    let current = true
    const load = () =>
      window.journeys.weatherHere().then(
        (next) => current && setNear(next),
        () => {}
      )
    load()
    // The aircraft moves and reports are renewed about hourly, so a look every two minutes is plenty.
    const timer = setInterval(load, 120_000)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [connected])
  const setting = near ? altimeterText(near.weather) : null
  if (!near || !setting) return null
  return (
    <p className="altimeter-here" title={WEATHER_NOTE}>
      <span className="muted">Altimeter</span> <strong>{setting}</strong>{' '}
      <span className="muted">
        · {near.weather.ident}
        {near.distanceNm >= 0.5 ? `, ${Math.round(near.distanceNm)} nm away` : ''}, reported {reportedAt(near.weather)}
      </span>
    </p>
  )
}
