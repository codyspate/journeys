import type { AirportIndex } from '../core/airports'
import { nearestAirports, type NearAirport } from '../core/navTo'

/** The most airports one nearest list may ask for. */
const MOST = 50

/**
 * The tablet's navigation calls. tabletNearest(lat, lon, most): the airports nearest a point, nearest first, each
 * with its distance and true bearing from the point. Anything that isn't a real position gets an empty list.
 */
export function registerNavCalls(tabletCalls: Record<string, (...args: unknown[]) => unknown>, airports: AirportIndex): void {
  tabletCalls.tabletNearest = (lat: unknown, lon: unknown, most: unknown): NearAirport[] => {
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return []
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return []
    const asked = typeof most === 'number' && Number.isFinite(most) ? Math.floor(most) : 20
    return nearestAirports(airports.all, lat, lon, Math.max(1, Math.min(MOST, asked)))
  }
}
