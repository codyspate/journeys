import type { AircraftType, FlightReport, Job, JobKind, Party, PartyResult } from '../../shared/carry'
import type { Airport } from '../../shared/journey'
import type { AircraftClass, LogbookFlight, TelemetrySample } from '../../shared/logbook'
import { formatMoney } from '../../shared/money'
import { distanceNm } from '../recorder'
import { ACCOUNT } from './accounts'
import { cabinEvents, clampComfort, comfortFor } from './comfort'
import { jobLoadLb } from './fit'
import { isBushAirport } from './jobs'
import type { EntryDraft } from './ledger'
import { rulesFor, scoreFlight } from './procedures'
import { TUNING } from './tuning'

const S = TUNING.settlement
const F = TUNING.fare
const R = TUNING.reputation
const HOUR_MS = 3_600_000

const REVENUE: Record<JobKind, string> = {
  passengers: ACCOUNT.passengerRevenue,
  cargo: ACCOUNT.cargoRevenue,
  charter: ACCOUNT.charterRevenue,
  bush: ACCOUNT.bushRevenue
}

const one = (value: number) => (Math.round(value * 10) / 10).toFixed(1)
const n = (value: number) => Math.round(value).toLocaleString('en-US')
const percent = (share: number) => `${Math.round(share * 100)}%`

/** What a party is, in a few words: "3 passengers to KSEA". */
export function partySummary(job: Pick<Job, 'passengers' | 'cargoLb' | 'to'>): string {
  const what = job.passengers > 0 ? `${job.passengers} passenger${job.passengers === 1 ? '' : 's'}` : `${n(job.cargoLb)} lb of cargo`
  return `${what} to ${job.to}`
}

/** A change to how the pilot is thought of at one airport. */
export interface ReputationChange {
  ident: string
  delta: number
  why: string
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

/** The share of the fare a comfort score earns: all of it when comfortable, a little more when very, and less below that. */
export function comfortShare(comfort: number): number {
  if (comfort >= F.bonusAt) return 1 + F.bonus
  if (comfort >= F.fullAt) return 1
  return Math.max(0, (comfort - F.nothingAt) / (F.fullAt - F.nothingAt))
}

/** The share of the fare lost to arriving late, for a party that minds lateness this much. */
export function lateShare(lateMs: number, minds: number): number {
  if (lateMs <= 0) return 0
  return Math.min(1, Math.min(F.late.max, (F.late.perHour * lateMs) / HOUR_MS) * minds)
}

function lateBy(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 90) return `${minutes} minute${minutes === 1 ? '' : 's'}`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`
}

/**
 * What a party pays when they get off, and how it was worked out. `share` scales the whole fare, for a party let off
 * short of where they were going. Never below zero.
 */
export function fareFor(party: Pick<Party, 'job' | 'comfort'>, arrivedAt: number, share = 1): { fareCents: number; lines: PartyResult['lines']; notes: string[] } {
  const { job } = party
  const lines: PartyResult['lines'] = [{ label: `Fare agreed: ${job.from} to ${job.to}`, amountCents: job.payCents }]
  const notes: string[] = []
  let fare = job.payCents
  const step = (label: string, next: number) => {
    const rounded = Math.max(0, Math.round(next))
    if (rounded !== fare) lines.push({ label, amountCents: rounded - fare })
    fare = rounded
  }
  if (share !== 1) step(`Let off short of ${job.to}: ${percent(share)} of the fare`, fare * share)
  const comfort = comfortShare(party.comfort)
  if (comfort > 1) step(`A very comfortable flight, ${n(party.comfort)} out of 100: ${percent(F.bonus)} more`, fare * comfort)
  else if (comfort < 1) step(`Comfort ${n(party.comfort)} out of 100: ${percent(comfort)} of the fare`, fare * comfort)
  const late = lateShare(arrivedAt - job.dueBy, TUNING.comfort.minds[job.nature].late)
  if (arrivedAt > job.dueBy) {
    if (late > 0) step(`Arrived ${lateBy(arrivedAt - job.dueBy)} late: ${percent(late)} off`, fare * (1 - late))
    else notes.push(`Arrived ${lateBy(arrivedAt - job.dueBy)} late, which they didn't mind.`)
  } else notes.push('Arrived in good time.')
  return { fareCents: fare, lines, notes }
}

