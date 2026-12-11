import { describe, expect, it } from 'vitest'
import type { Leg, VorFix } from '../shared/journey'
import { simRouteFor, simRouteSummary } from './simRoute'

const fix = (ident: string, type: VorFix['type']): VorFix => ({ ident, name: `${ident} station`, type, freqMhz: 117.2, lat: 22, lon: -101, magVarDeg: 5 })
const leg = (vorRoute?: VorFix[] | null): Leg =>
  ({
    id: 'leg',
    from: { ident: 'MMLO', name: 'Guanajuato', lat: 21, lon: -101.5 },
    to: { ident: 'KSEQ', name: 'Randolph', lat: 29.5, lon: -97.9 },
    status: 'planned',
    distanceNm: 559,
    minutes: 210,
    fuelGal: 49,
    beyondRange: false,
    beyondSession: false,
    pinned: true,
    vorRoute
  }) as Leg

describe('simRouteFor', () => {
  it('goes direct when the leg has no radio route', () => {
    expect(simRouteFor(leg(), 13500)).toEqual({ from: 'MMLO', to: 'KSEQ', cruiseFt: 13500, fixes: [] })
    expect(simRouteFor(leg(null), 13500).fixes).toEqual([])
  })

  it('keeps the stations in order and says which list each is in', () => {
    const route = simRouteFor(leg([fix('SLP', 'VOR-DME'), fix('MTY', 'VORTAC'), fix('NL', 'NDB-DME')]), 13500)
    expect(route.fixes.map((each) => `${each.kind} ${each.ident}`)).toEqual(['vor SLP', 'vor MTY', 'ndb NL'])
    expect(route.fixes[0]).toMatchObject({ name: 'SLP station', lat: 22, lon: -101 })
    expect(simRouteFor(leg([fix('NOTAL', 'FIX')]), null).fixes[0].kind).toBe('fix')
  })

  it('leaves the altitude out when there is none to give', () => {
    expect(simRouteFor(leg(), null).cruiseFt).toBeNull()
    expect(simRouteFor(leg(), Number.NaN).cruiseFt).toBeNull()
    expect(simRouteFor(leg(), 0).cruiseFt).toBeNull()
    expect(simRouteFor(leg(), 9500.4).cruiseFt).toBe(9500)
  })
})

describe('simRouteSummary', () => {
  it('says what was sent', () => {
    expect(simRouteSummary(simRouteFor(leg(), null), { matched: 0, byPosition: 0 })).toBe('Sent MMLO direct to KSEQ.')
    expect(simRouteSummary(simRouteFor(leg([fix('SLP', 'VOR')]), null), { matched: 1, byPosition: 0 })).toBe('Sent MMLO to KSEQ through 1 waypoint.')
  })

  it('says when stations went as positions', () => {
    const route = simRouteFor(leg([fix('SLP', 'VOR'), fix('MTY', 'VOR')]), null)
    expect(simRouteSummary(route, { matched: 1, byPosition: 1 })).toBe("Sent MMLO to KSEQ through 2 waypoints. One was sent as a position, because the sim didn't know it by name.")
    expect(simRouteSummary(route, { matched: 0, byPosition: 2 })).toBe("Sent MMLO to KSEQ through 2 waypoints. 2 were sent as a position, because the sim didn't know them by name.")
  })
})
