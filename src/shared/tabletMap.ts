import type { WindAloft } from './weather'

/** What the tablet's map asks the desktop app for, and gets back. */

export type Bounds = { south: number; west: number; north: number; east: number }

/** A line or ring as lon, lat, lon, lat and so on. */
export type MapPath = number[]

/** The ground features under the map, already cut to what is in view and thinned for the zoom. */
export interface BasemapView {
  borders: MapPath[]
  states: MapPath[]
  /** Closed rings. */
  lakes: MapPath[]
  rivers: MapPath[]
  roads: MapPath[]
  smallRoads: MapPath[]
  towns: MapTown[]
}

export interface MapTown {
  name: string
  lat: number
  lon: number
  population: number
}

/** One piece of controlled airspace. Heights are in feet above sea level; a floor of 0 is the surface. */
export interface MapAirspace {
  name: string
  cls: 'B' | 'C' | 'D'
  floorFt: number
  ceilingFt: number
  /** A closed ring. */
  ring: MapPath
}

/** A stretch of a route that passes under, through or over a piece of airspace. */
export interface AirspaceCrossing {
  name: string
  cls: 'B' | 'C' | 'D'
  floorFt: number
  ceilingFt: number
  fromNm: number
  toNm: number
}

/** The forecast winds by height over one spot along a route. */
export interface WindColumn {
  alongNm: number
  levels: WindAloft[]
}

/** What the side view of a leg shows beyond the ground: the airspace it crosses and the winds along it. */
export interface LegExtras {
  airspace: AirspaceCrossing[]
  /** null when weather is off or the forecast didn't come. */
  winds: WindColumn[] | null
}
