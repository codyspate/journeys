import { describe, expect, it } from 'vitest'
import type { Airport } from '../shared/journey'
import {
  alongPathNm,
  bearingShown,
  bearingTrue,
  crossTrackNm,
  crossTrackText,
  distanceBetweenNm,
  minutesLater,
  nearestAirports,
  pathPosition,
  timeOfDay,
  variationFrom
} from './navTo'

const airport = (ident: string, lat: number, lon: number, more: Partial<Airport> = {}): Airport => ({
  ident,
  name: `${ident} field`,
  lat,
  lon,
  elevationFt: 100,
  size: 'small',
  city: '',
  country: 'US',
  runwayFt: 3000,
  hardSurface: true,
  scheduled: false,
  ...more
})

describe('bearing and distance', () => {
  it('measures a degree of latitude as 60 nm', () => {
    expect(distanceBetweenNm({ lat: 40, lon: -100 }, { lat: 41, lon: -100 })).toBeCloseTo(60.04, 1)
  })

  it('gives the four cardinal bearings', () => {
    const here = { lat: 0, lon: 0 }
    expect(bearingTrue(here, { lat: 1, lon: 0 })).toBeCloseTo(0, 5)
    expect(bearingTrue(here, { lat: 0, lon: 1 })).toBeCloseTo(90, 5)
    expect(bearingTrue(here, { lat: -1, lon: 0 })).toBeCloseTo(180, 5)
    expect(bearingTrue(here, { lat: 0, lon: -1 })).toBeCloseTo(270, 5)
  })

  it('shows magnetic when the variation is known and true when it is not', () => {
    expect(bearingShown(90, 10)).toEqual({ deg: 80, ref: 'M' })
    expect(bearingShown(5, 10)).toEqual({ deg: 355, ref: 'M' })
    expect(bearingShown(90, null)).toEqual({ deg: 90, ref: 'T' })
    expect(bearingShown(0, null)).toEqual({ deg: 360, ref: 'T' })
  })
})

describe('cross-track and along-path', () => {
  // A path due north along a meridian, then due east along the equator's neighbor.
  const north = [
    { lat: 0, lon: 0 },
    { lat: 2, lon: 0 }
  ]

  it('is positive right of the path and negative left of it', () => {
    const right = crossTrackNm(north, { lat: 1, lon: 0.1 })!
    const left = crossTrackNm(north, { lat: 1, lon: -0.1 })!
    expect(right).toBeGreaterThan(0)
    expect(left).toBeLessThan(0)
    expect(right).toBeCloseTo(6, 0)
    expect(left).toBeCloseTo(-6, 0)
  })

  it('is zero on the path', () => {
    expect(crossTrackNm(north, { lat: 0.7, lon: 0 })!).toBeCloseTo(0, 5)
  })

  it('measures how far along the path the nearest spot is', () => {
    expect(alongPathNm(north, { lat: 1, lon: 0.1 })!).toBeCloseTo(60.04, 0)
    const position = pathPosition(north, { lat: 1, lon: 0.1 })!
    expect(position.totalNm).toBeCloseTo(120.08, 0)
    expect(position.toGoNm).toBeCloseTo(60.04, 0)
    expect(position.segment).toBe(0)
  })

  it('holds at the ends for a point before the start or past the end', () => {
    expect(alongPathNm(north, { lat: -1, lon: 0 })!).toBeCloseTo(0, 5)
    expect(alongPathNm(north, { lat: 3, lon: 0 })!).toBeCloseTo(120.08, 0)
  })

  it('measures from the stretch the point is nearest on a path with a turn', () => {
    const turn = [
      { lat: 0, lon: 0 },
      { lat: 1, lon: 0 },
      { lat: 1, lon: 2 }
    ]
    // Beside the second stretch, which runs east: south of it is right of it.
    const position = pathPosition(turn, { lat: 0.9, lon: 1 })!
    expect(position.segment).toBe(1)
    expect(position.crossNm).toBeGreaterThan(0)
    expect(position.alongNm).toBeGreaterThan(60)
    // Beside the first stretch, which runs north: west of it is left of it.
    const first = pathPosition(turn, { lat: 0.5, lon: -0.05 })!
    expect(first.segment).toBe(0)
    expect(first.crossNm).toBeCloseTo(-3, 0)
  })

  it('has no answer without a path', () => {
    expect(pathPosition([], { lat: 0, lon: 0 })).toBeNull()
    expect(crossTrackNm([{ lat: 0, lon: 0 }], { lat: 0, lon: 0 })).toBeNull()
    expect(
      alongPathNm(
        [
          { lat: 1, lon: 1 },
          { lat: 1, lon: 1 }
        ],
        { lat: 0, lon: 0 }
      )
    ).toBeNull()
  })

  it('reads out the distance and the side', () => {
    expect(crossTrackText(0.42)).toBe('0.4 nm R')
    expect(crossTrackText(-0.42)).toBe('0.4 nm L')
    expect(crossTrackText(-12.34)).toBe('12.3 nm L')
    expect(crossTrackText(150.2)).toBe('150 nm R')
    expect(crossTrackText(0.01)).toBe('0.0 nm')
  })
})

