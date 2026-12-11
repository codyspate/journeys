import { describe, expect, it } from 'vitest'
import type { Pad, PadStroke } from '../shared/scratchpad'
import {
  addPoint,
  cleanPad,
  cleanPads,
  cleanSketch,
  cleanTitle,
  countPoints,
  dropPad,
  eraseAt,
  isPadId,
  newPad,
  PAD_LIMITS,
  padFields,
  padSummary,
  putPad,
  renamePad,
  samePad,
  sheetHeight,
  sketchFull,
  sortPads,
  titleFor,
  whenChanged
} from './scratchpad'

const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ids = () => {
  let n = 0
  return () => idOf(++n)
}

describe('a new pad', () => {
  it('is titled from its kind and the flight when there is one', () => {
    expect(titleFor('atis', 'MMLO to KSEQ')).toBe('ATIS, MMLO to KSEQ')
    expect(titleFor('craft', null)).toBe('CRAFT')
    expect(titleFor('note', '   ')).toBe('Typed note')
    expect(titleFor('blank')).toBe('Blank')
    expect(titleFor('atis', 'x'.repeat(200)).length).toBe(PAD_LIMITS.title)
  })

  it('starts empty and without an id', () => {
    const pad = newPad('atis', 'MMLO to KSEQ', 5000)
    expect(pad).toEqual({ id: '', kind: 'atis', title: 'ATIS, MMLO to KSEQ', text: '', fields: {}, sketch: [], createdAt: 5000, changedAt: 5000 })
  })

  it('has the forms the kinds are known by', () => {
    expect(padFields('atis').map((field) => field.key)).toEqual(['airport', 'information', 'time', 'wind', 'visibility', 'sky', 'temperature', 'altimeter', 'runway', 'remarks'])
    expect(padFields('craft').map((field) => field.label)).toEqual(['Clearance limit', 'Route', 'Altitude', 'Frequency', 'Transponder'])
    expect(padFields('blank')).toEqual([])
    expect(padFields('note')).toEqual([])
  })
})

describe('renaming', () => {
  it('trims, cuts to length and falls back to the kind', () => {
    const pad = newPad('craft', null, 1)
    expect(renamePad(pad, '  KSEQ clearance  ').title).toBe('KSEQ clearance')
    expect(renamePad(pad, '   ').title).toBe('CRAFT')
    expect(renamePad(pad, 'a'.repeat(500)).title.length).toBe(PAD_LIMITS.title)
    expect(cleanTitle('one\ntwo\u0007', 'note')).toBe('one two')
    expect(cleanTitle(42, 'note')).toBe('Typed note')
  })
})

describe('checking a pad that arrives', () => {
  it('turns away what is not a pad', () => {
    for (const bad of [null, undefined, 'pad', 7, [], {}, { kind: 'pirep' }, { kind: 7 }]) expect(cleanPad(bad)).toBeNull()
  })

  it('keeps only an id of the right shape', () => {
    expect(isPadId(idOf(1))).toBe(true)
    for (const bad of ['', '../../settings', 'C:\\x', idOf(1) + '/', 'ABCDEF00-0000-4000-8000-000000000001', 5, null]) expect(isPadId(bad)).toBe(false)
    expect(cleanPad({ kind: 'note', id: '../../logbook.db' })?.id).toBe('')
    expect(cleanPad({ kind: 'note', id: idOf(3) })?.id).toBe(idOf(3))
  })

  it('trims text and fields, and drops fields the kind does not have', () => {
    const pad = cleanPad({
      kind: 'atis',
      title: '  Arrival  ',
      text: 'not kept on a form',
      fields: { airport: 'KSEQ\u0000', remarks: 'line one\nline two', wind: 'w'.repeat(1000), route: 'not an ATIS field', __proto__: 'x', sky: 12 },
      createdAt: 'yesterday',
      changedAt: 99.6
    }) as Pad
    expect(pad.title).toBe('Arrival')
    expect(pad.text).toBe('')
    expect(pad.fields.airport).toBe('KSEQ')
    expect(pad.fields.remarks).toBe('line one\nline two')
    expect(pad.fields.wind.length).toBe(PAD_LIMITS.field)
    expect(Object.keys(pad.fields).sort()).toEqual(['airport', 'remarks', 'wind'])
    expect(pad.createdAt).toBe(0)
    expect(pad.changedAt).toBe(100)
  })

  it('keeps line breaks in a note and cuts it to length', () => {
    expect(cleanPad({ kind: 'note', text: 'a\n\tb\r\nc' })?.text).toBe('a\n b\nc')
    expect(cleanPad({ kind: 'note', text: 'z'.repeat(PAD_LIMITS.text + 50) })?.text.length).toBe(PAD_LIMITS.text)
    expect(cleanPad({ kind: 'craft', fields: { limit: 'one\ntwo', route: 'V1\nV2' } })?.fields).toEqual({ limit: 'one two', route: 'V1\nV2' })
  })
})

