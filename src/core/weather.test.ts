import { describe, expect, it } from 'vitest'
import { currentReports, nearestReport, parseAloft, parseReports, searchBox, WEATHER, windAt } from './weather'

const NOW = 1_796_938_000_000
const sfo = {
  icaoId: 'KSFO',
  obsTime: 1_796_936_160,
  temp: 10.6,
  dewp: 7.8,
  wdir: 10,
  wspd: 5,
  visib: '10+',
  altim: 1024.5,
  rawOb: 'METAR KSFO 102056Z 01005KT 10SM FEW006 SCT200 11/08 A3025',
  lat: 37.6196,
  lon: -122.3656,
  name: 'San Francisco Intl, CA, US',
  clouds: [
    { cover: 'FEW', base: 600 },
    { cover: 'SCT', base: 20000 }
  ],
  fltCat: 'VFR'
}

describe('reading airport weather reports', () => {
  it('takes the altimeter in both units, the wind, the sky and when it was reported', () => {
    const [report] = parseReports([sfo])
    expect(report).toMatchObject({ ident: 'KSFO', name: 'San Francisco Intl', observedAt: 1_796_936_160_000, altimeterHpa: 1024.5, visibilitySm: '10+', category: 'VFR', tempC: 10.6 })
    expect(report.altimeterInHg).toBeCloseTo(30.25, 2)
    expect(report.wind).toEqual({ fromTrue: 10, kts: 5, gustKts: null })
    expect(report.clouds).toEqual([
      { cover: 'FEW', baseFt: 600 },
      { cover: 'SCT', baseFt: 20000 }
    ])
  })

  it('keeps a variable wind without a direction, and a report with no altimeter', () => {
    const [report] = parseReports([{ ...sfo, wdir: 'VRB', wspd: 3, altim: undefined }])
    expect(report.wind).toEqual({ fromTrue: null, kts: 3, gustKts: null })
    expect(report.altimeterHpa).toBeNull()
    expect(report.altimeterInHg).toBeNull()
  })

  it('keeps a clear sky, which comes with no layers', () => {
    expect(parseReports([{ ...sfo, clouds: [], cover: 'CLR' }])[0].clouds).toEqual([{ cover: 'CLR', baseFt: null }])
    expect(parseReports([{ ...sfo, clouds: undefined, cover: undefined }])[0].clouds).toEqual([])
  })

  it('leaves out anything that is not a usable report', () => {
    expect(parseReports({ error: 'no' })).toEqual([])
    expect(parseReports([null, 'x', { icaoId: 'KXXX' }, { ...sfo, lat: 'north' }])).toEqual([])
  })

  it('keeps the newest report from each airport, and none older than three hours', () => {
    const reports = parseReports([sfo, { ...sfo, obsTime: sfo.obsTime - 3600, altim: 1020 }, { ...sfo, icaoId: 'KOAK', obsTime: sfo.obsTime - 4 * 3600 }])
    expect(currentReports(reports, NOW).map((report) => [report.ident, report.altimeterHpa])).toEqual([['KSFO', 1024.5]])
  })
})

describe('the closest reporting airport', () => {
  const reports = parseReports([sfo, { ...sfo, icaoId: 'KHAF', lat: 37.51, lon: -122.5, altim: undefined }, { ...sfo, icaoId: 'KSJC', lat: 37.36, lon: -121.93 }])

  it('is the nearest one, with how far away it is', () => {
    const near = nearestReport(reports, 37.5, -122.5)!
    expect(near.weather.ident).toBe('KHAF')
    expect(near.distanceNm).toBeLessThan(1)
  })

  it('can be the nearest one that gives an altimeter', () => {
    expect(nearestReport(reports, 37.5, -122.5, true)!.weather.ident).toBe('KSFO')
    expect(nearestReport([], 37.5, -122.5)).toBeNull()
  })

  it('is looked for in a box about as wide as it is tall, wherever on the globe', () => {
    expect(searchBox(0, 10, 1)).toEqual({ south: -1, west: 9, north: 1, east: 11 })
    const north = searchBox(60, 10, 1)
    expect(north.east - north.west).toBeCloseTo(4, 1)
    expect(searchBox(33.5, -84.5, 1)).toEqual({ south: 32.5, west: -85.7, north: 34.5, east: -83.3 })
    expect(searchBox(89.5, 179, 1)).toMatchObject({ north: 90, east: 180 })
  })
})

describe('winds aloft', () => {
  const forecast = {
    hourly: {
      time: [NOW / 1000 - 3000, NOW / 1000 + 600],
      wind_speed_925hPa: [11.9, 20],
      wind_direction_925hPa: [285, 350],
      geopotential_height_925hPa: [849, 762],
      wind_speed_700hPa: [26.2, 30],
      wind_direction_700hPa: [251, 30],
      geopotential_height_700hPa: [3147, 3048]
    }
  }

  it('reads the hour nearest now into winds by height in feet, lowest first', () => {
    const aloft = parseAloft(forecast, NOW)!
    expect(aloft.at).toBe(NOW + 600_000)
    expect(aloft.levels.map((level) => [Math.round(level.altitudeFt), level.fromTrue, level.kts])).toEqual([
      [2500, 350, 20],
      [10000, 30, 30]
    ])
  })

  it('is nothing when the forecast has nothing usable', () => {
    expect(parseAloft(null, NOW)).toBeNull()
    expect(parseAloft({ hourly: { time: [] } }, NOW)).toBeNull()
    expect(parseAloft({ hourly: { time: [NOW / 1000] } }, NOW)).toBeNull()
  })

  it('blends the wind between levels through north, and holds the nearest level outside them', () => {
    const aloft = parseAloft(forecast, NOW)!
    const middle = windAt(aloft, 6250)
    expect(middle.fromTrue).toBeCloseTo(14.4, 0)
    expect(middle.kts).toBeGreaterThan(20)
    expect(middle.kts).toBeLessThan(30)
    expect(windAt(aloft, 500)).toEqual({ fromTrue: 350, kts: 20 })
    expect(windAt(aloft, 15_000)).toEqual({ fromTrue: 30, kts: 30 })
  })

  it('asks for levels from near the ground to the flight levels', () => {
    expect(WEATHER.levelsHpa[0]).toBeGreaterThan(WEATHER.levelsHpa.at(-1)!)
  })
})
