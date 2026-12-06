import { describe, expect, it } from 'vitest'
import type { AircraftClass, Preflight, TelemetrySample } from '../../shared/logbook'
import { classifyAircraft } from '../aircraftClass'
import { type CheckCode, rulesFor, scoreFlight } from './procedures'

const SCORED = rulesFor(true)
const FAIRNESS_ONLY = rulesFor(false)

/** Every optional value, as a well-flown flight in a modern aircraft reports them. */
const MODERN: Partial<TelemetrySample> = {
  lightBeacon: 1,
  lightStrobe: 1,
  lightNav: 1,
  lightTaxi: 0,
  lightLanding: 1,
  seatbeltSign: 1,
  slew: 0,
  crashFlag: 0,
  crashed: 0,
  flapSpeedExceeded: 0,
  gearSpeedExceeded: 0,
  fuelFlowGph: 12,
  totalWeightLb: 2600,
  fuelWeightLb: 300,
  visibilityM: 16000,
  inCloud: 0,
  timeOfDay: 1
}

/** Builds a flight one stretch at a time. One sample a second; fuel burns while an engine runs. */
class Stream {
  samples: TelemetrySample[] = []
  private s: TelemetrySample

  constructor(extras: Partial<TelemetrySample> | null = MODERN) {
    this.s = {
      t: 1_000_000, lat: 38, lon: -121, altFt: 100, aglFt: 0, headingTrue: 0, pitch: 0, bank: 0, iasKts: 0, gsKts: 0, vsFpm: 0, onGround: 1,
      engine1: 1, engine2: 0, engine3: 0, engine4: 0, fuelGal: 50, gForce: 1, flaps: 0, gearDown: 1, parkingBrake: 0, stall: 0, overspeed: 0,
      windKts: 0, windDirTrue: 0, simRate: 1, touchdownFps: 0,
      ...extras
    }
  }

  run(seconds: number, changes: Partial<TelemetrySample> = {}, burnGph = 12) {
    Object.assign(this.s, changes)
    for (let i = 0; i < seconds; i++) {
      this.s.t += 1000
      if (this.s.engine1 && !this.s.pauseFlags) {
        const burned = (burnGph / 3600) * this.s.simRate
        this.s.fuelGal -= burned
        if (this.s.fuelWeightLb !== undefined && this.s.totalWeightLb !== undefined) {
          this.s.fuelWeightLb -= burned * 6
          this.s.totalWeightLb -= burned * 6
        }
      }
      this.samples.push({ ...this.s })
    }
    return this
  }

  taxi(seconds = 60) {
    return this.run(seconds, { gsKts: 15, iasKts: 15 })
  }
  takeOff(changes: Partial<TelemetrySample> = {}) {
    return this.run(20, { gsKts: 70, iasKts: 70, flaps: 1, ...changes }).run(60, { onGround: 0, gsKts: 100, iasKts: 100, altFt: 1500, aglFt: 1400, vsFpm: 700, pitch: -8 })
  }
  cruise(seconds = 600, changes: Partial<TelemetrySample> = {}) {
    return this.run(seconds, { altFt: 6500, aglFt: 6400, gsKts: 140, iasKts: 130, vsFpm: 0, pitch: -2, flaps: 0, gearDown: 0, ...changes })
  }
  approach(sinkFpm = 500) {
    return this.run(90, { altFt: 900, aglFt: 800, gsKts: 80, iasKts: 80, vsFpm: -sinkFpm, pitch: 3, flaps: 2, gearDown: 1 })
  }
  land() {
    return this.run(30, { onGround: 1, altFt: 100, aglFt: 0, gsKts: 40, iasKts: 40, vsFpm: 0, pitch: 0 }).run(60, { gsKts: 10, iasKts: 10 })
  }
  park() {
    return this.run(10, { gsKts: 0, iasKts: 0, parkingBrake: 1 })
  }
  /** Taxi out, fly and park, with `middle` in place of a plain cruise. */
  static flight(middle: (stream: Stream) => void = (s) => s.cruise(), extras: Partial<TelemetrySample> | null = MODERN) {
    const stream = new Stream(extras).taxi().takeOff()
    middle(stream)
    return stream.approach().land().park().samples
  }
}

