import type { AircraftType } from '../../shared/company'

// The aircraft types the company knows about. The performance numbers are rounded, typical figures for each type,
// and every price is a game price made up for Journeys.
// Order matters for title matching: a more specific name comes before a shorter one it contains.

const dollars = (amount: number) => Math.round(amount * 100)

interface Row {
  id: string
  name: string
  titles: string[]
  seats: number
  maxPayloadLb: number
  cruiseKts: number
  rangeNm: number
  fuelGph: number
  fuelType: 'avgas' | 'jet-a'
  minRunwayFt: number
  needsHardRunway: boolean
  /** Dollars. */
  price: number
  rent: number
  maintenance: number
  inspectionEveryHours: number
}

const ROWS: Row[] = [
  { id: 'c152', name: 'Cessna 152', titles: ['cessna 152', 'c152'], seats: 1, maxPayloadLb: 390, cruiseKts: 105, rangeNm: 380, fuelGph: 6, fuelType: 'avgas', minRunwayFt: 1400, needsHardRunway: false, price: 48_000, rent: 45, maintenance: 14, inspectionEveryHours: 100 },
  { id: 'c172', name: 'Cessna 172', titles: ['cessna skyhawk', 'cessna 172', 'c172', '172sp'], seats: 3, maxPayloadLb: 620, cruiseKts: 122, rangeNm: 600, fuelGph: 9, fuelType: 'avgas', minRunwayFt: 1700, needsHardRunway: false, price: 150_000, rent: 70, maintenance: 20, inspectionEveryHours: 100 },
  { id: 'cub', name: 'Bush Cub', titles: ['xcub', 'x-cub', 'nxcub', 'savage cub', 'carbon cub', 'super cub', 'pa-18', 'pa18'], seats: 1, maxPayloadLb: 620, cruiseKts: 115, rangeNm: 620, fuelGph: 9, fuelType: 'avgas', minRunwayFt: 700, needsHardRunway: false, price: 240_000, rent: 90, maintenance: 22, inspectionEveryHours: 100 },
  { id: 'pa24', name: 'Piper Comanche 250', titles: ['comanche', 'pa-24', 'pa24'], seats: 3, maxPayloadLb: 720, cruiseKts: 157, rangeNm: 780, fuelGph: 14, fuelType: 'avgas', minRunwayFt: 2200, needsHardRunway: false, price: 130_000, rent: 85, maintenance: 30, inspectionEveryHours: 100 },
  { id: 'sr22', name: 'Cirrus SR22', titles: ['sr22', 'sr-22'], seats: 3, maxPayloadLb: 780, cruiseKts: 180, rangeNm: 900, fuelGph: 17, fuelType: 'avgas', minRunwayFt: 2500, needsHardRunway: true, price: 620_000, rent: 160, maintenance: 42, inspectionEveryHours: 100 },
  { id: 'da62', name: 'Diamond DA62', titles: ['da62', 'da-62'], seats: 6, maxPayloadLb: 1150, cruiseKts: 180, rangeNm: 1150, fuelGph: 15, fuelType: 'jet-a', minRunwayFt: 2600, needsHardRunway: true, price: 1_250_000, rent: 260, maintenance: 65, inspectionEveryHours: 100 },
  { id: 'c208', name: 'Cessna 208 Caravan', titles: ['grand caravan', 'caravan', 'cessna 208', 'c208'], seats: 9, maxPayloadLb: 3000, cruiseKts: 175, rangeNm: 850, fuelGph: 55, fuelType: 'jet-a', minRunwayFt: 2400, needsHardRunway: false, price: 2_400_000, rent: 450, maintenance: 120, inspectionEveryHours: 100 },
  { id: 'tbm9', name: 'Daher TBM 930', titles: ['tbm 930', 'tbm930', 'tbm 9', 'tbm9', 'tbm'], seats: 5, maxPayloadLb: 1300, cruiseKts: 320, rangeNm: 1500, fuelGph: 60, fuelType: 'jet-a', minRunwayFt: 2900, needsHardRunway: true, price: 4_300_000, rent: 750, maintenance: 180, inspectionEveryHours: 100 },
  { id: 'pc12', name: 'Pilatus PC-12', titles: ['pc-12', 'pc12'], seats: 9, maxPayloadLb: 2200, cruiseKts: 280, rangeNm: 1500, fuelGph: 65, fuelType: 'jet-a', minRunwayFt: 2700, needsHardRunway: false, price: 5_200_000, rent: 800, maintenance: 190, inspectionEveryHours: 100 },
  { id: 'b350', name: 'Beechcraft King Air 350', titles: ['king air 350', 'king air', 'b350', 'be350'], seats: 9, maxPayloadLb: 2500, cruiseKts: 300, rangeNm: 1500, fuelGph: 100, fuelType: 'jet-a', minRunwayFt: 3300, needsHardRunway: true, price: 7_800_000, rent: 1100, maintenance: 260, inspectionEveryHours: 200 },
  { id: 'cj4', name: 'Cessna Citation CJ4', titles: ['citation cj4', 'cj4'], seats: 9, maxPayloadLb: 2100, cruiseKts: 440, rangeNm: 1900, fuelGph: 160, fuelType: 'jet-a', minRunwayFt: 3500, needsHardRunway: true, price: 10_500_000, rent: 1900, maintenance: 420, inspectionEveryHours: 200 },
  { id: 'atr72', name: 'ATR 72-600', titles: ['atr 72', 'atr72', 'atr-72'], seats: 70, maxPayloadLb: 16_000, cruiseKts: 275, rangeNm: 800, fuelGph: 215, fuelType: 'jet-a', minRunwayFt: 4400, needsHardRunway: true, price: 26_000_000, rent: 2600, maintenance: 700, inspectionEveryHours: 300 },
  { id: 'a320', name: 'Airbus A320neo', titles: ['a320', 'a20n'], seats: 180, maxPayloadLb: 43_000, cruiseKts: 450, rangeNm: 3200, fuelGph: 800, fuelType: 'jet-a', minRunwayFt: 6200, needsHardRunway: true, price: 110_000_000, rent: 4200, maintenance: 1300, inspectionEveryHours: 500 },
  { id: 'b738', name: 'Boeing 737-800', titles: ['737-800', '737 800', 'b738', '737max', '737 max', '737-8'], seats: 180, maxPayloadLb: 45_000, cruiseKts: 450, rangeNm: 2900, fuelGph: 850, fuelType: 'jet-a', minRunwayFt: 6500, needsHardRunway: true, price: 106_000_000, rent: 4400, maintenance: 1350, inspectionEveryHours: 500 }
]

export const AIRCRAFT_TYPES: readonly AircraftType[] = ROWS.map(({ price, rent, maintenance, ...row }) => ({
  ...row,
  listPriceCents: dollars(price),
  hourlyRentCents: dollars(rent),
  hourlyMaintenanceCents: dollars(maintenance)
}))

const byId = new Map(AIRCRAFT_TYPES.map((type) => [type.id, type]))

export const aircraftType = (id: string): AircraftType | undefined => byId.get(id)

/** The type an MSFS aircraft title most likely is, or undefined when nothing in the catalog matches. */
export function typeForTitle(title: string): AircraftType | undefined {
  const text = title.toLowerCase()
  return AIRCRAFT_TYPES.find((type) => type.titles.some((part) => text.includes(part)))
}