/** The ledger entry for a fare. Nothing is posted for a fare of zero. */
function fareEntry(party: Party, fareCents: number, at: number, flightId: string | null): EntryDraft[] {
  if (fareCents <= 0) return []
  return [
    {
      postedAt: at,
      idempotencyKey: `party:${party.id}:fare`,
      memo: `Fare: ${partySummary(party.job)} from ${party.job.from}`,
      source: { kind: 'party', partyId: party.id, flightId },
      lines: [
        { account: ACCOUNT.cash, amountCents: fareCents, aircraftId: party.airframeKey },
        { account: REVENUE[party.job.kind], amountCents: -fareCents, aircraftId: party.airframeKey }
      ]
    }
  ]
}

const SIZE_RANK = { small: 0, medium: 1, large: 2 } as const

/** Whether someone left at an airport could travel on from it: an ordinary field, or one no smaller than where they were going. */
export const hasWayOnward = (here: Airport, destination: Airport | undefined) =>
  !isBushAirport(here) || (destination !== undefined && isBushAirport(destination) && SIZE_RANK[here.size] >= SIZE_RANK[destination.size])

export type LetOffKind = 'change-of-mind' | 'never-flown' | 'nearby' | 'stranded'

/** What letting a party off where they are now would mean, before it is done. */
export function letOffKind(party: Party, here: Airport | undefined, destination: Airport | undefined, now: number): LetOffKind {
  if (!party.flown || party.at === party.job.from) {
    return !party.flown && now - party.acceptedAt <= F.changeOfMindMinutes * 60_000 ? 'change-of-mind' : 'never-flown'
  }
  if (!here || !destination) return 'stranded'
  const near = Math.max(F.nearbyMinNm, party.job.distanceNm * F.nearbyTripShare)
  return distanceNm(here.lat, here.lon, destination.lat, destination.lon) <= near && hasWayOnward(here, destination) ? 'nearby' : 'stranded'
}

/** What the player is told before letting a party off. */
export function letOffText(kind: LetOffKind, party: Party): { label: string; text: string } {
  const what = party.job.passengers > 0 ? 'them' : 'it'
  if (kind === 'change-of-mind') return { label: 'Change your mind', text: `You only just agreed to this, so nothing is lost by letting ${what} go.` }
  if (kind === 'never-flown') return { label: `Don't carry ${what} after all`, text: `Nothing is paid, and you lose a little of your name at ${party.job.from}.` }
  if (kind === 'nearby') {
    return {
      label: `Let ${what} off here`,
      text: `This is close to ${party.job.to}, and there is a way onward from here. They pay ${percent(F.nearbyShare)} of what the whole trip would have, and your name stays as it is.`
    }
  }
  return { label: `Let ${what} off here`, text: `This isn't close enough to ${party.job.to}, or there is no way onward from here. Nothing is paid, and your name suffers.` }
}

/** Lets a party off where they are, or gives up on one never flown. Pure: the caller posts and saves in one go. */
export function letOff(party: Party, here: Airport | undefined, destination: Airport | undefined, now: number, gaveUpWaiting = false): { party: Party; entries: EntryDraft[]; reputation: ReputationChange[] } {
  const kind = letOffKind(party, here, destination, now)
  const where = party.at
  const lastFlight = party.flightIds[party.flightIds.length - 1] ?? null
  const close = (status: Party['status'], fareCents: number, reputationDelta: number, lines: PartyResult['lines'], notes: string[]): Party => ({
    ...party,
    status,
    result: { at: now, where, fareCents, reputationDelta, lines, notes: gaveUpWaiting ? ['They waited as long as they could, then made other plans.', ...notes] : notes }
  })
  if (kind === 'change-of-mind') return { party: close('gave-up', 0, 0, [], ['Let go straight after being taken. Nothing lost.']), entries: [], reputation: [] }
  if (kind === 'never-flown') {
    return {
      party: close('gave-up', 0, R.neverFlown, [], ['Taken, and never flown anywhere.']),
      entries: [],
      reputation: [{ ident: party.job.from, delta: R.neverFlown, why: `Took ${partySummary(party.job)} and never flew them` }]
    }
  }
  if (kind === 'nearby') {
    const fare = fareFor(party, now, F.nearbyShare)
    return {
      party: close('let-off', fare.fareCents, 0, fare.lines, [`Let off at ${where}, close to ${party.job.to}, with a way to travel on.`, ...fare.notes]),
      entries: fareEntry(party, fare.fareCents, now, lastFlight),
      reputation: []
    }
  }
  const why = `Left ${partySummary(party.job)} at ${where || 'the wrong place'}`
  return {
    party: close('stranded', 0, R.stranded, [], [`Left at ${where || 'a place with no airport'}, short of ${party.job.to}. Nothing was paid.`]),
    entries: [],
    reputation: [...new Set([party.job.from, where].filter((ident) => ident !== ''))].map((ident) => ({ ident, delta: R.stranded, why }))
  }
}

