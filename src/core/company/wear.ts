import type { AircraftType, CompanyAircraft, Difficulty, MaintenanceQuote } from '../../shared/company'
import type { Airport } from '../../shared/journey'
import type { LogbookFlight } from '../../shared/logbook'
import { TUNING } from './tuning'

const W = TUNING.wear
const M = TUNING.maintenance
const one = (value: number) => (Math.round(value * 10) / 10).toFixed(1)

/**
 * What a flight took out of the aircraft, in points of condition, with a note for each thing that counted.
 * Hours always count a little; hard landings, bounces, high G, overspeed, stalls and a crash count more.
 */
export function wear(flight: LogbookFlight, difficulty: Difficulty, blockHours: number): { conditionDelta: number; notes: string[] } {
  const factor = W.difficulty[difficulty]
  const notes: string[] = []
  let points = blockHours * W.perHour * factor
  const add = (amount: number, note: (lost: string) => string) => {
    const lost = amount * factor
    points += lost
    notes.push(note(one(lost)))
  }

  for (const landing of flight.landings) {
    const fpm = landing.touchdownFpm === null ? 0 : Math.abs(landing.touchdownFpm)
    const hard = W.hardLanding.find((level) => fpm > level.overFpm)
    if (hard) add(hard.points, (lost) => `Hard landing at ${Math.round(fpm)} fpm: condition −${lost}%`)
    if (landing.bounces > 0) add(landing.bounces * W.perBounce, (lost) => `${landing.bounces === 1 ? 'A bounce' : `${landing.bounces} bounces`} on landing: condition −${lost}%`)
  }
  const peakG = Math.max(flight.maxG, flight.extras?.peakG ?? 0)
  const g = W.highG.find((level) => peakG > level.overG)
  if (g) add(g.points, (lost) => `Pulled ${one(peakG)} G: condition −${lost}%`)
  const overspeeds = flight.events.filter((event) => event.type === 'overspeed').length
  if (overspeeds > 0) add(overspeeds * W.perOverspeed, (lost) => `Flew past the speed limit${overspeeds === 1 ? '' : ` ${overspeeds} times`}: condition −${lost}%`)
  const stalls = Math.min(W.stallsCounted, flight.events.filter((event) => event.type === 'stall').length)
  if (stalls > 0) add(stalls * W.perStall, (lost) => `Stall warning${stalls === 1 ? '' : 's'} in flight: condition −${lost}%`)
  if (flight.extras?.crashedAt !== undefined) add(W.crash, (lost) => `The sim reported a crash: condition −${lost}%`)

  return { conditionDelta: -points, notes }
}

export const groundedBelow = (difficulty: Difficulty) => M.groundedBelow[difficulty]
export const isGrounded = (aircraft: Pick<CompanyAircraft, 'condition' | 'ownership'>, difficulty: Difficulty) =>
  aircraft.ownership.kind !== 'rented' && aircraft.condition < groundedBelow(difficulty)
export const hoursToInspection = (aircraft: Pick<CompanyAircraft, 'hoursSinceInspection'>, type: Pick<AircraftType, 'inspectionEveryHours'>) =>
  type.inspectionEveryHours - aircraft.hoursSinceInspection

/** Where the shop is: the home base at the normal price, or any large airport for more. null where there is none. */
export function shopFactor(airport: Pick<Airport, 'ident' | 'size'> | undefined, homeBase: string): number | null {
  if (!airport) return null
  if (airport.ident === homeBase) return 1
  return airport.size === 'large' ? M.awayFactor : null
}

export function inspectionQuote(type: Pick<AircraftType, 'hourlyMaintenanceCents'>, factor: number): MaintenanceQuote {
  return { costCents: Math.round((type.hourlyMaintenanceCents * M.inspectionHoursOfCost * factor) / 100) * 100, hours: M.inspectionHours }
}

/** Putting condition back to 100. null when there is too little wear to be worth it. */
export function repairQuote(aircraft: Pick<CompanyAircraft, 'condition'>, type: Pick<AircraftType, 'listPriceCents'>, factor: number): MaintenanceQuote | null {
  const points = 100 - aircraft.condition
  if (points < M.repairMinPoints) return null
  return {
    costCents: Math.round((type.listPriceCents * M.repairSharePerPoint * points * factor) / 100) * 100,
    hours: Math.max(M.repairMinHours, Math.ceil(points * M.repairHoursPerPoint))
  }
}

/** Why an aircraft can't take jobs right now, in plain words. Empty when it can. */
export function whyUnavailable(aircraft: CompanyAircraft, type: AircraftType, difficulty: Difficulty, now: number): string[] {
  const reasons: string[] = []
  if (aircraft.status === 'in-maintenance' && aircraft.busyUntil !== null && aircraft.busyUntil > now) {
    const hours = Math.max(1, Math.ceil((aircraft.busyUntil - now) / 3_600_000))
    reasons.push(`${aircraft.registration} is in the shop for ${aircraft.work ?? 'maintenance'}, for about ${hours} more hour${hours === 1 ? '' : 's'}.`)
  }
  if (aircraft.ownership.kind === 'rented') return reasons
  if (isGrounded(aircraft, difficulty)) reasons.push(`${aircraft.registration} is grounded: its condition is ${Math.floor(aircraft.condition)}%, and it needs ${groundedBelow(difficulty)}% to fly jobs. A repair puts that right.`)
  const left = hoursToInspection(aircraft, type)
  if (left <= 0) reasons.push(`${aircraft.registration} is ${one(-left)} h past its inspection, and can't take jobs until it has one.`)
  return reasons
}
