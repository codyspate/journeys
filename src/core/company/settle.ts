import type { AircraftType, CompanyAircraft, Difficulty, FlightSettlement, Job, JobKind, JobResult } from '../../shared/company'
import type { Airport } from '../../shared/journey'
import { blockMinutes, type LogbookFlight, type TelemetrySample } from '../../shared/logbook'
import { formatMoney } from '../../shared/money'
import { ACCOUNT } from './accounts'
import type { EntryDraft } from './ledger'
import { TUNING } from './tuning'
import { checkJobFlight } from './validate'
import { wear } from './wear'

const S = TUNING.settlement
const HOUR_MS = 3_600_000

const REVENUE: Record<JobKind, string> = {
  passengers: ACCOUNT.passengerRevenue,
  cargo: ACCOUNT.cargoRevenue,
  charter: ACCOUNT.charterRevenue,
  bush: ACCOUNT.bushRevenue,
  ferry: ACCOUNT.ferryRevenue
}

const one = (value: number) => (Math.round(value * 10) / 10).toFixed(1)

export interface SettleInput {
  flight: LogbookFlight
  samples: TelemetrySample[]
  aircraft: CompanyAircraft
  type: AircraftType
  /** The open job this aircraft is on, if any. */
  job: Job | null
  difficulty: Difficulty
  /** What the company's pilot weighs. The standard weight when not given. */
  pilotLb?: number
  /** What the same airframe had in its tanks when its last company flight ended, or null if there wasn't one. */
  previousFuelEndGal: number | null
  /** The airport at a position, within the distance that counts as being there. */
  airportAt(point: { lat: number; lon: number } | null): Airport | null
  airport(ident: string): Airport | undefined
}

export interface SettleResult {
  /** What to post. Each has its own key, so settling the same flight twice posts nothing new. */
  entries: EntryDraft[]
  settlement: FlightSettlement
  /** The job as it stands after this flight, or null if there was none. */
  job: Job | null
  aircraft: CompanyAircraft
  reputationDelta: number
}

/** The cash side of a cost: money out of Cash and into an expense account, tagged with the aircraft. */
function cost(flight: LogbookFlight, aircraftId: string, what: string, account: string, cents: number, memo: string): EntryDraft {
  return {
    postedAt: flight.endedAt ?? flight.startedAt,
    idempotencyKey: `flight:${flight.id}:${what}`,
    memo,
    source: { kind: 'flight', flightId: flight.id },
    lines: [
      { account, amountCents: cents, aircraftId },
      { account: ACCOUNT.cash, amountCents: -cents, aircraftId }
    ]
  }
}

/** What a late arrival costs: a share of the pay for each hour, up to a limit, by difficulty. */
export function latePenalty(payCents: number, lateMs: number, difficulty: Difficulty): { cents: number; reputation: number } {
  if (lateMs <= 0) return { cents: 0, reputation: 0 }
  const rule = S.latePenalty[difficulty]
  const share = Math.min(rule.max, (rule.perHour * lateMs) / HOUR_MS)
  return { cents: Math.round(payCents * share), reputation: rule.reputation }
}

