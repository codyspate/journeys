import type { AircraftType, CargoKind, Job, JobKind, Nature, TravelerKind } from '../../shared/carry'
import type { Airport } from '../../shared/journey'
import { distanceNm } from '../recorder'
import { AIRCRAFT_TYPES } from './catalog'
import { rng, type Rng } from './rng'
import { TUNING } from './tuning'

const T = TUNING.jobs
const D = T.demand
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

/** The UTC day a time falls on, counted from 1970. An airport's offers change when this does. */
export const dayOf = (time: number) => Math.floor(time / DAY_MS)

/** Bush country: a short runway, or none that is paved. */
export const isBushAirport = (airport: Pick<Airport, 'runwayFt' | 'hardSurface'>) => airport.runwayFt < T.bushRunwayFt || !airport.hardSurface

/** Whether a type can use an airport at all. */
export const canUse = (type: Pick<AircraftType, 'minRunwayFt' | 'needsHardRunway'>, airport: Pick<Airport, 'runwayFt' | 'hardSurface'>) =>
  airport.runwayFt >= type.minRunwayFt && (!type.needsHardRunway || airport.hardSurface)

const tier = <R extends { upTo: number }>(tiers: readonly R[], amount: number): R => tiers.find((t) => amount <= t.upTo) ?? tiers[tiers.length - 1]

export function minReputationFor(seats: number): number {
  return (T.minReputation.find((t) => seats <= t.upToSeats) ?? T.minReputation[T.minReputation.length - 1]).reputation
}

/** The fare for a trip, in cents, rounded to a whole dollar. */
export function jobPay(job: { kind: JobKind; distanceNm: number; passengers: number; cargoLb: number }, factors: { hardDestination: boolean; urgent: boolean; reputation: number }): number {
  const load =
    job.passengers * job.distanceNm * tier(T.passengerMileCents, job.passengers).cents + job.cargoLb * job.distanceNm * tier(T.poundMileCents, job.cargoLb).cents
  const cents =
    (T.baseFeeCents + load) *
    T.kindPay[job.kind] *
    (factors.hardDestination ? T.hardDestinationPay : 1) *
    (factors.urgent ? T.urgentPay : 1) *
    (1 + (T.reputationPay * Math.min(100, Math.max(0, factors.reputation))) / 100)
  return Math.round(cents / 100) * 100
}

function loadFor(kind: JobKind, type: AircraftType, r: Rng): { passengers: number; cargoLb: number } {
  const seatsByWeight = Math.min(type.seats, Math.floor(type.maxPayloadLb / T.passengerLb))
  const passengers = () => Math.max(1, Math.round(seatsByWeight * r.between(T.passengerShare[0], T.passengerShare[1])))
  const cargo = () => Math.max(T.minCargoLb, Math.round((type.maxPayloadLb * r.between(T.cargoShare[0], T.cargoShare[1])) / 10) * 10)
  if (kind === 'cargo') return { passengers: 0, cargoLb: cargo() }
  if (kind === 'bush' && r.chance(T.bushCargoChance)) return { passengers: 0, cargoLb: cargo() }
  return { passengers: passengers(), cargoLb: 0 }
}

const sizePull = (airport: Airport) => D.sizePull[airport.size] * (airport.scheduled ? D.scheduledPull : 1)

/**
 * How strongly a trip of one kind is drawn from one airport to another. People head for bigger places, most of all
 * from small ones. Cargo goes out from the bigger places to the small ones and comes back in from them. All of it
 * falls away with distance. Where the player's own Journey goes is never part of this.
 */
export function pull(kind: JobKind, cargo: boolean, from: Airport, to: Airport, nm: number): number {
  const nearness = 1 / (1 + (nm / D.halfNm[kind]) ** 2)
  if (kind === 'bush') return (isBushAirport(to) ? D.bushPull : 1) * nearness
  if (cargo && from.size !== 'small') return D.cargoOutPull[to.size] * nearness
  return sizePull(to) ** D.peoplePower[from.size] * nearness
}

const place = (airport: Airport) => airport.city || airport.name

const PEOPLE: Record<TravelerKind, readonly string[]> = {
  regular: [
    'Visiting family in {to}.',
    'On the way home to {to}.',
    'A few days of work in {to}.',
    'Going to a wedding near {to}.',
    'Moving a student and their boxes to {to}.',
    'Old friends meeting up in {to}.',
    'Heading to {to} for a long weekend.'
  ],
  nervous: [
    'A first trip in a small aircraft, to see a new grandchild in {to}.',
    "Doesn't like flying, and has to be in {to} anyway.",
    'Talked into flying to {to} by a friend who is coming along.'
  ],
  sightseer: [
    'Here for the view on the way to {to}, with cameras.',
    'A birthday present: a flight over the country between here and {to}.',
    'Bird watchers bound for {to}, in no hurry at all.'
  ],
  connection: [
    'An airline flight to catch out of {to}.',
    'A ferry leaves {to} soon, and they need to be on it.',
    'A meeting in {to} that starts whether they are there or not.'
  ],
  medical: [
    'A hospital appointment in {to}.',
    'A patient going to {to} for treatment, with a relative.',
    'A nurse with a patient who needs the clinic in {to}.'
  ]
}

