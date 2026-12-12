import type { AirportWeather } from '../../shared/weather'

const COVER: Record<string, string> = { FEW: 'few', SCT: 'scattered', BKN: 'broken', OVC: 'overcast', OVX: 'sky hidden' }
const CLEAR = ['CLR', 'SKC', 'CAVOK', 'NSC', 'NCD']
const pad = (value: number) => String(value).padStart(2, '0')
const degrees = (value: number) => `${String(Math.round(value) % 360 || 360).padStart(3, '0')}°`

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
