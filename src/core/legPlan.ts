import type { NavLogRow, PlanFigures } from '../shared/brief'
import { CRUISE_CHOICE, type Journey, type Leg, type LegPlanChoice, type LegPlanOptions, type Performance, PLAN_LIMITS } from '../shared/journey'
import { distanceNm } from './recorder'

/**
 * The options a player sets for the one flight they are about to fly (altitude, speed, fuel on board, who and what
 * is aboard, when they leave), and the figures worked out from them. Pure.
 */

/** The player's own options for a leg, or none. */
export function planOf(journey: Journey, leg: Pick<Leg, 'from' | 'to'>): LegPlanChoice | null {
  return journey.legPlans?.find((plan) => plan.from === leg.from.ident && plan.to === leg.to.ident) ?? null
}

const whole = (value: number, low: number, high: number, step = 1) => Math.max(low, Math.min(high, Math.round(value / step) * step))

/** One option's value made safe to keep, or an error saying what is wrong with it. */
function kept<K extends keyof LegPlanOptions>(key: K, value: NonNullable<LegPlanOptions[K]>): LegPlanOptions[K] {
  if (key === 'aircraft') {
    const { emptyLb, maxGrossLb, fuelLbPerGal } = value as NonNullable<LegPlanOptions['aircraft']>
    if (![emptyLb, maxGrossLb, fuelLbPerGal].every((part) => typeof part === 'number' && Number.isFinite(part) && part >= 0))
      throw new Error("Those aircraft weights aren't numbers.")
    return { emptyLb: Math.round(emptyLb), maxGrossLb: Math.round(maxGrossLb), fuelLbPerGal: Math.round(fuelLbPerGal * 100) / 100 } as LegPlanOptions[K]
  }
  if (key === 'alternate') {
    const given = (typeof value === 'object' ? value : {}) as Partial<Record<keyof NonNullable<LegPlanOptions['alternate']>, unknown>>
    const { ident, name, lat, lon } = given
    const placed = typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
    if (typeof ident !== 'string' || !ident.trim() || !placed) throw new Error("That alternate isn't an airport with a position.")
    const shown = typeof name === 'string' && name.trim() ? name.trim() : ident.trim()
    return { ident: ident.trim().toUpperCase().slice(0, 12), name: shown.slice(0, 120), lat: lat as number, lon: lon as number } as LegPlanOptions[K]
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error("That isn't a number.")
  const number = value as number
  const limits = PLAN_LIMITS
  const result =
    key === 'cruiseFt'
      ? whole(number, CRUISE_CHOICE.lowestFt, CRUISE_CHOICE.highestFt, CRUISE_CHOICE.stepFt)
      : key === 'tasKts'
        ? whole(number, limits.tasKts[0], limits.tasKts[1])
        : key === 'fuelGal'
          ? Math.round(Math.max(0, Math.min(limits.fuelGal, number)) * 10) / 10
          : key === 'people'
            ? whole(number, 0, limits.people)
            : key === 'departMin'
              ? ((Math.round(number) % 1440) + 1440) % 1440
              : whole(number, 0, limits.weightLb)
  return result as LegPlanOptions[K]
}

/**
 * Sets some of a leg's options, leaving the others. A null clears that option, back to what Journeys works out.
 * The route itself doesn't change.
 */
export function withPlanChanges(journey: Journey, from: string, to: string, changes: { [K in keyof LegPlanOptions]?: LegPlanOptions[K] | null }): Journey {
  const others = (journey.legPlans ?? []).filter((plan) => !(plan.from === from && plan.to === to))
  const before = (journey.legPlans ?? []).find((plan) => plan.from === from && plan.to === to)
  const options: LegPlanOptions = {}
  if (before) for (const key of PLAN_KEYS) if (before[key] !== undefined) Object.assign(options, { [key]: before[key] })
  for (const key of PLAN_KEYS) {
    if (!(key in changes)) continue
    const value = changes[key]
    if (value === null || value === undefined) delete options[key]
    else Object.assign(options, { [key]: kept(key, value as never) })
  }
  return { ...journey, legPlans: Object.keys(options).length ? [...others, { from, to, ...options }] : others }
}

const PLAN_KEYS: (keyof LegPlanOptions)[] = ['cruiseFt', 'tasKts', 'fuelGal', 'people', 'peopleLb', 'cargoLb', 'departMin', 'aircraft', 'alternate']

/** The aircraft's numbers with this flight's own cruise speed in place of the usual one, when the player set one. */
export function performanceFor(journey: Journey, leg: Pick<Leg, 'from' | 'to'>): Performance {
  const tasKts = planOf(journey, leg)?.tasKts
  return tasKts ? { ...journey.performance, cruiseKts: tasKts } : journey.performance
}

/** A payload station as the sim names it, with what it weighs now. */
export interface StationLoad {
  name: string
  weightLb: number
}

/** Station names that mean a person sits there. Anything else is taken as cargo. */
const SEAT = /pilot|copilot|co-pilot|passenger|pax|crew|seat|occupant|student|instructor|observer|front|rear|row|cabin attendant|flight attendant/i
const NOT_SEAT = /bag|cargo|luggage|freight|hold|locker|compartment|ballast|tank|pod/i

/** Who and what is aboard, from the aircraft's payload stations: people are stations named as seats that carry weight. */
export function loadFromStations(stations: StationLoad[]): { people: number; peopleLb: number; cargoLb: number } {
  let people = 0
  let peopleLb = 0
  let cargoLb = 0
  for (const station of stations) {
    const weight = Number.isFinite(station.weightLb) ? Math.max(0, station.weightLb) : 0
    if (SEAT.test(station.name) && !NOT_SEAT.test(station.name)) {
      if (weight >= 1) people++
      peopleLb += weight
    } else cargoLb += weight
  }
  return { people, peopleLb: Math.round(peopleLb), cargoLb: Math.round(cargoLb) }
}

/** The figures for one flight: speed, fuel, weights and times, from the player's options and the nav log. */
export function planFigures(journey: Journey, leg: Leg, navLog: NavLogRow[]): PlanFigures {
  const own = planOf(journey, leg)
  const performance = performanceFor(journey, leg)
  const last = navLog[navLog.length - 1]
  const flightMinutes = last ? last.totalMinutes : leg.minutes
  const flightFuelGal = last ? last.fuelUsedGal : leg.fuelGal
  const reserveGal = (performance.reserveMinutes / 60) * performance.burnGph
  const fuelOnBoardGal = own?.fuelGal ?? performance.usableFuelGal
  const fuelAtArrivalGal = fuelOnBoardGal - flightFuelGal
  const payloadLb = own?.peopleLb !== undefined || own?.cargoLb !== undefined ? (own.peopleLb ?? 0) + (own.cargoLb ?? 0) : null
  const aircraft = own?.aircraft ?? null
  const rampLb = aircraft && payloadLb !== null ? Math.round(aircraft.emptyLb + payloadLb + fuelOnBoardGal * aircraft.fuelLbPerGal) : null
  const landingLb = rampLb !== null && aircraft ? Math.round(rampLb - flightFuelGal * aircraft.fuelLbPerGal) : null
  const departMin = own?.departMin ?? null
  // On to the alternate: straight from the destination, in still air, at this flight's speed and burn.
  const chosen = own?.alternate ?? null
  const alternateNm = chosen ? distanceNm(leg.to.lat, leg.to.lon, chosen.lat, chosen.lon) : 0
  const alternateMinutes = performance.cruiseKts > 0 ? (alternateNm / performance.cruiseKts) * 60 : 0
  const alternateFuelGal = (alternateMinutes / 60) * performance.burnGph
  const alternate = chosen
    ? { ...chosen, distanceNm: alternateNm, minutes: alternateMinutes, fuelGal: alternateFuelGal, fuelAtAlternateGal: fuelAtArrivalGal - alternateFuelGal }
    : null
  return {
    tasKts: performance.cruiseKts,
    tasChosen: own?.tasKts !== undefined,
    burnGph: performance.burnGph,
    flightMinutes,
    flightFuelGal,
    fuelOnBoardGal,
    fuelChosen: own?.fuelGal !== undefined,
    reserveGal,
    fuelAtArrivalGal,
    belowReserve: fuelAtArrivalGal < reserveGal,
    people: own?.people ?? null,
    peopleLb: own?.peopleLb ?? null,
    cargoLb: own?.cargoLb ?? null,
    payloadLb,
    rampLb,
    landingLb,
    maxGrossLb: aircraft && aircraft.maxGrossLb > 0 ? aircraft.maxGrossLb : null,
    overMaxGross: rampLb !== null && aircraft !== null && aircraft.maxGrossLb > 0 && rampLb > aircraft.maxGrossLb,
    departMin,
    arriveMin: departMin === null ? null : Math.round(departMin + flightMinutes) % 1440,
    alternate,
    alternateBelowReserve: alternate !== null && alternate.fuelAtAlternateGal < reserveGal
  }
}
