import type { AircraftType, Company, CompanyAircraft, FlightSettlement, Job, JobKind, JobResult, PilotCandidate, StaffPilot } from '../../shared/company'
import type { Airport } from '../../shared/journey'
import { formatMoney } from '../../shared/money'
import { ACCOUNT } from './accounts'
import { AIRCRAFT_TYPES } from './catalog'
import { fitProblems } from './fit'
import type { EntryDraft } from './ledger'
import { rng } from './rng'
import { latePenalty } from './settle'
import { TUNING } from './tuning'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const MONTH = TUNING.clock.monthMs
const P = TUNING.staff
const A = TUNING.ai
const S = TUNING.settlement
const one = (value: number) => (Math.round(value * 10) / 10).toFixed(1)

const REVENUE: Record<JobKind, string> = {
  passengers: ACCOUNT.passengerRevenue,
  cargo: ACCOUNT.cargoRevenue,
  charter: ACCOUNT.charterRevenue,
  bush: ACCOUNT.bushRevenue,
  ferry: ACCOUNT.ferryRevenue
}

// Made-up names, mixed at random.
const FIRST = ['Ana', 'Ben', 'Carmen', 'Dev', 'Elif', 'Farid', 'Grace', 'Hugo', 'Ines', 'Jonas', 'Kirra', 'Leo', 'Mina', 'Noor', 'Omar', 'Petra', 'Quinn', 'Rosa', 'Sam', 'Tariq', 'Uma', 'Viktor', 'Wren', 'Yara']
const LAST = ['Abara', 'Brandt', 'Castell', 'Dufrene', 'Eklund', 'Farrow', 'Galvez', 'Hale', 'Ishida', 'Jovic', 'Kessler', 'Lindqvist', 'Marlow', 'Navarro', 'Okafor', 'Pryce', 'Quist', 'Renner', 'Sato', 'Tamm', 'Urban', 'Vance', 'Whitlow', 'Zielke']

/** The catalog types a pilot of a rating can fly: everything up to a price that rises with the rating. */
export function ratedTypes(rating: number): string[] {
  const limit = P.ratingPriceLimitCents[Math.min(5, Math.max(1, rating)) - 1] ?? Infinity
  return AIRCRAFT_TYPES.filter((type) => type.listPriceCents < limit).map((type) => type.id)
}

/** Which round of offers a moment falls in. */
export const offerRound = (time: number) => Math.floor(time / P.offersEveryMs)

/** The people on offer in one round. The same seed and round always give the same people. */
export function candidates(seed: string, round: number): PilotCandidate[] {
  const list: PilotCandidate[] = []
  for (let i = 0; i < P.offers; i++) {
    const r = rng(seed, 'pilot', round, i)
    // Lower ratings are more common.
    const rating = r.weighted([1, 2, 3, 4, 5], (value) => 6 - value) ?? 1
    const [from, to] = P.hours[rating - 1]
    list.push({
      id: `pilot-${round}-${i}`,
      name: `${r.pick(FIRST)} ${r.pick(LAST)}`,
      rating,
      typeRatings: ratedTypes(rating),
      hours: Math.round(r.between(from, to) / 10) * 10,
      monthlySalaryCents: P.monthlySalaryCents[rating - 1]
    })
  }
  return list
}

/** A new hire. Pay starts counting now, and the first month is paid a month from now. */
export function hire(candidate: PilotCandidate, id: string, homeBase: string, now: number): StaffPilot {
  return {
    id,
    candidateId: candidate.id,
    name: candidate.name,
    homeBase,
    rating: candidate.rating,
    typeRatings: candidate.typeRatings,
    hours: candidate.hours,
    monthlySalaryCents: candidate.monthlySalaryCents,
    hiredAt: now,
    status: 'available',
    availableAt: now,
    nextSalaryAt: now + MONTH,
    salariesPaid: 0,
    aircraftId: null,
    takesJobs: false,
    nextLookAt: null
  }
}

export const isOnStaff = (pilot: StaffPilot) => pilot.leftAt === undefined

function salaryEntry(pilot: StaffPilot, cents: number, key: string, memo: string, at: number): EntryDraft {
  return {
    postedAt: at,
    idempotencyKey: `salary:${pilot.id}:${key}`,
    memo,
    source: { kind: 'salary', staffId: pilot.id },
    lines: [
      { account: ACCOUNT.salaries, amountCents: cents },
      { account: ACCOUNT.cash, amountCents: -cents }
    ]
  }
}

/** The month's pay that has come due. */
export function paySalary(pilot: StaffPilot): { pilot: StaffPilot; entry: EntryDraft } {
  const number = pilot.salariesPaid + 1
  return {
    pilot: { ...pilot, salariesPaid: number, nextSalaryAt: pilot.nextSalaryAt + MONTH },
    entry: salaryEntry(pilot, pilot.monthlySalaryCents, String(number), `Pay for ${pilot.name}, month ${number}`, pilot.nextSalaryAt)
  }
}

