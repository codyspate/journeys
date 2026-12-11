import type { Leg } from '../shared/journey'

/**
 * One leg of a Journey as the sim's avionics can be handed it: where it starts and ends, the stations to fly
 * through in order, and the cruise altitude. Pure: the tablet app in the sim turns this into the sim's own route.
 */
export interface SimRoute {
  from: string
  to: string
  /** Whole feet, or null to leave the avionics' own altitude alone. */
  cruiseFt: number | null
  fixes: SimRouteFix[]
}

export interface SimRouteFix {
  /** Which of the sim's lists to look the station up in. */
  kind: 'vor' | 'ndb' | 'fix'
  ident: string
  name: string
  lat: number
  lon: number
}

/** How far the sim's station may be from Journeys' and still be taken as the same one. */
export const SAME_STATION_NM = 5

export function simRouteFor(leg: Leg, cruiseFt: number | null): SimRoute {
  return {
    from: leg.from.ident,
    to: leg.to.ident,
    cruiseFt: cruiseFt !== null && Number.isFinite(cruiseFt) && cruiseFt > 0 ? Math.round(cruiseFt) : null,
    fixes: (leg.vorRoute ?? []).map((fix) => ({ kind: fix.type === 'FIX' ? 'fix' : fix.type.startsWith('NDB') ? 'ndb' : 'vor', ident: fix.ident, name: fix.name, lat: fix.lat, lon: fix.lon }))
  }
}

/** What the tablet reports back after handing a route over. */
export interface SimRouteResult {
  /** Stations the sim knew by name. */
  matched: number
  /** Stations the sim didn't know, sent as a position instead. */
  byPosition: number
}

/** One plain line saying what was handed over. */
export function simRouteSummary(route: SimRoute, result: SimRouteResult): string {
  const count = route.fixes.length
  const base = count === 0 ? `Sent ${route.from} direct to ${route.to}.` : `Sent ${route.from} to ${route.to} through ${count} ${count === 1 ? 'waypoint' : 'waypoints'}.`
  if (result.byPosition === 0) return base
  return `${base} ${result.byPosition === 1 ? 'One was' : `${result.byPosition} were`} sent as a position, because the sim didn't know ${result.byPosition === 1 ? 'it' : 'them'} by name.`
}
