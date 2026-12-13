import { describe, expect, it } from 'vitest'
import { pictureOf, readBoundaries, readTracons, readVatspy, stationsOnline, vatsimAt, vatsimIn } from './vatsim'

const DAT = `; a comment
[Countries]
United States|K|Center
Germany|ED|Radar
[Airports]
;ICAO|Airport Name|Latitude Decimal|Longitude Decimal|IATA/LID|FIR|IsPseudo
KSFO|San Francisco Intl CA|37.619|-122.374833|SFO|KZOA|0
KSFO|NORCAL Combined|37.619|-122.374833|NCT|KZOA|1
KOAK|Oakland Intl|37.721|-122.221|OAK|KZOA|0
EDDH|Hamburg|53.63|9.99||EDWW|0
[FIRs]
KZOA|Oakland|OAK|KZOA
EDWW|Bremen||EDWW
EDWW-A|Bremen (A)|EDWW_A|EDWW-A
[UIRs]
EURN|EuroNorth|EDWW,EDWW-A
`
const square = (west: number, south: number, east: number, north: number) => [
  [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south]
  ]
]
const BOUNDARIES = {
  features: [
    { properties: { id: 'KZOA', oceanic: '0', label_lon: '-122', label_lat: '38' }, geometry: { type: 'MultiPolygon', coordinates: [square(-126, 35, -118, 41)] } },
    { properties: { id: 'EDWW', oceanic: '0', label_lon: '', label_lat: '' }, geometry: { type: 'MultiPolygon', coordinates: [square(7, 52, 12, 55)] } },
    { properties: { id: 'EDWW-A', oceanic: '0' }, geometry: { type: 'MultiPolygon', coordinates: [square(12, 52, 14, 55)] } }
  ]
}
const TRACONS = {
  features: [
    { properties: null, geometry: null },
    { properties: { id: 'NCT', prefix: ['NCT', 'SFO'], name: 'NorCal Approach' }, geometry: { type: 'Polygon', coordinates: square(-123.5, 36.5, -121, 38.5) } },
    { properties: { id: 'NCT', prefix: ['SFO_U'], name: 'NorCal Final' }, geometry: { type: 'Polygon', coordinates: square(-122.6, 37.4, -122.1, 37.9) } },
    { properties: { id: 'NCT', prefix: ['SFO'], suffix: 'DEP', name: 'NorCal Departure' }, geometry: { type: 'Polygon', coordinates: square(-123, 37, -122, 38) } }
  ]
}
const book = () => readTracons(TRACONS, readBoundaries(BOUNDARIES, readVatspy(DAT)))
const one = (callsign: string, frequency: string, facility: number) => ({ cid: 1, name: 'A Person', callsign, frequency, facility, rating: 5, text_atis: null })
const feed = (controllers: unknown[], atis: unknown[] = []) => ({ general: { update_timestamp: '2026-12-13T01:56:02.6495396Z' }, controllers, atis })

describe('stationsOnline', () => {
  it('keeps positions and their frequencies, and nothing about people', () => {
    const online = stationsOnline(feed([one('SFO_TWR', '120.500', 4)], [{ ...one('KSFO_ATIS', '118.850', 4), atis_code: 'k' }]))
    expect(online.at).toBe(Date.parse('2026-12-13T01:56:02.649Z'))
    expect(online.stations).toEqual([
      { callsign: 'SFO_TWR', use: 'TWR', mhz: 120.5 },
      { callsign: 'KSFO_ATIS', use: 'ATIS', mhz: 118.85, code: 'K' }
    ])
  })
  it('leaves out observers, supervisors and anything off the radio band', () => {
    const online = stationsOnline(feed([one('NR_OBS', '121.205', 5), one('ZZ_SUP', '199.998', 0), one('DAL123', '199.998', 0), one('SFO_GND', '199.998', 3), one('WPG_X', '118.300', 0)]))
    expect(online.stations).toEqual([])
  })
  it('names a position by how its callsign ends, and by its facility when that says nothing', () => {
    const online = stationsOnline(feed([one('CYYZ_N_RMP', '122.275', 3), one('CYWG_DEP', '121.000', 5), one('EHAM_M__TWR', '119.225', 4), one('SFO_X', '121.800', 3)]))
    expect(online.stations.map((station) => station.use)).toEqual(['RMP', 'DEP', 'TWR', 'GND'])
  })
  it('answers with nothing for something that is not the list', () => {
    expect(stationsOnline(null)).toEqual({ at: null, stations: [] })
    expect(stationsOnline({ controllers: 'no', atis: [null, 4] }).stations).toEqual([])
  })
})

