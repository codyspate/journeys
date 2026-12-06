import type { ComfortLine, Nature } from '../../shared/carry'
import { type AircraftClass, type LandingRecord, simSecondsBetween, type TelemetrySample } from '../../shared/logbook'
import { TUNING } from './tuning'

// How a flight felt in the back, worked out from its recorded samples. Pure: the same samples always give the same
// answer, whether the flight is over or still going. Only what the samples can show is counted.

const C = TUNING.comfort

export type CabinCode = Exclude<keyof (typeof C.minds)['regular'], 'late'>

/** One kind of thing that happened on a flight, before anyone's feelings about it are applied. */
export interface CabinEvent {
  code: CabinCode
  /** Points for an ordinary traveller. Negative is comfort lost. */
  points: number
  /** Plain words, for the report. */
  label: string
}

type Sample = TelemetrySample
const whole = (n: number) => Math.round(n).toLocaleString('en-US')
const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`)

/** Stretches of consecutive samples where `test` holds for at least `minSeconds` of sim time, with the largest `value` in each. */
function stretches(samples: Sample[], test: (s: Sample, i: number) => boolean, minSeconds: number, value: (s: Sample) => number): number[] {
  const found: number[] = []
  let seconds = 0
  let worst = -Infinity
  let open = false
  const close = () => {
    if (open && seconds >= minSeconds) found.push(worst)
    open = false
  }
  samples.forEach((sample, index) => {
    if (!test(sample, index)) return close()
    if (!open) {
      open = true
      seconds = 0
      worst = value(sample)
    } else {
      seconds += simSecondsBetween(samples[index - 1], sample)
      worst = Math.max(worst, value(sample))
    }
  })
  close()
  return found
}

/**
 * Everything on a flight that the people or cargo in the back could mind. `aircraftClass` decides what applies:
 * climb and descent rates only count in a cabin known not to be pressurised, and a helicopter's taxi isn't timed.
 */
export function cabinEvents(samples: Sample[], landings: LandingRecord[], aircraftClass: AircraftClass): CabinEvent[] {
  const events: CabinEvent[] = []
  const add = (code: CabinCode, points: number, label: string) => {
    if (points !== 0) events.push({ code, points: Math.max(-C.mostPerLine, points), label })
  }
  const air = (s: Sample) => !s.onGround && !s.pauseFlags

  // Turns: each one counts once, at the steepest level it reached.
  const turns = stretches(samples, (s) => air(s) && Math.abs(s.bank) > C.bank.levels[C.bank.levels.length - 1].overDeg, C.bank.seconds, (s) => Math.abs(s.bank))
  if (turns.length > 0) {
    const lost = turns.reduce((sum, deg) => sum + (C.bank.levels.find((level) => deg > level.overDeg)?.points ?? 0), 0)
    add('turns', -lost, `Steep turns: ${times(turns.length)}, up to ${whole(Math.max(...turns))}° of bank`)
  }

  // The sim reports pitch as positive when the nose is down.
  const pitches = stretches(samples, (s) => air(s) && (-s.pitch > C.pitch.maxUpDeg || s.pitch > C.pitch.maxDownDeg), C.pitch.seconds, (s) => Math.abs(s.pitch))
  if (pitches.length > 0) add('pitch', -pitches.length * C.pitch.points, `Nose held steeply up or down: ${times(pitches.length)}, up to ${whole(Math.max(...pitches))}°`)

  // G, from the highest and lowest seen since the sample before where the sim gives them. Touchdowns are counted on their own.
  let gentle = 0
  let rough = 0
  let inside = true
  for (const s of samples) {
    if (!air(s)) {
      inside = true
      continue
    }
    const high = s.gMax ?? s.gForce
    const low = s.gMin ?? s.gForce
    const isRough = high > C.g.rough[1] || low < C.g.rough[0]
    const isGentle = high > C.g.gentle[1] || low < C.g.gentle[0]
    if (!isGentle) inside = true
    else if (inside) {
      inside = false
      if (isRough) rough++
      else gentle++
    }
  }
  if (gentle + rough > 0) add('g', -(gentle * C.g.gentlePoints + rough * C.g.roughPoints), `Jolts in the air: ${times(gentle + rough)}${rough > 0 ? `, ${rough === gentle + rough ? 'all' : rough} of them hard` : ''}`)

  if (aircraftClass === 'piston' || aircraftClass === 'helicopter') {
    const rates = stretches(samples, (s) => air(s) && Math.abs(s.vsFpm) > C.cabinRate.fpm, C.cabinRate.seconds, (s) => Math.abs(s.vsFpm))
    if (rates.length > 0) add('cabinRate', -rates.length * C.cabinRate.points, `Fast climbs or descents, hard on the ears: ${times(rates.length)}, up to ${whole(Math.max(...rates))} ft a minute`)
  }

  const rolling = (t: number) => {
    const ms = C.taxi.rollSeconds * 1000
    for (let i = 1; i < samples.length; i++) {
      if (samples[i - 1].onGround === samples[i].onGround) continue
      const at = samples[i].t
      // Before a liftoff, or after a touchdown.
      if (samples[i - 1].onGround ? t <= at && t >= at - ms : t >= at && t <= at + ms) return true
    }
    return false
  }

  let brakes = 0
  for (let i = 1; i < samples.length; i++) {
    const [a, b] = [samples[i - 1], samples[i]]
    if (!a.onGround || !b.onGround || b.pauseFlags) continue
    const seconds = simSecondsBetween(a, b)
    if (seconds > 0 && seconds <= 3 && (a.gsKts - b.gsKts) / seconds > C.braking.ktsPerSecond && !rolling(b.t)) brakes++
  }
  if (brakes > 0) add('braking', -brakes * C.braking.points, `Hard braking on the ground: ${times(brakes)}`)

  if (aircraftClass !== 'helicopter') {
    const taxis = stretches(samples, (s) => Boolean(s.onGround) && !s.pauseFlags && s.gsKts > C.taxi.maxGsKts && !rolling(s.t), C.taxi.seconds, (s) => s.gsKts)
    if (taxis.length > 0) add('taxi', -taxis.length * C.taxi.points, `Fast taxiing: ${times(taxis.length)}, up to ${whole(Math.max(...taxis))} knots`)
  }

  for (const landing of landings) {
    if (landing.touchdownFpm !== null) {
      const fpm = Math.abs(landing.touchdownFpm)
      const level = C.touchdown.find((entry) => fpm > entry.overFpm)
      if (level) add('touchdown', -level.points, `Touched down at ${whole(fpm)} ft a minute`)
      else if (fpm < C.greaser.underFpm && landing.bounces === 0) add('touchdown', C.greaser.points, `A gentle touchdown, at ${whole(fpm)} ft a minute`)
    }
    if (landing.bounces > 0) add('bounce', -landing.bounces * C.bounce.points, `Bounced on landing: ${times(landing.bounces)}`)
  }

  const warnings = (key: 'stall' | 'overspeed') => samples.filter((s, i) => air(s) && s[key] && !(i > 0 && samples[i - 1][key])).length
  const stalls = warnings('stall')
  if (stalls > 0) add('stall', -stalls * C.stall.points, `The stall warning sounded: ${times(stalls)}`)
  const overspeeds = warnings('overspeed')
  if (overspeeds > 0) add('overspeed', -overspeeds * C.overspeed.points, `The overspeed warning sounded: ${times(overspeeds)}`)

  let airSeconds = 0
  let lowSeconds = 0
  for (let i = 1; i < samples.length; i++) {
    if (!air(samples[i])) continue
    const seconds = simSecondsBetween(samples[i - 1], samples[i])
    airSeconds += seconds
    if (samples[i].aglFt < C.lowAndSlow.belowAglFt) lowSeconds += seconds
  }
  if (airSeconds > 0 && lowSeconds / airSeconds >= C.lowAndSlow.share) add('lowAndSlow', C.lowAndSlow.points, `Most of the flight was low enough to enjoy the view`)

  return events
}

/** What one kind of traveller or cargo made of a flight: the lines that moved their comfort, and by how much in all. */
export function comfortFor(events: CabinEvent[], nature: Nature): { delta: number; lines: ComfortLine[] } {
  const minds = C.minds[nature]
  const lines = events
    .map((event) => ({ code: event.code, label: event.label, points: Math.round(event.points * minds[event.code] * 10) / 10 }))
    .filter((line) => line.points !== 0)
  return { delta: lines.reduce((sum, line) => sum + line.points, 0), lines }
}

export const clampComfort = (value: number) => Math.round(Math.min(100, Math.max(0, value)) * 10) / 10