describe('a sketch', () => {
  it('is kept as whole points on the sheet', () => {
    const sketch = cleanSketch([{ w: 2, p: [10.4, 20.6, -5, 99999, 30, 40] }, { w: 9, p: [1, 2] }, { p: ['a', 2, NaN, 3] }, 'no', null, { w: 1 }], 'note')
    expect(sketch).toEqual([
      { w: 2, p: [10, 21, 0, sheetHeight('note'), 30, 40] },
      { w: 1, p: [1, 2] }
    ])
    expect(cleanSketch('lines', 'blank')).toEqual([])
  })

  it('holds no more lines or points than a pad may', () => {
    const line = (points: number): PadStroke => ({ w: 1, p: Array.from({ length: points * 2 }, (_, i) => i % 900) })
    expect(cleanSketch([line(PAD_LIMITS.strokePoints + 100)], 'blank')[0].p.length).toBe(PAD_LIMITS.strokePoints * 2)
    const many = cleanSketch(
      Array.from({ length: PAD_LIMITS.strokes + 50 }, () => line(2)),
      'blank'
    )
    expect(many.length).toBe(PAD_LIMITS.strokes)
    const heavy = cleanSketch(
      Array.from({ length: 200 }, () => line(PAD_LIMITS.strokePoints)),
      'blank'
    )
    expect(countPoints(heavy)).toBe(PAD_LIMITS.points)
    expect(sketchFull(heavy)).toBe(true)
    expect(sketchFull(many)).toBe(true)
    expect(sketchFull([line(5)])).toBe(false)
  })

  it('thins points as the pen moves', () => {
    const points: number[] = []
    expect(addPoint(points, 100, 100, 560)).toBe(true)
    expect(addPoint(points, 102, 101, 560)).toBe(false)
    expect(addPoint(points, 110.4, 100, 560)).toBe(true)
    expect(addPoint(points, 5000, -20, 560)).toBe(true)
    expect(points).toEqual([100, 100, 110, 100, 1000, 0])
    const long: number[] = []
    for (let i = 0; i < PAD_LIMITS.strokePoints + 20; i++) addPoint(long, (i % 2) * 500, 0, 560)
    expect(long.length).toBe(PAD_LIMITS.strokePoints * 2)
  })

  it('erases the whole lines the eraser touches', () => {
    const sketch: PadStroke[] = [
      { w: 1, p: [0, 0, 100, 0] },
      { w: 1, p: [0, 200, 100, 200] },
      { w: 2, p: [500, 500] }
    ]
    expect(eraseAt(sketch, 50, 10)).toEqual([sketch[1], sketch[2]])
    expect(eraseAt(sketch, 505, 505)).toEqual([sketch[0], sketch[1]])
    expect(eraseAt(sketch, 50, 100)).toBe(sketch)
    expect(eraseAt(sketch, 300, 0)).toBe(sketch)
  })
})

