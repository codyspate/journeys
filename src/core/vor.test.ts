import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { NO_LIMITS, PERFORMANCE_PRESETS, type RouteLimits, type Vor } from '../shared/journey'
import { AirportIndex, airportsFromRows, type AirportRow } from './airports'
import { createJourney, editRoute, maxLegNm, settingsOf, updateSettings } from './planner'
import { distanceNm } from './recorder'
import { TerrainGrid } from './terrain'
import { receptionNm, type VorRow, vorsFromRows } from './vor'

const world = TerrainGrid.fromBytes(gunzipSync(readFileSync(join(process.cwd(), 'resources/terrain.bin.gz'))))
const index = new AirportIndex(airportsFromRows(JSON.parse(readFileSync('resources/airports.json', 'utf8')) as AirportRow[]))
const vors = vorsFromRows(JSON.parse(readFileSync('resources/navaids.json', 'utf8')) as VorRow[])

describe('receptionNm', () => {
  const at = (serviceClass: Vor['serviceClass'], type: Vor['type'] = 'VOR', elevationFt = 0) => ({ serviceClass, type, elevationFt })

  it('uses the rated range of terminal and low VORs', () => {
    expect(receptionNm(at('T'), 6500)).toBe(25)
    expect(receptionNm(at('L'), 6500)).toBe(40)
  })

  it('lets high VORs reach further the higher you fly, up to the radio horizon', () => {
    expect(receptionNm(at('H'), 3000)).toBeCloseTo(67, 0)
    expect(receptionNm(at('H'), 9500)).toBeCloseTo(120, 0)
    expect(receptionNm(at('H'), 17_500)).toBe(130)
    // From a station on a 5,000 ft mesa, 9,500 ft is only 4,500 ft above it.
    expect(receptionNm(at('H', 'VOR', 5000), 9500)).toBeCloseTo(83, 0)
    // Blank means the assumed 6,500 ft, but never less than 3,000 ft above a station on high ground.
    expect(receptionNm(at('H'), null)).toBeCloseTo(99, 0)
    expect(receptionNm(at('H', 'VOR', 6112), null)).toBeCloseTo(67, 0)
  })

  it('gives NDBs their rated range whatever the altitude', () => {
    expect(receptionNm(at('H', 'NDB'), 3000)).toBe(50)
    expect(receptionNm(at('L', 'NDB-DME'), 12_000)).toBe(25)
    expect(receptionNm(at('T', 'NDB'), 12_000)).toBe(15)
  })
})

