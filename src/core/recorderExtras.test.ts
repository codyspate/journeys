import { describe, expect, it } from 'vitest'
import type { LogbookFlight, TelemetrySample } from '../shared/logbook'
import { FlightRecorder, type RecorderOutput } from './recorder'

const NM_PER_DEGREE_LAT = 60

/** A sample as the sim sent it before any of the optional fields existed. */
const OLD_SAMPLE: TelemetrySample = {
  t: 1_000_000,
  lat: 38,
  lon: -121,
  altFt: 100,
  aglFt: 0,
  headingTrue: 0,
  pitch: 0,
  bank: 0,
  iasKts: 0,
  gsKts: 0,
  vsFpm: 0,
  onGround: 1,
  engine1: 0,
  engine2: 0,
  engine3: 0,
  engine4: 0,
  fuelGal: 50,
  gForce: 1,
  flaps: 0,
  gearDown: 1,
  parkingBrake: 1,
  stall: 0,
  overspeed: 0,
  windKts: 0,
  windDirTrue: 0,
  simRate: 1,
  touchdownFps: 0
}

class Sim {
  ids = 0
  recorder = new FlightRecorder(() => `flight-${++this.ids}`)
  outputs: RecorderOutput[] = []
  state: TelemetrySample = { ...OLD_SAMPLE }

  run(seconds: number, changes: Partial<TelemetrySample> = {}) {
    Object.assign(this.state, changes)
    for (let i = 0; i < seconds; i++) {
      this.state.t += 1000
      this.state.lat += (this.state.gsKts * this.state.simRate) / 3600 / NM_PER_DEGREE_LAT
      this.outputs.push(this.recorder.ingest({ ...this.state }))
    }
    return this
  }

  startEngine(changes: Partial<TelemetrySample> = {}) {
    return this.run(5, { engine1: 1, ...changes })
  }
  taxi() {
    return this.run(10, { gsKts: 10, parkingBrake: 0 })
  }
  takeOff() {
    return this.run(10, { gsKts: 100, iasKts: 100, onGround: 0, altFt: 1500 })
  }
  land() {
    return this.run(1, { onGround: 1, gsKts: 60, iasKts: 60, altFt: 100, touchdownFps: 2, gForce: 1.4 }).run(5, { gForce: 1 })
  }
  park() {
    return this.run(8, { gsKts: 0, iasKts: 0, parkingBrake: 1 })
  }

  current(): LogbookFlight {
    const output = this.outputs.findLast((o) => o.kind === 'sample')
    if (output?.kind !== 'sample') throw new Error('no flight under way')
    return output.flight
  }
  finished(): LogbookFlight {
    const output = this.outputs.findLast((o) => o.kind === 'finished')
    if (output?.kind !== 'finished') throw new Error('no finished flight')
    return output.flight
  }
}

describe('the armed state, from load to first movement', () => {
  it('is armed as soon as the aircraft is seen sitting on the ground', () => {
    const sim = new Sim()
    expect(sim.recorder.armedState).toBeNull()
    sim.run(3)
    expect(sim.recorder.armedState).toEqual({ armedAt: 1_001_000, enginesRunningWhenArmed: false, engineStartAt: null, beaconOnAtEngineStart: null })
    expect(sim.outputs.every((o) => o.kind === 'none')).toBe(true)
  })

  it('sees the engine start before the aircraft moves', () => {
    const sim = new Sim().run(20).startEngine({ lightBeacon: 1 }).taxi()
    expect(sim.current().extras?.preflight).toEqual({
      armedAt: 1_001_000,
      enginesRunningWhenArmed: false,
      engineStartAt: 1_021_000,
      beaconOnAtEngineStart: true
    })
  })

  it('notes a start made with the beacon off', () => {
    const sim = new Sim().run(5, { lightBeacon: 0 }).startEngine().taxi()
    expect(sim.current().extras?.preflight?.beaconOnAtEngineStart).toBe(false)
  })

  it('does not know about the beacon when the sim never reported it', () => {
    const sim = new Sim().run(5).startEngine().taxi()
    expect(sim.current().extras?.preflight).toMatchObject({ engineStartAt: 1_006_000, beaconOnAtEngineStart: null })
  })

  it('knows when the engines were already running, so no start was seen', () => {
    const sim = new Sim().run(10, { engine1: 1 }).taxi()
    expect(sim.current().extras?.preflight).toMatchObject({ enginesRunningWhenArmed: true, engineStartAt: null })
  })

  it('counts a shutdown and restart in front of it as a start it saw', () => {
    const sim = new Sim().run(5, { engine1: 1 }).run(5, { engine1: 0 }).startEngine().taxi()
    expect(sim.current().extras?.preflight).toMatchObject({ enginesRunningWhenArmed: true, engineStartAt: 1_011_000 })
  })

  it('is no longer armed once the flight is being recorded', () => {
    const sim = new Sim().run(5).startEngine().taxi()
    expect(sim.recorder.armedState).toBeNull()
  })

  it('starts again from scratch after the sim goes to a menu or loads another flight', () => {
    const sim = new Sim().run(5).startEngine()
    expect(sim.recorder.armedState?.engineStartAt).not.toBeNull()
    sim.run(3, { lat: 0, lon: 0 })
    expect(sim.recorder.armedState).toBeNull()
    sim.run(3, { lat: 47.45, lon: -122.31 })
    expect(sim.recorder.armedState).toMatchObject({ enginesRunningWhenArmed: true, engineStartAt: null })
  })

  it('starts again when the aircraft is moved somewhere else while parked', () => {
    const sim = new Sim().run(5).startEngine()
    sim.run(3, { lat: 47.45, lon: -122.31 })
    expect(sim.recorder.armedState).toMatchObject({ armedAt: 1_011_000, enginesRunningWhenArmed: true, engineStartAt: null })
  })

  it('ignores a paused sim', () => {
    const sim = new Sim().run(5, { pauseFlags: 1 })
    expect(sim.recorder.armedState).toBeNull()
  })

  it('has nothing to say about a flight that began in the air', () => {
    const sim = new Sim().run(5, { onGround: 0, gsKts: 120, altFt: 5000, engine1: 1 })
    expect(sim.current().extras?.preflight).toBeNull()
    expect(sim.recorder.armedState).toBeNull()
  })

  it('arms again for the next flight after one finishes', () => {
    const sim = new Sim().run(5).startEngine().taxi().takeOff().land().park()
    expect(sim.finished().extras?.preflight?.engineStartAt).not.toBeNull()
    sim.run(3)
    // The engine was left running, so the next start wasn't seen.
    expect(sim.recorder.armedState).toMatchObject({ enginesRunningWhenArmed: true, engineStartAt: null })
    sim.taxi().takeOff().land().park()
    expect(sim.finished()).toMatchObject({ id: 'flight-2', extras: { preflight: { enginesRunningWhenArmed: true, engineStartAt: null } } })
  })
})

