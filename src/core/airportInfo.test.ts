import { describe, expect, it } from 'vitest'
import type { AirportWeather, WeatherNear } from '../shared/weather'
import { bearingTrue, patternAltitudeFt, reportedWind, routeStations, routeWeatherRows, runwaysInWind } from './airportInfo'

const station = (ident: string, lat: number, lon: number): AirportWeather => ({
  ident,
  name: `${ident} Field`,
  lat,
  lon,
  observedAt: 0,
  raw: '',
  altimeterHpa: 1013,
  altimeterInHg: 29.92,
  wind: { fromTrue: 270, kts: 10, gustKts: null },
  visibilitySm: '10+',
  clouds: [],
  tempC: 15,
  dewpointC: 5,
  category: 'VFR'
})
const near = (weather: AirportWeather, distanceNm = 0): WeatherNear => ({ weather, distanceNm })
const runway = (low: string, high: string, headingTrue: number | null, lengthFt = 5000) => ({ ends: [low, high] as [string, string], headingTrue, lengthFt, hardSurface: true })

describe('an airport at a glance', () => {
  it('puts the pattern 1,000 ft above the field, to the nearest 10', () => {
    expect(patternAltitudeFt(13)).toBe(1010)
    expect(patternAltitudeFt(5431)).toBe(6430)
  })

  it('gives the true bearing from one spot to another', () => {
    expect(bearingTrue({ lat: 40, lon: -100 }, { lat: 41, lon: -100 })).toBeCloseTo(0, 5)
    expect(bearingTrue({ lat: 0, lon: 10 }, { lat: 0, lon: 11 })).toBeCloseTo(90, 5)
    expect(bearingTrue({ lat: 40, lon: -100 }, { lat: 39, lon: -100 })).toBeCloseTo(180, 5)
    expect(bearingTrue({ lat: 0, lon: 10 }, { lat: 0, lon: 9 })).toBeCloseTo(270, 5)
  })

  it('takes the wind from a report, a calm as no wind, and nothing from a variable wind', () => {
    expect(reportedWind(near(station('KAAA', 0, 0)))).toEqual({ fromTrue: 270, kts: 10 })
    expect(reportedWind(near({ ...station('KAAA', 0, 0), wind: { fromTrue: null, kts: 0, gustKts: null } }))).toEqual({ fromTrue: 0, kts: 0 })
    expect(reportedWind(near({ ...station('KAAA', 0, 0), wind: { fromTrue: null, kts: 8, gustKts: null } }))).toBeNull()
    expect(reportedWind(null)).toBeNull()
  })
})

describe('runways in the wind', () => {
  it('works out the wind along and across each end, and the side it comes from', () => {
    const { runways } = runwaysInWind({ runways: [runway('09', '27', 90)] }, { fromTrue: 300, kts: 20 })
    const [east, west] = runways[0].ends
    expect(west).toMatchObject({ ident: '27', headingTrue: 270, crossFrom: 'right' })
    expect(west.headwindKts).toBeCloseTo(17.32, 1)
    expect(west.crosswindKts).toBeCloseTo(10, 1)
    expect(east.headwindKts).toBeCloseTo(-17.32, 1)
    expect(east.crossFrom).toBe('left')
    expect(runways[0].windEnd).toBe('27')
  })

  it('favors the end with the most headwind, unless its crosswind is far worse than another runway has', () => {
    const airport = { runways: [runway('09', '27', 90, 8000), runway('18', '36', 180, 4000)] }
    expect(runwaysInWind(airport, { fromTrue: 350, kts: 15 }).favored).toBe('36')
    expect(runwaysInWind(airport, { fromTrue: 280, kts: 15 }).favored).toBe('27')
  })

  it('favors nothing in a calm, without a wind, or without headings', () => {
    const airport = { runways: [runway('09', '27', 90)] }
    expect(runwaysInWind(airport, { fromTrue: 0, kts: 0 }).favored).toBeNull()
    const none = runwaysInWind(airport, null)
    expect(none.favored).toBeNull()
    expect(none.runways[0].ends[0]).toMatchObject({ headingTrue: 90, headwindKts: null })
    const unknown = runwaysInWind({ runways: [runway('N', 'S', null)] }, { fromTrue: 270, kts: 10 })
    expect(unknown.favored).toBeNull()
    expect(unknown.runways[0].windEnd).toBeNull()
    expect(runwaysInWind({}, { fromTrue: 270, kts: 10 }).runways).toEqual([])
  })
})

