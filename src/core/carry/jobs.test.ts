import { describe, expect, it } from 'vitest'
import type { Airport } from '../../shared/journey'
import { AIRCRAFT_TYPES, aircraftType, typeForTitle } from './catalog'
import { fitProblems, usableRangeNm } from './fit'
import { distanceNm } from '../recorder'
import { canUse, generateJobs, isBushAirport, jobPay, minReputationFor, pull } from './jobs'
import { rng } from './rng'
import { TUNING } from './tuning'

const airport = (ident: string, lat: number, lon: number, extra: Partial<Airport> = {}): Airport => ({
  ident,
  name: `${ident} Airport`,
  lat,
  lon,
  elevationFt: 0,
  size: 'medium',
  city: '',
  country: 'US',
  runwayFt: 6000,
  hardSurface: true,
  scheduled: false,
  ...extra
})

/** A grid of airports around a hub: a mix of sizes, with strips among them. */
function world(): Airport[] {
  const list: Airport[] = [airport('HUB', 40, -100, { size: 'large', runwayFt: 11_000, scheduled: true })]
  let i = 0
  for (let lat = 30; lat <= 50; lat += 1) {
    for (let lon = -115; lon <= -85; lon += 1.5) {
      i++
      if (i % 4 === 0) list.push(airport(`S${i}`, lat + 0.2, lon + 0.3, { size: 'small', runwayFt: 1900, hardSurface: false }))
      else if (i % 4 === 1) list.push(airport(`L${i}`, lat + 0.1, lon, { size: 'large', runwayFt: 9000, scheduled: true }))
      else list.push(airport(`M${i}`, lat, lon + 0.2, { runwayFt: 4500 }))
    }
  }
  return list
}

const airports = world()
const find = (ident: string) => airports.find((a) => a.ident === ident)!
const board = (ident: string, day = 20_000, seed = 'seed', reputation = 20) => generateJobs({ airport: find(ident), day, seed, airports, reputation })

describe('rng', () => {
  it('gives the same sequence for the same parts', () => {
    const a = rng('seed', 'KSAN', 5)
    const b = rng('seed', 'KSAN', 5)
    expect([a.next(), a.next(), a.int(1, 9)]).toEqual([b.next(), b.next(), b.int(1, 9)])
  })

  it('gives a different sequence when any part changes', () => {
    const base = rng('seed', 'KSAN', 5).next()
    expect(rng('seed', 'KSAN', 6).next()).not.toBe(base)
    expect(rng('seed', 'KSAM', 5).next()).not.toBe(base)
    expect(rng('seee', 'KSAN', 5).next()).not.toBe(base)
  })

  it('keeps parts apart, so ("ab","c") is not ("a","bc")', () => {
    expect(rng('ab', 'c').next()).not.toBe(rng('a', 'bc').next())
  })

  it('stays inside its ranges and spreads evenly', () => {
    const r = rng('spread')
    const counts = [0, 0, 0, 0]
    for (let i = 0; i < 4000; i++) {
      const value = r.next()
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
      counts[r.int(0, 3)]++
    }
    for (const count of counts) expect(count).toBeGreaterThan(850)
  })

  it('never picks an item with no weight, and returns nothing when no item has any', () => {
    const r = rng('weights')
    for (let i = 0; i < 200; i++) expect(r.weighted(['a', 'b', 'c'], (x) => (x === 'b' ? 0 : 1))).not.toBe('b')
    expect(r.weighted(['a', 'b'], () => 0)).toBeUndefined()
    expect(r.weighted([], () => 1)).toBeUndefined()
  })
})