const SEEN_START: Preflight = { armedAt: 900_000, enginesRunningWhenArmed: false, engineStartAt: 950_000, beaconOnAtEngineStart: true }
/** 'not recorded' stands for a flight from before the recorder kept anything about the start. */
const score = (samples: TelemetrySample[], aircraftClass: AircraftClass = 'piston', rules = SCORED, preflight: Preflight | null | 'not recorded' = SEEN_START) =>
  scoreFlight(samples, aircraftClass, rules, preflight === 'not recorded' ? undefined : preflight)
const codes = (result: { findings: { code: CheckCode }[] }) => result.findings.map((finding) => finding.code)

describe('a well-flown flight', () => {
  const result = score(Stream.flight())

  it('has a full score and nothing to report', () => {
    expect(result).toEqual({ score: 100, findings: [], unknown: [] })
  })

  it('gives the same result every time', () => {
    const samples = Stream.flight((s) => s.cruise(300, { bank: 60 }))
    expect(score(samples)).toEqual(score(samples))
  })
})

describe('flights recorded before the new fields existed', () => {
  const old = Stream.flight(undefined, null)

  it('are never marked down for what they did not record', () => {
    const result = score(old, 'unknown', SCORED, 'not recorded')
    expect(result.findings).toEqual([])
    expect(result.score).toBe(100)
  })

  it('list what could not be checked instead', () => {
    const result = score(old, 'unknown', SCORED, 'not recorded')
    expect(result.unknown.sort()).toEqual(
      ['beacon', 'crash', 'engine-start', 'flap-speed', 'fuel-reserve', 'gear-speed', 'landing-lights', 'payload-changed', 'seatbelts', 'slew', 'strobes', 'takeoff-flaps', 'unlimited-fuel'].sort()
    )
  })

  it('are still checked on everything they did record', () => {
    const samples = Stream.flight((s) => s.cruise(300, { bank: 60 }).cruise(300, { bank: 0, iasKts: 280 }), null)
    expect(codes(score(samples, 'unknown', SCORED, 'not recorded'))).toEqual(['bank', 'low-altitude-speed'])
  })

  it('treat a value that is missing from only some samples as unknown for those samples', () => {
    const samples = Stream.flight()
    for (const sample of samples.slice(0, 200)) delete sample.lightStrobe
    expect(score(samples)).toMatchObject({ findings: [], unknown: [] })
  })
})

