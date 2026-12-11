export type AirportSize = 'small' | 'medium' | 'large'

export interface Airport {
  ident: string
  name: string
  lat: number
  lon: number
  elevationFt: number
  size: AirportSize
  city: string
  country: string
  runwayFt: number
  hardSurface: boolean
  scheduled: boolean
  /** Other codes the same airport goes by, such as its GPS or local code. */
  codes?: string[]
  /** Open land runways, longest first. Missing from lists built before runways were kept. */
  runways?: Runway[]
}

export interface Runway {
  /** The two ends, such as "09" and "27". */
  ends: [string, string]
  /** True heading of the first end, or null if unknown. */
  headingTrue: number | null
  lengthFt: number
  hardSurface: boolean
}

export type PlaceKind = 'home' | 'been' | 'want'

export const PLACE_KINDS: { id: PlaceKind; label: string }[] = [
  { id: 'want', label: 'Want to go' },
  { id: 'home', label: 'Home field' },
  { id: 'been', label: 'Been there' }
]

/** An airport the player pinned, to give them somewhere to aim for. */
export interface Place {
  id: string
  ident: string
  name: string
  city: string
  lat: number
  lon: number
  kind: PlaceKind
  note: string
}

/** How far a VOR can be received: terminal, low or high. */
export type VorClass = 'T' | 'L' | 'H'

export interface Vor {
  ident: string
  name: string
  type: 'VOR' | 'VOR-DME' | 'VORTAC' | 'NDB' | 'NDB-DME'
  freqKhz: number
  lat: number
  lon: number
  elevationFt: number
  serviceClass: VorClass
  country: string
  /** Magnetic variation the station's radials are measured from, in degrees, east positive. */
  magVarDeg: number
}

/** One station on a leg's radio route, with what's needed to tune it. */
export interface VorFix {
  ident: string
  name: string
  /** A radio station, or 'FIX': a waypoint with no station, found by GPS. */
  type: Vor['type'] | 'FIX'
  freqMhz: number
  lat: number
  lon: number
  /** East positive. Magnetic = true − variation. */
  magVarDeg: number
  /** How far out it was counted on when the route was planned. Missing on routes planned before ranges were kept. */
  rangeNm?: number
  /** The airway flown to reach this point, when the route follows one. */
  airway?: string
}

export interface Stop {
  ident: string
  name: string
  lat: number
  lon: number
}

export interface Performance {
  name: string
  cruiseKts: number
  burnGph: number
  usableFuelGal: number
  reserveMinutes: number
  minRunwayFt: number
  needsHardSurface: boolean
}

const preset = (name: string, cruiseKts: number, burnGph: number, usableFuelGal: number, minRunwayFt: number, needsHardSurface = false, reserveMinutes = 45): Performance => ({
  name,
  cruiseKts,
  burnGph,
  usableFuelGal,
  reserveMinutes,
  minRunwayFt,
  needsHardSurface
})

/**
 * Rough starting points, from manufacturers' published cruise figures at a typical cruise power, in US gallons
 * of whichever fuel the type burns. Players can edit every number per Journey. Names are kept once released:
 * a Journey remembers its preset by name.
 */
export const PERFORMANCE_PRESETS: Performance[] = [
  { name: 'A2A Comanche 250', cruiseKts: 160, burnGph: 14, usableFuelGal: 60, reserveMinutes: 45, minRunwayFt: 2000, needsHardSurface: false },
  preset('Cessna 152', 95, 6, 24.5, 1500),
  { name: 'Cessna 172', cruiseKts: 120, burnGph: 9, usableFuelGal: 53, reserveMinutes: 45, minRunwayFt: 1500, needsHardSurface: false },
  preset('Cessna 182 Skylane', 140, 13, 87, 1500),
  preset('Piper Cherokee / Archer', 120, 9.5, 48, 1700),
  preset('Diamond DA40 NG', 135, 6.5, 39, 1500),
  preset('Cirrus SR22', 175, 17, 92, 2000),
  preset('Beechcraft Bonanza G36', 170, 15, 74, 2000),
  preset('Backcountry taildragger (XCub, Super Cub)', 110, 8, 50, 800),
  preset('de Havilland Beaver', 125, 20, 95, 1500),
  preset('Beechcraft Baron 58', 190, 28, 166, 2500),
  preset('Diamond DA62', 165, 13, 86, 2000),
  preset('Kodiak 100', 170, 50, 320, 1500),
  preset('Cessna 208 Caravan', 170, 55, 332, 2200),
  preset('Twin Otter', 160, 75, 378, 1500),
  preset('Pilatus PC-12', 270, 60, 402, 2500),
  preset('TBM 930 / 960', 300, 60, 282, 3000, true),
  preset('King Air 350', 300, 100, 539, 3500, true),
  preset('Citation CJ4', 420, 160, 870, 4000, true),
  preset('ATR 72-600', 275, 245, 1650, 4500, true),
  { name: 'Narrowbody airliner', cruiseKts: 450, burnGph: 800, usableFuelGal: 6300, reserveMinutes: 45, minRunwayFt: 6000, needsHardSurface: true },
  preset('Boeing 787-10', 488, 2150, 33380, 9000, true),
  preset('Boeing 747-8', 490, 3300, 63030, 10000, true),
  { name: 'Fighter jet', cruiseKts: 480, burnGph: 1100, usableFuelGal: 1600, reserveMinutes: 20, minRunwayFt: 7000, needsHardSurface: true }
]

