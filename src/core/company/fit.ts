import type { AircraftType, FitProblem, Job } from '../../shared/company'
import type { Airport } from '../../shared/journey'
import { TUNING } from './tuning'

const n = (value: number) => Math.round(value).toLocaleString('en-US')

export const jobLoadLb = (job: Pick<Job, 'passengers' | 'cargoLb'>) => job.passengers * TUNING.jobs.passengerLb + job.cargoLb

/** How far a type goes on a job, keeping a reserve. */
export const usableRangeNm = (type: Pick<AircraftType, 'rangeNm'>) => Math.floor(type.rangeNm * TUNING.jobs.usableRange)

/**
 * Every limit a job runs into with an aircraft type, saying which one and by how much. Empty when it fits.
 * An airport that isn't known is left out of the runway checks rather than counted against the job.
 */
export function fitProblems(job: Pick<Job, 'passengers' | 'cargoLb' | 'distanceNm'>, type: AircraftType, from: Airport | undefined, to: Airport | undefined): FitProblem[] {
  const problems: FitProblem[] = []
  if (job.passengers > type.seats) {
    const seats = type.seats === 1 ? '1 passenger seat' : `${type.seats} passenger seats`
    problems.push({ limit: 'seats', message: `${job.passengers} passengers, and the ${type.name} has ${seats}: ${job.passengers - type.seats} too many.` })
  }
  const load = jobLoadLb(job)
  if (load > type.maxPayloadLb) {
    problems.push({ limit: 'payload', message: `The load is ${n(load)} lb, and the ${type.name} carries ${n(type.maxPayloadLb)} lb: ${n(load - type.maxPayloadLb)} lb over.` })
  }
  const range = usableRangeNm(type)
  if (job.distanceNm > range) {
    problems.push({ limit: 'range', message: `The trip is ${n(job.distanceNm)} nm, and the ${type.name} goes ${n(range)} nm with a reserve: ${n(job.distanceNm - range)} nm short.` })
  }
  for (const airport of [from, to]) {
    if (!airport) continue
    if (airport.runwayFt < type.minRunwayFt) {
      problems.push({
        limit: 'runway',
        message: `The longest runway at ${airport.ident} is ${n(airport.runwayFt)} ft, and the ${type.name} needs ${n(type.minRunwayFt)} ft: ${n(type.minRunwayFt - airport.runwayFt)} ft short.`
      })
    } else if (type.needsHardRunway && !airport.hardSurface) {
      problems.push({ limit: 'surface', message: `${airport.ident} has no paved runway, and the ${type.name} needs one.` })
    }
  }
  return problems
}
