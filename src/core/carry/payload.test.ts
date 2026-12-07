import { describe, expect, it } from 'vitest'
import type { PayloadStation } from '../../shared/carry'
import { carriedLb, checkPayload, loadPayload, type PayloadPort, planPayload, stationKind, whyNotLoad } from './payload'

const stations = (...list: [string, number][]): PayloadStation[] => list.map(([name, weightLb], i) => ({ index: i + 1, name, weightLb }))
const C172 = () => stations(['Pilot', 170], ['Copilot', 0], ['Rear passenger left', 0], ['Rear passenger right', 0], ['Baggage 1', 20], ['Baggage 2', 0])
const weightsOf = (plan: ReturnType<typeof planPayload>) => plan.targets.map((t) => t.weightLb)

/** A pretend aircraft. `accepts` says what each write turns into, to play aircraft that ignore or change them. */
function fakeSim(initial: PayloadStation[], options: { emptyLb?: number | null; fuelLb?: number; accepts?: (index: number, lb: number, current: number) => number; errors?: string[] } = {}) {
  const now = initial.map((s) => ({ ...s }))
  const writes: [number, number][] = []
  const emptyLb = options.emptyLb === undefined ? 1700 : options.emptyLb
  const fuelLb = options.fuelLb ?? 240
  const port: PayloadPort = {
    readStations: async () => now.map((s) => ({ ...s })),
    setStation: (index, lb) => {
      writes.push([index, lb])
      const station = now.find((s) => s.index === index)!
      station.weightLb = options.accepts ? options.accepts(index, lb, station.weightLb) : lb
    },
    readWeights: async () => ({ totalLb: emptyLb === null ? null : emptyLb + fuelLb + now.reduce((sum, s) => sum + s.weightLb, 0), fuelLb, emptyLb }),
    drainErrors: () => options.errors?.splice(0) ?? []
  }
  return { port, writes, now }
}
const noWait = async () => {}

describe('whyNotLoad', () => {
  const ready = { connected: true, loadedKey: 'C172|Blue', aircraftKey: 'C172|Blue', aircraftName: 'Old Blue', onGround: true, gsKts: 0 }
  it('allows loading the right aircraft, parked', () => {
    expect(whyNotLoad(ready)).toBeNull()
  })
  it('says what is in the way otherwise', () => {
    expect(whyNotLoad({ ...ready, connected: false })).toContain("isn't running")
    expect(whyNotLoad({ ...ready, loadedKey: 'TBM|Red' })).toBe('The sim has a different aircraft loaded. Load Old Blue to put them aboard.')
    expect(whyNotLoad({ ...ready, loadedKey: null })).toContain('different aircraft')
    expect(whyNotLoad({ ...ready, onGround: false, gsKts: 110 })).toBe('The aircraft is in the air. The load can only be changed on the ground.')
    expect(whyNotLoad({ ...ready, gsKts: 12 })).toBe('The aircraft is moving. Stop, then load it.')
    expect(whyNotLoad({ ...ready, onGround: null, gsKts: null })).toContain("hasn't reported")
  })
})

describe('stationKind', () => {
  it('tells pilots, seats and cargo apart by name, whatever the case', () => {
    expect(stationKind('Pilot')).toBe('pilot')
    expect(stationKind('TT:MENU.PAYLOAD.PILOT')).toBe('pilot')
    expect(stationKind('Captain')).toBe('pilot')
    expect(stationKind('Copilot')).toBe('crew')
    expect(stationKind('TT:MENU.PAYLOAD.COPILOT')).toBe('crew')
    expect(stationKind('First Officer')).toBe('crew')
    expect(stationKind('Rear passenger left')).toBe('seat')
    expect(stationKind('Economy Class Rows 1-12')).toBe('seat')
    expect(stationKind('Baggage 1')).toBe('cargo')
    expect(stationKind('FWD CARGO HOLD')).toBe('cargo')
    expect(stationKind('Station 4')).toBe('other')
    // What an add-on weighs as payload that nobody loads.
    for (const name of ['Baggage_off', 'Lubr. oil', 'Left tip tank', 'Prop', 'Speed Mods', 'Oxygen']) expect(stationKind(name)).toBe('other')
  })
})