describe('catalog', () => {
  it('has unique ids and sensible numbers', () => {
    expect(new Set(AIRCRAFT_TYPES.map((t) => t.id)).size).toBe(AIRCRAFT_TYPES.length)
    for (const type of AIRCRAFT_TYPES) {
      expect(type.seats).toBeGreaterThan(0)
      expect(type.maxPayloadLb).toBeGreaterThanOrEqual(TUNING.jobs.passengerLb)
      expect(type.rangeNm).toBeGreaterThan(0)
    }
  })

  it('matches sim titles to types', () => {
    expect(typeForTitle('Cessna Skyhawk G1000 Asobo')?.id).toBe('c172')
    expect(typeForTitle('Cessna 172SP Classic')?.id).toBe('c172')
    expect(typeForTitle('A2A Piper PA-24-250 Comanche')?.id).toBe('pa24')
    expect(typeForTitle('Cessna 208B Grand Caravan EX')?.id).toBe('c208')
    expect(typeForTitle('Airbus A320neo Asobo')?.id).toBe('a320')
    expect(typeForTitle('Some Glider Nobody Listed')).toBeUndefined()
  })
})

describe('generateJobs', () => {
  it('gives the same board for the same seed, airport and day', () => {
    expect(board('HUB')).toEqual(board('HUB'))
  })

  it('gives a different board on another day, at another airport, or for another player', () => {
    const today = board('HUB')
    expect(board('HUB', 20_001)).not.toEqual(today)
    expect(board('HUB', 20_000, 'other').map((j) => j.to)).not.toEqual(today.map((j) => j.to))
    expect(board('L5').map((j) => j.from)).not.toEqual(today.map((j) => j.from))
  })

  it('offers more at a large scheduled airport than at a strip', () => {
    const count = (ident: string) => [0, 1, 2, 3, 4, 5, 6, 7].reduce((sum, d) => sum + board(ident, 20_000 + d).length, 0)
    expect(count('HUB')).toBeGreaterThan(count('S4'))
    expect(board('HUB').length).toBeGreaterThanOrEqual(TUNING.jobs.perDay.large[0])
  })

  it('offers bush work from strips and none from big airports', () => {
    const kinds = (ident: string) => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((d) => board(ident, 20_000 + d).map((j) => j.kind))
    expect(kinds('S4')).toContain('bush')
    expect(kinds('HUB')).not.toContain('bush')
  })

  it('makes every job one that some catalog type can fly', () => {
    for (const ident of ['HUB', 'S4', 'M2', 'L5', 'S8', 'M3']) {
      for (let d = 0; d < 20; d++) {
        for (const job of board(ident, 20_000 + d)) {
          const flyable = AIRCRAFT_TYPES.some((type) => fitProblems(job, type, find(job.from), find(job.to)).length === 0)
          expect(flyable, `${job.id} ${job.kind} to ${job.to}`).toBe(true)
        }
      }
    }
  })

  it('fills in every job fully', () => {
    const day = 20_000
    for (const job of [...board('HUB', day), ...board('S4', day)]) {
      expect(job.id).toMatch(new RegExp(`^${job.from}-${day}-\\d+$`))
      expect(job.reason.length).toBeGreaterThan(10)
      expect(job.reason).not.toContain('{')
      expect(job.passengers > 0 ? ['regular', 'nervous', 'sightseer', 'connection', 'medical'] : ['general', 'fragile', 'perishable', 'livestock']).toContain(job.nature)
      expect(job.to).not.toBe(job.from)
      expect(job.passengers + job.cargoLb).toBeGreaterThan(0)
      expect(Number.isInteger(job.payCents)).toBe(true)
      expect(job.payCents % 100).toBe(0)
      expect(job.payCents).toBeGreaterThan(0)
      expect(job.postedAt).toBe(day * 86_400_000)
      expect(job.expiresAt).toBe((day + 1) * 86_400_000)
      expect(job.dueBy).toBeGreaterThan(job.expiresAt)
      const [shortest, longest] = TUNING.jobs.distanceNm[job.kind]
      expect(job.distanceNm).toBeGreaterThanOrEqual(Math.floor(shortest))
      expect(job.distanceNm).toBeLessThanOrEqual(longest)
    }
  })

  it('has unique ids on a board', () => {
    const ids = board('HUB').map((j) => j.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('offers nothing where no aircraft can operate', () => {
    const pad = airport('PAD', 40, -100, { size: 'small', runwayFt: 300 })
    expect(generateJobs({ airport: pad, day: 1, seed: 's', airports, reputation: 0 })).toEqual([])
  })

  it('offers nothing where there is nowhere to go', () => {
    expect(generateJobs({ airport: find('HUB'), day: 1, seed: 's', airports: [find('HUB')], reputation: 0 })).toEqual([])
  })
})

describe('where people and cargo want to go', () => {
  const days = Array.from({ length: 60 }, (_, d) => 20_000 + d)
  const all = (ident: string) => days.flatMap((d) => board(ident, d))
  const sizeOf = (ident: string) => find(ident).size

  it('sends people from a strip mostly to bigger places', () => {
    const people = all('S4').filter((j) => j.passengers > 0 && j.kind !== 'bush')
    const bigger = people.filter((j) => sizeOf(j.to) !== 'small').length
    expect(people.length).toBeGreaterThan(10)
    expect(bigger / people.length).toBeGreaterThan(0.8)
  })

  it('sends cargo out of a hub to small places more often than it sends people there', () => {
    const jobs = all('HUB')
    const share = (list: typeof jobs) => list.filter((j) => sizeOf(j.to) === 'small').length / list.length
    const cargo = jobs.filter((j) => j.kind === 'cargo')
    const people = jobs.filter((j) => j.kind === 'passengers')
    expect(share(cargo)).toBeGreaterThan(share(people))
  })

  it('makes near places likelier than far ones of the same size', () => {
    const hub = find('HUB')
    const near = find('L5')
    expect(pull('passengers', false, hub, near, 100)).toBeGreaterThan(pull('passengers', false, hub, near, 600))
    expect(pull('cargo', true, hub, find('S4'), 100)).toBeGreaterThan(pull('cargo', true, hub, near, 100))
    expect(pull('passengers', false, find('S4'), near, 100)).toBeGreaterThan(pull('passengers', false, find('S4'), find('S8'), 100))
  })

  it('offers a ride part of the way to some people heading further than the aircraft goes', () => {
    const lifts = ['HUB', 'M2', 'L5', 'M3'].flatMap(all).filter((j) => j.onwardTo)
    expect(lifts.length).toBeGreaterThan(0)
    for (const job of lifts) {
      const [from, to, far] = [find(job.from), find(job.to), find(job.onwardTo!)]
      // The lift gets them closer to where they are really going.
      expect(distanceNm(to.lat, to.lon, far.lat, far.lon)).toBeLessThan(distanceNm(from.lat, from.lon, far.lat, far.lon))
      expect(to.size).not.toBe('small')
      expect(job.nature).toBe('connection')
    }
  })

  it('brings more offers to a pilot who is known there, and never fewer than an unknown one gets', () => {
    const count = (reputation: number) => days.reduce((sum, d) => sum + board('M2', d, 'seed', reputation).length, 0)
    expect(count(80)).toBeGreaterThan(count(20))
    expect(count(0)).toBe(count(20))
  })

  it('asks for some reputation before trusting anyone with fragile or medical loads', () => {
    const trusted = ['HUB', 'M2', 'L5'].flatMap(all).filter((j) => j.nature === 'fragile' || j.nature === 'medical')
    expect(trusted.length).toBeGreaterThan(0)
    for (const job of trusted) expect(job.minReputation).toBeGreaterThanOrEqual(30)
  })
})

describe('jobPay', () => {
  const job = { kind: 'passengers' as const, distanceNm: 200, passengers: 3, cargoLb: 0 }
  const plain = { hardDestination: false, urgent: false, reputation: 0 }

  it('is the base fee plus the load times the distance', () => {
    expect(jobPay(job, plain)).toBe(TUNING.jobs.baseFeeCents + 3 * 200 * 110)
  })

  it('pays more for urgent work, hard destinations and reputation', () => {
    const base = jobPay(job, plain)
    expect(jobPay(job, { ...plain, urgent: true })).toBeGreaterThan(base)
    expect(jobPay(job, { ...plain, hardDestination: true })).toBeGreaterThan(base)
    expect(jobPay(job, { ...plain, reputation: 100 })).toBe(Math.round((base * 1.2) / 100) * 100)
  })

  it('pays cargo by the pound and bush work at a higher rate', () => {
    const cargo = { kind: 'cargo' as const, distanceNm: 100, passengers: 0, cargoLb: 500 }
    expect(jobPay(cargo, plain)).toBe(TUNING.jobs.baseFeeCents + 500 * 100 * 0.5)
    expect(jobPay({ ...cargo, kind: 'bush' }, plain)).toBeGreaterThan(jobPay(cargo, plain))
  })

  it('asks for more reputation for bigger aircraft', () => {
    expect(minReputationFor(3)).toBe(0)
    expect(minReputationFor(9)).toBe(30)
    expect(minReputationFor(70)).toBe(55)
    expect(minReputationFor(180)).toBe(75)
  })
})

describe('fitProblems', () => {
  const c172 = aircraftType('c172')!
  const sr22 = aircraftType('sr22')!
  const from = airport('AAA', 0, 0)
  const to = airport('BBB', 1, 1)
  const job = { passengers: 2, cargoLb: 100, distanceNm: 200 }

  it('finds nothing wrong with a job that fits', () => {
    expect(fitProblems(job, c172, from, to)).toEqual([])
  })

  it('says how many seats short', () => {
    const [problem] = fitProblems({ ...job, passengers: 5, cargoLb: 0 }, c172, from, to).filter((p) => p.limit === 'seats')
    expect(problem.message).toBe('5 passengers, and the Cessna 172 has 3 passenger seats: 2 too many.')
  })

  it('says how many pounds over, counting passengers at the standard weight', () => {
    expect(fitProblems({ ...job, passengers: 3, cargoLb: 0 }, c172, from, to)).toEqual([])
    const problems = fitProblems({ ...job, passengers: 3, cargoLb: 100 }, c172, from, to)
    expect(problems).toEqual([{ limit: 'payload', message: 'The load is 670 lb, and the Cessna 172 carries 620 lb: 50 lb over.' }])
  })

  it('keeps a reserve when checking range', () => {
    expect(usableRangeNm(c172)).toBe(480)
    expect(fitProblems({ ...job, distanceNm: 480 }, c172, from, to)).toEqual([])
    expect(fitProblems({ ...job, distanceNm: 520 }, c172, from, to)).toEqual([
      { limit: 'range', message: 'The trip is 520 nm, and the Cessna 172 goes 480 nm with a reserve: 40 nm short.' }
    ])
  })

  it('checks the runway at both ends', () => {
    const short = airport('SHT', 1, 1, { runwayFt: 1200 })
    expect(fitProblems(job, c172, short, to).map((p) => p.limit)).toEqual(['runway'])
    expect(fitProblems(job, c172, from, short)[0].message).toBe('The longest runway at SHT is 1,200 ft, and the Cessna 172 needs 1,700 ft: 500 ft short.')
  })

  it('checks the surface for types that need a paved runway', () => {
    const grass = airport('GRS', 1, 1, { hardSurface: false })
    expect(fitProblems(job, c172, from, grass)).toEqual([])
    expect(fitProblems(job, sr22, from, grass)).toEqual([{ limit: 'surface', message: 'GRS has no paved runway, and the Cessna 172 needs one.'.replace('Cessna 172', 'Cirrus SR22') }])
  })

  it('reports every limit at once, and skips runway checks for an unknown airport', () => {
    const limits = fitProblems({ passengers: 6, cargoLb: 900, distanceNm: 900 }, c172, undefined, undefined).map((p) => p.limit)
    expect(limits).toEqual(['seats', 'payload', 'range'])
  })

  it('agrees with the generator about which airports a type can use', () => {
    expect(canUse(sr22, airport('X', 0, 0, { hardSurface: false }))).toBe(false)
    expect(isBushAirport(airport('X', 0, 0, { runwayFt: 2000 }))).toBe(true)
    expect(isBushAirport(airport('X', 0, 0))).toBe(false)
  })
})
