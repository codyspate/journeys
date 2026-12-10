import { describe, expect, it } from 'vitest'
import { type Basemap, basemapIn, cutLine, degPerPx, type MapLine, type PlaceRow, thinRing, townsIn } from './basemap'

const view = { south: 0, west: 0, north: 10, east: 10 }
const line = (rank: number, points: number[]): MapLine => {
  const lons = points.filter((_, i) => i % 2 === 0)
  const lats = points.filter((_, i) => i % 2 === 1)
  return [rank, Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats), points]
}
const empty: Basemap = { borders: [], lakes: [], rivers: [], roads: [] }

describe('cutLine', () => {
  it('keeps the part in the box, with one point outside at each end', () => {
    const points = [-4, 5, -2, 5, 2, 5, 6, 5, 12, 5, 14, 5]
    expect(cutLine(points, view, 0.1)).toEqual([[-2, 5, 2, 5, 6, 5, 12, 5]])
  })

  it('gives a stretch for each time the line comes back into the box', () => {
    const points = [1, 5, 2, 5, 2, 20, 8, 20, 8, 5, 9, 5]
    expect(cutLine(points, view, 0.1)).toEqual([
      [1, 5, 2, 5, 2, 20],
      [8, 20, 8, 5, 9, 5]
    ])
  })

  it('merges points closer than the gap but keeps both ends', () => {
    const points = [1, 5, 1.01, 5, 1.02, 5, 1.03, 5, 5, 5]
    expect(cutLine(points, view, 0.5)).toEqual([[1, 5, 5, 5]])
  })

  it('gives nothing for a line outside the box', () => {
    expect(cutLine([20, 20, 30, 30], view, 0.1)).toEqual([])
  })
})

describe('thinRing', () => {
  it('drops a ring too small to still be a shape', () => {
    expect(thinRing([1, 1, 1.001, 1, 1.001, 1.001, 1, 1.001, 1, 1], 0.5)).toEqual([])
  })

  it('keeps a ring closed', () => {
    const ring = thinRing([0, 0, 2, 0, 2.01, 0, 4, 0, 4, 4, 0, 4, 0, 0], 0.5)
    expect(ring.slice(0, 2)).toEqual([0, 0])
    expect(ring.slice(-2)).toEqual([0, 0])
    expect(ring).not.toContain(2.01)
  })
})

describe('basemapIn', () => {
  const map: Basemap = {
    borders: [line(0, [1, 1, 9, 9]), line(1, [1, 9, 9, 1]), line(0, [50, 50, 60, 60])],
    lakes: [line(2, [2, 2, 4, 2, 4, 4, 2, 4, 2, 2]), line(8, [6, 6, 8, 6, 8, 8, 6, 8, 6, 6])],
    rivers: [line(3, [0, 5, 10, 5]), line(9, [5, 0, 5, 10])],
    roads: [line(0, [1, 2, 9, 2]), line(1, [1, 3, 9, 3])]
  }

  it('shows only country borders, big lakes and big rivers from far out', () => {
    const far = basemapIn(map, view, 3)
    expect(far.borders).toHaveLength(1)
    expect(far.states).toHaveLength(0)
    expect(far.lakes).toHaveLength(1)
    expect(far.rivers).toHaveLength(0)
    expect(far.roads).toHaveLength(0)
  })

  it('adds states, roads, and smaller water closer in', () => {
    const mid = basemapIn(map, view, 6)
    expect(mid.states).toHaveLength(1)
    expect(mid.rivers).toHaveLength(1)
    expect(mid.roads).toHaveLength(1)
    expect(mid.smallRoads).toHaveLength(0)
    const close = basemapIn(map, view, 9)
    expect(close.lakes).toHaveLength(2)
    expect(close.smallRoads).toHaveLength(1)
  })

  it('gives nothing for an empty map', () => {
    expect(basemapIn(empty, view, 8)).toEqual({ borders: [], states: [], lakes: [], rivers: [], roads: [], smallRoads: [] })
  })
})

describe('townsIn', () => {
  const places: PlaceRow[] = [
    ['Big', 5, 5, 6_000_000, 'XX'],
    ['Middle', 6, 6, 400_000, 'XX'],
    ['Small', 7, 7, 8_000, 'XX'],
    ['Elsewhere', 50, 50, 9_000_000, 'XX']
  ]

  it('shows only the largest from far out and more closer in', () => {
    expect(townsIn(places, view, 3, 10).map((town) => town.name)).toEqual(['Big'])
    expect(townsIn(places, view, 6, 10).map((town) => town.name)).toEqual(['Big', 'Middle'])
    expect(townsIn(places, view, 10, 10).map((town) => town.name)).toEqual(['Big', 'Middle', 'Small'])
  })

  it('keeps the most populous when there are too many', () => {
    expect(townsIn(places, view, 10, 1).map((town) => town.name)).toEqual(['Big'])
  })
})

describe('degPerPx', () => {
  it('halves with each zoom', () => {
    expect(degPerPx(0)).toBeCloseTo(360 / 256)
    expect(degPerPx(5)).toBeCloseTo(degPerPx(4) / 2)
  })
})
