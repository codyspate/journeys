import { type AircraftClass, type Preflight, simSecondsBetween, type TelemetrySample } from '../../shared/logbook'
import { TUNING } from './tuning'

// Checks a flight from its recorded samples. Pure: the same samples and rules always give the same findings, so old
// flights can be checked again when a rule changes. A value the samples don't have is unknown, and an unknown value
// never produces a finding: the check is listed under `unknown` instead.

export type FindingKind =
  /** Something that makes a flight unfair to count for a fare, whatever the score. Always checked. */
  | 'fairness'
  /** How well the flight was flown. Only checked when procedure scoring is on. */
  | 'procedure'

export type CheckCode =
  | 'slew'
  | 'crash'
  | 'refuel-in-flight'
  | 'unlimited-fuel'
  | 'payload-changed'
  | 'low-altitude-speed'
  | 'taxi-speed'
  | 'bank'
  | 'pitch'
  | 'takeoff-flaps'
  | 'unstable-approach'
  | 'beacon'
  | 'strobes'
  | 'landing-lights'
  | 'seatbelts'
  | 'flap-speed'
  | 'gear-speed'
  | 'stall'
  | 'overspeed'
  | 'fuel-reserve'
  | 'engine-start'
  | 'sim-rate'

export interface Finding {
  /** When it happened, or began. */
  t: number
  code: CheckCode
  kind: FindingKind
  /** Plain words, for the player. */
  message: string
  /** Points off the score. Fairness findings are always 0. */
  weight: number
}

export type ProcedureRules = typeof TUNING.procedures & {
  /** Off leaves only the fairness checks. */
  scoreProcedures: boolean
}

export const rulesFor = (scoreProcedures: boolean): ProcedureRules => ({ ...TUNING.procedures, scoreProcedures })

export interface FlightScore {
  /** The starting score less every finding's weight, never below zero. */
  score: number
  findings: Finding[]
  /** Checks that couldn't be made because the flight has no record of what they need. */
  unknown: CheckCode[]
}

type Sample = TelemetrySample
type Test = (sample: Sample, index: number) => boolean | null

const airborne = (s: Sample) => !s.onGround
const enginesRunning = (s: Sample) => Boolean(s.engine1 || s.engine2 || s.engine3 || s.engine4)
const whole = (n: number) => Math.round(n).toLocaleString('en-US')
const minutes = (seconds: number) => {
  const n = Math.max(1, Math.round(seconds / 60))
  return `${n} ${n === 1 ? 'minute' : 'minutes'}`
}

interface Episode {
  start: Sample
  /** Sim seconds it lasted. */
  seconds: number
  /** Index of the first and last sample in it. */
  from: number
  to: number
}

/**
 * Stretches of consecutive samples where `test` is true, lasting at least `minSeconds` of sim time. `test` returns
 * null where the sample doesn't say either way; that ends a stretch, and `known` reports whether it could ever tell.
 */
function episodes(samples: Sample[], test: Test, minSeconds: number): { found: Episode[]; known: boolean } {
  const found: Episode[] = []
  let known = false
  let open: Episode | null = null
  const close = () => {
    if (open && open.seconds >= minSeconds) found.push(open)
    open = null
  }
  samples.forEach((sample, index) => {
    const result = test(sample, index)
    if (result !== null) known = true
    if (!result) return close()
    if (!open) open = { start: sample, seconds: 0, from: index, to: index }
    else {
      open.seconds += simSecondsBetween(samples[index - 1], sample)
      open.to = index
    }
  })
  close()
  return { found, known }
}

/** Each time the aircraft left the ground or came back to it, as the index of the first sample after the change. */
function transitions(samples: Sample[]): { liftoffs: number[]; touchdowns: number[] } {
  const liftoffs: number[] = []
  const touchdowns: number[] = []
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1].onGround && !samples[i].onGround) liftoffs.push(i)
    if (!samples[i - 1].onGround && samples[i].onGround) touchdowns.push(i)
  }
  return { liftoffs, touchdowns }
}

/** Stretches of consecutive airborne samples, as [first index, last index]. */
function airSegments(samples: Sample[]): [number, number][] {
  const segments: [number, number][] = []
  let from: number | null = null
  samples.forEach((sample, index) => {
    if (airborne(sample)) from ??= index
    else if (from !== null) {
      segments.push([from, index - 1])
      from = null
    }
  })
  if (from !== null) segments.push([from, samples.length - 1])
  return segments
}

