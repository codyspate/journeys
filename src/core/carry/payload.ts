import type { Job, PayloadReport, PayloadRow, PayloadStation } from '../../shared/carry'
import { jobLoadLb } from './fit'
import { TUNING } from './tuning'

const P = TUNING.payload
const n = (value: number) => Math.round(value).toLocaleString('en-US')

/** What the sim can be asked about payload. Implemented over SimConnect in src/main/payload.ts. */
export interface PayloadPort {
  /** Every payload station the aircraft has. Empty when it has none, or the sim won't say. */
  readStations(): Promise<PayloadStation[]>
  setStation(index: number, weightLb: number): void
  /** Total, fuel and empty weight in pounds. Any of them may be null. */
  readWeights(): Promise<{ totalLb: number | null; fuelLb: number | null; emptyLb: number | null }>
  /** Returns and clears errors the sim reported since the last call. */
  drainErrors(): string[]
}

/** `crew` is the seat beside the pilot: a passenger seat in a small aircraft, a crew member's in an airliner. */
/**
 * Why the load can't be touched right now, in plain words, or null when it can. Weights are only changed with the
 * right aircraft loaded, on the ground and standing still: a change in the air would not count as a fair flight.
 */
export function whyNotLoad(state: { connected: boolean; loadedKey: string | null; aircraftKey: string | null; aircraftName: string; onGround: boolean | null; gsKts: number | null }): string | null {
  if (!state.connected) return "Microsoft Flight Simulator isn't running. Start a flight with the aircraft parked, then load it."
  if (!state.loadedKey || state.loadedKey !== state.aircraftKey) return `The sim has a different aircraft loaded. Load ${state.aircraftName} to put them aboard.`
  if (state.onGround === false) return 'The aircraft is in the air. The load can only be changed on the ground.'
  if (state.onGround === null || state.gsKts === null) return "The sim hasn't reported where the aircraft is yet. Try again in a moment."
  if (state.gsKts > P.stoppedKts) return 'The aircraft is moving. Stop, then load it.'
  return null
}

export type StationKind = 'pilot' | 'crew' | 'seat' | 'cargo' | 'other'

const has = (name: string, words: string[]) => words.some((word) => name.includes(word))

/** What a station is for, going by its name. Names vary by aircraft and are sometimes only a text key. */
export function stationKind(name: string): StationKind {
  const text = name.toLowerCase()
  // Things the aircraft weighs as payload that nobody loads: oil, oxygen, tip tanks, fitted extras, and stations an
  // add-on has switched off.
  if (has(text, ['_off', 'oil', 'tank', 'fuel', 'oxygen', 'prop', 'ballast', 'equipment', 'de-ice', 'deice', 'anti-ice', 'tks', 'mods', 'survival', 'water'])) return 'other'
  if (has(text, ['copilot', 'co-pilot', 'co pilot', 'first officer', 'firstofficer', 'instructor', 'student'])) return 'crew'
  if (has(text, ['pilot', 'captain', 'crew'])) return 'pilot'
  if (has(text, ['bag', 'cargo', 'luggage', 'hold', 'compartment', 'freight', 'pod', 'locker', 'trunk'])) return 'cargo'
  if (has(text, ['pax', 'passenger', 'seat', 'row', 'cabin', 'business', 'economy', 'first class', 'front', 'rear', 'aft', 'fwd', 'forward', 'middle'])) return 'seat'
  return 'other'
}

export interface PayloadPlan {
  /** A weight for every station, in station order. `keep` marks a station that is left as the aircraft has it. */
  targets: { index: number; name: string; weightLb: number; keep?: boolean }[]
  notes: string[]
}

/**
 * Where a load goes. The pilot is set to the player's pilot weight, the same weight the load check takes off. Passengers go one to a seat, starting beside the pilot. When there are more
 * passengers than seat stations, as in an airliner whose cabin is a few stations, they are spread evenly over the
 * cabin and the seat beside the pilot is left to the crew member in it. Cargo is spread over the cargo
 * stations. Whatever has no fitting station goes evenly over every station but the pilot's, so the total is right.
 * Once an aircraft names any seat or cargo station, the rest are its own business (oil, oxygen, fitted extras) and
 * are left as they are.
 */
export function planPayload(stations: PayloadStation[], job: Pick<Job, 'passengers' | 'cargoLb'>, pilotLb: number = TUNING.settlement.pilotLb): PayloadPlan {
  const notes: string[] = []
  const kinds = stations.map((station) => stationKind(station.name))
  // With no station named for the pilot, the first one is theirs: that is where aircraft put the pilot.
  const pilot = kinds.includes('pilot') ? kinds.indexOf('pilot') : stations.length > 1 ? 0 : -1
  const weights = stations.map(() => 0)
  if (pilot >= 0) {
    weights[pilot] = pilotLb
    if (Math.abs(stations[pilot].weightLb - pilotLb) > P.matchLb) notes.push(`The pilot was set to ${n(pilotLb)} lb, the pilot weight you set.`)
  }
  const notPilot = stations.map((_, i) => i).filter((i) => i !== pilot)
  const named = notPilot.filter((i) => kinds[i] !== 'other')
  const others = named.length > 0 ? named : notPilot
  const kept = notPilot.filter((i) => !others.includes(i))
  for (const i of kept) weights[i] = stations[i].weightLb
  const spread = (lb: number, over: number[]) => over.forEach((i) => (weights[i] += lb / over.length))

  let seats = others.filter((i) => kinds[i] === 'seat' || kinds[i] === 'crew')
  const cabin = others.filter((i) => kinds[i] === 'seat')
  if (job.passengers > seats.length && cabin.length > 0) {
    for (const i of seats.filter((seat) => kinds[seat] === 'crew')) weights[i] = stations[i].weightLb
    seats = cabin
  }
  const holds = others.filter((i) => kinds[i] === 'cargo')
  const passengersLb = job.passengers * TUNING.jobs.passengerLb
  if (passengersLb > 0) {
    if (seats.length === 0) spread(passengersLb, others)
    else if (job.passengers <= seats.length) seats.slice(0, job.passengers).forEach((i) => (weights[i] += TUNING.jobs.passengerLb))
    else spread(passengersLb, seats)
  }
  if (job.cargoLb > 0) {
    const emptySeats = seats.filter((i) => weights[i] === 0)
    if (holds.length > 0) spread(job.cargoLb, holds)
    else if (emptySeats.length > 0) {
      spread(job.cargoLb, emptySeats)
      notes.push('This aircraft has no cargo station, so the cargo went on the empty seats.')
    } else spread(job.cargoLb, others)
  }
  if (others.length === 0 && passengersLb + job.cargoLb > 0) notes.push('This aircraft has no payload station to put the load in.')
  return { targets: stations.map((station, i) => ({ index: station.index, name: station.name, weightLb: kept.includes(i) ? weights[i] : Math.round(weights[i]), ...(kept.includes(i) ? { keep: true } : {}) })), notes }
}

