import { describe, expect, it } from 'vitest'
import { cabinEvents, comfortFor } from './comfort'
import { airport, flown } from './testing'

const A = airport('AAA', 40, -100)
const B = airport('BBB', 41, -100)
const events = (options: Parameters<typeof flown>[2] = {}, aircraftClass: Parameters<typeof cabinEvents>[2] = 'piston') => {
  const { flight, samples } = flown(A, B, options)
  return cabinEvents(samples, flight.landings, aircraftClass)
}
const during = (from: number, to: number, changes: object) => (second: number) => (second >= from && second < to ? changes : {})

describe('what a flight feels like in the back', () => {
  it('finds nothing to mind in a steady flight with an ordinary landing', () => {
    expect(events()).toEqual([])
  })

  it('counts each steep turn once, at the steepest level it reached', () => {
    const found = events({ air: (s) => ({ ...during(100, 120, { bank: 35 })(s), ...during(300, 320, { bank: -50 })(s) }) })
    expect(found).toEqual([{ code: 'turns', points: -7, label: 'Steep turns: twice, up to 50° of bank' }])
  })

  it('ignores a bank too brief to notice', () => {
    expect(events({ air: during(100, 102, { bank: 40 }) })).toEqual([])
  })

  it('counts jolts from the highest and lowest G between samples, hard ones for more', () => {
    const found = events({ air: (s) => ({ ...during(100, 103, { gMax: 1.8 })(s), ...during(200, 201, { gMin: 0.1 })(s) }) })
    expect(found).toEqual([{ code: 'g', points: -9, label: 'Jolts in the air: twice, 1 of them hard' }])
  })

  it('only minds fast climbs and descents in a cabin known not to be pressurised', () => {
    const air = during(200, 240, { vsFpm: -1800 })
    expect(events({ air }).map((e) => e.code)).toEqual(['cabinRate'])
    expect(events({ air }, 'jet')).toEqual([])
    expect(events({ air }, 'unknown')).toEqual([])
  })

  it('marks a hard touchdown and bounces, and gives a little back for a gentle one', () => {
    expect(events({ touchdownFpm: -650, bounces: 2 })).toEqual([
      { code: 'touchdown', points: -10, label: 'Touched down at 650 ft a minute' },
      { code: 'bounce', points: -4, label: 'Bounced on landing: twice' }
    ])
    expect(events({ touchdownFpm: -90 })).toEqual([{ code: 'touchdown', points: 2, label: 'A gentle touchdown, at 90 ft a minute' }])
    expect(events({ touchdownFpm: -90, bounces: 1 }).map((e) => e.points)).toEqual([-2])
  })

  it('counts each stall warning once however long it sounds', () => {
    expect(events({ air: during(100, 110, { stall: 1 }) })).toEqual([{ code: 'stall', points: -3, label: 'The stall warning sounded: once' }])
  })

  it('notices a flight spent low enough for the view', () => {
    expect(events({ air: () => ({ aglFt: 2000 }) }).map((e) => e.code)).toEqual(['lowAndSlow'])
  })

  it('caps what any one thing can take off', () => {
    const [turns] = events({ air: (s) => (s % 10 < 5 ? { bank: 50 } : {}) })
    expect(turns.points).toBe(-25)
  })
})

describe('how much each kind minds', () => {
  const rough = events({ touchdownFpm: -450, air: (s) => ({ ...during(100, 120, { bank: 50 })(s), aglFt: 2000 }) })

  it('takes more off for a nervous flyer than for most', () => {
    expect(comfortFor(rough, 'regular').delta).toBe(-10)
    expect(comfortFor(rough, 'nervous').delta).toBe(-17.5)
  })

  it('pleases a sightseer with a low flight, and nobody else', () => {
    expect(comfortFor(rough, 'sightseer').lines.map((line) => line.code)).toEqual(['turns', 'touchdown', 'lowAndSlow'])
    expect(comfortFor(rough, 'sightseer').delta).toBe(-2.5 - 5 + 4)
  })

  it('leaves general freight unmoved by turns, and fragile freight minding the landing most', () => {
    expect(comfortFor(rough, 'general').lines).toEqual([{ code: 'touchdown', label: 'Touched down at 450 ft a minute', points: -1.5 }])
    expect(comfortFor(rough, 'fragile').delta).toBe(-10)
  })
})
