import { beforeEach, describe, expect, it } from 'vitest'
import { WeatherService } from './weather'

const T0 = 1_796_938_000_000
const report = (icaoId: string, lat: number, lon: number, altim: number | null = 1013) => ({
  icaoId,
  lat,
  lon,
  altim,
  obsTime: T0 / 1000 - 600,
  name: `${icaoId} Field, XX`,
  wspd: 5,
  wdir: 90,
  rawOb: `METAR ${icaoId}`
})

let now: number
let asked: string[]
let answers: (url: string) => unknown
let service: WeatherService

beforeEach(() => {
  now = T0
  asked = []
  answers = () => []
  service = new WeatherService(
    async (url) => {
      asked.push(url)
      return answers(url)
    },
    () => now
  )
})

describe('airport weather', () => {
  it("gives an airport's own report, or else the closest one with how far it is", async () => {
    answers = () => [report('KAAA', 37.6, -122.4), report('KBBB', 37.9, -122.1)]
    expect(await service.airport({ ident: 'KAAA', lat: 37.6, lon: -122.4 })).toMatchObject({ weather: { ident: 'KAAA', name: 'KAAA Field' }, distanceNm: 0 })
    const near = (await service.airport({ ident: '9X9', lat: 37.88, lon: -122.12 }))!
    expect(near.weather.ident).toBe('KBBB')
    expect(near.distanceNm).toBeGreaterThan(0)
  })

  it('asks about a rounded place, once, and again after five minutes', async () => {
    answers = () => [report('KAAA', 37.6, -122.4)]
    await service.near(37.61, -122.37)
    await service.near(37.66, -122.41)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('bbox=36.5,')
    expect(asked[0]).not.toContain('37.61')
    now += 6 * 60_000
    await service.near(37.61, -122.37)
    expect(asked).toHaveLength(2)
  })

  it('looks further out when nothing nearby reports, and says so when nothing does', async () => {
    answers = (url) => (url.includes('bbox=36.5,') ? [] : [report('KFAR', 39.9, -120)])
    expect((await service.near(37.5, -122.5))!.weather.ident).toBe('KFAR')
    expect(asked).toHaveLength(2)
    answers = () => []
    expect(await service.near(10, 10)).toBeNull()
  })

  it('finds the closest altimeter when the closest report has none', async () => {
    answers = () => [report('KAAA', 37.6, -122.4, null), report('KBBB', 37.9, -122.1, 1020)]
    expect((await service.near(37.6, -122.4, true))!.weather).toMatchObject({ ident: 'KBBB', altimeterHpa: 1020 })
  })

  it('tries again after a failure instead of remembering it', async () => {
    answers = () => {
      throw new Error('offline')
    }
    await expect(service.near(37.6, -122.4)).rejects.toThrow('offline')
    answers = () => [report('KAAA', 37.6, -122.4)]
    expect((await service.near(37.6, -122.4))!.weather.ident).toBe('KAAA')
  })
})

describe('winds aloft', () => {
  it('asks for wind by height in knots over a rounded place, and keeps the answer for half an hour', async () => {
    answers = () => ({ hourly: { time: [T0 / 1000], wind_speed_850hPa: [22], wind_direction_850hPa: [270], geopotential_height_850hPa: [1500] } })
    const aloft = (await service.aloft(37.61, -122.37))!
    expect(aloft.levels).toHaveLength(1)
    expect(aloft.levels[0]).toMatchObject({ fromTrue: 270, kts: 22 })
    expect(asked[0]).toContain('latitude=37.5&longitude=-122.5')
    expect(asked[0]).toContain('wind_speed_unit=kn')
    expect(asked[0]).toContain('wind_speed_850hPa,wind_direction_850hPa,geopotential_height_850hPa')
    now += 20 * 60_000
    await service.aloft(37.6, -122.4)
    expect(asked).toHaveLength(1)
  })
})

describe('weather along a route', () => {
  it('asks in big pieces, gives each airport once, and never sends the exact spots', async () => {
    answers = () => [report('KAAA', 37.6, -122.4), report('KBBB', 37.9, -122.1)]
    const reports = await service.along([
      { lat: 37.61, lon: -122.37 },
      { lat: 37.72, lon: -122.21 },
      { lat: 38.6, lon: -121.4 }
    ])
    expect(reports.map((r) => r.ident).sort()).toEqual(['KAAA', 'KBBB'])
    expect(asked).toHaveLength(2)
    expect(asked[0]).toContain('bbox=36.5,')
    expect(asked.join(' ')).not.toContain('37.61')
    await service.along([{ lat: 37.9, lon: -122.3 }])
    expect(asked).toHaveLength(2)
  })

  it('gives what came when one piece fails, and fails only when none came', async () => {
    answers = (url) => {
      if (url.includes('bbox=36.5,')) throw new Error('offline')
      return [report('KCCC', 39, -121)]
    }
    const spots = [
      { lat: 37.6, lon: -122.4 },
      { lat: 39.1, lon: -121.2 }
    ]
    expect((await service.along(spots)).map((r) => r.ident)).toEqual(['KCCC'])
    answers = () => {
      throw new Error('offline')
    }
    now += 6 * 60_000
    await expect(service.along(spots)).rejects.toThrow('offline')
  })
})

describe('airport forecasts', () => {
  const taf = (icaoId: string, lat: number, lon: number) => ({
    icaoId,
    lat,
    lon,
    name: `${icaoId} Field, XX`,
    validTimeFrom: T0 / 1000 - 3600,
    validTimeTo: T0 / 1000 + 36_000,
    rawTAF: `TAF ${icaoId}`,
    fcsts: []
  })

  it("gives an airport's own forecast or one close by, from the forecast service, kept for ten minutes", async () => {
    answers = () => [taf('KAAA', 37.6, -122.4)]
    expect(await service.taf({ ident: 'KAAA', lat: 37.6, lon: -122.4 })).toMatchObject({ taf: { ident: 'KAAA', raw: 'TAF KAAA' }, distanceNm: 0 })
    expect((await service.taf({ ident: '9X9', lat: 37.7, lon: -122.3 }))!.distanceNm).toBeGreaterThan(0)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('/api/data/taf?bbox=36.5,')
    now += 11 * 60_000
    answers = () => []
    expect(await service.taf({ ident: 'KAAA', lat: 37.6, lon: -122.4 })).toBeNull()
    expect(asked).toHaveLength(2)
  })
})
