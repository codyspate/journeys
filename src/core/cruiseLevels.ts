import type { CruiseWind } from '../shared/brief'

/**
 * The cruise altitudes worth offering for a flight, by the rules it is flown under, and the forecast wind at one of
 * them. Pure.
 */

export type FlightRules = 'vfr' | 'ifr'

/** Which rules an altitude belongs to: whole thousands are IFR levels, the 500s between them VFR. */
export function rulesOf(altitudeFt: number): FlightRules {
  return altitudeFt % 1000 === 0 ? 'ifr' : 'vfr'
}

/**
 * The levels for a direction of flight between two heights, lowest first: odd thousands eastbound and even
 * thousands westbound, plus 500 ft under VFR.
 */
export function cruiseLevels(rules: FlightRules, eastbound: boolean, fromFt: number, topFt: number): number[] {
  const add = rules === 'vfr' ? 500 : 0
  const fits = (ft: number) => (Math.round((ft - add) / 1000) % 2 === 1) === eastbound
  let ft = Math.max(1000, Math.ceil((fromFt - add) / 1000) * 1000) + add
  if (!fits(ft)) ft += 1000
  const levels: number[] = []
  for (; ft <= topFt; ft += 2000) levels.push(ft)
  return levels
}

/**
 * The forecast wind at an altitude: the forecast's own figure where it has one, or worked out between the levels
 * just under and just over it. Nothing outside the heights the forecast covers.
 */
export function windAtLevel(winds: CruiseWind[] | null, altitudeFt: number): CruiseWind | null {
  if (!winds || !winds.length) return null
  const exact = winds.find((wind) => wind.altitudeFt === altitudeFt)
  if (exact) return exact
  let under: CruiseWind | null = null
  let over: CruiseWind | null = null
  for (const wind of winds) {
    if (wind.altitudeFt < altitudeFt && (!under || wind.altitudeFt > under.altitudeFt)) under = wind
    if (wind.altitudeFt > altitudeFt && (!over || wind.altitudeFt < over.altitudeFt)) over = wind
  }
  if (!under || !over) return null
  const part = (altitudeFt - under.altitudeFt) / (over.altitudeFt - under.altitudeFt)
  const rad = Math.PI / 180
  const mix = (a: number, b: number) => a + (b - a) * part
  const east = mix(under.kts * Math.sin(under.fromTrue * rad), over.kts * Math.sin(over.fromTrue * rad))
  const north = mix(under.kts * Math.cos(under.fromTrue * rad), over.kts * Math.cos(over.fromTrue * rad))
  return {
    altitudeFt,
    fromTrue: (Math.atan2(east, north) / rad + 360) % 360,
    kts: Math.sqrt(east * east + north * north),
    gsKts: mix(under.gsKts, over.gsKts)
  }
}
