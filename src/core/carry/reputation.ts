import { distanceNm } from '../recorder'
import { TUNING } from './tuning'

const R = TUNING.reputation

/** Something that changed how the pilot is thought of, remembered at the airport where it happened. */
export interface ReputationEvent {
  at: number
  ident: string
  lat: number
  lon: number
  delta: number
  why: string
}

/**
 * How well the pilot is known at a place, 0..100. Everyone starts unknown, not disliked. Each thing remembered counts
 * in full where it happened and for less the further away it was, so a name is made around where the flying is done.
 */
export function reputationAt(events: Iterable<ReputationEvent>, place: { lat: number; lon: number }): number {
  let total: number = R.starting
  for (const event of events) total += event.delta * 0.5 ** (distanceNm(place.lat, place.lon, event.lat, event.lon) / R.halfNm)
  return Math.round(Math.min(100, Math.max(0, total)))
}