/** Letting a pilot go: they are paid for the part of the month they worked. No entry when that comes to nothing. */
export function letGo(pilot: StaffPilot, now: number): { pilot: StaffPilot; entry: EntryDraft | null } {
  const worked = Math.min(1, Math.max(0, (now - (pilot.nextSalaryAt - MONTH)) / MONTH))
  const cents = Math.round(pilot.monthlySalaryCents * worked)
  return {
    pilot: { ...pilot, leftAt: now, aircraftId: null, takesJobs: false, nextLookAt: null },
    entry: cents > 0 ? salaryEntry(pilot, cents, 'final', `Final pay for ${pilot.name}`, now) : null
  }
}

/** How long a hired pilot takes over a distance in a type, before any delay. */
export const flightHours = (distanceNm: number, type: Pick<AircraftType, 'cruiseKts'>) => distanceNm / type.cruiseKts + A.groundHours

/** A flight home with nothing on board and no pay. */
export function positioningJob(aircraft: CompanyAircraft, to: string, distanceNm: number, at: number): Job {
  return {
    id: `home:${aircraft.id}:${at}`,
    kind: 'ferry',
    from: aircraft.location,
    to,
    distanceNm: Math.round(distanceNm),
    passengers: 0,
    cargoLb: 0,
    payCents: 0,
    postedAt: at,
    expiresAt: at,
    dueBy: at + 30 * DAY,
    minReputation: 0,
    status: 'offered',
    positioning: true
  }
}

/** A hired pilot sets off on a job. How long it takes is drawn once, here, from the company's seed and the job. */
export function depart(input: { job: Job; aircraft: CompanyAircraft; type: AircraftType; pilot: StaffPilot; at: number; seed: string }): { job: Job; aircraft: CompanyAircraft; pilot: StaffPilot } {
  const { job, aircraft, type, pilot, at } = input
  const r = rng(input.seed, 'ai', job.id, 'depart')
  const chance = A.delayChance.base + A.delayChance.perRating * pilot.rating + (aircraft.condition < A.delayChance.wornBelow ? A.delayChance.worn : 0)
  let hours = flightHours(job.distanceNm, type)
  if (r.chance(Math.max(0, chance))) hours *= r.between(A.delayFactor[0], A.delayFactor[1])
  const arrivesAt = at + Math.round(hours * HOUR)
  return {
    job: { ...job, status: 'in-progress', acceptedAt: at, aircraftId: aircraft.id, flownBy: pilot.id, departedAt: at, arrivesAt },
    aircraft: { ...aircraft, status: 'on-job', assignedTo: pilot.id, busyUntil: arrivesAt },
    pilot: { ...pilot, status: 'flying', availableAt: arrivesAt, nextLookAt: null }
  }
}