export interface SettleInput {
  flight: LogbookFlight
  samples: TelemetrySample[]
  airframeKey: string
  /** What kind of aircraft it is, when that is known. */
  type: AircraftType | null
  /** Every open party taken for this aircraft. */
  parties: Party[]
  /** What the pilot weighs. The standard weight when not given. */
  pilotLb?: number
  /** What the same aircraft had in its tanks when its flight before this one ended, or null if there wasn't one. */
  previousFuelEndGal: number | null
  /** The airport at a position, within the distance that counts as being there. */
  airportAt(point: { lat: number; lon: number } | null): Airport | null
}

export interface SettleResult {
  /** What to post. Each has its own key, so settling the same flight twice posts nothing new. */
  entries: EntryDraft[]
  report: FlightReport
  /** The parties this flight changed, as they now stand. */
  parties: Party[]
  reputation: ReputationChange[]
}

/** The cash side of a cost: money out of Cash and into an expense account, tagged with the aircraft. */
function cost(flight: LogbookFlight, airframeKey: string, what: string, account: string, cents: number, memo: string): EntryDraft {
  return {
    postedAt: flight.endedAt ?? flight.startedAt,
    idempotencyKey: `flight:${flight.id}:${what}`,
    memo,
    source: { kind: 'flight', flightId: flight.id },
    lines: [
      { account, amountCents: cents, aircraftId: airframeKey },
      { account: ACCOUNT.cash, amountCents: -cents, aircraftId: airframeKey }
    ]
  }
}

/** The keys of the entries a flight's costs were posted under, for undoing them if the flight is deleted. */
export const flightCostKeys = (flightId: string) => [`flight:${flightId}:fuel`, `flight:${flightId}:landing`]

const usesJetFuel = (aircraftClass: AircraftClass | undefined) => aircraftClass === 'jet' || aircraftClass === 'turboprop'

/**
 * Works out everything one finished flight means: the fuel bought before it, the landing fee, who was on board, how
 * it felt to them, who has arrived and what they pay. Pure: the caller posts the entries and saves the records in one
 * go. Only for a flight that was landed and parked: a crash or a flight cut short is never brought here.
 */