describe('pictureOf', () => {
  it('puts airport positions at the airport, by its code or the other code its positions use', () => {
    const picture = pictureOf(stationsOnline(feed([one('SFO_TWR', '120.500', 4), one('KSFO_GND', '121.800', 3), one('OAK_GND', '121.900', 3)])), book())
    expect(picture.fields.map((field) => [field.ident, field.stations.map((station) => station.callsign)])).toEqual([
      ['KSFO', ['KSFO_GND', 'SFO_TWR']],
      ['KOAK', ['OAK_GND']]
    ])
  })
  it('puts a center over its sectors: by the start of its callsign, its code, or a group of sectors', () => {
    const picture = pictureOf(stationsOnline(feed([one('OAK_31_CTR', '125.450', 6), one('OAK_CTR', '132.350', 6), one('EDWW_CTR', '123.925', 6), one('EURN_FSS', '133.450', 1)])), book())
    expect(picture.areas.map((area) => [area.id, area.name, area.rings.length, area.stations.map((station) => station.callsign)])).toEqual([
      ['KZOA', 'Oakland Center', 1, ['OAK_31_CTR', 'OAK_CTR']],
      ['EDWW', 'Bremen Radar', 1, ['EDWW_CTR']],
      ['EURN', 'EuroNorth Radio', 2, ['EURN_FSS']]
    ])
    expect(picture.areas[0].label).toEqual({ lat: 38, lon: -122 })
    expect(picture.areas[1].label).toBeNull()
  })
  it('puts approach over the area named for the longest start of its callsign, and its ending', () => {
    const picture = pictureOf(stationsOnline(feed([one('SFO_APP', '135.650', 5), one('SFO_U_APP', '134.500', 5), one('SFO_DEP', '120.900', 5)])), book())
    expect(picture.areas.map((area) => [area.name, area.stations.map((station) => station.callsign)])).toEqual([
      ['NorCal Approach', ['SFO_APP']],
      ['NorCal Final', ['SFO_U_APP']],
      ['NorCal Departure', ['SFO_DEP']]
    ])
    // Approach is also listed at the airport it is named for.
    expect(picture.fields[0].stations.map((station) => station.callsign)).toEqual(['SFO_DEP', 'SFO_APP', 'SFO_U_APP'])
  })
  it('joins the parts of one area that different positions bring', () => {
    const parts = {
      features: [
        { properties: { id: 'A90', prefix: ['A90_N'], name: 'Boston Approach' }, geometry: { type: 'Polygon', coordinates: square(-72, 42.5, -70, 43.5) } },
        { properties: { id: 'A90', prefix: ['A90_S'], name: 'Boston Approach' }, geometry: { type: 'Polygon', coordinates: square(-72, 41.5, -70, 42.5) } }
      ]
    }
    const picture = pictureOf(stationsOnline(feed([one('A90_N_APP', '118.250', 5), one('A90_S_APP', '133.000', 5), one('A90_S_DEP', '127.200', 5)])), readTracons(parts))
    expect(picture.areas).toHaveLength(1)
    expect(picture.areas[0].rings).toHaveLength(2)
    expect(vatsimAt(picture, { ident: 'KBOS', lat: 42.36, lon: -71 }).map((station) => [station.callsign, station.name])).toEqual([
      ['A90_S_DEP', 'Boston Approach'],
      ['A90_N_APP', 'Boston Approach'],
      ['A90_S_APP', 'Boston Approach']
    ])
  })
  it('leaves out what the files do not know', () => {
    const picture = pictureOf(stationsOnline(feed([one('XXXX_TWR', '118.100', 4), one('QQQ_CTR', '128.000', 6)])), book())
    expect(picture.areas).toEqual([])
    expect(picture.fields).toEqual([])
  })
})

describe('vatsimIn', () => {
  const picture = pictureOf(stationsOnline(feed([one('OAK_CTR', '132.350', 6), one('SFO_APP', '135.650', 5), one('SFO_TWR', '120.500', 4), one('EDWW_CTR', '123.925', 6)])), book())
  it('gives what reaches into the view', () => {
    const view = vatsimIn(picture, { south: 36, west: -124, north: 39, east: -120 }, 7)
    expect(view.areas.map((area) => area.id)).toEqual(['KZOA', 'NCT'])
    expect(view.fields.map((field) => field.ident)).toEqual(['KSFO'])
    expect(view.areas[0]).not.toHaveProperty('boxes')
  })
  it('leaves approach areas off a map of a whole continent', () => {
    expect(vatsimIn(picture, { south: 20, west: -130, north: 50, east: -60 }, 3).areas.map((area) => area.id)).toEqual(['KZOA'])
  })
})

describe('vatsimAt', () => {
  it('lists the airport first, then the approach and the center over it', () => {
    const picture = pictureOf(
      stationsOnline(feed([one('OAK_CTR', '132.350', 6), one('SFO_APP', '135.650', 5), one('SFO_TWR', '120.500', 4), one('EDWW_CTR', '123.925', 6)], [one('KSFO_ATIS', '118.850', 4)])),
      book()
    )
    expect(vatsimAt(picture, { ident: 'KSFO', lat: 37.619, lon: -122.375 }).map((station) => [station.callsign, station.name])).toEqual([
      ['KSFO_ATIS', 'ATIS'],
      ['SFO_TWR', 'Tower'],
      ['SFO_APP', 'NorCal Approach'],
      ['OAK_CTR', 'Oakland Center']
    ])
    // An airport with no one at it still has the approach and center over it.
    expect(vatsimAt(picture, { ident: 'KHAF', lat: 37.513, lon: -122.501 }).map((station) => station.callsign)).toEqual(['SFO_APP', 'OAK_CTR'])
    expect(vatsimAt(picture, { ident: 'EDDH', lat: 53.63, lon: 9.99 }).map((station) => station.callsign)).toEqual(['EDWW_CTR'])
    expect(vatsimAt(picture, { ident: 'YSSY', lat: -33.9, lon: 151.2 })).toEqual([])
  })
  it('knows an airport by its other codes', () => {
    const picture = pictureOf(stationsOnline(feed([one('SFO_TWR', '120.500', 4)])), book())
    expect(vatsimAt(picture, { ident: 'SFO', codes: ['KSFO'], lat: 37.619, lon: -122.375 }).map((station) => station.callsign)).toEqual(['SFO_TWR'])
  })
})
