import { describe, expect, it } from 'vitest'
import { cruiseLevels, rulesOf, windAtLevel } from './cruiseLevels'

describe('cruiseLevels', () => {
  it('offers odd thousands plus 500 eastbound under VFR', () => {
    expect(cruiseLevels('vfr', true, 2000, 9500)).toEqual([3500, 5500, 7500, 9500])
  })
  it('offers even thousands plus 500 westbound under VFR', () => {
    expect(cruiseLevels('vfr', false, 2000, 9500)).toEqual([2500, 4500, 6500, 8500])
  })
  it('offers odd thousands eastbound under IFR', () => {
    expect(cruiseLevels('ifr', true, 2500, 9500)).toEqual([3000, 5000, 7000, 9000])
  })
  it('offers even thousands westbound under IFR', () => {
    expect(cruiseLevels('ifr', false, 2500, 10000)).toEqual([4000, 6000, 8000, 10000])
  })
  it('starts no lower than 1,000 ft', () => {
    expect(cruiseLevels('ifr', true, 0, 3000)).toEqual([1000, 3000])
  })
})

describe('rulesOf', () => {
  it('reads whole thousands as IFR and the 500s as VFR', () => {
    expect(rulesOf(6000)).toBe('ifr')
    expect(rulesOf(6500)).toBe('vfr')
  })
})

describe('windAtLevel', () => {
  const winds = [
    { altitudeFt: 4500, fromTrue: 350, kts: 10, gsKts: 100 },
    { altitudeFt: 6500, fromTrue: 10, kts: 10, gsKts: 110 }
  ]
  it('gives the forecast figure where there is one', () => {
    expect(windAtLevel(winds, 4500)).toBe(winds[0])
  })
  it('works out a level between two, across north', () => {
    const wind = windAtLevel(winds, 5500)!
    expect(Math.round(wind.fromTrue) % 360).toBe(0)
    expect(wind.gsKts).toBeCloseTo(105)
    expect(wind.kts).toBeCloseTo(10 * Math.cos((10 * Math.PI) / 180))
  })
  it('gives nothing outside the forecast or without one', () => {
    expect(windAtLevel(winds, 8000)).toBeNull()
    expect(windAtLevel(null, 5000)).toBeNull()
  })
})