describe('fairness checks', () => {
  it('notice slew mode', () => {
    const result = score(Stream.flight((s) => s.cruise(100).run(5, { slew: 1 }).cruise(100, { slew: 0 })))
    expect(result.findings).toEqual([expect.objectContaining({ code: 'slew', kind: 'fairness', weight: 0, message: 'Slew mode was used to move the aircraft.' })])
    expect(result.score).toBe(100)
  })

  it('notice a crash, from the sim’s event or its crash flag', () => {
    expect(codes(score(Stream.flight((s) => s.cruise(100).run(2, { crashed: 1 }))))).toContain('crash')
    expect(codes(score(Stream.flight((s) => s.cruise(100).run(2, { crashFlag: 4 }))))).toContain('crash')
  })

  it('notice fuel added in the air', () => {
    const result = score(Stream.flight((s) => s.cruise(300).run(1, { fuelGal: 60, fuelWeightLb: 360, totalWeightLb: 2660 }).cruise(300)))
    expect(result.findings).toEqual([expect.objectContaining({ code: 'refuel-in-flight', kind: 'fairness' })])
    expect(result.findings[0].message).toMatch(/^Fuel went up by \d+\.\d gallons in the air\.$/)
  })

  it('do not mind fuel added on the ground', () => {
    const stream = new Stream().taxi().takeOff().cruise().approach().land().park()
    stream.run(30, { fuelGal: 60, fuelWeightLb: 360, totalWeightLb: 2660 }).takeOff().cruise().approach().land().park()
    expect(score(stream.samples).findings).toEqual([])
  })

  it('notice engines that run without using fuel', () => {
    const samples = new Stream().taxi().takeOff().run(900, { altFt: 6500, aglFt: 6400, gsKts: 140, iasKts: 130, vsFpm: 0 }, 0).approach().land().park().samples
    const result = score(samples)
    expect(result.findings).toEqual([expect.objectContaining({ code: 'unlimited-fuel', kind: 'fairness', message: 'The engines ran for 10 minutes in the air without using any fuel.' })])
  })

  it('do not accuse a glider or an electric aircraft of unlimited fuel', () => {
    const samples = new Stream().taxi().takeOff().run(900, { altFt: 6500, aglFt: 6400, gsKts: 140, iasKts: 130, vsFpm: 0, fuelFlowGph: 0 }, 0).approach().land().park().samples
    expect(codes(score(samples, 'electric'))).not.toContain('unlimited-fuel')
    expect(codes(score(samples, 'glider'))).not.toContain('unlimited-fuel')
  })

  it('cannot judge unlimited fuel without knowing the kind of aircraft', () => {
    const samples = new Stream().taxi().takeOff().run(900, {}, 0).approach().land().park().samples
    const result = score(samples, 'unknown')
    expect(codes(result)).not.toContain('unlimited-fuel')
    expect(result.unknown).toContain('unlimited-fuel')
  })

  it('do not mistake a short flight or a paused one for unlimited fuel', () => {
    expect(codes(score(new Stream().taxi().takeOff().run(300, {}, 0).approach().land().park().samples))).not.toContain('unlimited-fuel')
    const paused = new Stream().taxi().takeOff().cruise(200).run(2000, { pauseFlags: 1 }).cruise(200, { pauseFlags: 0 }).approach().land().park().samples
    expect(score(paused).findings).toEqual([])
  })

  it('notice the load changing in the air, but not fuel burning off', () => {
    const dropped = Stream.flight((s) => s.cruise(300).run(1, { totalWeightLb: 2200 }).cruise(300))
    const result = score(dropped)
    expect(result.findings).toEqual([expect.objectContaining({ code: 'payload-changed', kind: 'fairness' })])
    expect(result.findings[0].message).toMatch(/^The load dropped by 39\d lb in the air\.$/)
    expect(codes(score(Stream.flight((s) => s.cruise(3000))))).not.toContain('payload-changed')
  })

  it('are the only checks made when procedure scoring is off', () => {
    const samples = Stream.flight((s) => s.cruise(300, { bank: 70, lightStrobe: 0, iasKts: 300 }).run(5, { slew: 1 }).cruise(60, { slew: 0 }))
    const result = score(samples, 'piston', FAIRNESS_ONLY)
    expect(codes(result)).toEqual(['slew'])
    expect(result.score).toBe(100)
  })
})

