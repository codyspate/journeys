import { describe, expect, it } from 'vitest'
import type { Airport } from '../../shared/journey'
import { aircraftType } from './catalog'
import { checkEntry } from './ledger'
import { reputationAt } from './reputation'
import { comfortShare, fareFor, hasWayOnward, lateShare, letOff, letOffKind, payloadAtLiftoff, settleFlight } from './settle'
import { airport, flown, type FlownOptions, HOUR, job, party, T0 } from './testing'

const A = airport('AAA', 40, -100)
const B = airport('BBB', 41, -100, { size: 'large', scheduled: true })
/** Ten miles from B, with services. */
const NEAR = airport('NNN', 41.16, -100)
/** Ten miles from B, and a grass strip. */
const STRIP = airport('GGG', 40.84, -100, { size: 'small', runwayFt: 1800, hardSurface: false })
const FAR = airport('FFF', 43, -100)
const ALL = [A, B, NEAR, STRIP, FAR]
const KEY = 'Cessna Skyhawk G1000 Asobo|Blue'
const c172 = aircraftType('c172')!

const airportAt = (point: { lat: number; lon: number } | null): Airport | null =>
  point ? (ALL.find((a) => Math.abs(a.lat - point.lat) < 0.02 && Math.abs(a.lon - point.lon) < 0.02) ?? null) : null

const settle = (to: Airport, parties = [party(job(A, B))], options: FlownOptions = {}, previousFuelEndGal: number | null = null) => {
  const { flight, samples } = flown(A, to, { payloadLb: 2 * 190, ...options })
  return settleFlight({ flight, samples, airframeKey: KEY, type: c172, parties, previousFuelEndGal, airportAt })
}

describe('what a flight costs', () => {
  it('charges for fuel added since the last flight, at the price where it was added, and a landing fee', () => {
    const result = settle(B, [], { fuelStartGal: 40 }, 25)
    expect(result.report.lines).toEqual([
      { label: 'Fuel: 15.0 gal at AAA, $6.80 a gallon', amountCents: -102_00 },
      { label: 'Landing fee at BBB', amountCents: -74_40 }
    ])
    expect(result.entries.map((entry) => entry.idempotencyKey)).toEqual(['flight:f1:fuel', 'flight:f1:landing'])
    for (const entry of result.entries) expect(() => checkEntry(entry)).not.toThrow()
  })

  it('charges no fuel for the first flight it sees, or when none was added', () => {
    expect(settle(B, [], {}, null).report.lines.map((line) => line.label)).toEqual(['Landing fee at BBB'])
    expect(settle(B, [], { fuelStartGal: 40 }, 40.2).report.lines.map((line) => line.label)).toEqual(['Landing fee at BBB'])
  })

  it('still works out costs for an aircraft whose kind nobody has said', () => {
    const { flight, samples } = flown(A, B, { fuelStartGal: 40 })
    const result = settleFlight({ flight, samples, airframeKey: KEY, type: null, parties: [], previousFuelEndGal: 30, airportAt })
    expect(result.report.lines.map((line) => line.amountCents)).toEqual([-68_00, -120_00])
  })

  it('reports how the flight was flown even with nobody aboard', () => {
    expect(settle(B, []).report.procedures).toMatchObject({ score: 100, lines: [] })
  })
})

