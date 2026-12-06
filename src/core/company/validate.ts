import type { Job } from '../../shared/company'
import type { Airport } from '../../shared/journey'
import type { LogbookFlight, TelemetrySample } from '../../shared/logbook'
import { distanceNm } from '../recorder'
import { jobLoadLb } from './fit'
import { rulesFor, scoreFlight } from './procedures'
import { TUNING } from './tuning'

const S = TUNING.settlement
const n = (value: number) => Math.round(value).toLocaleString('en-US')

export interface JobCheck {
  /** completed: parked at the destination. continues: still open. not-counted: this flight couldn't count toward it. */
  outcome: 'completed' | 'continues' | 'not-counted'
  /** What the job's status is after this flight. */
  status: 'accepted' | 'in-progress' | 'completed'
  onTime: boolean
  /** When it arrived, for a completed job. */
  arrivedAt: number | null
  notes: string[]
}

/**
 * What the aircraft carried at liftoff besides its fuel and its pilot, or null when the sim didn't give the weights.
 * Uses the last sample on the ground before the first one in the air.
 */
export function payloadAtLiftoff(samples: TelemetrySample[], emptyWeightLb: number | undefined, pilotLb: number = S.pilotLb): number | null {
  if (emptyWeightLb === undefined) return null
  const airborne = samples.findIndex((s) => !s.onGround)
  if (airborne < 0) return null
  const at = samples[Math.max(0, airborne - 1)]
  if (at.totalWeightLb === undefined || at.fuelWeightLb === undefined) return null
  return Math.max(0, at.totalWeightLb - at.fuelWeightLb - emptyWeightLb - pilotLb)
}

const near = (point: { lat: number; lon: number } | null, airport: Airport | undefined) =>
  Boolean(point && airport && distanceNm(point.lat, point.lon, airport.lat, airport.lon) <= S.atAirportNm)

/**
 * Checks one finished flight against the job its aircraft was on. A flight that can't count leaves the job open:
 * a job only fails by running out of time or being abandoned.
 */
export function checkJobFlight(input: {
  job: Job
  flight: LogbookFlight
  samples: TelemetrySample[]
  from: Airport | undefined
  to: Airport | undefined
  /** Where it parked, in words, for the notes. */
  parkedAt?: string | null
  /** What the company's pilot weighs. The standard weight when not given. */
  pilotLb?: number
}): JobCheck {
  const { job, flight, samples, from, to } = input
  const status = job.status === 'in-progress' ? 'in-progress' : 'accepted'
  const open = (outcome: JobCheck['outcome'], next: JobCheck['status'], ...notes: string[]): JobCheck => ({ outcome, status: next, onTime: false, arrivedAt: null, notes })
  const startAgain = `The job is still open, and starts again from ${job.from}.`

  if (flight.status !== 'complete') return open('continues', status, 'The flight ended before the aircraft was parked, so the job is still open.')
  if (flight.startedAirborne) return open('not-counted', 'accepted', "This flight was already in the air when recording began, so it couldn't count toward the job.", startAgain)

  const fairness = scoreFlight(samples, flight.extras?.aircraftClass ?? 'unknown', rulesFor(false), flight.extras?.preflight).findings.filter((f) => f.kind === 'fairness')
  if (flight.extras?.crashedAt !== undefined && !fairness.some((f) => f.code === 'crash')) {
    return open('not-counted', 'accepted', 'The sim reported a crash on this flight.', startAgain)
  }
  if (fairness.length > 0) return open('not-counted', 'accepted', ...fairness.map((f) => f.message), startAgain)

  if (status === 'accepted' && !near(flight.origin, from)) {
    return open('not-counted', 'accepted', `This flight didn't leave from ${job.from}, where the job starts.`)
  }

  const notes: string[] = []
  const needed = jobLoadLb(job)
  if (needed > 0) {
    const carried = payloadAtLiftoff(samples, flight.extras?.emptyWeightLb, input.pilotLb)
    if (carried === null) notes.push("The sim didn't report the aircraft's weight, so the load wasn't checked.")
    else if (carried < needed * (1 - S.payloadTolerance)) {
      return open('not-counted', 'accepted', `The aircraft took off with about ${n(carried)} lb on board besides fuel and the pilot. The job needs ${n(needed)} lb.`, startAgain)
    }
  }

  if (!near(flight.destination, to)) {
    const where = input.parkedAt ? `Parked at ${input.parkedAt}` : `Parked away from ${job.to}`
    return open('continues', 'in-progress', ...notes, `${where}. The job continues from here to ${job.to}.`)
  }

  const arrivedAt = flight.landedAt ?? flight.endedAt ?? flight.startedAt
  return { outcome: 'completed', status: 'completed', onTime: arrivedAt <= job.dueBy, arrivedAt, notes }
}
