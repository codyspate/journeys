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

  it('keeps an alternate airport, tidied, and clears it with null', () => {
    const chosen = set({ alternate: { ident: ' ccc ', name: 'C Field', lat: 0, lon: 2, elevationFt: 12 } as never }, set({ fuelGal: 40 }))
    expect(planOf(chosen, leg)).toEqual({ from: 'AAA', to: 'BBB', fuelGal: 40, alternate: { ident: 'CCC', name: 'C Field', lat: 0, lon: 2 } })
    expect(planOf(set({ alternate: null }, chosen), leg)).toEqual({ from: 'AAA', to: 'BBB', fuelGal: 40 })
  })

  it('turns away an alternate that is not an airport with a position', () => {
    for (const bad of [{ ident: 'CCC', name: 'C', lat: 91, lon: 0 }, { ident: '', name: 'C', lat: 0, lon: 0 }, { ident: 'CCC', name: 'C', lat: '1', lon: 0 }, 'CCC', 7])
      expect(() => set({ alternate: bad as never })).toThrow("isn't an airport")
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

  it('has no alternate figures until one is chosen', () => {
    expect(planFigures(journey, leg, log)).toMatchObject({ alternate: null, alternateBelowReserve: false })
  })

  it('works out the flight on to the alternate at the planned speed and burn', () => {
    // One degree of longitude on the equator is 60 nm: 22.5 minutes and 5.25 gal at 160 kt and 14 gph.
    const figures = planFigures(set({ alternate: { ident: 'CCC', name: 'C', lat: 0, lon: 2 } }), leg, log)
    expect(figures.alternate).toMatchObject({ ident: 'CCC', name: 'C' })
    expect(figures.alternate!.distanceNm).toBeCloseTo(60, 0)
    expect(figures.alternate!.minutes).toBeCloseTo(22.5, 0)
    expect(figures.alternate!.fuelGal).toBeCloseTo(5.25, 1)
    expect(figures.alternate!.fuelAtAlternateGal).toBeCloseTo(24.75, 1)
    expect(figures).toMatchObject({ belowReserve: false, alternateBelowReserve: false })
    const slower = planFigures(set({ tasKts: 80, alternate: { ident: 'CCC', name: 'C', lat: 0, lon: 2 } }), leg, log)
    expect(slower.alternate!.minutes).toBeCloseTo(45, 0)
  })

  it('flags the alternate apart from the destination when it is reached under the reserve', () => {
    // 43 gal on board: 13 at the destination, over the 10.5 reserve, but 7.75 at the alternate.
    const short = planFigures(set({ fuelGal: 43, alternate: { ident: 'CCC', name: 'C', lat: 0, lon: 2 } }), leg, log)
    expect(short).toMatchObject({ belowReserve: false, alternateBelowReserve: true })
    const both = planFigures(set({ fuelGal: 38, alternate: { ident: 'CCC', name: 'C', lat: 0, lon: 2 } }), leg, log)
    expect(both).toMatchObject({ belowReserve: true, alternateBelowReserve: true })
  })

  it('falls back to the leg when there is no nav log', () => {
    expect(planFigures(journey, leg, [])).toMatchObject({ flightMinutes: 120, flightFuelGal: 28 })
  })
})