describe('procedure checks', () => {
  const one = (samples: TelemetrySample[], aircraftClass: AircraftClass = 'piston') => {
    const result = score(samples, aircraftClass)
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0].kind).toBe('procedure')
    expect(result.score).toBe(100 - result.findings[0].weight)
    return result.findings[0]
  }

  it('speed below 10,000 ft', () => {
    expect(one(Stream.flight((s) => s.cruise(300, { iasKts: 282 })))).toMatchObject({
      code: 'low-altitude-speed',
      weight: 10,
      message: 'Flew at 282 knots below 10,000 ft, where the limit is 250.'
    })
    expect(score(Stream.flight((s) => s.cruise(300, { iasKts: 282, altFt: 14000, aglFt: 13000 }))).findings).toEqual([])
    expect(score(Stream.flight((s) => s.cruise(300, { iasKts: 253 }))).findings).toEqual([])
    // A few seconds over is not held against the pilot.
    expect(score(Stream.flight((s) => s.cruise(100).run(5, { iasKts: 270 }).cruise(100, { iasKts: 130 }))).findings).toEqual([])
  })

  it('taxi speed, leaving out the takeoff and landing rolls', () => {
    const fast = new Stream().run(30, { gsKts: 55, iasKts: 55 }).taxi(90).takeOff().cruise().approach().land().park().samples
    expect(one(fast)).toMatchObject({ code: 'taxi-speed', message: 'Taxied at 55 knots. Keep it under 40.' })
    // The normal flight rolls at 70 knots before lifting off and 40 after landing, and that is fine.
    expect(codes(score(Stream.flight()))).not.toContain('taxi-speed')
    expect(codes(score(fast, 'helicopter'))).not.toContain('taxi-speed')
  })

  it('bank and pitch', () => {
    expect(one(Stream.flight((s) => s.cruise(300).run(10, { bank: -62 }).cruise(60, { bank: 0 })))).toMatchObject({ code: 'bank', message: 'Banked 62°, past the 45° limit.' })
    expect(one(Stream.flight((s) => s.cruise(300).run(10, { pitch: -31 }).cruise(60)))).toMatchObject({ code: 'pitch', message: 'Pitched 31° nose up, past the 25° limit.' })
    expect(one(Stream.flight((s) => s.cruise(300).run(10, { pitch: 22 }).cruise(60)))).toMatchObject({ code: 'pitch', message: 'Pitched 22° nose down, past the 15° limit.' })
    expect(score(Stream.flight((s) => s.cruise(300).run(2, { bank: 80 }).cruise(60, { bank: 0 }))).findings).toEqual([])
  })

  it('reports each separate stretch once', () => {
    const samples = Stream.flight((s) => s.cruise(60).run(10, { bank: 60 }).cruise(60, { bank: 0 }).run(10, { bank: -60 }).cruise(60, { bank: 0 }))
    const result = score(samples)
    expect(codes(result)).toEqual(['bank', 'bank'])
    expect(result.score).toBe(90)
  })

  it('takeoff flaps, for jets only', () => {
    expect(one(new Stream().taxi().takeOff({ flaps: 0 }).cruise().approach().land().park().samples, 'jet')).toMatchObject({ code: 'takeoff-flaps', message: 'Took off with the flaps up.' })
    expect(score(new Stream().taxi().takeOff({ flaps: 1 }).cruise().approach().land().park().samples, 'jet').findings).toEqual([])
    expect(score(Stream.flight(), 'turboprop').findings).toEqual([])
    expect(score(Stream.flight(), 'unknown').unknown).toContain('takeoff-flaps')
  })

  it('a steep approach close to the ground', () => {
    const samples = new Stream().taxi().takeOff().cruise().approach(1450).land().park().samples
    expect(one(samples)).toMatchObject({ code: 'unstable-approach', weight: 10, message: 'Came down at 1,450 ft a minute in the last 1,000 ft before landing.' })
    // The same descent rate higher up is nobody's business.
    expect(score(Stream.flight((s) => s.cruise(300, { vsFpm: -2500 }))).findings).toEqual([])
  })

  it('lights', () => {
    expect(one(Stream.flight((s) => s.cruise(300, { lightStrobe: 0 }).cruise(60, { lightStrobe: 1 })))).toMatchObject({ code: 'strobes', message: 'The strobes were off in the air.' })
    expect(one(new Stream({ ...MODERN, lightBeacon: 0 }).taxi().run(1, { lightBeacon: 1 }).takeOff().cruise().approach().land().park().samples)).toMatchObject({
      code: 'beacon',
      message: 'The beacon was off with an engine running.'
    })
    const dark = new Stream().taxi().takeOff().cruise(600, { lightLanding: 0 }).approach().land().park().samples
    expect(one(dark)).toMatchObject({ code: 'landing-lights', message: 'The landing lights were off below 1,000 ft.' })
    expect(score(dark, 'glider').findings).toEqual([])
  })

  it('leaves out a light that was never seen on: the aircraft may not have one', () => {
    const noStrobes = Stream.flight(undefined, { ...MODERN, lightStrobe: 0 })
    const result = score(noStrobes)
    expect(result.findings).toEqual([])
    expect(result.score).toBe(100)
    expect(result.unknown).toEqual(['strobes'])
  })

  it('never marks fixed gear down for gear speed, or an aircraft with no flaps for flap speed', () => {
    const fixed = new Stream().taxi().takeOff({ flaps: 0 }).cruise(300, { gearDown: 1, gearSpeedExceeded: 1, flapSpeedExceeded: 1 }).run(90, { altFt: 900, aglFt: 800, gsKts: 80, iasKts: 80, vsFpm: -500 }).land().park().samples
    const result = score(fixed)
    expect(result.findings).toEqual([])
    expect(result.unknown.sort()).toEqual(['flap-speed', 'gear-speed'])
  })

  it('the seatbelt sign, only on an aircraft seen to have one', () => {
    const offForLanding = new Stream().taxi().takeOff().cruise(600, { seatbeltSign: 0 }).approach().land().park().samples
    expect(one(offForLanding)).toMatchObject({ code: 'seatbelts', message: 'The seatbelt sign was off for a landing.', weight: 3 })
    const offForTakeoff = new Stream({ ...MODERN, seatbeltSign: 0 }).taxi().takeOff().cruise(600, { seatbeltSign: 1 }).approach().land().park().samples
    expect(one(offForTakeoff)).toMatchObject({ code: 'seatbelts', message: 'The seatbelt sign was off for a takeoff.' })
    // A light aircraft with no sign, or one that never reports it, is never marked down.
    const none = score(Stream.flight(undefined, { ...MODERN, seatbeltSign: 0 }))
    expect(none.findings).toEqual([])
    expect(none.unknown).toEqual(['seatbelts'])
    const { seatbeltSign: _sign, ...unreported } = MODERN
    expect(score(Stream.flight(undefined, unreported)).unknown).toEqual(['seatbelts'])
  })

  it('reports each light once however long it was off', () => {
    const samples = Stream.flight((s) => s.cruise(100, { lightStrobe: 0 }).cruise(100, { lightStrobe: 1 }).cruise(100, { lightStrobe: 0 }).cruise(60, { lightStrobe: 1 }))
    expect(codes(score(samples))).toEqual(['strobes'])
  })

  it('flap and gear speed limits, from the aircraft’s own warnings', () => {
    expect(one(Stream.flight((s) => s.cruise(300).run(5, { flapSpeedExceeded: 1 }).cruise(60, { flapSpeedExceeded: 0 })))).toMatchObject({ code: 'flap-speed', weight: 8 })
    expect(one(Stream.flight((s) => s.cruise(300).run(5, { gearSpeedExceeded: 1 }).cruise(60, { gearSpeedExceeded: 0 })))).toMatchObject({ code: 'gear-speed', weight: 8 })
  })

  it('stall and overspeed warnings in the air', () => {
    expect(one(Stream.flight((s) => s.cruise(300).run(4, { stall: 1 }).cruise(60, { stall: 0 })))).toMatchObject({ code: 'stall', message: 'The stall warning sounded.' })
    expect(one(Stream.flight((s) => s.cruise(300).run(4, { overspeed: 1 }).cruise(60, { overspeed: 0 })))).toMatchObject({ code: 'overspeed' })
    // A stall horn chirping in the flare, on the ground, is not a finding.
    expect(score(new Stream().taxi().takeOff().cruise().approach().run(3, { onGround: 1, stall: 1, aglFt: 0, gsKts: 45 }).run(1, { stall: 0 }).land().park().samples).findings).toEqual([])
  })

  it('fuel reserve at landing', () => {
    const low = new Stream({ ...MODERN, fuelGal: 8, fuelWeightLb: 48 }).taxi().takeOff().cruise(1200).approach().land().park().samples
    const finding = one(low)
    expect(finding).toMatchObject({ code: 'fuel-reserve', weight: 10 })
    expect(finding.message).toMatch(/^Landed with about \d+ minutes of fuel\. Keep at least 30 in reserve\.$/)
    expect(codes(score(Stream.flight()))).not.toContain('fuel-reserve')
  })

  it('a faster sim rate is noted without costing anything', () => {
    const result = score(Stream.flight((s) => s.cruise(300, { simRate: 4 }).cruise(60, { simRate: 1 })))
    expect(result.findings).toEqual([expect.objectContaining({ code: 'sim-rate', weight: 0, message: 'Flew 20 minutes of the flight at a faster sim rate.' })])
    expect(result.score).toBe(100)
  })

  it('never lets the score go below zero', () => {
    const samples = Stream.flight((s) => {
      for (let i = 0; i < 30; i++) s.run(10, { bank: 70 }).run(5, { bank: 0 })
    })
    expect(score(samples).score).toBe(0)
  })

  it('lists findings in the order they happened', () => {
    const samples = Stream.flight((s) => s.cruise(100, { iasKts: 290 }).cruise(100, { iasKts: 130, lightStrobe: 0 }).cruise(100, { lightStrobe: 1, bank: 55 }).cruise(60, { bank: 0 }))
    const result = score(samples)
    expect(codes(result)).toEqual(['low-altitude-speed', 'strobes', 'bank'])
    expect(result.findings.map((f) => f.t)).toEqual([...result.findings.map((f) => f.t)].sort((a, b) => a - b))
  })
})

