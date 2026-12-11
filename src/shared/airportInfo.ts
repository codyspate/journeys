import type { Airport } from './journey'
import type { AirportWeather, WeatherNear } from './weather'

/** What the tablet's Airport Info page asks the desktop app for, and gets back. */

/** Whether real-world weather came: it did, the setting is off, or the request failed. */
export type WeatherState = 'ok' | 'off' | 'failed'

/** The wind along and across one end of a runway. */
export interface RunwayEnd {
  ident: string
  /** True heading when landing or taking off from this end. null when the runway's heading isn't on record. */
  headingTrue: number | null
  /** Negative is a tailwind. null when the wind or the heading isn't known. */
  headwindKts: number | null
  crosswindKts: number | null
  /** The side the crosswind comes from, seen from the cockpit. null when there is none to speak of. */
  crossFrom: 'left' | 'right' | null
}

export interface InfoRunway {
  ends: [RunwayEnd, RunwayEnd]
  lengthFt: number
  hardSurface: boolean
  /** The end of this runway most into the wind. null when the wind or the heading isn't known. */
  windEnd: string | null
}

/** One stretch of a forecast: the first runs from the start, the rest say how it changes. */
export interface TafPeriod {
  /** FM from a time on, BECMG changing gradually, TEMPO at times, PROB a chance of; null for the opening stretch. */
  change: 'FM' | 'BECMG' | 'TEMPO' | 'PROB' | null
  /** The chance in percent, for PROB and for TEMPO given with one. */
  probability: number | null
  /** In ms since 1970. */
  from: number
  to: number
  wind: { fromTrue: number | null; kts: number; gustKts: number | null } | null
  visibilitySm: string | null
  /** Rain, fog and the like, as coded, such as "-RA BR". */
  weather: string | null
  clouds: { cover: string; baseFt: number | null }[]
  /** VFR, MVFR, IFR or LIFR from the visibility and ceiling, when the period gives enough to tell. */
  category: string | null
}

/** An airport forecast (TAF) as issued and split into its periods. */
export interface Taf {
  ident: string
  name: string
  lat: number
  lon: number
  /** In ms since 1970. null when the service doesn't say. */
  issuedAt: number | null
  validFrom: number
  validTo: number
  raw: string
  periods: TafPeriod[]
}

export interface TafNear {
  taf: Taf
  /** 0 when the airport asked about has its own forecast. */
  distanceNm: number
}

/** Everything the Airport Info page shows for one airport. */
export interface AirportInfo {
  airport: Airport
  /** Field elevation plus 1,000 ft, the usual light-aircraft pattern. */
  patternAltitudeFt: number
  /** Longest first. */
  runways: InfoRunway[]
  /** The end most into the wind, when there's wind worth choosing a runway by. */
  favored: string | null
  /** Where the wind for the runways is from: the weather report, the sim, or nowhere. */
  windFrom: 'report' | 'sim' | null
  weather: WeatherNear | null
  taf: TafNear | null
  weatherState: WeatherState
  /** When this was put together, in ms since 1970. */
  at: number
}

/** One line of the weather along a route. */
export interface RouteWxRow {
  /** The airport the row is for: an end of the leg, or the reporting station itself. */
  ident: string
  name: string
  role: 'departure' | 'enroute' | 'destination'
  /** How far along the route the row is, and how far off to the side. */
  alongNm: number
  offNm: number
  /** The side of the route the station is on, flying it. null on the route itself. */
  side: 'left' | 'right' | null
  /** null when an end of the leg has no report anywhere near. */
  weather: AirportWeather | null
  /** For the ends of the leg: how far the reporting station is from the airport. 0 when it reports itself. */
  stationNm: number
  /** Journeys knows this ident as an airport, so its page can be opened. */
  known: boolean
}

export interface RouteWeather {
  totalNm: number
  rows: RouteWxRow[]
  weatherState: WeatherState
  at: number
}
