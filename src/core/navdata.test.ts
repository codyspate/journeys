import { describe, expect, it } from 'vitest'
import type { Stop } from '../shared/journey'
import type { NavLink, NavPoint } from '../shared/navdata'
import { along, autoroute, corridorNm, inCorridor, navKey, routeString, spine } from './navdata'

const stop = (ident: string, lat: number, lon: number): Stop => ({ ident, name: ident, lat, lon })
const point = (kind: NavPoint['kind'], ident: string, lat: number, lon: number, more: Partial<NavPoint> = {}): NavPoint => ({
  key: navKey(kind, ident, 'K1'),
  ident,
  region: 'K1',
  kind,
  lat,
  lon,
  ...more
})
const table = (...points: NavPoint[]) => new Map(points.map((p) => [p.key, p]))
const link = (a: NavPoint, b: NavPoint, airway: string, level: NavLink['level'] = 'low'): NavLink => ({ a: a.key, b: b.key, airway, level })

// Two airports 300 nm apart along the equator, with points between.
const from = stop('AAAA', 0, 0)
const to = stop('BBBB', 0, 5)
const a1 = point('W', 'ALPHA', 0.2, 0.5)
const a2 = point('V', 'BRV', 0.3, 2.5, { freqKhz: 113400, name: 'Bravo' })
const a3 = point('W', 'CHARL', 0.2, 4.5)
const j1 = point('W', 'JULIE', -0.3, 0.6)
const j2 = point('W', 'KILO', -0.3, 4.4)

describe('great circle helpers', () => {
  it('finds a point part of the way along', () => {
    const mid = along(from, to, 0.5)
    expect(mid.lat).toBeCloseTo(0)
    expect(mid.lon).toBeCloseTo(2.5)
    expect(spine(from, to, 100)).toHaveLength(5)
  })

  it('knows what is near the line and what is not', () => {
    const line = spine(from, to, 25)
    expect(inCorridor(line, { lat: 0.5, lon: 2 }, 60)).toBe(true)
    expect(inCorridor(line, { lat: 4, lon: 2 }, 60)).toBe(false)
    expect(corridorNm(100)).toBe(60)
    expect(corridorNm(2000)).toBe(150)
  })
})

describe('autoroute', () => {
  it('goes straight for direct', () => {
    expect(autoroute(from, to, 'direct', table(), [])).toMatchObject({ ok: true, points: [] })
  })

  it('follows low airways, naming the airway flown to each point', () => {
    const result = autoroute(from, to, 'low', table(a1, a2, a3, j1, j2), [link(a1, a2, 'V1'), link(a2, a3, 'V1'), link(j1, j2, 'J9', 'high')])
    if (!result.ok) throw new Error(result.reason)
    expect(result.points.map((p) => p.ident)).toEqual(['ALPHA', 'BRV', 'CHARL'])
    expect(result.points.map((p) => p.airway)).toEqual([undefined, 'V1', 'V1'])
    expect(result.points[1]).toMatchObject({ kind: 'V', freqKhz: 113400, name: 'Bravo' })
    expect(result.distanceNm).toBeGreaterThan(300)
  })

  it('keeps high routes for the high choice, and uses ones that serve both', () => {
    const data = table(a1, a2, a3, j1, j2)
    const links = [link(a1, a2, 'V1'), link(a2, a3, 'V1'), link(j1, j2, 'J9', 'high')]
    const high = autoroute(from, to, 'high', data, links)
    expect(high.ok && high.points.map((p) => p.ident)).toEqual(['JULIE', 'KILO'])
    const both = autoroute(from, to, 'high', table(a1, a2, a3), [link(a1, a2, 'B5', 'both'), link(a2, a3, 'B5', 'both')])
    expect(both.ok && both.points).toHaveLength(3)
  })

  it('says so when airways do not join up', () => {
    const result = autoroute(from, to, 'low', table(a1, a2), [link(a1, a2, 'V1')])
    expect(result).toMatchObject({ ok: false })
    expect(!result.ok && result.reason).toContain('RNAV')
    expect(autoroute(from, to, 'low', table(a1), [])).toMatchObject({ ok: false })
  })

  it('picks named waypoints near the line for RNAV, never terminal or unnamed ones', () => {
    const near = point('W', 'NEARR', 0.05, 1.25, { wpType: 1 })
    const unnamed = point('W', 'D123A', 0, 1.25, { wpType: 2 })
    const terminal = point('W', 'FINAL', 0, 2.5, { wpType: 1, terminal: true })
    const far = point('W', 'FARRR', 2, 3.75, { wpType: 1 })
    const result = autoroute(from, to, 'rnav', table(near, unnamed, terminal, far), [])
    expect(result.ok && result.points.map((p) => p.ident)).toEqual(['NEARR'])
  })

  it('hops between stations for VOR to VOR, leaving beacons out unless asked', () => {
    const v1 = point('V', 'ONE', 0.1, 1.2)
    const v2 = point('V', 'TWO', -0.1, 3.4)
    const n1 = point('N', 'NB', 0, 2.3)
    const result = autoroute(from, to, 'vor', table(v1, v2, n1), [])
    expect(result.ok && result.points.map((p) => p.ident)).toEqual(['ONE', 'TWO'])
    const short = autoroute(from, to, 'vor', table(v1, v2, n1), [], { maxHopNm: 80, ndbs: true })
    expect(short.ok && short.points.map((p) => p.ident)).toEqual(['ONE', 'NB', 'TWO'])
    expect(autoroute(from, to, 'vor', table(v1), [], { maxHopNm: 80 })).toMatchObject({ ok: false })
  })
})

describe('routeString', () => {
  it('writes an airway once in place of the points along it', () => {
    const points = [{ ident: 'ALPHA' }, { ident: 'BRV', airway: 'V1' }, { ident: 'CHARL', airway: 'V1' }, { ident: 'DELTA', airway: 'V7' }, { ident: 'ECHO' }]
    expect(routeString('AAAA', points, 'BBBB')).toBe('AAAA ALPHA V1 CHARL V7 DELTA ECHO BBBB')
    expect(routeString('AAAA', [], 'BBBB')).toBe('AAAA BBBB')
  })
})