describe('planPayload', () => {
  it("leaves an aircraft's own stations as they are, and puts cargo in the one baggage area it has", () => {
    const names = ['Pilot', 'Co-Pilot', 'Rear Passenger', 'Rear Passenger', 'Baggage', 'Baggage_off', 'Lubr. oil', 'Left tip tank', 'Oxygen', 'Station 10']
    const stations = names.map((name, i) => ({ index: i + 1, name, weightLb: name === 'Lubr. oil' ? 16.4 : name === 'Left tip tank' ? 12 : name === 'Oxygen' ? 5 : 0 }))
    const plan = planPayload(stations, { passengers: 0, cargoLb: 410 })
    expect(weightsOf(plan)).toEqual([170, 0, 0, 0, 410, 0, 16.4, 12, 5, 0])
    expect(plan.targets.map((target) => Boolean(target.keep))).toEqual([false, false, false, false, false, true, true, true, true, true])
  })

  it('seats passengers one to a seat, copilot seat first, and clears what the job does not carry', () => {
    expect(weightsOf(planPayload(C172(), { passengers: 2, cargoLb: 0 }))).toEqual([170, 190, 190, 0, 0, 0])
  })

  it('spreads cargo over the cargo stations', () => {
    expect(weightsOf(planPayload(C172(), { passengers: 0, cargoLb: 300 }))).toEqual([170, 0, 0, 0, 150, 150])
    expect(weightsOf(planPayload(C172(), { passengers: 1, cargoLb: 100 }))).toEqual([170, 190, 0, 0, 50, 50])
  })

  it('always adds up to the job, besides the pilot', () => {
    for (const job of [{ passengers: 3, cargoLb: 45 }, { passengers: 0, cargoLb: 333 }, { passengers: 7, cargoLb: 1000 }, { passengers: 1, cargoLb: 0 }]) {
      const total = weightsOf(planPayload(C172(), job)).reduce((sum, lb) => sum + lb, 0)
      expect(Math.abs(total - 170 - (job.passengers * 190 + job.cargoLb))).toBeLessThanOrEqual(3)
    }
  })

  it("sets the pilot to the player's pilot weight, with a note when that changes it", () => {
    const heavy = stations(['Pilot', 200], ['Copilot', 0])
    expect(planPayload(heavy, { passengers: 1, cargoLb: 0 }, 200)).toEqual({ targets: [{ index: 1, name: 'Pilot', weightLb: 200 }, { index: 2, name: 'Copilot', weightLb: 190 }], notes: [] })
    const light = planPayload(stations(['Pilot', 0], ['Copilot', 0]), { passengers: 1, cargoLb: 0 })
    expect(weightsOf(light)).toEqual([170, 190])
    expect(light.notes).toEqual(['The pilot was set to 170 lb, the pilot weight you set.'])
    expect(weightsOf(planPayload(heavy, { passengers: 0, cargoLb: 0 }, 140))).toEqual([140, 0])
  })

  it('checks the load against the same pilot weight', async () => {
    const sim = fakeSim(stations(['Pilot', 170], ['Baggage', 0]))
    const report = await loadPayload(sim.port, { passengers: 0, cargoLb: 300 }, noWait, 220)
    expect(sim.writes).toEqual([[1, 220], [2, 300]])
    expect(report).toMatchObject({ carriedLb: 300, enough: true })
    expect((await checkPayload(sim.port, { passengers: 0, cargoLb: 300 }, 220)).carriedLb).toBe(300)
    expect(carriedLb({ totalLb: 2500, fuelLb: 240, emptyLb: 1700 }, 220)).toBe(340)
  })

  it('spreads passengers evenly over the cabin when there are more of them than seats, and leaves the crew alone', () => {
    const airliner = stations(['Pilot', 170], ['First Officer', 170], ['Business', 0], ['Economy fwd', 0], ['Economy aft', 0], ['Fwd cargo', 0], ['Aft cargo', 0])
    const plan = weightsOf(planPayload(airliner, { passengers: 120, cargoLb: 4000 }))
    expect(plan).toEqual([170, 170, 7600, 7600, 7600, 2000, 2000])
  })

  it('puts cargo on empty seats when there is no cargo station, and says so', () => {
    const cub = stations(['Pilot', 170], ['Passenger', 0])
    const plan = planPayload(cub, { passengers: 0, cargoLb: 200 })
    expect(weightsOf(plan)).toEqual([170, 200])
    expect(plan.notes).toEqual(['This aircraft has no cargo station, so the cargo went on the empty seats.'])
  })

  it('treats the first station as the pilot when no name says so, and spreads the load over the rest', () => {
    const unnamed = stations(['Station 1', 180], ['Station 2', 0], ['Station 3', 0])
    expect(weightsOf(planPayload(unnamed, { passengers: 1, cargoLb: 100 }))).toEqual([170, 145, 145])
  })

  it('says when there is nowhere to put the load', () => {
    expect(planPayload([], { passengers: 1, cargoLb: 0 })).toEqual({ targets: [], notes: ['This aircraft has no payload station to put the load in.'] })
    expect(planPayload(stations(['Pilot', 170]), { passengers: 1, cargoLb: 0 }).notes).toEqual(['This aircraft has no payload station to put the load in.'])
  })
})

