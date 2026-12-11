import type { WeatherNear } from './weather'

/** A light kneeboard for one leg: the ground below, a cruise altitude to consider, checkpoints and the arrival. */
export interface LegBrief {
  legId: string
  /** The ground under the route, sampled evenly from departure to arrival. */
  profile: ProfilePoint[]
  totalNm: number
  cruise: CruiseHint
  /** The wind headings and times allow for: the forecast at the suggested cruise, or else the wind at the aircraft now. */
  wind: Wind | null
  /** Where that wind is from: the winds-aloft forecast, the sim, or nowhere. */
  windFrom: 'aloft' | 'sim' | null
  /** Checkpoints in order, ending at the arrival. */
  navLog: NavLogRow[]
  /** The field the leg leaves from, with the runway most into the wind there now. */
  departure: Arrival | null
  arrival: Arrival | null
  /** The flight's own figures: speed, fuel, weights and times, from the options the player set for it. */
  plan: PlanFigures
}

export interface PlanFigures {
  /** The cruise speed times and fuel are worked out at. */
  tasKts: number
  /** The player set that speed for this flight. */
  tasChosen: boolean
  burnGph: number
  flightMinutes: number
  flightFuelGal: number
  /** Fuel at departure: what the player said is on board, or else full usable tanks. */
  fuelOnBoardGal: number
  fuelChosen: boolean
  reserveGal: number
  fuelAtArrivalGal: number
  /** Landing with less than the reserve. Informational only. */
  belowReserve: boolean
  people: number | null
  peopleLb: number | null
  cargoLb: number | null
  /** People and cargo together, or null when neither was given. */
  payloadLb: number | null
  /** Weight at departure and on landing, when the aircraft's own weights are known. */
  rampLb: number | null
  landingLb: number | null
  maxGrossLb: number | null
  /** Heavier at departure than the aircraft's limit. Informational only. */
  overMaxGross: boolean
  /** Departure and arrival, in minutes after midnight on the player's clock, when a departure time was given. */
  departMin: number | null
  arriveMin: number | null
  /** The alternate the player chose for this flight, with what flying on to it takes. null when none is chosen. */
  alternate: AlternateFigures | null
  /** Reaching the alternate with less than the reserve. Informational only; `belowReserve` is about the destination. */
  alternateBelowReserve: boolean
}

/** Flying on from the destination to the alternate, in still air at the planned speed and burn. */
export interface AlternateFigures {
  ident: string
  name: string
  lat: number
  lon: number
  /** From the destination to the alternate, direct. */
  distanceNm: number
  minutes: number
  fuelGal: number
  /** Fuel left on reaching the alternate, after flying to the destination and on to it. */
  fuelAtAlternateGal: number
}

export interface ProfilePoint {
  alongNm: number
  groundFt: number
  water: boolean
}

export interface Wind {
  /** Where the wind blows from, true. */
  fromTrue: number
  kts: number
}

export interface CruiseHint {
  /** The leg's overall course, departure to arrival: magnetic when the variation is known, else true. */
  courseDeg: number
  magnetic: boolean
  /** Courses 0–179: odd thousands plus 500. 180–359: even thousands plus 500. */
  eastbound: boolean
  highestGroundFt: number
  /** What Journeys would cruise at: the lowest level that clears the ground, or higher when the winds make it worth it. */
  suggestedFt: number
  /** The altitude the leg is planned at: the player's own when they set one, else the suggestion. */
  plannedFt: number
  /** The player set the planned altitude themselves. */
  chosen: boolean
  /** The suggestion is held down by the highest altitude you'll fly, so it doesn't clear the ground by your margin. */
  heldByCeiling: boolean
  /** The lowest altitude that clears the ground, which is the suggestion in still air. */
  lowestFt: number
  /** With a winds-aloft forecast: every altitude weighed, lowest first. null without one. */
  winds: CruiseWind[] | null
}

/** One altitude a cruise could be flown at, with the forecast wind there and the speed over the ground it gives. */
export interface CruiseWind {
  altitudeFt: number
  fromTrue: number
  kts: number
  gsKts: number
}

export interface NavLogRow {
  name: string
  kind: 'town' | 'airport' | 'vor' | 'ndb' | 'arrival'
  /** For airports and VORs. */
  ident: string | null
  /** For VORs and NDBs, as tuned, such as "114.10" or "373 kHz". */
  frequency: string | null
  lat: number
  lon: number
  /** From the previous row (or the departure). */
  legNm: number
  totalNm: number
  /** Course over the ground to this row, magnetic when the variation is known. */
  courseDeg: number
  /** Heading to hold for the wind, when the wind is known. */
  headingDeg: number | null
  gsKts: number
  legMinutes: number
  totalMinutes: number
  /** Fuel used since departure, at the planned burn. */
  fuelUsedGal: number
}

/** An airport at either end of a leg: elevation, pattern altitude and runways. */
export interface Arrival {
  ident: string
  name: string
  elevationFt: number
  /** Field elevation plus 1,000 ft, the usual light-aircraft pattern. */
  patternAltitudeFt: number
  runways: ArrivalRunway[]
  /** The end most into the wind, when there's wind worth landing into. */
  likely: string | null
  /** The latest weather report for the field or the nearest airport that makes them. null when there is none. */
  weather: WeatherNear | null
}

export interface ArrivalRunway {
  ends: [string, string]
  lengthFt: number
  hardSurface: boolean
  /** For the end most into the wind, when the wind and heading are known. */
  headwindKts: number | null
  crosswindKts: number | null
  /** Which end the wind figures are for. */
  windEnd: string | null
}