describe('delivering a party', () => {
  it('pays the agreed fare for an ordinary flight, and makes the pilot better known at both ends', () => {
    const result = settle(B)
    const [delivered] = result.parties
    expect(delivered).toMatchObject({ status: 'delivered', at: 'BBB', flown: true, comfort: 95, flightIds: ['f1'] })
    expect(delivered.result).toMatchObject({ where: 'BBB', fareCents: 500_00, reputationDelta: 3 })
    expect(result.report.parties).toEqual([expect.objectContaining({ outcome: 'delivered', fareCents: 500_00, comfort: 95 })])
    expect(result.reputation).toEqual([
      { ident: 'AAA', delta: 3, why: 'Delivered 2 passengers to BBB' },
      { ident: 'BBB', delta: 3, why: 'Delivered 2 passengers to BBB' }
    ])
    const fare = result.entries.find((entry) => entry.idempotencyKey === `party:${delivered.id}:fare`)!
    expect(fare.source).toEqual({ kind: 'party', partyId: delivered.id, flightId: 'f1' })
    expect(fare.lines.map((line) => line.amountCents)).toEqual([500_00, -500_00])
    expect(() => checkEntry(fare)).not.toThrow()
  })

  it('pays a little more after a gentle touchdown', () => {
    const [delivered] = settle(B, undefined, { touchdownFpm: -100 }).parties
    expect(delivered.comfort).toBe(97)
    expect(delivered.result!.fareCents).toBe(525_00)
    expect(delivered.result!.lines.map((line) => line.amountCents)).toEqual([500_00, 25_00])
  })

  it('pays less for a rough flight, and says why line by line', () => {
    const rough: FlownOptions = { touchdownFpm: -650, bounces: 1, air: (s) => (s % 100 < 10 ? { bank: 50 } : {}) }
    const result = settle(B, undefined, rough)
    const [delivered] = result.parties
    expect(delivered.comfort).toBe(95 - 25 - 10 - 2)
    expect(delivered.comfortLines.map((line) => line.code)).toEqual(['turns', 'touchdown', 'bounce'])
    expect(delivered.result!.fareCents).toBe(Math.round(500_00 * ((58 - 25) / 60)))
    expect(delivered.result!.lines[1].label).toBe('Comfort 58 out of 100: 55% of the fare')
    // Delivered on time, so it still counts, without the extra for a comfortable flight or one flown by the book.
    expect(delivered.result!.reputationDelta).toBe(1)
  })

  it('costs the pilot some of their name when the trip was miserable', () => {
    const awful: FlownOptions = { touchdownFpm: -700, bounces: 3, air: (s) => (s % 20 < 10 ? { bank: 50, gMax: 2.5 } : {}) }
    const result = settle(B, undefined, awful)
    expect(result.parties[0].comfort).toBeLessThan(50)
    expect(result.reputation.map((change) => change.delta)).toEqual([-1, -1])
  })

  it('takes a share off for arriving late, more from someone with a connection, and none from a sightseer', () => {
    const late = (nature: 'regular' | 'connection' | 'sightseer') => settle(B, [party(job(A, B, { nature, dueBy: T0 - 4 * HOUR }))]).parties[0].result!
    expect(late('regular').fareCents).toBe(Math.round(500_00 * (1 - 0.03 * (4 + 1286 / 3600))))
    expect(late('connection').fareCents).toBeLessThan(late('regular').fareCents)
    expect(late('sightseer').fareCents).toBe(500_00)
    expect(late('sightseer').notes[0]).toContain("which they didn't mind")
    expect(late('regular').reputationDelta).toBe(0)
  })

  it('never pays less than nothing', () => {
    expect(comfortShare(10)).toBe(0)
    expect(lateShare(1000 * HOUR, 2)).toBe(0.8)
    expect(fareFor({ job: job(A, B, { nature: 'connection', dueBy: 0 }), comfort: 0 }, T0).fareCents).toBe(0)
    const awful = settle(B, [party(job(A, B), { comfort: 20 })])
    expect(awful.parties[0].result!.fareCents).toBe(0)
    expect(awful.entries.some((entry) => entry.idempotencyKey.startsWith('party:'))).toBe(false)
  })

  it('carries several parties at once, each with their own fare', () => {
    const two = [party(job(A, B, { id: 'p1', passengers: 1 })), party(job(A, FAR, { id: 'p2', passengers: 0, cargoLb: 190, kind: 'cargo', nature: 'general' }))]
    const result = settle(B, two)
    expect(result.parties.map((p) => [p.id, p.status, p.at])).toEqual([
      ['p1', 'delivered', 'BBB'],
      ['p2', 'open', 'BBB']
    ])
    expect(result.report.parties.map((p) => p.outcome)).toEqual(['delivered', 'aboard'])
  })
})

describe('a flight that does not count', () => {
  const untouched = (result: ReturnType<typeof settle>) => {
    expect(result.parties).toEqual([])
    expect(result.reputation).toEqual([])
    expect(result.report.parties.map((p) => p.outcome)).toEqual(['not-carried'])
    expect(result.entries.every((entry) => entry.idempotencyKey.startsWith('flight:'))).toBe(true)
  }

  it('leaves everyone waiting when the aircraft took off without them on board', () => {
    const result = settle(B, undefined, { payloadLb: 100 })
    untouched(result)
    expect(result.report.notes).toContain('The aircraft took off with about 100 lb on board besides fuel and the pilot. The parties you took need 380 lb.')
    expect(result.report.notes.at(-1)).toBe('Nobody was carried on this flight. They are still waiting at AAA.')
  })

  it('leaves everyone waiting when slew was used', () => {
    const result = settle(B, undefined, { air: (s) => (s === 100 ? { slew: 1 } : {}) })
    untouched(result)
    expect(result.report.notes[1]).toBe('Slew mode was used to move the aircraft.')
  })

  it('carries nobody who is waiting somewhere else, or for another aircraft', () => {
    const elsewhere = settle(B, [party(job(B, FAR)), party(job(A, B, { id: 'other' }), { airframeKey: 'Another|One' })])
    expect(elsewhere.parties).toEqual([])
    expect(elsewhere.report.parties).toEqual([])
  })

  it('does not check the load when the sim never gave the weights', () => {
    const result = settle(B, undefined, { extras: { emptyWeightLb: undefined } })
    expect(result.parties[0].status).toBe('delivered')
    expect(result.report.notes).toContain("The sim didn't report the aircraft's weight, so the load wasn't checked.")
    expect(payloadAtLiftoff([], 1600)).toBeNull()
  })
})