export function settleFlight(input: SettleInput): SettleResult {
  const { flight, samples, airframeKey, type } = input
  const at = flight.endedAt ?? flight.startedAt
  const entries: EntryDraft[] = []
  const lines: FlightReport['lines'] = []
  const notes: string[] = []
  const reputation: ReputationChange[] = []
  const aircraftClass = flight.extras?.aircraftClass ?? 'unknown'
  const origin = flight.startedAirborne ? null : input.airportAt(flight.origin)
  const parked = input.airportAt(flight.destination)

  // Fuel added since this aircraft last flew, at the price where it was added.
  const uplift = input.previousFuelEndGal === null ? 0 : flight.fuelStartGal - input.previousFuelEndGal
  if (uplift >= S.minFuelUpliftGal) {
    const fuel = type?.fuelType ?? (usesJetFuel(flight.extras?.aircraftClass) ? 'jet-a' : 'avgas')
    const price = S.fuelCentsPerGal[fuel][origin?.size ?? 'small']
    const cents = Math.round(uplift * price)
    const label = `Fuel: ${one(uplift)} gal${origin ? ` at ${origin.ident}` : ''}, ${formatMoney(price)} a gallon`
    entries.push(cost(flight, airframeKey, 'fuel', ACCOUNT.fuel, cents, label))
    lines.push({ label, amountCents: -cents })
  }
  const burned = flight.fuelStartGal - flight.fuelEndGal
  if (burned > 0) notes.push(`Burned ${one(burned)} gal of fuel.`)

  // A landing fee where it landed, if that was an airport.
  const lastLanding = flight.landings[flight.landings.length - 1]
  const landedAt = lastLanding ? input.airportAt(lastLanding) : null
  if (landedAt) {
    const cents = Math.round(S.landingFee.baseCents[landedAt.size] * Math.max(S.landingFee.minFactor, (type?.maxPayloadLb ?? S.landingFee.unknownPayloadLb) / 1000))
    const label = `Landing fee at ${landedAt.ident}`
    entries.push(cost(flight, airframeKey, 'landing', ACCOUNT.landingFees, cents, label))
    lines.push({ label, amountCents: -cents })
  }

  // How it was flown. Checks that don't apply to the aircraft, or that can't be told, are left out.
  const flown = scoreFlight(samples, aircraftClass, rulesFor(true), flight.extras?.preflight)
  const procedures: FlightReport['procedures'] =
    samples.length === 0
      ? null
      : {
          score: flown.score,
          lines: flown.findings.filter((finding) => finding.kind === 'procedure').map((finding) => ({ message: finding.message, points: -finding.weight })),
          notCounted: flown.unknown.length
        }

  // Whoever was waiting where this flight began, for this aircraft, was on it.
  const here = origin?.ident ?? ''
  const aboard = flight.startedAirborne ? [] : input.parties.filter((party) => party.status === 'open' && party.airframeKey === airframeKey && party.at === here)
  const changed: Party[] = []
  const reportParties: FlightReport['parties'] = []

  if (aboard.length > 0) {
    const stayed = (...why: string[]) => {
      notes.push(...why, `Nobody was carried on this flight. ${aboard.length === 1 ? 'They are' : 'They are all'} still waiting at ${here || 'where it began'}.`)
      for (const party of aboard) reportParties.push({ partyId: party.id, summary: partySummary(party.job), outcome: 'not-carried', comfort: party.comfort, comfortLines: [], notes: [] })
    }
    const unfair = flown.findings.filter((finding) => finding.kind === 'fairness')
    const needed = aboard.reduce((sum, party) => sum + jobLoadLb(party.job), 0)
    const carried = payloadAtLiftoff(samples, flight.extras?.emptyWeightLb, input.pilotLb)
    if (unfair.length > 0) stayed(...unfair.map((finding) => finding.message))
    else if (carried !== null && carried < needed * (1 - S.payloadTolerance)) {
      stayed(`The aircraft took off with about ${n(carried)} lb on board besides fuel and the pilot. The parties you took need ${n(needed)} lb.`)
    } else {
      if (carried === null) notes.push("The sim didn't report the aircraft's weight, so the load wasn't checked.")
      const events = cabinEvents(samples, flight.landings, aircraftClass)
      const arrivedAt = flight.landedAt ?? at
      for (const party of aboard) {
        const felt = comfortFor(events, party.job.nature)
        const moved: Party = {
          ...party,
          at: parked?.ident ?? '',
          flown: true,
          comfort: clampComfort(party.comfort + felt.delta),
          comfortLines: [...party.comfortLines, ...felt.lines],
          flightIds: [...party.flightIds, flight.id]
        }
        if (parked && parked.ident === party.job.to) {
          const fare = fareFor(moved, arrivedAt)
          const onTime = arrivedAt <= party.job.dueBy
          let delta = 0
          if (moved.comfort < R.uncomfortableBelow) delta = R.uncomfortable
          else if (onTime) {
            delta = R.delivered
            if (moved.comfort >= R.comfortable.comfortAt) delta += R.comfortable.points
            if (procedures && procedures.score >= R.byTheBook.scoreAt) delta += R.byTheBook.points
          }
          entries.push(...fareEntry(moved, fare.fareCents, at, flight.id))
          lines.push({ label: `Fare: ${partySummary(party.job)}`, amountCents: fare.fareCents })
          if (delta !== 0) {
            const why = `${delta > 0 ? 'Delivered' : 'A rough trip for'} ${partySummary(party.job)}`
            for (const ident of new Set([party.job.from, party.job.to])) reputation.push({ ident, delta, why })
          }
          const delivered: Party = { ...moved, status: 'delivered', result: { at: arrivedAt, where: parked.ident, fareCents: fare.fareCents, reputationDelta: delta, lines: fare.lines, notes: fare.notes } }
          changed.push(delivered)
          reportParties.push({ partyId: party.id, summary: partySummary(party.job), outcome: 'delivered', comfort: moved.comfort, comfortLines: felt.lines, fareCents: fare.fareCents, reputationDelta: delta, notes: fare.notes })
        } else {
          changed.push(moved)
          const where = parked ? `at ${parked.ident}` : 'away from any airport'
          reportParties.push({
            partyId: party.id,
            summary: partySummary(party.job),
            outcome: 'aboard',
            comfort: moved.comfort,
            comfortLines: felt.lines,
            notes: [`Still with you ${where}. Fly on to ${party.job.to}, or let them off here.`]
          })
        }
      }
    }
  }

  return {
    entries,
    report: { flightId: flight.id, at, airframeKey, from: origin?.ident ?? null, to: parked?.ident ?? null, lines, notes, parties: reportParties, procedures },
    parties: changed,
    reputation
  }
}