describe('reporting stations along a route', () => {
  // Due east along 40° north for about 230 nm.
  const route = [
    { lat: 40, lon: -105 },
    { lat: 40, lon: -100 }
  ]

  it('keeps stations inside the corridor, in the order they are passed, with how far along and off', () => {
    const { totalNm, stations } = routeStations(route, [station('FAR', 41.5, -103), station('LATE', 39.8, -101), station('EARLY', 40.2, -104)], { most: 100 })
    expect(totalNm).toBeGreaterThan(225)
    expect(stations.map((s) => s.report.ident)).toEqual(['EARLY', 'LATE'])
    expect(stations[0].alongNm).toBeGreaterThan(40)
    expect(stations[0].alongNm).toBeLessThan(52)
    expect(stations[0].offNm).toBeGreaterThan(9)
    expect(stations[0].offNm).toBeLessThan(15)
    expect(stations[0].side).toBe('left')
    expect(stations[1].side).toBe('right')
  })

  it('leaves out stations behind the departure or past the destination, and those asked to be skipped', () => {
    const reports = [station('BEHIND', 40, -105.3), station('PAST', 40, -99.7), station('ON', 40.02, -102.5), station('SKIP', 40, -103)]
    expect(routeStations(route, reports, { skip: ['SKIP'] }).stations.map((s) => s.report.ident)).toEqual(['ON'])
  })

  it('keeps only the station nearest the route along each stretch', () => {
    const reports = [station('A1', 40.3, -104.5), station('A2', 40.05, -104.4), station('B1', 39.9, -101), station('B2', 39.7, -101.1)]
    expect(routeStations(route, reports, { most: 2 }).stations.map((s) => s.report.ident)).toEqual(['A2', 'B1'])
  })

  it('follows a route through its turns', () => {
    const bent = [
      { lat: 40, lon: -105 },
      { lat: 40, lon: -103 },
      { lat: 42, lon: -103 }
    ]
    const { stations } = routeStations(bent, [station('LEG2', 41, -102.8), station('CUT', 41, -104)], { most: 100 })
    expect(stations.map((s) => s.report.ident)).toEqual(['LEG2'])
    expect(stations[0].alongNm).toBeGreaterThan(145)
    expect(stations[0].side).toBe('right')
  })

  it('has nothing to say about a route with one point', () => {
    expect(routeStations([{ lat: 40, lon: -105 }], [station('A', 40, -105)])).toEqual({ totalNm: 0, stations: [] })
  })

  it('lists the departure, the stations on the way and the destination, without repeating the ends', () => {
    const from = { ident: 'KDEP', name: 'Departure', report: near(station('KDEP', 40, -105)) }
    const to = { ident: 'KARR', name: 'Arrival', report: near(station('KNEAR', 40.1, -100.1), 7) }
    const reports = [station('KDEP', 40, -105), station('KNEAR', 40.1, -100.1), station('KMID', 40.1, -102.5)]
    const { rows, totalNm } = routeWeatherRows(from, to, route, reports, (ident) => ident === 'KMID')
    expect(rows.map((row) => [row.ident, row.role])).toEqual([
      ['KDEP', 'departure'],
      ['KMID', 'enroute'],
      ['KARR', 'destination']
    ])
    expect(rows[0]).toMatchObject({ alongNm: 0, stationNm: 0, known: true })
    expect(rows[1]).toMatchObject({ known: true, side: 'left' })
    expect(rows[2]).toMatchObject({ alongNm: totalNm, stationNm: 7, weather: { ident: 'KNEAR' } })
    const bare = routeWeatherRows({ ...from, report: null }, { ...to, report: null }, route, [], () => false)
    expect(bare.rows).toHaveLength(2)
    expect(bare.rows[0].weather).toBeNull()
  })
})