/** What is on board besides fuel and the pilot, the same sum the flight check does at liftoff. */
export function carriedLb(weights: { totalLb: number | null; fuelLb: number | null; emptyLb: number | null }, pilotLb: number = TUNING.settlement.pilotLb): number | null {
  if (weights.totalLb === null || weights.fuelLb === null || weights.emptyLb === null) return null
  return Math.max(0, weights.totalLb - weights.fuelLb - weights.emptyLb - pilotLb)
}

function conclude(wrote: boolean, rows: PayloadRow[], job: Pick<Job, 'passengers' | 'cargoLb'>, carried: number | null, notes: string[]): PayloadReport {
  const neededLb = jobLoadLb(job)
  const enough = carried === null ? null : carried >= neededLb * (1 - TUNING.settlement.payloadTolerance)
  const refused = rows.filter((row) => row.status === 'mismatch' || row.status === 'unavailable').length
  const byHand = `Set it on the aircraft's own weight and balance page: ${n(neededLb)} lb besides the pilot, in the baggage area or on any empty seat. Only the total counts. Then check the load here.`
  let summary: string
  if (neededLb === 0) summary = 'There is nothing to load.'
  else if (enough === true) summary = `The load is on board: ${n(carried ?? 0)} lb besides fuel and the pilot, and the parties with you need ${n(neededLb)} lb.`
  else if (enough === false) {
    const found = `The aircraft has ${n(carried ?? 0)} lb on board besides fuel and the pilot, and the parties with you need ${n(neededLb)} lb.`
    summary = wrote ? `This aircraft didn't take the load. ${found} ${byHand}` : `${found} ${byHand}`
  } else if (wrote && refused === 0 && rows.length > 0) summary = "Every station took its weight. The sim didn't report the aircraft's total weight, so the load can't be checked against it."
  else summary = `The sim didn't report the aircraft's weight, so the load can't be checked. ${wrote ? byHand : ''}`.trim()
  if (wrote && refused > 0 && enough === true) notes.push('Some stations read back differently from what was asked. The aircraft may manage its own load, and the total is what counts.')
  return { wrote, rows, neededLb, carriedLb: carried, enough, summary, notes }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Reads the stations and the total, changing nothing. */
export async function checkPayload(port: PayloadPort, job: Pick<Job, 'passengers' | 'cargoLb'>, pilotLb: number = TUNING.settlement.pilotLb): Promise<PayloadReport> {
  const stations = await port.readStations()
  const carried = carriedLb(await port.readWeights(), pilotLb)
  const rows = stations.map((s): PayloadRow => ({ index: s.index, name: s.name, beforeLb: s.weightLb, targetLb: null, actualLb: s.weightLb, status: 'read' }))
  return conclude(false, rows, job, carried, [])
}

/**
 * Sets the aircraft's payload stations to match a load, then reads everything back and reports it, station by
 * station. An aircraft that ignores the writes, or puts its own values back, shows as such and is judged on its total.
 */
export async function loadPayload(
  port: PayloadPort,
  job: Pick<Job, 'passengers' | 'cargoLb'>,
  pause: (ms: number) => Promise<unknown> = wait,
  pilotLb: number = TUNING.settlement.pilotLb
): Promise<PayloadReport> {
  const before = await port.readStations()
  const plan = planPayload(before, job, pilotLb)
  port.drainErrors()
  for (const target of plan.targets) if (!target.keep) port.setStation(target.index, target.weightLb)
  await pause(P.settleMs)
  const after = await port.readStations()
  const carried = carriedLb(await port.readWeights(), pilotLb)
  const rows = plan.targets.map((target, i): PayloadRow => {
    const actual = after.find((station) => station.index === target.index)?.weightLb ?? null
    if (target.keep) return { index: target.index, name: target.name, beforeLb: before[i].weightLb, targetLb: null, actualLb: actual, status: 'read' }
    const matched = actual !== null && Math.abs(actual - target.weightLb) <= P.matchLb
    const status = actual === null ? 'unavailable' : !matched ? 'mismatch' : Math.abs(before[i].weightLb - target.weightLb) <= P.matchLb ? 'unchanged' : 'set'
    return { index: target.index, name: target.name, beforeLb: before[i].weightLb, targetLb: target.weightLb, actualLb: actual, status }
  })
  const refused = port.drainErrors()
  const notes = [...plan.notes]
  if (refused.length > 0) notes.push('The sim refused some of the changes.')
  return conclude(true, rows, job, carried, notes)
}
