import type { AircraftType, Difficulty, Job, JobKind } from '../../shared/company'
import type { Airport } from '../../shared/journey'
import { distanceNm } from '../recorder'
import { AIRCRAFT_TYPES } from './catalog'
import { type Rng, rng } from './rng'
import { TUNING } from './tuning'

const T = TUNING.jobs
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

export const dayOf = (time: number) => Math.floor(time / DAY_MS)

/** Short or unpaved: the kind of place bush work goes to and from. */
export const isBushAirport = (airport: Pick<Airport, 'runwayFt' | 'hardSurface'>) => airport.runwayFt < T.bushRunwayFt || !airport.hardSurface

/** Whether an aircraft type can use an airport's longest runway. */
export const canUse = (type: Pick<AircraftType, 'minRunwayFt' | 'needsHardRunway'>, airport: Pick<Airport, 'runwayFt' | 'hardSurface'>) =>
  airport.runwayFt >= type.minRunwayFt && (airport.hardSurface || !type.needsHardRunway)

const tier = <R extends { upTo: number }>(tiers: readonly R[], amount: number): R => tiers.find((t) => amount <= t.upTo) ?? tiers[tiers.length - 1]

export function minReputationFor(seats: number): number {
  return (T.minReputation.find((t) => seats <= t.upToSeats) ?? T.minReputation[T.minReputation.length - 1]).reputation
}

/** What a job pays, in cents, rounded to a whole dollar. */
export function jobPay(job: { kind: JobKind; distanceNm: number; passengers: number; cargoLb: number }, factors: { hardDestination: boolean; urgent: boolean; reputation: number; difficulty: Difficulty }): number {
  const load =
    job.passengers * job.distanceNm * tier(T.passengerMileCents, job.passengers).cents + job.cargoLb * job.distanceNm * tier(T.poundMileCents, job.cargoLb).cents
  const cents =
    (T.baseFeeCents + load) *
    T.kindPay[job.kind] *
    (factors.hardDestination ? T.hardDestinationPay : 1) *
    (factors.urgent ? T.urgentPay : 1) *
    (1 + (T.reputationPay * Math.min(100, Math.max(0, factors.reputation))) / 100) *
    T.difficultyPay[factors.difficulty]
  return Math.round(cents / 100) * 100
}

function loadFor(kind: JobKind, type: AircraftType, r: Rng): { passengers: number; cargoLb: number } {
  const seatsByWeight = Math.min(type.seats, Math.floor(type.maxPayloadLb / T.passengerLb))
  const passengers = () => Math.max(1, Math.round(seatsByWeight * r.between(T.passengerShare[0], T.passengerShare[1])))
  const cargo = () => Math.max(T.minCargoLb, Math.round((type.maxPayloadLb * r.between(T.cargoShare[0], T.cargoShare[1])) / 10) * 10)
  if (kind === 'ferry') return { passengers: 0, cargoLb: 0 }
  if (kind === 'cargo') return { passengers: 0, cargoLb: cargo() }
  if (kind === 'bush' && r.chance(T.bushCargoChance)) return { passengers: 0, cargoLb: cargo() }
  return { passengers: passengers(), cargoLb: 0 }
}

/** How well a destination suits a kind of work. Zero means never. */
function suits(kind: JobKind, airport: Airport): number {
  if (kind === 'bush') return isBushAirport(airport) ? T.suitedDestination : 1
  if (kind === 'passengers') return airport.scheduled ? T.suitedDestination : 1
  if (kind === 'cargo') return airport.size === 'small' ? 1 : T.suitedDestination
  return 1
}

/**
 * The jobs an airport offers on one UTC day. The same seed, airport and day always give the same list, so nothing
 * has to be stored until a job is accepted. Every job can be flown in at least one catalog type.
 */
export function generateJobs(input: { airport: Airport; day: number; seed: string; airports: Airport[]; reputation: number; difficulty: Difficulty }): Job[] {
  const { airport, day, seed, airports, reputation, difficulty } = input
  const profile = isBushAirport(airport) ? 'bush' : airport.scheduled ? 'scheduled' : 'regular'
  const types = AIRCRAFT_TYPES.filter((type) => canUse(type, airport) && type.seats <= T.maxSeatsBySize[airport.size])
  if (types.length === 0) return []

  // Every airport close enough to matter, with its distance worked out once.
  const reach = Math.max(...Object.values(T.distanceNm).map(([, max]) => max))
  const nearby: { airport: Airport; nm: number }[] = []
  for (const other of airports) {
    if (other.ident === airport.ident || Math.abs(other.lat - airport.lat) * 60 > reach) continue
    const nm = distanceNm(airport.lat, airport.lon, other.lat, other.lon)
    if (nm <= reach) nearby.push({ airport: other, nm })
  }

  const board = rng(seed, airport.ident, day)
  const [least, most] = T.perDay[airport.size]
  const count = board.int(least, most) + (airport.scheduled ? T.scheduledExtra : 0)
  const dayStart = day * DAY_MS
  const jobs: Job[] = []

  for (let i = 0; i < count; i++) {
    const r = rng(seed, airport.ident, day, i)
    const kind = r.weighted(Object.keys(T.kindWeights[profile]) as JobKind[], (k) => T.kindWeights[profile][k])
    if (!kind) continue
    const type = r.weighted(
      types.filter((t) => kind !== 'bush' || (!t.needsHardRunway && t.seats <= T.bushMaxSeats)),
      (t) => 1 / (1 + t.seats / T.smallTypeBiasSeats)
    )
    if (!type) continue

    const [shortest, longest] = T.distanceNm[kind]
    const farthest = Math.min(longest, type.rangeNm * T.usableRange)
    if (farthest < shortest) continue
    const target = shortest + (farthest - shortest) * r.next() ** T.shortTripBias
    const inBand = nearby.filter((n) => n.nm >= shortest && n.nm <= farthest && canUse(type, n.airport))
    const close = inBand.filter((n) => Math.abs(n.nm - target) <= target * T.destinationSpread)
    const destination = r.weighted(close.length > 0 ? close : inBand, (n) => suits(kind, n.airport))
    if (!destination) continue

    const load = loadFor(kind, type, r)
    const urgent = r.chance(T.urgentChance)
    const [soonest, latest] = urgent ? T.dueHours.urgent : T.dueHours.normal
    const expiresAt = dayStart + DAY_MS
    const trip = Math.round(destination.nm)
    jobs.push({
      id: `${airport.ident}-${day}-${i}`,
      kind,
      from: airport.ident,
      to: destination.airport.ident,
      distanceNm: trip,
      ...load,
      payCents: jobPay({ kind, distanceNm: trip, ...load }, { hardDestination: isBushAirport(destination.airport), urgent, reputation, difficulty }),
      postedAt: dayStart,
      expiresAt,
      dueBy: expiresAt + r.int(soonest, latest) * HOUR_MS,
      minReputation: minReputationFor(type.seats),
      status: 'offered'
    })
  }
  return jobs
}