describe('carriedLb', () => {
  it('is the total less fuel, the empty aircraft and the pilot', () => {
    expect(carriedLb({ totalLb: 2500, fuelLb: 240, emptyLb: 1700 })).toBe(390)
    expect(carriedLb({ totalLb: 1900, fuelLb: 240, emptyLb: 1700 })).toBe(0)
    expect(carriedLb({ totalLb: null, fuelLb: 240, emptyLb: 1700 })).toBeNull()
  })
})

describe('loadPayload', () => {
  it('writes every station, reads them back and says the load is on board', async () => {
    const sim = fakeSim(C172())
    const report = await loadPayload(sim.port, { passengers: 2, cargoLb: 60 }, noWait)
    expect(sim.writes).toEqual([[1, 170], [2, 190], [3, 190], [4, 0], [5, 30], [6, 30]])
    expect(report.rows.map((r) => r.status)).toEqual(['unchanged', 'set', 'set', 'unchanged', 'set', 'set'])
    expect(report.rows[4]).toEqual({ index: 5, name: 'Baggage 1', beforeLb: 20, targetLb: 30, actualLb: 30, status: 'set' })
    expect(report).toMatchObject({ wrote: true, neededLb: 440, carriedLb: 440, enough: true, notes: [] })
    expect(report.summary).toBe('The load is on board: 440 lb besides fuel and the pilot, and the parties with you need 440 lb.')
  })

  it('reports an aircraft that ignores the writes, and says how to load it by hand', async () => {
    const sim = fakeSim(C172(), { accepts: (_i, _lb, current) => current })
    const report = await loadPayload(sim.port, { passengers: 2, cargoLb: 0 }, noWait)
    expect(report.rows.map((r) => r.status)).toEqual(['unchanged', 'mismatch', 'mismatch', 'unchanged', 'mismatch', 'unchanged'])
    expect(report.enough).toBe(false)
    expect(report.summary).toBe(
      "This aircraft didn't take the load. The aircraft has 20 lb on board besides fuel and the pilot, and the parties with you need 380 lb. Set it on the aircraft's own weight and balance page: 380 lb besides the pilot, in the baggage area or on any empty seat. Only the total counts. Then check the load here."
    )
  })

  it('judges an aircraft that rearranges the load on its total', async () => {
    // Takes the right total but keeps it all in one place.
    let pool = 0
    const sim = fakeSim(stations(['Pilot', 170], ['Cabin A', 0], ['Cabin B', 0]), {
      accepts: (index, lb) => {
        if (index === 1) return lb
        pool += lb
        return index === 2 ? 0 : pool
      }
    })
    const report = await loadPayload(sim.port, { passengers: 4, cargoLb: 0 }, noWait)
    expect(report.rows.map((r) => r.status)).toEqual(['unchanged', 'mismatch', 'mismatch'])
    expect(report.enough).toBe(true)
    expect(report.notes).toEqual(['Some stations read back differently from what was asked. The aircraft may manage its own load, and the total is what counts.'])
  })

  it('still reports the stations when the sim gives no total weight', async () => {
    const report = await loadPayload(fakeSim(C172(), { emptyLb: null }).port, { passengers: 1, cargoLb: 0 }, noWait)
    expect(report).toMatchObject({ carriedLb: null, enough: null })
    expect(report.summary).toBe("Every station took its weight. The sim didn't report the aircraft's total weight, so the load can't be checked against it.")
  })

  it('notes what the sim refused, and ignores errors from before', async () => {
    const errors = ['stale error']
    const sim = fakeSim(C172(), { errors })
    const original = sim.port.setStation
    sim.port.setStation = (index, lb) => {
      original(index, lb)
      if (index === 6) errors.push('write PAYLOAD STATION WEIGHT:6: refused')
    }
    const report = await loadPayload(sim.port, { passengers: 1, cargoLb: 0 }, noWait)
    expect(report.notes).toEqual(['The sim refused some of the changes.'])
  })

  it('waits for the sim before reading back', async () => {
    const waited: number[] = []
    await loadPayload(fakeSim(C172()).port, { passengers: 1, cargoLb: 0 }, async (ms) => void waited.push(ms))
    expect(waited).toEqual([700])
  })

  it('has nothing to do for an aircraft with no stations', async () => {
    const report = await loadPayload(fakeSim([], {}).port, { passengers: 1, cargoLb: 0 }, noWait)
    expect(report.rows).toEqual([])
    expect(report.enough).toBe(false)
    expect(report.notes).toEqual(['This aircraft has no payload station to put the load in.'])
  })
})