describe('the engine start', () => {
  const flight = Stream.flight()

  it('is fine when it was seen with the beacon on', () => {
    expect(score(flight, 'piston', SCORED, SEEN_START).findings).toEqual([])
  })

  it('is noted when the engines were already running', () => {
    const result = score(flight, 'piston', SCORED, { armedAt: 900_000, enginesRunningWhenArmed: true, engineStartAt: null, beaconOnAtEngineStart: null })
    expect(result.findings).toEqual([expect.objectContaining({ code: 'engine-start', t: 900_000, weight: 0 })])
    expect(result.findings[0].message).toContain('already running')
  })

  it('is marked down when started with the beacon off', () => {
    const result = score(flight, 'piston', SCORED, { ...SEEN_START, beaconOnAtEngineStart: false })
    expect(result.findings).toEqual([expect.objectContaining({ code: 'engine-start', t: 950_000, weight: 3, message: 'An engine was started with the beacon off.' })])
    expect(result.score).toBe(97)
  })

  it('is unknown for a flight with no record of it, such as one that began in the air', () => {
    expect(score(flight, 'piston', SCORED, null)).toMatchObject({ findings: [], unknown: ['engine-start'] })
    expect(score(flight, 'piston', SCORED, 'not recorded').unknown).toEqual(['engine-start'])
  })
})