function lateBy(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 90) return `${minutes} minute${minutes === 1 ? '' : 's'}`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`
}

/**
 * Works out everything one finished flight means for the company: fuel bought before it, the landing fee, the
 * rental, and the job it was flown for. Pure: the caller posts the entries and saves the records in one go.
 */
export function settleFlight(input: SettleInput): SettleResult {
  const { flight, aircraft, type, difficulty } = input
  const at = flight.endedAt ?? flight.startedAt
  const entries: EntryDraft[] = []
  const lines: FlightSettlement['lines'] = []
  const notes: string[] = []
  const origin = flight.startedAirborne ? null : input.airportAt(flight.origin)
  const parked = flight.status === 'complete' ? input.airportAt(flight.destination) : null

  // Fuel added since this aircraft last flew for the company, at the price where it was added.
  const uplift = input.previousFuelEndGal === null ? 0 : flight.fuelStartGal - input.previousFuelEndGal
  if (uplift >= S.minFuelUpliftGal) {
    const price = S.fuelCentsPerGal[type.fuelType][origin?.size ?? 'small']
    const cents = Math.round(uplift * price)
    const label = `Fuel: ${one(uplift)} gal${origin ? ` at ${origin.ident}` : ''}, ${formatMoney(price)} a gallon`
    entries.push(cost(flight, aircraft.id, 'fuel', ACCOUNT.fuel, cents, label))
    lines.push({ label, amountCents: -cents })
  }
  const burned = flight.fuelStartGal - flight.fuelEndGal
  if (burned > 0) notes.push(`Burned ${one(burned)} gal of fuel.`)

  // A landing fee where it landed, if that was an airport.
  const lastLanding = flight.landings[flight.landings.length - 1]
  const landedAt = lastLanding ? input.airportAt(lastLanding) : null
  if (landedAt) {
    const cents = Math.round(S.landingFee.baseCents[landedAt.size] * Math.max(S.landingFee.minFactor, type.maxPayloadLb / 1000))
    const label = `Landing fee at ${landedAt.ident}`
    entries.push(cost(flight, aircraft.id, 'landing', ACCOUNT.landingAndParkingFees, cents, label))
    lines.push({ label, amountCents: -cents })
  }

  // Rental by the hour, start to stop.
  const hours = (blockMinutes(flight) ?? 0) / 60
  if (aircraft.ownership.kind === 'rented' && hours > 0) {
    const cents = Math.round(hours * aircraft.ownership.hourlyCents)
    if (cents > 0) {
      const label = `Rental: ${one(hours)} h at ${formatMoney(aircraft.ownership.hourlyCents)} an hour`
      entries.push(cost(flight, aircraft.id, 'rental', ACCOUNT.leasesAndRentals, cents, label))
      lines.push({ label, amountCents: -cents })
    }
  }

  // An aircraft the company owns or leases is the company's to keep up: routine upkeep by the hour, and wear from how it was flown.
  let condition = aircraft.condition
  const wearNotes: string[] = []
  if (aircraft.ownership.kind !== 'rented') {
    const cents = Math.round(hours * type.hourlyMaintenanceCents)
    if (cents > 0) {
      const label = `Upkeep: ${one(hours)} h at ${formatMoney(type.hourlyMaintenanceCents)} an hour`
      entries.push(cost(flight, aircraft.id, 'maintenance', ACCOUNT.maintenance, cents, label))
      lines.push({ label, amountCents: -cents })
    }
    const worn = wear(flight, difficulty, hours)
    condition = Math.min(100, Math.max(0, condition + worn.conditionDelta))
    wearNotes.push(...worn.notes)
  }

  const movedTo = flight.status === 'complete' ? (parked?.ident ?? '') : aircraft.location
  const nextAircraft: CompanyAircraft = { ...aircraft, location: movedTo, hours: aircraft.hours + hours, hoursSinceInspection: aircraft.hoursSinceInspection + hours, condition }

  let job = input.job
  let jobOutcome: FlightSettlement['jobOutcome'] = null
  let reputationDelta = 0
  if (job) {
    const check = checkJobFlight({ job, flight, samples: input.samples, from: input.airport(job.from), to: input.airport(job.to), parkedAt: parked?.ident ?? null, pilotLb: input.pilotLb })
    jobOutcome = check.outcome
    notes.push(...check.notes)
    if (check.outcome === 'completed') {
      const resultNotes: string[] = []
      /** Notes that already appear as a line with an amount, so the flight's own card doesn't say them twice. */
      const shown = new Set<string>()
      const smooth = lastLanding && lastLanding.touchdownFpm !== null && Math.abs(lastLanding.touchdownFpm) <= S.smoothLanding.maxFpm && lastLanding.bounces === 0
      const bonusCents = smooth ? Math.round(job.payCents * S.smoothLanding.bonus) : 0
      const late = latePenalty(job.payCents, (check.arrivedAt ?? at) - job.dueBy, difficulty)
      reputationDelta = check.onTime ? S.reputation.onTime : late.reputation
      const revenue = job.payCents + bonusCents
      const payoutCents = revenue - late.cents

      lines.push({ label: `Job pay: ${job.from} to ${job.to}`, amountCents: job.payCents })
      if (bonusCents > 0) {
        const label = `Smooth landing at ${Math.round(Math.abs(lastLanding.touchdownFpm ?? 0))} fpm: +${Math.round(S.smoothLanding.bonus * 100)}% bonus`
        lines.push({ label, amountCents: bonusCents })
        resultNotes.push(label)
        shown.add(label)
      }
      if (!check.onTime) {
        const label = `Arrived ${lateBy((check.arrivedAt ?? at) - job.dueBy)} late`
        if (late.cents > 0) lines.push({ label, amountCents: -late.cents })
        if (late.cents > 0) shown.add(label)
        resultNotes.push(late.cents > 0 ? label : `${label}. Nothing is taken off for that on this difficulty.`)
        if (late.reputation < 0) resultNotes.push('Arriving late cost some reputation.')
      } else resultNotes.push('Arrived on time.')

      entries.push({
        postedAt: at,
        idempotencyKey: `job:${job.id}:payout`,
        memo: `Job ${job.from} to ${job.to}`,
        source: { kind: 'job', jobId: job.id, flightId: flight.id },
        lines: [
          { account: ACCOUNT.cash, amountCents: payoutCents, aircraftId: aircraft.id },
          ...(late.cents > 0 ? [{ account: ACCOUNT.penalties, amountCents: late.cents, aircraftId: aircraft.id }] : []),
          { account: REVENUE[job.kind], amountCents: -revenue, aircraftId: aircraft.id }
        ]
      })
      const result: JobResult = { completedAt: check.arrivedAt ?? at, onTime: check.onTime, payoutCents, bonusCents, penaltyCents: late.cents, reputationDelta, notes: [...check.notes, ...resultNotes] }
      notes.push(...resultNotes.filter((note) => !shown.has(note)))
      job = { ...job, status: 'completed', flightId: flight.id, result }
      nextAircraft.status = 'available'
      nextAircraft.assignedTo = null
    } else {
      job = { ...job, status: check.status }
    }
  }

  notes.push(...wearNotes)
  return {
    entries,
    settlement: { flightId: flight.id, at, aircraftId: aircraft.id, lines, jobId: job?.id ?? null, jobOutcome, notes },
    job,
    aircraft: nextAircraft,
    reputationDelta
  }
}