describe("a leg's own route", () => {
  const plan = (from: string, to: string, limits: Partial<RouteLimits> = {}) =>
    createJourney(
      {
        name: '',
        originIdent: from,
        destinationIdent: to,
        performance: PERFORMANCE_PRESETS.find((p) => p.name === 'Cessna 172')!,
        maxLegMinutes: 240,
        limits: { ...NO_LIMITS, ...limits }
      },
      index,
      'j',
      0,
      world,
      vors
    )
  type Planned = ReturnType<typeof plan>
  const apply = (j: Planned, change: Parameters<typeof editRoute>[1]) => editRoute(j, change, index, world, vors)

  it('plans no route between stops: every leg is direct until the player gives it waypoints', () => {
    const journey = plan('KSAN', 'KBOS')
    expect(journey.legs.length).toBeGreaterThan(1)
    expect(journey.legs.every((leg) => leg.vorRoute === undefined && leg.vorRouteChosen === undefined)).toBe(true)
    for (const leg of journey.legs) expect(leg.distanceNm).toBeCloseTo(distanceNm(leg.from.lat, leg.from.lon, leg.to.lat, leg.to.lon), 3)
  })

  it('crosses an ocean by island-hopping well off the direct line rather than flying a leg too long', () => {
    const journey = createJourney(
      { name: '', originIdent: 'MMLO', destinationIdent: 'EDGB', performance: PERFORMANCE_PRESETS[0], maxLegMinutes: 240, limits: NO_LIMITS },
      index,
      'j',
      0,
      world,
      vors
    )
    const limit = maxLegNm(settingsOf(journey))
    for (const leg of journey.legs) expect(Math.round(leg.distanceNm)).toBeLessThanOrEqual(Math.ceil(limit))
    expect(journey.legs.some((leg) => leg.to.ident.startsWith('BG') || leg.to.ident.startsWith('BI'))).toBe(true)
  }, 120_000)

  describe('edited by hand', () => {
    const direct = plan('KSAN', 'KBOS')
    const first = direct.legs[0]
    const pair = { from: first.from.ident, to: first.to.ident }
    // Three stations east of San Diego, given to the first leg in this order.
    const given = ['JLI', 'IPL', 'BZA']
    const journey = given.reduce((j, ident, at) => apply(j, { kind: 'radio-add', ...pair, ident, at }), direct)
    const idents = (j: Planned) => j.legs[0].vorRoute?.map((f) => f.ident)

    it('adds stations to the leg, keeps where it ends, and leaves the other legs without routes', () => {
      const one = apply(direct, { kind: 'radio-add', ...pair, ident: given[0], at: 0 })
      expect(one.legs[0].to.ident).toBe(first.to.ident)
      expect(idents(one)).toEqual([given[0]])
      expect(one.legs[0].vorRouteChosen).toBe(true)
      expect(one.legs[0].vorRoute![0]).toMatchObject({ name: 'Julian', type: 'VORTAC', freqMhz: 114 })
      expect(one.legs[0].distanceNm).toBeGreaterThanOrEqual(first.distanceNm)
      expect(one.legs[0].minutes).toBeCloseTo((one.legs[0].distanceNm / one.performance.cruiseKts) * 60, 3)
      expect(one.legs.slice(1).every((leg) => leg.vorRoute === undefined)).toBe(true)
      expect(idents(journey)).toEqual(given)
      expect(journey.legs.slice(1).every((leg) => leg.vorRoute === undefined)).toBe(true)
    })

    it('skips a station, and keeps the change through re-planning', () => {
      const skipped = apply(journey, { kind: 'radio-skip', ...pair, index: 0 })
      expect(idents(skipped)).toEqual(given.slice(1))
      expect(skipped.legs[0].vorRouteChosen).toBe(true)
      const replanned = updateSettings(skipped, { ...settingsOf(skipped), maxLegMinutes: skipped.maxLegMinutes }, index.all, world, vors)
      expect(idents(replanned)).toEqual(idents(skipped))
    })

    it('keeps the leg it changed, so a skipped station never comes back with a new stop', () => {
      let skipped = journey
      for (let i = 0; i < 2; i++) {
        const gone = skipped.legs[0].vorRoute![0].ident
        skipped = apply(skipped, { kind: 'radio-skip', ...pair, index: 0 })
        expect(skipped.legs[0].to.ident).toBe(first.to.ident)
        expect(idents(skipped)).not.toContain(gone)
      }
      expect(skipped.via.map((v) => v.ident)).toContain(first.to.ident)
      // One saved route per departure: earlier ones from the same airport are replaced.
      expect(skipped.radioRoutes?.filter((c) => c.from === first.from.ident)).toHaveLength(1)
    })

    it('adds a station by its ident where it adds the least distance', () => {
      const skipped = apply(journey, { kind: 'radio-skip', ...pair, index: 0 })
      const back = apply(skipped, { kind: 'radio-add', ...pair, ident: given[0].toLowerCase() })
      expect(idents(back)).toEqual(given)
    })

    it('is direct again, with nothing kept for the leg, once the last station is taken off by skip, Direct or reset', () => {
      const one = apply(direct, { kind: 'radio-add', ...pair, ident: given[0] })
      const changes = [{ kind: 'radio-skip', ...pair, index: 0 }, { kind: 'radio-direct', ...pair }, { kind: 'radio-reset', ...pair }] as const
      for (const from of [one, journey]) {
        for (const change of changes) {
          if (from === journey && change.kind === 'radio-skip') continue
          const back = apply(from, change)
          expect(back.legs[0].vorRoute).toBeUndefined()
          expect(back.legs[0].vorRouteChosen).toBeUndefined()
          expect(back.legs[0].to.ident).toBe(first.to.ident)
          expect(back.legs[0].distanceNm).toBeCloseTo(first.distanceNm, 3)
          expect(back.radioRoutes ?? []).toEqual([])
        }
      }
    })

    it('says why a station cannot be added', () => {
      expect(() => apply(journey, { kind: 'radio-add', ...pair, ident: 'ZZZZ' })).toThrow("Couldn't find a station called ZZZZ")
      expect(() => apply(journey, { kind: 'radio-add', ...pair, ident: given[0] })).toThrow('already on this leg')
    })

    const along = (leg: Planned['legs'][number]) => {
      const points = [leg.from, ...(leg.vorRoute ?? []), leg.to]
      return points.slice(1).reduce((sum, p, i) => sum + distanceNm(points[i].lat, points[i].lon, p.lat, p.lon), 0)
    }
    const figuresFit = (leg: Planned['legs'][number], of: Planned) => {
      expect(leg.distanceNm).toBeCloseTo(along(leg), 3)
      expect(leg.minutes).toBeCloseTo((leg.distanceNm / of.performance.cruiseKts) * 60, 3)
      expect(leg.fuelGal).toBeCloseTo((leg.minutes / 60) * of.performance.burnGph, 3)
    }

    it('moves a station earlier or later, with the distance, time and fuel following', () => {
      const later = apply(journey, { kind: 'radio-move', ...pair, index: 0, offset: 1 })
      expect(idents(later)).toEqual([given[1], given[0], given[2]])
      expect(later.legs[0].vorRouteChosen).toBe(true)
      expect(later.legs[0].to.ident).toBe(first.to.ident)
      expect(later.legs[0].distanceNm).toBeGreaterThan(journey.legs[0].distanceNm)
      figuresFit(later.legs[0], later)
      const back = apply(later, { kind: 'radio-move', ...pair, index: 1, offset: -1 })
      expect(idents(back)).toEqual(given)
      expect(back.legs[0].distanceNm).toBeCloseTo(journey.legs[0].distanceNm, 3)
    })

    it('leaves the route alone when a station is moved past either end, and says when it is not there', () => {
      expect(idents(apply(journey, { kind: 'radio-move', ...pair, index: 0, offset: -1 }))).toEqual(given)
      expect(idents(apply(journey, { kind: 'radio-move', ...pair, index: given.length - 1, offset: 1 }))).toEqual(given)
      expect(() => apply(journey, { kind: 'radio-move', ...pair, index: 99, offset: 1 })).toThrow("isn't on this leg's route")
    })

    it('adds a station at the place asked for', () => {
      const without = apply(journey, { kind: 'radio-skip', ...pair, index: 0 })
      const rest = given.slice(1)
      const last = apply(without, { kind: 'radio-add', ...pair, ident: given[0], at: rest.length })
      expect(idents(last)).toEqual([...rest, given[0]])
      figuresFit(last.legs[0], last)
      const second = apply(without, { kind: 'radio-add', ...pair, ident: given[0], at: 1 })
      expect(idents(second)).toEqual([rest[0], given[0], ...rest.slice(1)])
      // A place past the end is the end, and one before the start is the start.
      expect(idents(apply(without, { kind: 'radio-add', ...pair, ident: given[0], at: 99 }))).toEqual([...rest, given[0]])
      expect(idents(apply(without, { kind: 'radio-add', ...pair, ident: given[0], at: -3 }))).toEqual(given)
      expect(() => apply(without, { kind: 'radio-add', ...pair, ident: given[0], at: 0.5 })).toThrow("isn't a number")
    })

    it('takes a whole route as an autoroute hands it over, waypoints with no station included, and keeps it through re-planning', () => {
      const station = journey.legs[0].vorRoute![0]
      const stations = [
        { ident: station.ident, lat: station.lat, lon: station.lon },
        { ident: 'KUMBA', lat: 32.9, lon: -115.9, fix: { name: 'KUMBA', type: 'FIX' as const, freqMhz: 0, magVarDeg: 12, airway: 'V66' } }
      ]
      const set = apply(direct, { kind: 'radio-set', ...pair, stations })
      expect(idents(set)).toEqual([station.ident, 'KUMBA'])
      expect(set.legs[0].vorRoute![1]).toMatchObject({ type: 'FIX', airway: 'V66', lat: 32.9, lon: -115.9 })
      expect(set.legs[0].vorRouteChosen).toBe(true)
      expect(set.legs[0].to.ident).toBe(first.to.ident)
      figuresFit(set.legs[0], set)
      const replanned = updateSettings(set, settingsOf(set), index.all, world, vors)
      expect(idents(replanned)).toEqual(idents(set))
      // A new whole route replaces the one before it, and an empty one leaves the leg direct.
      expect(idents(apply(set, { kind: 'radio-set', ...pair, stations: stations.slice(0, 1) }))).toEqual([station.ident])
      expect(apply(set, { kind: 'radio-set', ...pair, stations: [] }).legs[0].vorRoute).toBeUndefined()
    })
  })

  describe('a Journey saved when routes were still suggested between stops', () => {
    const fresh = plan('KSAN', 'KBOS')
    const first = fresh.legs[0]
    const pair = { from: first.from.ident, to: first.to.ident }
    const suggested = vors.filter((v) => ['JLI', 'IPL'].includes(v.ident) && v.country === 'US').map((v) => ({ ...v, freqMhz: v.freqKhz / 1000, rangeNm: 40 }))
    // As it is on disk: the old settings among the limits, a suggested route on one leg and none found on another.
    const saved = {
      ...fresh,
      limits: { ...fresh.limits, vorRoutes: true, maxRadioGapNm: 30 },
      legs: fresh.legs.map((leg, i) => (i === 0 ? { ...leg, vorRoute: suggested, distanceNm: leg.distanceNm + 20 } : i === 1 ? { ...leg, vorRoute: null } : leg))
    } as Planned

    it('loses the suggested routes the next time it is re-planned', () => {
      expect(suggested).toHaveLength(2)
      const replanned = updateSettings(saved, settingsOf(saved), index.all, world, vors)
      expect(replanned.legs.map((leg) => leg.to.ident)).toEqual(fresh.legs.map((leg) => leg.to.ident))
      expect(replanned.legs.every((leg) => leg.vorRoute === undefined)).toBe(true)
      expect(replanned.legs[0].distanceNm).toBeCloseTo(first.distanceNm, 3)
    })

    it('starts a leg the player edits from no waypoints, not from the old suggestion', () => {
      const added = apply(saved, { kind: 'radio-add', ...pair, ident: 'BZA' })
      expect(added.legs[0].vorRoute?.map((f) => f.ident)).toEqual(['BZA'])
      expect(added.legs[1].vorRoute).toBeUndefined()
      const direct = apply(saved, { kind: 'radio-direct', ...pair })
      expect(direct.legs[0].vorRoute).toBeUndefined()
      expect(direct.radioRoutes ?? []).toEqual([])
    })
  })
})
