/** Real-world weather, as last reported. It matches the sim when the sim uses live weather. */
export interface AirportWeather {
  ident: string
  name: string
  lat: number
  lon: number
  /** When the report was made, in ms since 1970. */
  observedAt: number
  /** The report as issued. */
  raw: string
  altimeterHpa: number | null
  altimeterInHg: number | null
  /** null when the report has no wind. `fromTrue` is null when the direction is variable. */
  wind: { fromTrue: number | null; kts: number; gustKts: number | null } | null
  /** In statute miles, as reported, such as "10+" or "3". */
  visibilitySm: string | null
  /** Cloud layers from the lowest up. `baseFt` is above the ground. */
  clouds: { cover: string; baseFt: number | null }[]
  tempC: number | null
  dewpointC: number | null
  /** VFR, MVFR, IFR or LIFR, when the report says. */
  category: string | null
}

/** An airport's weather, with how far the reporting airport is from where it was asked about. */
export interface WeatherNear {
  weather: AirportWeather
  /** 0 when the airport asked about makes its own reports. */
  distanceNm: number
}

export interface WindAloft {
  altitudeFt: number
  /** Where the wind blows from, true. */
  fromTrue: number
  kts: number
}

/** The forecast wind over one spot at several heights, lowest first. */
export interface WindsAloft {
  /** The hour the forecast is for, in ms since 1970. */
  at: number
  levels: WindAloft[]
}
