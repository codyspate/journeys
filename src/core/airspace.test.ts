import { describe, expect, it } from 'vitest'
import { airspaceAlong, airspaceIn, type AirspaceRow, alongRoute, insideRing } from './airspace'

const square = (west: number, south: number, size: number) => [west, south, west + size, south, west + size, south + size, west, south + size, west, south]
const row = (name: string, cls: 'B' | 'C' | 'D' | 'R', floorFt: number, ceilingFt: number, west: number, south: number, size: number): AirspaceRow => [
  name,
  cls,
  floorFt,
  ceilingFt,
  west,
  south,
  west + size,
  south + size,
  square(west, south, size)
]

describe('insideRing', () => {
  const ring = square(0, 0, 2)
  it('tells inside from outside', () => {
    expect(insideRing(ring, 1, 1)).toBe(true)
    expect(insideRing(ring, 3, 1)).toBe(false)
    expect(insideRing(ring, 1, -1)).toBe(false)
  })

  it('handles a shape with a dent', () => {
    const dented = [0, 0, 4, 0, 4, 4, 2, 1, 0, 4, 0, 0]
    expect(insideRing(dented, 2, 0.5)).toBe(true)
    expect(insideRing(dented, 2, 3)).toBe(false)
  })
})

describe('alongRoute', () => {
  it('steps along a route and ends on its last point', () => {
    const spots = alongRoute(
      [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 1 }
      ],
      10
    )
    expect(spots[0]).toEqual({ lat: 0, lon: 0, alongNm: 0 })
    expect(spots[1].alongNm).toBe(10)
    expect(spots[1].lon).toBeCloseTo(10 / 60.04, 2)
    expect(spots.at(-1)!.lon).toBe(1)
    expect(spots.at(-1)!.alongNm).toBeCloseTo(60.04, 1)
  })

  it('keeps counting distance through a turn', () => {
    const spots = alongRoute(
      [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 1 },
        { lat: 1, lon: 1 }
      ],
      25
    )
    expect(spots.map((spot) => Math.round(spot.alongNm))).toEqual([0, 25, 50, 75, 100, 120])
    expect(spots[3].lon).toBeCloseTo(1, 5)
    expect(spots[3].lat).toBeGreaterThan(0.2)
  })

  it('gives nothing for no route', () => {
    expect(alongRoute([], 5)).toEqual([])
  })
})

describe('airspaceIn', () => {
  const rows = [row('Big', 'B', 0, 10000, 1, 1, 1), row('Middle', 'C', 0, 4000, 2, 2, 1), row('Small', 'D', 0, 2500, 3, 3, 1), row('Far', 'B', 0, 10000, 40, 40, 1)]
  const view = { south: 0, west: 0, north: 5, east: 5 }

  it('shows the larger classes from further out', () => {
    expect(airspaceIn(rows, view, 4).map((area) => area.name)).toEqual([])
    expect(airspaceIn(rows, view, 5).map((area) => area.name)).toEqual(['Big'])
    expect(airspaceIn(rows, view, 6).map((area) => area.name)).toEqual(['Big', 'Middle'])
    expect(airspaceIn(rows, view, 7).map((area) => area.name)).toEqual(['Big', 'Middle', 'Small'])
  })

  it('shows restricted areas with the small zones, and drops one too small to draw', () => {
    const more = [...rows, row('Range', 'R', 0, 5000, 4, 4, 0.5), row('Speck', 'R', 0, 5000, 2, 2, 0.0001)]
    expect(airspaceIn(more, view, 6).map((area) => area.name)).not.toContain('Range')
    expect(airspaceIn(more, view, 7).map((area) => area.name)).toEqual(['Big', 'Middle', 'Small', 'Range'])
  })
})

describe('airspaceAlong', () => {
  const route = [
    { lat: 0.5, lon: -1 },
    { lat: 0.5, lon: 3 }
  ]

  it('finds where a route enters and leaves an area', () => {
    const [crossing, ...rest] = airspaceAlong([row('Class C', 'C', 1200, 4000, 0, 0, 1)], route)
    expect(rest).toEqual([])
    expect(crossing).toMatchObject({ name: 'Class C', cls: 'C', floorFt: 1200, ceilingFt: 4000 })
    expect(crossing.fromNm).toBeGreaterThan(58)
    expect(crossing.fromNm).toBeLessThan(62)
    expect(crossing.toNm).toBeGreaterThan(118)
    expect(crossing.toNm).toBeLessThan(122)
  })

  it('lists stacked shelves separately, in the order they are met', () => {
    const found = airspaceAlong([row('Outer', 'B', 3000, 10000, 1.5, 0, 1), row('Core', 'B', 0, 10000, 0, 0, 1), row('Missed', 'D', 0, 2500, 0, 5, 1)], route)
    expect(found.map((crossing) => crossing.name)).toEqual(['Core', 'Outer'])
  })

  it('gives nothing for no route', () => {
    expect(airspaceAlong([row('Class C', 'C', 0, 4000, 0, 0, 1)], [])).toEqual([])
  })
})