describe('checkPayload', () => {
  it('reads without writing, and says whether the load is enough', async () => {
    const sim = fakeSim(stations(['Pilot', 170], ['Copilot', 190], ['Baggage', 100]))
    const report = await checkPayload(sim.port, { passengers: 1, cargoLb: 100 })
    expect(sim.writes).toEqual([])
    expect(report).toMatchObject({ wrote: false, neededLb: 290, carriedLb: 290, enough: true })
    expect(report.rows.map((r) => [r.status, r.targetLb, r.actualLb])).toEqual([['read', null, 170], ['read', null, 190], ['read', null, 100]])
  })

  it('allows the same shortfall the flight check allows, and says what to do past it', async () => {
    const port = (lb: number) => fakeSim(stations(['Pilot', 170], ['Baggage', lb])).port
    expect((await checkPayload(port(360), { passengers: 0, cargoLb: 400 })).enough).toBe(true)
    const short = await checkPayload(port(300), { passengers: 0, cargoLb: 400 })
    expect(short.enough).toBe(false)
    expect(short.summary).toBe(
      "The aircraft has 300 lb on board besides fuel and the pilot, and the parties with you need 400 lb. Set it on the aircraft's own weight and balance page: 400 lb besides the pilot, in the baggage area or on any empty seat. Only the total counts. Then check the load here."
    )
  })

  it('says so when a job has nothing to load', async () => {
    expect((await checkPayload(fakeSim(C172()).port, { passengers: 0, cargoLb: 0 })).summary).toBe('There is nothing to load.')
  })
})