describe('variation from the stations in hand', () => {
  it('takes the nearest station with a variation', () => {
    const stations = [
      { lat: 40, lon: -100, magVarDeg: 5 },
      { lat: 41, lon: -100, magVarDeg: 7 }
    ]
    expect(variationFrom({ lat: 40.9, lon: -100 }, stations)).toBe(7)
    expect(variationFrom({ lat: 40.1, lon: -100 }, stations)).toBe(5)
  })

  it('is null with no station near enough', () => {
    expect(variationFrom({ lat: 0, lon: 0 }, [{ lat: 40, lon: -100, magVarDeg: 5 }])).toBeNull()
    expect(variationFrom({ lat: 0, lon: 0 }, [])).toBeNull()
    expect(variationFrom({ lat: 0, lon: 0 }, null)).toBeNull()
  })
})

describe('times of day', () => {
  it('wraps past midnight', () => {
    expect(minutesLater(23 * 60 + 50, 20)).toBe(10)
    expect(timeOfDay(14 * 60 + 5)).toBe('14:05')
    expect(timeOfDay(minutesLater(23 * 60 + 50, 20))).toBe('00:10')
  })
})

describe('nearest airports', () => {
  const all = [airport('FAR', 45, -100), airport('NEAR', 40.1, -100), airport('MID', 41, -100), airport('HERE', 40, -100.01), airport('EAST', 40, -99)]

  it('lists the nearest first and stops at the count asked for', () => {
    const found = nearestAirports(all, 40, -100, 3)
    expect(found.map((row) => row.ident)).toEqual(['HERE', 'NEAR', 'EAST'])
    expect(found[1].distanceNm).toBeCloseTo(6, 0)
    expect(found[1].bearingTrue).toBeCloseTo(0, 3)
    expect(found[2].bearingTrue).toBeCloseTo(90, 0)
  })

  it('gives every airport when asked for more than there are', () => {
    expect(nearestAirports(all, 40, -100, 20).map((row) => row.ident)).toEqual(['HERE', 'NEAR', 'EAST', 'MID', 'FAR'])
    expect(nearestAirports(all, 40, -100, 0)).toEqual([])
  })

  it('reports the longest runway and its surface when runways are kept', () => {
    const field = airport('RWY', 10, 10, {
      runwayFt: 2000,
      hardSurface: true,
      runways: [
        { ends: ['09', '27'], headingTrue: 90, lengthFt: 2000, hardSurface: true },
        { ends: ['18', '36'], headingTrue: 180, lengthFt: 4200, hardSurface: false }
      ]
    })
    const [row] = nearestAirports([field], 10, 10, 1)
    expect(row.runwayFt).toBe(4200)
    expect(row.hardSurface).toBe(false)
    expect(row.elevationFt).toBe(100)
  })
})
