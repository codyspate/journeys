import type { AircraftType, Capacity, PayloadStation } from '../../shared/carry'
import { stationKind } from './payload'
import { TUNING } from './tuning'

const C = TUNING.capacity

/** What the sim says about the aircraft it has loaded, read while parked. Any weight may be null. */
export interface CapacityReading {
  stations: PayloadStation[]
  emptyLb: number | null
  maxGrossLb: number | null
  /** 0 or null in aircraft that don't have one. */
  maxZeroFuelLb: number | null
  fuelLb: number | null
}

/** Station names that stand for part of a cabin, not one seat: the number of stations says nothing about seats. */
const SECTIONS = ['cabin', 'business', 'economy', 'first class', 'row', 'zone', 'section', 'class']

/**
 * How many passengers have a seat, going by the payload stations: one for each station named as a seat, with the
 * seat beside the pilot counted. null when the names don't say, or when stations stand for whole parts of a cabin.
 */
export function seatsFrom(stations: PayloadStation[]): number | null {
  const names = stations.map((station) => station.name.toLowerCase())
  if (names.some((name) => SECTIONS.some((word) => name.includes(word)))) return null
  const kinds = stations.map((station) => stationKind(station.name))
  const seats = kinds.filter((kind) => kind === 'seat' || kind === 'crew').length
  return seats > 0 ? seats : null
}

/** What the aircraft weighs as payload that nobody loads, such as oil and oxygen, once it names its seats or cargo. */
function fittedLb(stations: PayloadStation[]): number {
  const kinds = stations.map((station) => stationKind(station.name))
  if (kinds.every((kind) => kind === 'other')) return 0
  return stations.reduce((sum, station, i) => sum + (kinds[i] === 'other' ? Math.max(0, station.weightLb) : 0), 0)
}

/**
 * The most the aircraft can carry besides fuel and the pilot, with the fuel now on board: up to its maximum weight,
 * and no more than its zero-fuel limit allows where it has one. null when the sim's weights don't add up.
 */
export function maxPayloadFrom(reading: CapacityReading, pilotLb: number): number | null {
  const { emptyLb, maxGrossLb, maxZeroFuelLb, fuelLb } = reading
  if (emptyLb === null || maxGrossLb === null || !(emptyLb > 0) || !(maxGrossLb > emptyLb)) return null
  const limits = [maxGrossLb - Math.max(0, fuelLb ?? 0)]
  if (maxZeroFuelLb !== null && maxZeroFuelLb > emptyLb) limits.push(maxZeroFuelLb)
  const payload = Math.floor(Math.min(...limits) - emptyLb - pilotLb - fittedLb(reading.stations))
  return payload >= C.leastPayloadLb ? payload : null
}

/** What an aircraft can carry, from one reading. null when the reading says nothing useful. */
export function capacityFrom(reading: CapacityReading, pilotLb: number, at: number): Capacity | null {
  const maxPayloadLb = maxPayloadFrom(reading, pilotLb)
  let seats = seatsFrom(reading.stations)
  // A seat nobody could sit in for weight isn't one to offer.
  if (seats !== null && maxPayloadLb !== null) seats = Math.min(seats, Math.floor(maxPayloadLb / TUNING.jobs.passengerLb))
  return seats === null && maxPayloadLb === null ? null : { at, seats, maxPayloadLb }
}

/**
 * The aircraft as offers are fitted to it: its kind, with the seats and load the sim gave in place of the kind's own.
 * With a reading and no kind there is still enough to offer for; range and runway are then left to the pilot.
 */
export function withCapacity(type: AircraftType | null, capacity: Capacity | null, name: string): AircraftType | null {
  if (!capacity) return type
  if (type) return { ...type, seats: capacity.seats ?? type.seats, maxPayloadLb: capacity.maxPayloadLb ?? type.maxPayloadLb }
  if (capacity.maxPayloadLb === null) return null
  return {
    id: '',
    name,
    titles: [],
    seats: capacity.seats ?? Math.floor(capacity.maxPayloadLb / TUNING.jobs.passengerLb),
    maxPayloadLb: capacity.maxPayloadLb,
    cruiseKts: 0,
    rangeNm: Number.MAX_SAFE_INTEGER,
    fuelGph: 0,
    fuelType: 'avgas',
    minRunwayFt: 0,
    needsHardRunway: false
  }
}
