import { describe, expect, it } from 'vitest'
import type { NavLogRow } from '../shared/brief'
import { type Journey, type Leg, PERFORMANCE_PRESETS } from '../shared/journey'
import { loadFromStations, performanceFor, planFigures, planOf, withPlanChanges } from './legPlan'

const performance = { ...PERFORMANCE_PRESETS[0], cruiseKts: 160, burnGph: 14, usableFuelGal: 60, reserveMinutes: 45 }
const leg = { id: 'l', from: { ident: 'AAA', name: 'A', lat: 0, lon: 0 }, to: { ident: 'BBB', name: 'B', lat: 0, lon: 1 }, minutes: 120, fuelGal: 28 } as Leg
const journey = { id: 'j', performance, legs: [leg] } as Journey
const log = [{ totalMinutes: 130, fuelUsedGal: 30 }] as NavLogRow[]
const set = (changes: Parameters<typeof withPlanChanges>[3], of = journey) => withPlanChanges(of, 'AAA', 'BBB', changes)

describe('withPlanChanges', () => {
  it('sets some options and leaves the others', () => {
    const both = set({ fuelGal: 40 }, set({ cruiseFt: 7500 }))
    expect(planOf(both, leg)).toEqual({ from: 'AAA', to: 'BBB', cruiseFt: 7500, fuelGal: 40 })
  })

  it('clears an option with null, and forgets the leg when nothing is left', () => {
    const one = set({ cruiseFt: null }, set({ cruiseFt: 7500, fuelGal: 40 }))
    expect(planOf(one, leg)).toEqual({ from: 'AAA', to: 'BBB', fuelGal: 40 })
    expect(set({ fuelGal: null }, one).legPlans).toEqual([])
  })

  it('keeps values to what an aircraft could have', () => {
    const plan = planOf(set({ tasKts: 5, fuelGal: -3, people: 2.4, peopleLb: 340.6, departMin: 1500 }), leg)!
    expect(plan).toMatchObject({ tasKts: 30, fuelGal: 0, people: 2, peopleLb: 341, departMin: 60 })
    expect(() => set({ fuelGal: Number.NaN })).toThrow("isn't a number")
  })

  it('leaves other legs alone', () => {
    const other = withPlanChanges(set({ fuelGal: 40 }), 'BBB', 'CCC', { fuelGal: 20 })
    expect(other.legPlans).toHaveLength(2)
  })
})

describe('performanceFor', () => {
  it('uses the speed set for the flight, else the usual cruise', () => {
    expect(performanceFor(journey, leg).cruiseKts).toBe(160)
    expect(performanceFor(set({ tasKts: 145 }), leg).cruiseKts).toBe(145)
  })
})

describe('loadFromStations', () => {
  it('counts seats that carry weight as people and the rest as cargo', () => {
    const load = loadFromStations([
      { name: 'Pilot', weightLb: 170 },
      { name: 'Copilot', weightLb: 0 },
      { name: 'Rear passenger left', weightLb: 150.4 },
      { name: 'Baggage', weightLb: 60 },
      { name: 'Station 5', weightLb: 25 }
    ])
    expect(load).toEqual({ people: 2, peopleLb: 320, cargoLb: 85 })
  })

  it('takes a baggage area behind the seats as cargo', () => {
    expect(loadFromStations([{ name: 'Rear baggage compartment', weightLb: 40 }])).toEqual({ people: 0, peopleLb: 0, cargoLb: 40 })
  })
})

describe('planFigures', () => {
  it('assumes full tanks until told the fuel on board', () => {
    const figures = planFigures(journey, leg, log)
    expect(figures).toMatchObject({ fuelOnBoardGal: 60, fuelChosen: false, flightFuelGal: 30, fuelAtArrivalGal: 30, belowReserve: false, tasKts: 160, tasChosen: false })
    expect(figures.reserveGal).toBeCloseTo(10.5)
  })

  it('says when the fuel on board lands below the reserve', () => {
    const figures = planFigures(set({ fuelGal: 38 }), leg, log)
    expect(figures).toMatchObject({ fuelOnBoardGal: 38, fuelChosen: true, fuelAtArrivalGal: 8, belowReserve: true })
  })

  it('adds up weights once the aircraft and what is aboard are known', () => {
    expect(planFigures(set({ peopleLb: 340 }), leg, log)).toMatchObject({ payloadLb: 340, rampLb: null })
    const figures = planFigures(set({ people: 2, peopleLb: 340, cargoLb: 60, fuelGal: 50, aircraft: { emptyLb: 1700, maxGrossLb: 2350, fuelLbPerGal: 6 } }), leg, log)
    expect(figures).toMatchObject({ payloadLb: 400, rampLb: 2400, landingLb: 2220, maxGrossLb: 2350, overMaxGross: true })
  })

  it('works out the arrival time from a departure time, past midnight too', () => {
    expect(planFigures(journey, leg, log)).toMatchObject({ departMin: null, arriveMin: null })
    expect(planFigures(set({ departMin: 23 * 60 }), leg, log)).toMatchObject({ departMin: 1380, arriveMin: 70 })
  })

  it('falls back to the leg when there is no nav log', () => {
    expect(planFigures(journey, leg, [])).toMatchObject({ flightMinutes: 120, flightFuelGal: 28 })
  })
})