describe('G and airspeed peaks', () => {
  it('keeps the lowest G as well as the highest', () => {
    const sim = new Sim().startEngine().taxi().takeOff()
    sim.run(1, { gForce: -0.4 }).run(1, { gForce: 2.6 }).run(1, { gForce: 1 }).land().park()
    expect(sim.finished().extras).toMatchObject({ minG: -0.4, peakG: 2.6 })
    expect(sim.finished().maxG).toBe(2.6)
  })

  it('uses the higher-rate peaks when the sim provides them, catching spikes between samples', () => {
    const sim = new Sim().startEngine().taxi().takeOff()
    // Once a second the aircraft looks calm; in between it was not.
    sim.run(3, { gForce: 1, gMin: -1.2, gMax: 3.8, iasKts: 100, iasMaxKts: 187 }).run(2, { gMin: 0.9, gMax: 1.1, iasMaxKts: 101 }).land().park()
    const flight = sim.finished()
    expect(flight.extras).toMatchObject({ minG: -1.2, peakG: 3.8, maxIasKts: 187 })
    // The figure Journeys mode has always shown is still the once-a-second one.
    expect(flight.maxG).toBe(1.4)
  })

  it('falls back to the once-a-second values without them', () => {
    const sim = new Sim().startEngine().taxi().takeOff().run(2, { iasKts: 140 }).land().park()
    expect(sim.finished().extras).toMatchObject({ minG: 1, peakG: 1.4, maxIasKts: 140 })
  })

  it('ignores what a paused sim reports', () => {
    const sim = new Sim().startEngine().taxi().takeOff().run(5, { pauseFlags: 1, gMin: -9, gMax: 9, iasMaxKts: 999 }).run(1, { pauseFlags: 0, gMin: 1, gMax: 1, iasMaxKts: 100 })
    expect(sim.current().extras).toMatchObject({ minG: 1, peakG: 1, maxIasKts: 100 })
  })
})

describe('crash and slew', () => {
  it('notes when the sim reports a crash, once', () => {
    const sim = new Sim().startEngine().taxi().takeOff()
    expect(sim.current().extras?.crashedAt).toBeUndefined()
    sim.run(1, { crashed: 1 })
    const at = sim.state.t
    sim.run(3)
    expect(sim.current().extras?.crashedAt).toBe(at)
  })

  it('also takes the sim’s crash flag as a crash', () => {
    const sim = new Sim().startEngine().taxi().takeOff().run(2, { crashFlag: 0 })
    expect(sim.current().extras?.crashedAt).toBeUndefined()
    sim.run(1, { crashFlag: 2 })
    expect(sim.current().extras?.crashedAt).toBe(sim.state.t)
  })

  it('does not end or relabel the flight because of a crash', () => {
    const sim = new Sim().startEngine().taxi().takeOff().run(2, { crashed: 1 })
    expect(sim.outputs.some((o) => o.kind === 'finished')).toBe(false)
    expect(sim.current().status).toBe('in-progress')
  })

  it('adds up the time spent in slew mode', () => {
    const sim = new Sim().startEngine().taxi().takeOff().run(4, { slew: 1 }).run(5, { slew: 0 }).run(2, { slew: 1 }).run(1, { slew: 0 })
    expect(sim.current().extras?.slewSeconds).toBe(6)
  })

  it('records neither when the sim never reported them', () => {
    const flight = new Sim().startEngine().taxi().takeOff().land().park().finished()
    expect(flight.extras?.crashedAt).toBeUndefined()
    expect(flight.extras?.slewSeconds).toBeUndefined()
  })
})