function lateBy(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 90) return `${minutes} minute${minutes === 1 ? '' : 's'}`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`
}

/**
 * A hired pilot lands: what the flight cost and paid, and how the job, the aircraft and the pilot stand afterwards.
 * Charged the same way as a flight by the player, with fuel worked out from the type's burn instead of read from the sim.
 */
export function arrive(input: {
  job: Job
  aircraft: CompanyAircraft
  type: AircraftType
  pilot: StaffPilot
  company: Pick<Company, 'difficulty' | 'seed'>
  airport(ident: string): Airport | undefined
}): { job: Job; aircraft: CompanyAircraft; pilot: StaffPilot; entries: EntryDraft[]; settlement: FlightSettlement; reputationDelta: number } {
  const { job, aircraft, type, pilot, company } = input
  const at = job.arrivesAt ?? job.dueBy
  const hours = Math.max(0, at - (job.departedAt ?? at)) / HOUR
  const r = rng(company.seed, 'ai', job.id, 'arrive')
  const entries: EntryDraft[] = []
  const lines: FlightSettlement['lines'] = []
  const notes: string[] = [`Flown by ${pilot.name} in ${aircraft.registration}, ${one(hours)} h.`]
  const cost = (what: string, account: string, cents: number, label: string) => {
    if (cents <= 0) return
    entries.push({
      postedAt: at,
      idempotencyKey: `job:${job.id}:ai:${what}`,
      memo: label,
      source: { kind: 'job', jobId: job.id, flightId: null },
      lines: [
        { account, amountCents: cents, aircraftId: aircraft.id },
        { account: ACCOUNT.cash, amountCents: -cents, aircraftId: aircraft.id }
      ]
    })
    lines.push({ label, amountCents: -cents })
  }

  const from = input.airport(job.from)
  const to = input.airport(job.to)
  const gallons = hours * type.fuelGph
  const price = S.fuelCentsPerGal[type.fuelType][from?.size ?? 'small']
  cost('fuel', ACCOUNT.fuel, Math.round(gallons * price), `Fuel: ${one(gallons)} gal at ${job.from}, ${formatMoney(price)} a gallon`)
  if (to) cost('landing', ACCOUNT.landingAndParkingFees, Math.round(S.landingFee.baseCents[to.size] * Math.max(S.landingFee.minFactor, type.maxPayloadLb / 1000)), `Landing fee at ${job.to}`)

  let condition = aircraft.condition
  if (aircraft.ownership.kind === 'rented') {
    cost('rental', ACCOUNT.leasesAndRentals, Math.round(hours * aircraft.ownership.hourlyCents), `Rental: ${one(hours)} h at ${formatMoney(aircraft.ownership.hourlyCents)} an hour`)
  } else {
    cost('maintenance', ACCOUNT.maintenance, Math.round(hours * type.hourlyMaintenanceCents), `Upkeep: ${one(hours)} h at ${formatMoney(type.hourlyMaintenanceCents)} an hour`)
    const factor = TUNING.wear.difficulty[company.difficulty]
    let points = hours * TUNING.wear.perHour * factor
    const [gentlest, hardest] = A.touchdownFpm[Math.min(5, Math.max(1, pilot.rating)) - 1]
    const fpm = Math.round(r.between(gentlest, hardest))
    const hard = TUNING.wear.hardLanding.find((level) => fpm > level.overFpm)
    if (hard) {
      points += hard.points * factor
      notes.push(`Hard landing at ${fpm} fpm: condition −${one(hard.points * factor)}%`)
    }
    condition = Math.min(100, Math.max(0, condition - points))
  }

  let reputationDelta = 0
  let result: JobResult | undefined
  if (!job.positioning) {
    const lateMs = at - job.dueBy
    const late = latePenalty(job.payCents, lateMs, company.difficulty)
    const onTime = lateMs <= 0
    reputationDelta = onTime ? S.reputation.onTime : late.reputation
    const payoutCents = job.payCents - late.cents
    const resultNotes: string[] = []
    lines.push({ label: `Job pay: ${job.from} to ${job.to}`, amountCents: job.payCents })
    if (onTime) resultNotes.push('Arrived on time.')
    else {
      const label = `Arrived ${lateBy(lateMs)} late`
      if (late.cents > 0) lines.push({ label, amountCents: -late.cents })
      else resultNotes.push(`${label}. Nothing is taken off for that on this difficulty.`)
      if (late.reputation < 0) resultNotes.push('Arriving late cost some reputation.')
    }
    entries.push({
      postedAt: at,
      idempotencyKey: `job:${job.id}:payout`,
      memo: `Job ${job.from} to ${job.to}`,
      source: { kind: 'job', jobId: job.id, flightId: null },
      lines: [
        { account: ACCOUNT.cash, amountCents: payoutCents, aircraftId: aircraft.id },
        ...(late.cents > 0 ? [{ account: ACCOUNT.penalties, amountCents: late.cents, aircraftId: aircraft.id }] : []),
        { account: REVENUE[job.kind], amountCents: -job.payCents, aircraftId: aircraft.id }
      ]
    })
    notes.push(...resultNotes)
    result = { completedAt: at, onTime, payoutCents, bonusCents: 0, penaltyCents: late.cents, reputationDelta, notes: [`Flown by ${pilot.name}.`, ...resultNotes] }
  } else {
    notes.push(`${aircraft.registration} was brought to ${job.to} with nothing on board.`)
  }

  const rest = Math.max(A.restMinHours, hours * A.restShare)
  return {
    job: { ...job, status: 'completed', ...(result ? { result } : {}) },
    aircraft: { ...aircraft, location: job.to, hours: aircraft.hours + hours, hoursSinceInspection: aircraft.hoursSinceInspection + hours, condition, status: 'available', assignedTo: null, busyUntil: null },
    pilot: { ...pilot, hours: pilot.hours + hours, status: 'resting', availableAt: at + Math.round(rest * HOUR) },
    entries,
    settlement: { flightId: `ai:${job.id}`, at, aircraftId: aircraft.id, lines, jobId: job.id, jobOutcome: 'completed', notes, flownBy: pilot.name },
    reputationDelta
  }
}

/** The offer a pilot on the standing rule takes: the best pay for the time it takes, among those the aircraft and the company can do. */
export function bestOffer(offers: Job[], input: { type: AircraftType; reputation: number; at: number; airport(ident: string): Airport | undefined }): Job | null {
  let best: Job | null = null
  let bestRate = -Infinity
  for (const offer of offers) {
    if (offer.expiresAt <= input.at || offer.minReputation > input.reputation) continue
    if (fitProblems(offer, input.type, input.airport(offer.from), input.airport(offer.to)).length > 0) continue
    const rate = offer.payCents / flightHours(offer.distanceNm, input.type)
    if (rate > bestRate || (rate === bestRate && best !== null && offer.id < best.id)) {
      best = offer
      bestRate = rate
    }
  }
  return best
}