describe('keeping pads', () => {
  it('gives a new pad an id and its times, whatever the caller sent', () => {
    const { pads, result } = putPad([], { kind: 'note', title: 'One', text: 'hello', createdAt: 1, changedAt: 2 }, 1000, ids())
    expect(result).toEqual({ ok: true, pad: { id: idOf(1), kind: 'note', title: 'One', text: 'hello', fields: {}, sketch: [], createdAt: 1000, changedAt: 1000 } })
    expect(pads.length).toBe(1)
  })

  it('changes the pad with the same id, keeping when it was made and its kind', () => {
    const first = putPad([], { kind: 'note', text: 'a' }, 1000, ids())
    const second = putPad(first.pads, { kind: 'note', text: 'b' }, 1500, () => idOf(2))
    const changed = putPad(second.pads, { id: idOf(1), kind: 'atis', title: 'Renamed', text: 'c', createdAt: 7 }, 2000, ids())
    expect(changed.pads.map((pad) => pad.id)).toEqual([idOf(1), idOf(2)])
    expect(changed.pads[0]).toEqual({ id: idOf(1), kind: 'note', title: 'Renamed', text: 'c', fields: {}, sketch: [], createdAt: 1000, changedAt: 2000 })
  })

  it('keeps a pad that comes back with an id no longer held, as new', () => {
    const { pads, result } = putPad([], { id: idOf(9), kind: 'blank' }, 10, ids())
    expect(result.ok && result.pad.id).toBe(idOf(9))
    expect(pads.length).toBe(1)
  })

  it('refuses a new pad at the limit and drops nothing', () => {
    let pads: Pad[] = []
    const make = ids()
    for (let i = 0; i < PAD_LIMITS.pads; i++) pads = putPad(pads, { kind: 'note', text: String(i) }, i + 1, make).pads
    expect(pads.length).toBe(PAD_LIMITS.pads)
    const refused = putPad(pads, { kind: 'note' }, 9999, make)
    expect(refused.result.ok).toBe(false)
    expect(refused.pads).toBe(pads)
    const changed = putPad(pads, { ...pads[5], text: 'still editable' }, 9999, make)
    expect(changed.result.ok).toBe(true)
    expect(changed.pads.length).toBe(PAD_LIMITS.pads)
    expect(changed.pads[0].text).toBe('still editable')
  })

  it('refuses what is not a pad, and an id it cannot use', () => {
    expect(putPad([], 'nope', 1, ids()).result.ok).toBe(false)
    expect(putPad([], { kind: 'note' }, 1, () => '../x').result.ok).toBe(false)
  })

  it('deletes by id only', () => {
    const { pads } = putPad([], { kind: 'note' }, 1, ids())
    expect(dropPad(pads, 'everything')).toBe(pads)
    expect(dropPad(pads, idOf(2)).length).toBe(1)
    expect(dropPad(pads, idOf(1))).toEqual([])
  })

  it('reads a file, skipping what does not check out', () => {
    const file = {
      pads: [
        { id: idOf(1), kind: 'note', text: 'old', changedAt: 10 },
        { id: idOf(2), kind: 'atis', changedAt: 30 },
        { id: idOf(1), kind: 'note', text: 'twice' },
        { id: 'bad', kind: 'note' },
        { kind: 'note' },
        5
      ]
    }
    expect(cleanPads(file).map((pad) => pad.id)).toEqual([idOf(2), idOf(1)])
    expect(cleanPads(file.pads).length).toBe(2)
    for (const bad of [null, 'x', {}, { pads: 'x' }]) expect(cleanPads(bad)).toEqual([])
  })

  it('sorts newest first', () => {
    const a = { ...newPad('note', null, 1), id: idOf(1), changedAt: 5 }
    const b = { ...newPad('note', null, 2), id: idOf(2), changedAt: 9 }
    expect(sortPads([a, b]).map((pad) => pad.id)).toEqual([idOf(2), idOf(1)])
  })
})

describe('for the list', () => {
  it('tells whether two copies hold the same thing', () => {
    const a = { ...newPad('atis', null, 1), fields: { wind: '270 at 8' }, sketch: [{ w: 1 as const, p: [1, 2] }] }
    expect(samePad(a, { ...a, changedAt: 500, fields: { wind: '270 at 8' } })).toBe(true)
    expect(samePad(a, { ...a, fields: { wind: '280 at 8' } })).toBe(false)
    expect(samePad(a, { ...a, sketch: [] })).toBe(false)
    expect(samePad(a, { ...a, title: 'Other' })).toBe(false)
  })

  it('says when a pad was changed', () => {
    const now = new Date(2026, 11, 11, 18, 30).getTime()
    expect(whenChanged(new Date(2026, 11, 11, 9, 5).getTime(), now)).toBe('09:05')
    expect(whenChanged(new Date(2026, 11, 3, 9, 5).getTime(), now)).toBe('Dec 3')
    expect(whenChanged(new Date(2025, 0, 20, 9, 5).getTime(), now)).toBe('Jan 20, 2025')
  })

  it('sums a pad up in a line', () => {
    expect(padSummary(newPad('note', null, 1))).toBe('Empty')
    expect(padSummary({ ...newPad('blank', null, 1), sketch: [{ w: 1, p: [1, 2] }] })).toBe('Sketch')
    expect(padSummary({ ...newPad('atis', null, 1), fields: { airport: 'KSEQ', information: 'B', wind: '270 at 8' } })).toBe('KSEQ · B · 270 at 8')
    expect(padSummary({ ...newPad('note', null, 1), text: 'x'.repeat(200) }).length).toBe(80)
  })
})