describe('stopping short', () => {
  const stopAt = (where: Airport, comfort?: FlownOptions) => settle(where, undefined, comfort).parties[0]

  it('keeps a party with you through a stop on the way, and their comfort with them', () => {
    const result = settle(NEAR, undefined, { touchdownFpm: -450 })
    const [aboard] = result.parties
    expect(aboard).toMatchObject({ status: 'open', at: 'NNN', flown: true, comfort: 90 })
    expect(result.report.parties[0].notes).toEqual(['Still with you at NNN. Fly on to BBB, or let them off here.'])
    expect(result.reputation).toEqual([])

    const { flight, samples } = flown(NEAR, B, { id: 'f2', payloadLb: 380, touchdownFpm: -450, startedAt: T0 + HOUR })
    const second = settleFlight({ flight, samples, airframeKey: KEY, type: c172, parties: [aboard], previousFuelEndGal: null, airportAt })
    expect(second.parties[0]).toMatchObject({ status: 'delivered', comfort: 85, flightIds: ['f1', 'f2'] })
    expect(second.parties[0].comfortLines).toHaveLength(2)
  })

  it('pays half when they are let off close by with a way onward, and leaves the pilot\'s name alone', () => {
    const aboard = stopAt(NEAR)
    expect(letOffKind(aboard, NEAR, B, T0 + HOUR)).toBe('nearby')
    const result = letOff(aboard, NEAR, B, T0 + HOUR)
    expect(result.party).toMatchObject({ status: 'let-off', result: { where: 'NNN', fareCents: 250_00, reputationDelta: 0 } })
    expect(result.party.result!.lines).toEqual([
      { label: 'Fare agreed: AAA to BBB', amountCents: 500_00 },
      { label: 'Let off short of BBB: 50% of the fare', amountCents: -250_00 }
    ])
    expect(result.reputation).toEqual([])
    expect(result.entries[0].source).toEqual({ kind: 'party', partyId: aboard.id, flightId: 'f1' })
  })

  it('pays nothing for leaving them at a strip with no way onward, however close, and costs the pilot their name', () => {
    const aboard = stopAt(STRIP)
    expect(hasWayOnward(STRIP, B)).toBe(false)
    const result = letOff(aboard, STRIP, B, T0 + HOUR)
    expect(result.party).toMatchObject({ status: 'stranded', result: { fareCents: 0, reputationDelta: -4 } })
    expect(result.entries).toEqual([])
    expect(result.reputation.map((change) => [change.ident, change.delta])).toEqual([
      ['AAA', -4],
      ['GGG', -4]
    ])
  })

  it('pays nothing for leaving them far from where they were going', () => {
    expect(letOff(stopAt(FAR), FAR, B, T0 + HOUR).party.status).toBe('stranded')
  })

  it('counts one strip as a way onward for someone who was going to a strip anyway', () => {
    const other = airport('HHH', 40.9, -100, { size: 'small', runwayFt: 1700, hardSurface: false })
    expect(hasWayOnward(other, STRIP)).toBe(true)
    expect(hasWayOnward(NEAR, STRIP)).toBe(true)
  })
})

describe('taken and never flown', () => {
  const waiting = party(job(A, B), { acceptedAt: T0 })

  it('costs nothing to change your mind straight away', () => {
    expect(letOff(waiting, A, B, T0 + 5 * 60_000)).toMatchObject({ party: { status: 'gave-up', result: { reputationDelta: 0 } }, reputation: [], entries: [] })
  })

  it('costs a little of the pilot\'s name after that', () => {
    const result = letOff(waiting, A, B, T0 + HOUR)
    expect(result.party).toMatchObject({ status: 'gave-up', result: { fareCents: 0, reputationDelta: -2 } })
    expect(result.reputation).toEqual([{ ident: 'AAA', delta: -2, why: 'Took 2 passengers to BBB and never flew them' }])
  })

  it('says so when they stopped waiting on their own', () => {
    expect(letOff(waiting, A, B, T0 + 100 * HOUR, true).party.result!.notes[0]).toBe('They waited as long as they could, then made other plans.')
  })
})

describe('reputation by place', () => {
  const at = (airport: Airport, delta: number) => ({ at: T0, ident: airport.ident, lat: airport.lat, lon: airport.lon, delta, why: '' })

  it('starts everyone unknown, not disliked', () => {
    expect(reputationAt([], A)).toBe(20)
  })

  it('counts in full where it happened and for less further away', () => {
    const events = Array.from({ length: 10 }, () => at(A, 3))
    expect(reputationAt(events, A)).toBe(50)
    expect(reputationAt(events, B)).toBeLessThan(50)
    expect(reputationAt(events, B)).toBeGreaterThan(reputationAt(events, FAR))
    expect(reputationAt(events, airport('ZZZ', -30, 150))).toBe(20)
  })

  it('stays between 0 and 100', () => {
    expect(reputationAt(Array.from({ length: 100 }, () => at(A, 3)), A)).toBe(100)
    expect(reputationAt(Array.from({ length: 100 }, () => at(A, -4)), A)).toBe(0)
  })
})