describe('edge cases', () => {
  it('copes with no samples at all', () => {
    const result = scoreFlight([], 'unknown', SCORED)
    expect(result.findings).toEqual([])
    expect(result.score).toBe(100)
  })

  it('copes with a flight that never landed', () => {
    const samples = new Stream().taxi().takeOff().cruise(300).samples
    expect(score(samples).findings).toEqual([])
  })
})

describe('the kind of aircraft', () => {
  it.each([
    [0, 'Airplane', 'piston'],
    [1, 'Airplane', 'jet'],
    [5, 'Airplane', 'turboprop'],
    [6, 'Airplane', 'electric'],
    [2, 'Airplane', 'glider'],
    [3, 'Airplane', 'helicopter'],
    [1, 'Helicopter', 'helicopter'],
    [0, ' helicopter ', 'helicopter'],
    [0, '', 'piston'],
    [0, null, 'piston'],
    [4, 'Airplane', 'unknown'],
    [99, 'Airplane', 'unknown'],
    [2, 'HotAirBalloon', 'unknown'],
    [0, 'Airship', 'unknown'],
    [null, 'Airplane', 'unknown'],
    [undefined, undefined, 'unknown'],
    [Number.NaN, 'Airplane', 'unknown']
  ] as const)('engine type %s in category %s is %s', (engineType, category, expected) => {
    expect(classifyAircraft(engineType, category)).toBe(expected)
  })
})
