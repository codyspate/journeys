import { describe, expect, it } from 'vitest'
import { capacityFrom, maxPayloadFrom, seatsFrom, withCapacity, type CapacityReading } from './capacity'
import { aircraftType } from './catalog'

const stations = (...names: string[]) => names.map((name, i) => ({ index: i + 1, name, weightLb: 0 }))
const skyhawk: CapacityReading = {
  stations: stations('Pilot', 'Copilot', 'Rear passenger left', 'Rear passenger right', 'Baggage 1', 'Baggage 2'),
  emptyLb: 1680,
  maxGrossLb: 2550,
  maxZeroFuelLb: 0,
  fuelLb: 180
}

describe('seats from the payload stations', () => {
  it('counts each station named as a seat, with the one beside the pilot', () => {
    expect(seatsFrom(skyhawk.stations)).toBe(3)
    expect(seatsFrom(stations('TT:MENU.PAYLOAD.PILOT', 'TT:MENU.PAYLOAD.COPILOT', 'TT:MENU.PAYLOAD.BAGGAGE'))).toBe(1)
  })

  it("doesn't guess when the names say nothing, or stand for parts of a cabin", () => {
    expect(seatsFrom(stations('Station 1', 'Station 2', 'Station 3'))).toBeNull()
    expect(seatsFrom(stations('Pilot', 'First Officer', 'Business class', 'Economy forward', 'Economy aft', 'Forward cargo'))).toBeNull()
    expect(seatsFrom(stations('Pilot', 'Baggage'))).toBeNull()
    expect(seatsFrom([])).toBeNull()
  })
})

describe('the most an aircraft can carry', () => {
  it('is what is left under the maximum weight after the aircraft, the fuel on board and the pilot', () => {
    expect(maxPayloadFrom(skyhawk, 170)).toBe(2550 - 180 - 1680 - 170)
    expect(maxPayloadFrom({ ...skyhawk, fuelLb: 318 }, 170)).toBe(382)
    expect(maxPayloadFrom({ ...skyhawk, fuelLb: null }, 200)).toBe(670)
  })

  it('leaves out what the aircraft already weighs as payload that nobody loads', () => {
    const fitted = [...skyhawk.stations, { index: 7, name: 'Lubr. oil', weightLb: 16 }, { index: 8, name: 'Oxygen', weightLb: 5 }]
    expect(maxPayloadFrom({ ...skyhawk, stations: fitted }, 170)).toBe(520 - 21)
  })

  it('stays under the zero-fuel limit where the aircraft has one', () => {
    const airliner = { stations: [], emptyLb: 90_000, maxGrossLb: 174_000, maxZeroFuelLb: 138_000, fuelLb: 20_000 }
    expect(maxPayloadFrom(airliner, 170)).toBe(138_000 - 90_000 - 170)
    expect(maxPayloadFrom({ ...airliner, fuelLb: 40_000 }, 170)).toBe(174_000 - 40_000 - 90_000 - 170)
  })

  it("is unknown when the sim's weights are missing or don't add up", () => {
    expect(maxPayloadFrom({ ...skyhawk, emptyLb: null }, 170)).toBeNull()
    expect(maxPayloadFrom({ ...skyhawk, maxGrossLb: null }, 170)).toBeNull()
    expect(maxPayloadFrom({ ...skyhawk, maxGrossLb: 1600 }, 170)).toBeNull()
    expect(maxPayloadFrom({ ...skyhawk, emptyLb: 0 }, 170)).toBeNull()
    expect(maxPayloadFrom({ ...skyhawk, fuelLb: 690 }, 170)).toBeNull()
  })
})

describe('what an aircraft can carry, from one reading', () => {
  it('gives seats and load, and no more seats than the load could fill', () => {
    expect(capacityFrom(skyhawk, 170, 5)).toEqual({ at: 5, seats: 2, maxPayloadLb: 520 })
    expect(capacityFrom({ ...skyhawk, fuelLb: 60 }, 170, 5)).toEqual({ at: 5, seats: 3, maxPayloadLb: 640 })
  })

  it('keeps whichever half it could tell, and nothing when it could tell neither', () => {
    expect(capacityFrom({ ...skyhawk, stations: stations('A', 'B') }, 170, 5)).toEqual({ at: 5, seats: null, maxPayloadLb: 520 })
    expect(capacityFrom({ ...skyhawk, emptyLb: null }, 170, 5)).toEqual({ at: 5, seats: 3, maxPayloadLb: null })
    expect(capacityFrom({ stations: [], emptyLb: null, maxGrossLb: null, maxZeroFuelLb: null, fuelLb: null }, 170, 5)).toBeNull()
  })
})

describe('fitting offers to an aircraft that has been read', () => {
  const c172 = aircraftType('c172')!

  it("uses the sim's seats and load in place of the kind's, and keeps the rest", () => {
    expect(withCapacity(c172, { at: 1, seats: 2, maxPayloadLb: 520 }, 'Old Blue')).toEqual({ ...c172, seats: 2, maxPayloadLb: 520 })
    expect(withCapacity(c172, { at: 1, seats: null, maxPayloadLb: 520 }, 'Old Blue')).toEqual({ ...c172, maxPayloadLb: 520 })
    expect(withCapacity(c172, null, 'Old Blue')).toBe(c172)
  })

  it('is enough to offer for with no kind chosen, leaving range and runway to the pilot', () => {
    const type = withCapacity(null, { at: 1, seats: null, maxPayloadLb: 1000 }, 'Mystery Machine')!
    expect(type).toMatchObject({ name: 'Mystery Machine', seats: 5, maxPayloadLb: 1000, minRunwayFt: 0, needsHardRunway: false })
    expect(type.rangeNm).toBeGreaterThan(100_000)
    expect(withCapacity(null, { at: 1, seats: 4, maxPayloadLb: null }, 'Mystery Machine')).toBeNull()
    expect(withCapacity(null, null, 'Mystery Machine')).toBeNull()
  })
})