/** Optional limits that steer which stops the planner suggests. null means off. */
export interface RouteLimits {
  maxLegNm: number | null
  /** Discourages stops that make a leg shorter than this. */
  minLegNm: number | null
  /** The highest altitude you want to fly. Legs whose terrain comes within the clearance are avoided. */
  maxAltitudeFt: number | null
  terrainClearanceFt: number
  maxAirportElevationFt: number | null
  maxWaterNm: number | null
  /**
   * Radio navigation: each leg is planned as a chain of VORs, and only stops reachable that way are chosen.
   * The routed distance, not the straight line, has to fit the longest leg.
   */
  vorRoutes: boolean
  /** Lets radio routes use NDBs as well as VORs, for aircraft with an ADF. */
  useNdbs: boolean
  /** The longest stretch a radio route flies out of reception of any station, on heading. 0: always in reception. */
  maxRadioGapNm: number
}

export const NO_LIMITS: RouteLimits = {
  maxLegNm: null,
  minLegNm: null,
  maxAltitudeFt: null,
  terrainClearanceFt: 1000,
  maxAirportElevationFt: null,
  maxWaterNm: null,
  vorRoutes: false,
  useNdbs: false,
  maxRadioGapNm: 30
}

/** The optional pause before top of descent, an app-wide setting, so there's time to set up the arrival. */
export interface DescentSettings {
  pauseBeforeTod: boolean
  minutesBefore: number
  angleDeg: number
  arriveAboveFieldFt: number
}

export const DEFAULT_DESCENT: DescentSettings = { pauseBeforeTod: false, minutesBefore: 2, angleDeg: 3, arriveAboveFieldFt: 1500 }

export interface TopOfDescent {
  ident: string
  name: string
  distanceToTargetNm: number
  /** How far out descent starts, measured back from the stop. */
  descentNm: number
  distanceToTodNm: number
  /** Real minutes until top of descent at the current groundspeed and sim rate. */
  minutesToTod: number
  fromAltFt: number
  toAltFt: number
}

export interface JourneySettings {
  performance: Performance
  maxLegMinutes: number
  limits: RouteLimits
}

export interface Leg {
  id: string
  from: Stop
  to: Stop
  status: 'planned' | 'flown'
  distanceNm: number
  minutes: number
  fuelGal: number
  /** Longer than the aircraft can fly with reserve. Informational only. */
  beyondRange: boolean
  /** Longer than the preferred session. Informational only. */
  beyondSession: boolean
  /** Highest ground under the direct line, when terrain data is available. */
  highestTerrainFt?: number | null
  /** Longest unbroken stretch over water on the direct line. */
  longestWaterNm?: number | null
  /** Terrain comes closer than the clearance to the highest altitude you want to fly. Informational only. */
  aboveCeiling?: boolean
  /** Crosses more water than you said you're happy with. Informational only. */
  overWater?: boolean
  /** Shorter than your shortest leg. Informational only. */
  belowMinimum?: boolean
  /**
   * With radio navigation on, the VORs to fly through in order. null means no VOR route fits your limits,
   * so the leg is shown direct. Missing when radio navigation is off.
   */
  vorRoute?: VorFix[] | null
  /** The radio route is the player's own, not the suggested one. */
  vorRouteChosen?: boolean
  /** The arrival is a stop the player chose. */
  pinned: boolean
  confidence: 'firm' | 'tentative'
  flightId: string | null
  aircraft: string | null
}

export interface Journey {
  id: string
  name: string
  createdAt: number
  lastOpenedAt: number
  status: 'active' | 'complete'
  origin: Stop
  destination: Stop
  /** Stops the player chose that haven't been reached yet. */
  via: Stop[]
  /** Airports the player took off the route, so the planner won't choose them again. */
  avoid: string[]
  performance: Performance
  maxLegMinutes: number
  limits: RouteLimits
  /** Radio routes the player set for particular legs, used whenever that leg is planned. */
  radioRoutes?: RadioRouteChoice[]
  /** What the player set for flying particular legs, in place of what Journeys suggests. */
  legPlans?: LegPlanChoice[]
  legs: Leg[]
}

/**
 * What the player can set for the one flight they are about to fly. Anything missing is left to Journeys: the
 * suggested altitude, the aircraft's usual cruise speed, full tanks.
 */
