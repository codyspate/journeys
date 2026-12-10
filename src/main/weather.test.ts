import { beforeEach, describe, expect, it } from 'vitest'
import { WeatherService } from './weather'

const T0 = 1_796_938_000_000
const report = (icaoId: string, lat: number, lon: number, altim: number | null = 1013) => ({ icaoId, lat, lon, altim, obsTime: T0 / 1000 - 600, name: `${icaoId} Field, XX`, wspd: 5, wdir: 90, rawOb: `METAR ${icaoId}` })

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