const CARGO: Record<CargoKind, readonly string[]> = {
  general: [
    'Machine parts for a workshop in {to}.',
    'Mail and packages for {to}.',
    'Tools and fittings for a construction site near {to}.',
    'Boxes of groceries for the store in {to}.',
    'Tires and spare parts for a garage in {to}.'
  ],
  fragile: [
    'Laboratory instruments for {to}, packed in foam.',
    'Crates of glassware for a restaurant in {to}.',
    'A restored clock going back to its owner in {to}.'
  ],
  perishable: [
    'Fresh fish on ice, wanted in {to} while it is still fresh.',
    'Cut flowers for a market in {to}.',
    'Chilled medicines for the pharmacy in {to}.'
  ],
  livestock: [
    'Day-old chicks for a farm near {to}.',
    'Two sheepdogs in crates, going to a new home near {to}.',
    'Beehives for an orchard outside {to}.'
  ]
}

/**
 * The people and cargo at an airport on one UTC day who want to go somewhere. The same seed, airport and day always
 * give the same list, so nothing changes between looks. Empty for an airport with nowhere to send anything.
 */
export function generateJobs(input: { airport: Airport; day: number; seed: string; airports: Airport[]; reputation: number }): Job[] {
  const { airport, day, seed, reputation } = input
  const types = AIRCRAFT_TYPES.filter((type) => type.seats <= T.maxSeatsBySize[airport.size] && canUse(type, airport))
  if (types.length === 0) return []
  const profile = isBushAirport(airport) ? 'bush' : airport.scheduled ? 'scheduled' : 'regular'
  const reach = Math.max(...Object.values(T.distanceNm).map(([, longest]) => longest)) * T.partWay.beyondFactor
  const others = input.airports
    .filter((other) => other.ident !== airport.ident)
    .map((other) => ({ airport: other, nm: distanceNm(airport.lat, airport.lon, other.lat, other.lon) }))
    .filter((other) => other.nm <= reach)

  const board = rng(seed, airport.ident, day)
  const [least, most] = T.perDay[airport.size]
  const known = Math.min(T.knownExtraMost, Math.max(0, Math.floor((reputation - TUNING.reputation.starting) / T.knownExtraEvery)))
  const count = board.int(least, most) + (airport.scheduled ? T.scheduledExtra : 0) + known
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
    const load = loadFor(kind, type, r)
    const isCargo = load.passengers === 0
    const inReach = others.filter((n) => n.nm >= shortest && n.nm <= farthest && canUse(type, n.airport))

    // Some people are heading further than this aircraft goes, and will take a ride to a bigger place on their way.
    let destination: { airport: Airport; nm: number } | undefined
    let onward: Airport | undefined
    if (kind === 'passengers' && r.chance(T.partWay.chance)) {
      const far = r.weighted(
        others.filter((n) => n.nm > farthest && n.nm <= farthest * T.partWay.beyondFactor && n.airport.size !== 'small'),
        (n) => pull(kind, false, airport, n.airport, n.nm)
      )
      if (far) {
        const hubs = inReach
          .filter((n) => n.airport.size !== 'small')
          .map((n) => ({ ...n, left: distanceNm(n.airport.lat, n.airport.lon, far.airport.lat, far.airport.lon) }))
          .filter((n) => n.left < far.nm - n.nm / 2)
        destination = r.weighted(hubs, (n) => sizePull(n.airport) * (far.nm - n.left))
        if (destination) onward = far.airport
      }
    }
    destination ??= r.weighted(inReach, (n) => pull(kind, isCargo, airport, n.airport, n.nm))
    if (!destination) continue

    const to = destination.airport
    const nature: Nature = isCargo
      ? (r.weighted(Object.keys(T.cargoKinds) as CargoKind[], (k) => (k === 'livestock' && airport.size === 'large' ? 0 : T.cargoKinds[k])) ?? 'general')
      : onward
        ? 'connection'
        : (r.weighted(Object.keys(T.travelers) as TravelerKind[], (k) => {
            if (k === 'connection' && !to.scheduled) return 0
            if (k === 'medical' && to.size === 'small') return 0
            if (k === 'sightseer') return T.travelers[k] * (kind === 'bush' || kind === 'charter' ? 3 : 1)
            return T.travelers[k]
          }) ?? 'regular')
    const lines: readonly string[] = isCargo ? CARGO[nature as CargoKind] : PEOPLE[nature as TravelerKind]
    const reason = onward
      ? `Heading for ${place(onward)}. A ride as far as ${place(to)} gets them to a flight onward.`
      : lines[r.int(0, lines.length - 1)].replace('{to}', place(to))

    const urgent = nature === 'medical' || nature === 'perishable' || nature === 'connection' ? true : nature === 'sightseer' ? false : r.chance(T.urgentChance)
    const [soonest, latest] = urgent ? T.dueHours.urgent : T.dueHours.normal
    const expiresAt = dayStart + DAY_MS
    const trip = Math.round(destination.nm)
    const pay = jobPay({ kind, distanceNm: trip, ...load }, { hardDestination: isBushAirport(to), urgent, reputation })
    const trust = nature === 'fragile' || nature === 'medical' ? T.trustReputation[nature] : 0
    jobs.push({
      id: `${airport.ident}-${day}-${i}`,
      kind,
      from: airport.ident,
      to: to.ident,
      distanceNm: trip,
      ...load,
      payCents: onward ? Math.round((pay * T.partWay.payShare) / 100) * 100 : pay,
      postedAt: dayStart,
      expiresAt,
      dueBy: expiresAt + r.int(soonest, latest) * HOUR_MS,
      minReputation: Math.max(minReputationFor(type.seats), trust),
      nature,
      reason,
      ...(urgent ? { urgent } : {}),
      ...(onward ? { onwardTo: onward.ident } : {})
    })
  }
  return jobs
}