/**
 * Checks one flight. `aircraftClass` 'unknown' skips the checks that depend on the kind of aircraft. `preflight` is
 * what the recorder saw before the aircraft moved; leave it out for flights recorded before that was kept.
 */
export function scoreFlight(samples: Sample[], aircraftClass: AircraftClass, rules: ProcedureRules, preflight?: Preflight | null): FlightScore {
  const findings: Finding[] = []
  const unknown: CheckCode[] = []
  const classKnown = aircraftClass !== 'unknown'
  const { liftoffs, touchdowns } = transitions(samples)
  const segments = airSegments(samples)

  const add = (kind: FindingKind, code: CheckCode, t: number, message: string, weight = 0) =>
    findings.push({ t, code, kind, message, weight: kind === 'fairness' ? 0 : weight })
  /** Runs a check that lasts: one finding per stretch, or `unknown` when the samples can't say. */
  const lasting = (kind: FindingKind, code: CheckCode, test: Test, seconds: number, weight: number, message: (episode: Episode) => string) => {
    const { found, known } = episodes(samples, test, seconds)
    if (!known) return void unknown.push(code)
    for (const episode of found) add(kind, code, episode.start.t, message(episode), weight)
  }
  const worst = (episode: Episode, value: (s: Sample) => number) => Math.max(...samples.slice(episode.from, episode.to + 1).map(value))
  const flag = (value: number | undefined) => (value === undefined ? null : Boolean(value))

  // ---- Fairness: always checked ----

  const fair = rules.fairness
  lasting('fairness', 'slew', (s) => flag(s.slew), 0, 0, () => 'Slew mode was used to move the aircraft.')

  const crashKnown = samples.some((s) => s.crashed !== undefined || s.crashFlag !== undefined)
  const crash = samples.find((s) => s.crashed || s.crashFlag)
  if (crash) add('fairness', 'crash', crash.t, 'The aircraft crashed.')
  else if (!crashKnown) unknown.push('crash')

  for (const [from, to] of segments) {
    let lowest = samples[from].fuelGal
    for (let i = from + 1; i <= to; i++) {
      if (samples[i].fuelGal > lowest + fair.refuelGal) {
        add('fairness', 'refuel-in-flight', samples[i].t, `Fuel went up by ${(samples[i].fuelGal - lowest).toFixed(1)} gallons in the air.`)
        break
      }
      lowest = Math.min(lowest, samples[i].fuelGal)
    }
  }

  // Electric aircraft and gliders burn nothing, so standing fuel proves nothing about them.
  if (!classKnown) unknown.push('unlimited-fuel')
  else if (aircraftClass !== 'electric' && aircraftClass !== 'glider') {
    const window = fair.unlimitedFuelMinutes * 60
    for (const [from, to] of segments) {
      // Any stretch of the segment, engines running throughout, that lasted the full window and burned nothing.
      // Fuel used is every fall in the fuel level added up, so a top-up in the air can't hide a burn or fake one.
      const used = (i: number) => Math.max(0, samples[i - 1].fuelGal - samples[i].fuelGal)
      let start = from
      let seconds = 0
      let burned = 0
      for (let i = from + 1; i <= to; i++) {
        if (!enginesRunning(samples[i])) {
          start = i
          seconds = 0
          burned = 0
          continue
        }
        seconds += simSecondsBetween(samples[i - 1], samples[i])
        burned += used(i)
        // Slide the start forward for as long as the stretch stays a full window long.
        while (start + 1 < i && seconds - simSecondsBetween(samples[start], samples[start + 1]) >= window) {
          seconds -= simSecondsBetween(samples[start], samples[start + 1])
          burned -= used(start + 1)
          start++
        }
        if (seconds >= window && burned < fair.unlimitedFuelMinBurnGal) {
          add('fairness', 'unlimited-fuel', samples[start].t, `The engines ran for ${minutes(seconds)} in the air without using any fuel.`)
          break
        }
      }
    }
  }

  const payloadOf = (s: Sample) => (s.totalWeightLb === undefined || s.fuelWeightLb === undefined ? null : s.totalWeightLb - s.fuelWeightLb)
  if (!samples.some((s) => payloadOf(s) !== null)) unknown.push('payload-changed')
  else {
    for (const [from, to] of segments) {
      const loaded = payloadOf(samples[from])
      if (loaded === null) continue
      for (let i = from + 1; i <= to; i++) {
        const now = payloadOf(samples[i])
        if (now !== null && Math.abs(now - loaded) > fair.payloadChangeLb) {
          const change = now - loaded
          add('fairness', 'payload-changed', samples[i].t, `The load ${change < 0 ? 'dropped' : 'grew'} by ${whole(Math.abs(change))} lb in the air.`)
          break
        }
      }
    }
  }

  if (!rules.scoreProcedures) return { score: rules.startingScore, findings: findings.sort((a, b) => a.t - b.t), unknown }

  // ---- Procedures: only with procedure scoring on ----

  const speed = rules.lowAltitudeSpeed
  lasting(
    'procedure',
    'low-altitude-speed',
    (s) => airborne(s) && s.altFt < speed.belowAltFt && s.iasKts > speed.maxIasKts + speed.toleranceKts,
    speed.seconds,
    speed.weight,
    (e) => `Flew at ${whole(worst(e, (s) => s.iasKts))} knots below ${whole(speed.belowAltFt)} ft, where the limit is ${speed.maxIasKts}.`
  )

  // Helicopters air-taxi, so a ground speed limit means little for them.
  if (aircraftClass !== 'helicopter') {
    const rollMs = rules.taxi.rollSeconds * 1000
    const rolling = (t: number) =>
      liftoffs.some((i) => t <= samples[i].t && t >= samples[i].t - rollMs) || touchdowns.some((i) => t >= samples[i].t && t <= samples[i].t + rollMs)
    lasting(
      'procedure',
      'taxi-speed',
      (s) => Boolean(s.onGround) && s.gsKts > rules.taxi.maxGsKts && !rolling(s.t),
      rules.taxi.seconds,
      rules.taxi.weight,
      (e) => `Taxied at ${whole(worst(e, (s) => s.gsKts))} knots. Keep it under ${rules.taxi.maxGsKts}.`
    )
  }

  lasting(
    'procedure',
    'bank',
    (s) => airborne(s) && Math.abs(s.bank) > rules.bank.maxDeg,
    rules.bank.seconds,
    rules.bank.weight,
    (e) => `Banked ${whole(worst(e, (s) => Math.abs(s.bank)))}°, past the ${rules.bank.maxDeg}° limit.`
  )
  // The sim reports pitch as positive when the nose is down.
  lasting(
    'procedure',
    'pitch',
    (s) => airborne(s) && (-s.pitch > rules.pitch.maxUpDeg || s.pitch > rules.pitch.maxDownDeg),
    rules.pitch.seconds,
    rules.pitch.weight,
    (e) => {
      const up = worst(e, (s) => -s.pitch)
      const down = worst(e, (s) => s.pitch)
      return up > rules.pitch.maxUpDeg
        ? `Pitched ${whole(up)}° nose up, past the ${rules.pitch.maxUpDeg}° limit.`
        : `Pitched ${whole(down)}° nose down, past the ${rules.pitch.maxDownDeg}° limit.`
    }
  )

  if (!classKnown) unknown.push('takeoff-flaps')
  else if (aircraftClass === 'jet') {
    for (const i of liftoffs) if (samples[i].flaps === 0) add('procedure', 'takeoff-flaps', samples[i].t, 'Took off with the flaps up.', rules.takeoffFlaps.weight)
  }

  const approach = rules.approach
  for (const touchdown of touchdowns) {
    // Only the approach to this landing: back to the previous time on the ground.
    let from = touchdown - 1
    while (from > 0 && airborne(samples[from - 1])) from--
    const { found } = episodes(samples.slice(from, touchdown), (s) => s.aglFt < approach.belowAglFt && -s.vsFpm > approach.maxSinkFpm, approach.seconds)
    const steepest = found.at(-1)
    if (steepest) {
      const sink = Math.max(...samples.slice(from + steepest.from, from + steepest.to + 1).map((s) => -s.vsFpm))
      add('procedure', 'unstable-approach', steepest.start.t, `Came down at ${whole(sink)} ft a minute in the last ${whole(approach.belowAglFt)} ft before landing.`, approach.weight)
    }
  }

  // A glider has none of these lights to forget.
  if (aircraftClass !== 'glider') {
    const lights = rules.lights
    // A light only counts once it has been seen on: that is the only proof the aircraft has one the sim reports.
    const first = (kind: CheckCode, key: 'lightBeacon' | 'lightStrobe' | 'lightLanding', test: Test, weight: number, message: string) => {
      const { found, known } = episodes(samples, test, lights.seconds)
      if (!known || !samples.some((s) => s[key])) return void unknown.push(kind)
      if (found[0]) add('procedure', kind, found[0].start.t, message, weight)
    }
    first('beacon', 'lightBeacon', (s) => (s.lightBeacon === undefined ? null : enginesRunning(s) && !s.lightBeacon), lights.beaconWeight, 'The beacon was off with an engine running.')
    first('strobes', 'lightStrobe', (s) => (s.lightStrobe === undefined ? null : airborne(s) && !s.lightStrobe), lights.strobeWeight, 'The strobes were off in the air.')
    first(
      'landing-lights',
      'lightLanding',
      (s) => (s.lightLanding === undefined ? null : airborne(s) && s.aglFt < lights.landingBelowAglFt && !s.lightLanding),
      lights.landingWeight,
      `The landing lights were off below ${whole(lights.landingBelowAglFt)} ft.`
    )
  }

  // Flaps and gear only count on an aircraft seen to move them. Fixed gear is never marked down for gear speed.
  if (!samples.some((s) => s.flaps > 0)) unknown.push('flap-speed')
  else lasting('procedure', 'flap-speed', (s) => flag(s.flapSpeedExceeded), rules.flapSpeed.seconds, rules.flapSpeed.weight, () => 'Flew faster than the flaps allow.')
  if (!samples.some((s) => !s.gearDown)) unknown.push('gear-speed')
  else lasting('procedure', 'gear-speed', (s) => flag(s.gearSpeedExceeded), rules.gearSpeed.seconds, rules.gearSpeed.weight, () => 'Flew faster than the landing gear allows.')

  // The seatbelt sign counts only on an aircraft where it was seen on at some point: many have none, or don't report it.
  if (!samples.some((s) => s.seatbeltSign)) unknown.push('seatbelts')
  else {
    for (const i of liftoffs) if (!samples[i].seatbeltSign) add('procedure', 'seatbelts', samples[i].t, 'The seatbelt sign was off for a takeoff.', rules.seatbelts.weight)
    for (const i of touchdowns) if (!samples[i].seatbeltSign) add('procedure', 'seatbelts', samples[i].t, 'The seatbelt sign was off for a landing.', rules.seatbelts.weight)
  }
  lasting('procedure', 'stall', (s) => airborne(s) && Boolean(s.stall), rules.stall.seconds, rules.stall.weight, () => 'The stall warning sounded.')
  lasting('procedure', 'overspeed', (s) => airborne(s) && Boolean(s.overspeed), rules.overspeed.seconds, rules.overspeed.weight, () => 'The overspeed warning sounded.')

  const lastTouchdown = touchdowns.at(-1)
  if (lastTouchdown !== undefined) {
    const flows = samples.filter((s) => airborne(s) && s.fuelFlowGph !== undefined && s.fuelFlowGph > 0).map((s) => s.fuelFlowGph!)
    if (flows.length === 0) {
      // No engine, no reserve to keep.
      if (aircraftClass !== 'glider') unknown.push('fuel-reserve')
    } else {
      const gph = flows.reduce((a, b) => a + b, 0) / flows.length
      const left = (samples[lastTouchdown].fuelGal / gph) * 60
      if (left < rules.reserve.minutes) {
        add('procedure', 'fuel-reserve', samples[lastTouchdown].t, `Landed with about ${whole(left)} minutes of fuel. Keep at least ${rules.reserve.minutes} in reserve.`, rules.reserve.weight)
      }
    }
  }

  if (preflight == null) unknown.push('engine-start')
  else {
    if (preflight.engineStartAt === null && preflight.enginesRunningWhenArmed) {
      add('procedure', 'engine-start', preflight.armedAt, 'The engines were already running when Journeys started watching, so it didn’t see them start.', rules.engineStart.unseenWeight)
    }
    if (preflight.engineStartAt !== null && preflight.beaconOnAtEngineStart === false) {
      add('procedure', 'engine-start', preflight.engineStartAt, 'An engine was started with the beacon off.', rules.engineStart.beaconOffWeight)
    }
  }

  lasting(
    'procedure',
    'sim-rate',
    (s) => s.simRate > rules.simRate.above && !s.pauseFlags,
    rules.simRate.seconds,
    rules.simRate.weight,
    (e) => `Flew ${minutes(e.seconds)} of the flight at a faster sim rate.`
  )

  findings.sort((a, b) => a.t - b.t)
  const lost = findings.reduce((total, finding) => total + finding.weight, 0)
  return { score: Math.max(0, rules.startingScore - lost), findings, unknown }
}