export interface LegPlanOptions {
  /** Cruise altitude in feet, in place of the suggested one. */
  cruiseFt?: number
  /** True airspeed in knots for this flight, in place of the aircraft's usual cruise. */
  tasKts?: number
  /** Fuel on board at departure, in US gallons. */
  fuelGal?: number
  /** People aboard, the pilot included. */
  people?: number
  /** What the people aboard weigh together, in pounds. */
  peopleLb?: number
  /** Baggage and cargo, in pounds. */
  cargoLb?: number
  /** When the flight leaves, in minutes after midnight on whichever clock the player goes by. */
  departMin?: number
  /** The aircraft's own weights, read from the sim, so the flight's weights can be added up. */
  aircraft?: { emptyLb: number; maxGrossLb: number; fuelLbPerGal: number }
  /** The airport to fly on to when the destination can't be landed at. */
  alternate?: Stop
}

/** The player's own flight plan options for the leg between two airports. */
export interface LegPlanChoice extends LegPlanOptions {
  from: string
  to: string
}

/** What the loaded aircraft holds right now, read from the sim, to fill a flight's options from. */
export interface AircraftLoad {
  /** The aircraft the sim has loaded. */
  aircraftName: string | null
  fuelGal: number | null
  people: number
  peopleLb: number
  cargoLb: number
  /** Whether the aircraft named any payload stations at all. */
  hasStations: boolean
  aircraft: NonNullable<LegPlanOptions['aircraft']> | null
}

/** The widest values a flight's options are kept to. */
export const PLAN_LIMITS = { tasKts: [30, 700] as [number, number], fuelGal: 100000, people: 900, weightLb: 2000000 }

/** The lowest and highest cruise altitude a leg can be planned at, and the step it is kept to, in feet. */
export const CRUISE_CHOICE = { lowestFt: 500, highestFt: 60000, stepFt: 500 }

/** A station on a radio route, kept with its position since the same ident is used in more than one place. */
export interface StationRef {
  ident: string
  lat: number
  lon: number
  /** What the point is, kept with it when it comes from the sim's own data rather than Journeys' list of stations. */
  fix?: Pick<VorFix, 'name' | 'type' | 'freqMhz' | 'magVarDeg' | 'airway'>
}

/** The player's own radio route for the leg between two airports, in place of the suggested one. */
export interface RadioRouteChoice {
  from: string
  to: string
  stations: StationRef[]
}

export interface CreateJourneyInput {
  name: string
  originIdent: string
  destinationIdent: string
  performance: Performance
  maxLegMinutes: number
  limits?: RouteLimits
}

export type RouteEdit =
  | { kind: 'add'; ident: string }
  | { kind: 'remove'; ident: string }
  | { kind: 'replace'; ident: string; withIdent: string }
  | { kind: 'move'; ident: string; offset: -1 | 1 }
  /** A stop dragged to a different airport. Everything before it stays as it is. */
  | { kind: 'drag'; ident: string; withIdent: string; rest: 'keep' | 'replan' }
  | { kind: 'origin'; ident: string }
  | { kind: 'destination'; ident: string }
  | { kind: 'reset' }
  /** Sets the cruise altitude for one leg, or with null goes back to the suggested one. */
  | { kind: 'cruise'; from: string; to: string; cruiseFt: number | null }
  /** Sets some of one leg's flight options; a null clears that option. */
  | { kind: 'plan'; from: string; to: string; changes: { [K in keyof LegPlanOptions]?: LegPlanOptions[K] | null } }
  /** Changes to one leg's radio route: leave a station out, add one by its ident, or go back to the suggestion. */
  | { kind: 'radio-skip'; from: string; to: string; index: number }
  /**
   * `at` is where the new station goes among the leg's stations: 0 puts it first, their count puts it last,
   * just before the arrival. Without it the station goes where it adds the least distance.
   */
  | { kind: 'radio-add'; from: string; to: string; ident: string; at?: number }
  | { kind: 'radio-reset'; from: string; to: string }
  /** Sets one leg's whole route, as an autoroute hands it over. */
  | { kind: 'radio-set'; from: string; to: string; stations: StationRef[] }
  /** Moves the station at `index` one place earlier (-1) or later (1) on the leg's radio route. */
  | { kind: 'radio-move'; from: string; to: string; index: number; offset: -1 | 1 }
  /** Leaves every station out, so the leg is flown straight from its departure to its arrival. */
  | { kind: 'radio-direct'; from: string; to: string }

export interface ReachChoice {
  stop: Stop
  distanceNm: number
  reserveMinutes: number
}

export interface ReachOptions {
  journeyId: string
  plannedStop: Stop
  distanceToPlannedNm: number
  reserveAtPlannedMinutes: number
  canReachPlanned: boolean
  /** A stop past the plan that fuel and groundspeed now allow. */
  further: ReachChoice | null
  /** The best stop short of the plan, when the plan is out of reach. */
  closer: ReachChoice | null
}
